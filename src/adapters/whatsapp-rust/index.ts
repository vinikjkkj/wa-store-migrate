import { createPrivateKey, createPublicKey } from 'node:crypto'

import { decodeAppStateFingerprint, encodeAppStateFingerprint } from 'zapo-js/appstate'
import { proto } from 'zapo-js/proto'

import type { AdapterCapabilities, IrDomain, StoreAdapter } from '@adapter'
import {
    joinWaJid,
    normalizeWaJid,
    normalizeWaServer,
    parseIdentityKey,
    parseLibsignalAddress,
    splitWaJid,
    waUser
} from '@codec/address'
import { stripPrefix33 } from '@codec/bytes'
import { ownSenderKeyIds, preKeyCounters } from '@codec/own-keys'
import {
    decodeSenderKeyStates,
    deriveMissingMessageKeys,
    encodeSenderKeyStates,
    type SenderKeyState,
    withSeededSenderKeys
} from '@codec/signal'
import {
    emptySnapshot,
    type IrAddress,
    irAddressKey,
    type IrAppStateSyncKey,
    type IrGroupSender,
    irGroupSenderKey,
    type IrIdentity,
    type IrKeyPair,
    type IrLTHashState,
    type IrPreKey,
    type IrSessionScope,
    type IrSignedPreKey,
    type WaSnapshot,
    type WaSnapshotMutable
} from '@ir'

import type {
    WhatsappRustAppStateMutationMacRow,
    WhatsappRustAppStateVersionRow,
    WhatsappRustDevice,
    WhatsappRustDeviceRegistryRow,
    WhatsappRustIdentityRow,
    WhatsappRustInput,
    WhatsappRustPreKeyRow,
    WhatsappRustSenderKeyRow,
    WhatsappRustSessionRow,
    WhatsappRustSnapshot,
    WhatsappRustTcTokenRow,
    WhatsappRustWriteOptions
} from './types.js'
import { decodeStateData, decodeSyncKeyData, encodeStateData, encodeSyncKeyData } from './wire.js'

const READ: ReadonlySet<IrDomain> = new Set<IrDomain>([
    'identity',
    'signedPreKey',
    'preKeys',
    'signalIdentities',
    'sessions',
    'senderKeys',
    'appStateSyncKeys',
    'appStateVersions',
    'privacyTokens',
    'deviceLists',
    'senderKeyDistributions',
    'lidMappings',
    'messageSecrets'
])

const WRITE: ReadonlySet<IrDomain> = READ

// `app_state_versions.state_data` holds a `HashState`. We re-encode it from `(version, hash)`
// only — `index_value_map` rides in the separate `app_state_mutation_macs` table and rust never populates the in-struct
// map anyway. Flag the version+hash-only round-trip as lossy.
const LOSSY: ReadonlySet<IrDomain> = new Set<IrDomain>(['appStateVersions'])

const capabilities: AdapterCapabilities = {
    read: READ,
    write: WRITE,
    lossy: LOSSY,
    sessionScopes: new Set(['status', 'pq'])
}

// rust signal-address strings end in a literal `.0` suffix
// (`append_device_suffix` with `SIGNAL_DEVICE_ID = 0`). The actual device
// id sits inside the JID prefix as `:<dev>`, not in this suffix.
function stripRustDeviceSuffix(addr: string): string {
    return addr.endsWith('.0') ? addr.slice(0, -2) : addr
}

function rustAddrToIr(addr: string): IrAddress {
    // After stripping `.0`, the form is `<user>[:<device>]@<server>` —
    // a WhatsApp-style JID, NOT a libsignal address. parseLibsignalAddress
    // chokes on the inner `:device` separator, so we parse directly.
    let stripped = stripRustDeviceSuffix(addr)
    // `<user>@lid_status.0` and `<user>@lid_pq.0` are separate sessions of a device
    let scope: IrSessionScope | undefined
    const scoped = /_(status|pq)$/.exec(stripped)
    if (scoped) {
        scope = scoped[1] as IrSessionScope
        stripped = stripped.slice(0, scoped.index)
    }
    const at = stripped.lastIndexOf('@')
    if (at < 0) {
        // No `@` — fall back to the libsignal parser (handles bare user.dev).
        return parseLibsignalAddress(`${stripped}.0`)
    }
    const serverRaw = stripped.slice(at + 1)
    const server = normalizeWaServer(serverRaw)
    if (server === null) {
        throw new SyntaxError(`rust address: unknown server "${serverRaw}" in "${addr}"`)
    }
    let head = stripped.slice(0, at)
    let device = 0
    const colon = head.lastIndexOf(':')
    if (colon >= 0) {
        const devStr = head.slice(colon + 1)
        const d = Number(devStr)
        if (!Number.isFinite(d) || d < 0) {
            throw new SyntaxError(`rust address: bad device "${devStr}" in "${addr}"`)
        }
        device = d
        head = head.slice(0, colon)
    }
    return { user: head, device, server, ...(scope ? { scope } : {}) }
}

// Rust's signal addresses spell the phone-number server `c.us`, unlike its JIDs.
function irAddrToRust(addr: IrAddress): string {
    const server =
        addr.server === undefined || addr.server === 's.whatsapp.net' ? 'c.us' : addr.server
    const scope = addr.scope ? `_${addr.scope}` : ''
    return `${joinWaJid(addr.user, addr.device, server)}${scope}.0`
}

function parseRustSenderAddress(addr: string): {
    groupId: string
    sender: IrAddress
} | null {
    // `<group_jid>:<sender_signal_address>.0` — the separator is the first
    // `:` after the group's `@<server>`.
    const at = addr.indexOf('@')
    if (at < 0) return null
    const sep = addr.indexOf(':', at)
    if (sep < 0) return null
    const groupId = normalizeWaJid(addr.slice(0, sep))
    const senderRaw = addr.slice(sep + 1)
    return { groupId, sender: rustAddrToIr(senderRaw) }
}

function bareSender(sender: IrAddress): IrAddress {
    return { ...sender, device: 0 }
}

// `prekeys.key` is an encoded `PreKeyRecordStructure`. Rust also accepts a bare
// private key, and wa-store-migrate <= 0.1.2 told people to store `priv || pub`.
function decodePreKeyRecord(record: Uint8Array, keyId: number): IrKeyPair {
    if (record.length === 64) {
        return { privKey: record.slice(0, 32), pubKey: record.slice(32) }
    }
    const decoded =
        record.length === 32
            ? { privateKey: record, publicKey: undefined }
            : proto.PreKeyRecordStructure.decode(record)
    const privKey = decoded.privateKey
    if (privKey?.length !== 32) {
        throw new Error(`whatsapp-rust pre-key ${keyId}: record has no 32-byte private key`)
    }
    const pubKey = decoded.publicKey?.length ? decoded.publicKey : publicKeyFor(privKey)
    return { privKey, pubKey: stripPrefix33(pubKey, `preKeys[${keyId}].publicKey`) }
}

const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex')

function publicKeyFor(privKey: Uint8Array): Uint8Array {
    const key = createPrivateKey({
        key: Buffer.concat([X25519_PKCS8_PREFIX, privKey]),
        format: 'der',
        type: 'pkcs8'
    })
    const spki = createPublicKey(key).export({ format: 'der', type: 'spki' })
    return new Uint8Array(spki.subarray(spki.length - 32))
}

function encodePreKeyRecord(keyId: number, keyPair: IrKeyPair): Uint8Array {
    return proto.PreKeyRecordStructure.encode({
        id: keyId,
        // without the type byte: 0.6 refuses a 33-byte key here
        publicKey: stripPrefix33(keyPair.pubKey, `preKeys[${keyId}].pubKey`),
        privateKey: keyPair.privKey
    }).finish()
}

// `device_id` is what rust writes; `id` is what wa-store-migrate <= 0.1.2 wrote.
function parseDevicesJson(json: string): number[] {
    let parsed: unknown
    try {
        parsed = JSON.parse(json)
    } catch {
        return []
    }
    if (!Array.isArray(parsed)) return []
    return (parsed as Array<number | { device_id?: number; id?: number } | null>).map((d) =>
        typeof d === 'number' ? d : (d?.device_id ?? d?.id ?? 0)
    )
}

/**
 * Rust 0.6 and 0.7 file the sender keys of all devices of a person under the
 * bare user, one state per device. 0.8 and later use one row per device. This
 * turns both into one entry per device.
 */
function addSenderKeys(snap: WaSnapshotMutable, input: WhatsappRustInput): void {
    const rows: Array<{ groupSender: IrGroupSender; record: Uint8Array }> = []
    for (const sk of input.senderKeys ?? []) {
        const groupSender = parseRustSenderAddress(sk.address)
        if (groupSender) rows.push({ groupSender, record: sk.record })
    }
    const own = new Set(
        [input.device.pn, input.device.lid].flatMap((jid) => (jid ? [waUser(jid)] : []))
    )
    const perDevice = rows.some(
        ({ groupSender: { sender } }) => sender.device !== 0 && !own.has(sender.user)
    )

    // Key ids every companion device is known to use, so that the row of a
    // primary device made up of them can be told from a real one.
    const companionKeyIds = new Map<string, Set<number>>()
    for (const { groupSender, record } of rows) {
        if (groupSender.sender.device === 0) continue
        const k = irGroupSenderKey({ ...groupSender, sender: bareSender(groupSender.sender) })
        const ids = companionKeyIds.get(k) ?? new Set<number>()
        for (const s of decodeSenderKeyStates(record)) ids.add(s.keyId)
        companionKeyIds.set(k, ids)
    }

    const knownDevices = new Map<string, Map<string, IrAddress>>()
    const know = (addr: IrAddress): void => {
        const user = irAddressKey(bareSender(addr))
        const list = knownDevices.get(user) ?? new Map<string, IrAddress>()
        list.set(irAddressKey(addr), addr)
        knownDevices.set(user, list)
    }
    if (!perDevice) {
        for (const { address } of snap.sessions.values()) if (!address.scope) know(address)
        for (const row of input.senderKeyDevices ?? []) {
            const { user, device, server } = splitWaJid(row.deviceJid)
            const domain = normalizeWaServer(server)
            if (domain) know({ user, device, server: domain })
        }
    }

    for (const { groupSender, record } of rows) {
        const { groupId, sender } = groupSender
        const add = (device: IrAddress): void => {
            const entry = { groupId, sender: device }
            snap.senderKeys.set(irGroupSenderKey(entry), {
                groupSender: entry,
                record: { proto: record }
            })
        }
        if (sender.device !== 0 || own.has(sender.user)) {
            add(sender)
            continue
        }
        const companions = companionKeyIds.get(irGroupSenderKey(groupSender))
        if (companions) {
            const states = decodeSenderKeyStates(record)
            if (states.length > 0 && states.every((s) => companions.has(s.keyId))) continue
        }
        add(sender)
        if (perDevice) continue
        for (const device of knownDevices.get(irAddressKey(sender))?.values() ?? []) add(device)
    }
}

/**
 * `tc_tokens.jid` and `device_registry.user_id` are users without a server: the
 * LID when it is known, or else the phone number.
 */
function bareUserResolver(snap: WaSnapshot): (id: string) => string {
    const lids = new Set(snap.lidMappings.keys())
    for (const { address } of snap.sessions.values()) {
        if (address.server === 'lid') lids.add(address.user)
    }
    return (id) => {
        const { user, server } = splitWaJid(id)
        const isLid = lids.has(user) || user.length >= 14
        return joinWaJid(user, 0, server || (isLid ? 'lid' : 's.whatsapp.net'))
    }
}

/** Privacy tokens by the user Rust looks them up with. The newest one wins. */
function tcTokenRows(snap: WaSnapshot): WhatsappRustTcTokenRow[] {
    const lidOf = new Map([...snap.lidMappings.values()].map(({ lid, pn }) => [pn, lid]))
    const rows = new Map<string, WhatsappRustTcTokenRow>()
    for (const t of snap.privacyTokens.values()) {
        if (!t.token?.length) continue
        const { user, server } = splitWaJid(t.jid)
        const jid = (server === 'lid' ? undefined : lidOf.get(user)) ?? user
        const tokenTimestamp = Math.floor((t.timestampMs ?? 0) / 1000)
        const known = rows.get(jid)
        if (known && known.tokenTimestamp >= tokenTimestamp) continue
        rows.set(jid, {
            jid,
            token: t.token,
            tokenTimestamp,
            ...(t.senderTimestampMs !== undefined
                ? { senderTimestamp: Math.floor(t.senderTimestampMs / 1000) }
                : {})
        })
    }
    return [...rows.values()]
}

/** One row per device for 0.8+, and one per person with the states of all devices for 0.6 and 0.7. */
function senderKeyRows(snap: WaSnapshot): WhatsappRustSenderKeyRow[] {
    const own = new Set(
        [snap.identity.meJid, snap.identity.meLid].flatMap((jid) => (jid ? [waUser(jid)] : []))
    )
    const rows = new Map<string, Uint8Array>()
    const people = new Map<string, Array<{ device: number; states: SenderKeyState[] }>>()
    for (const { groupSender, record } of snap.senderKeys.values()) {
        const { groupId, sender } = groupSender
        const proto = withSeededSenderKeys(record.proto)
        rows.set(`${groupId}:${irAddrToRust(sender)}`, proto)
        if (own.has(sender.user)) continue
        const bare = `${groupId}:${irAddrToRust(bareSender(sender))}`
        const devices = people.get(bare) ?? []
        devices.push({ device: sender.device, states: decodeSenderKeyStates(proto) })
        people.set(bare, devices)
    }
    for (const [address, devices] of people) {
        if (devices.every((d) => d.device === 0)) continue
        devices.sort((a, b) => a.device - b.device)
        const merged = new Map<number, SenderKeyState>()
        const depth = Math.max(...devices.map((d) => d.states.length))
        // current state of every device first, the older ones after them
        for (let i = 0; i < depth; i += 1) {
            for (const { states } of devices) {
                const state = states[i]
                if (state && !merged.has(state.keyId)) merged.set(state.keyId, state)
            }
        }
        rows.set(address, encodeSenderKeyStates([...merged.values()]))
    }
    return [...rows].map(([address, record]) => ({ address, record }))
}

// rust packs the ADV signed identity into a single `AdvSignedDeviceIdentity`
// proto blob; the IR carries its four fields split.
function decodeAdvSignedDeviceIdentity(bytes: Uint8Array): {
    details?: Uint8Array
    accountSignatureKey?: Uint8Array
    accountSignature?: Uint8Array
    deviceSignature?: Uint8Array
} | null {
    try {
        const decoded = proto.ADVSignedDeviceIdentity.decode(bytes)
        const out: {
            details?: Uint8Array
            accountSignatureKey?: Uint8Array
            accountSignature?: Uint8Array
            deviceSignature?: Uint8Array
        } = {}
        if (decoded.details) out.details = decoded.details
        if (decoded.accountSignatureKey) out.accountSignatureKey = decoded.accountSignatureKey
        if (decoded.accountSignature) out.accountSignature = decoded.accountSignature
        if (decoded.deviceSignature) out.deviceSignature = decoded.deviceSignature
        return out
    } catch {
        return null
    }
}

function encodeAdvSignedDeviceIdentity(signedIdentity: {
    readonly details?: Uint8Array
    readonly accountSignatureKey?: Uint8Array
    readonly accountSignature?: Uint8Array
    readonly deviceSignature?: Uint8Array
}): Uint8Array {
    return proto.ADVSignedDeviceIdentity.encode(signedIdentity).finish()
}

function identityFromDevice(input: WhatsappRustInput): IrIdentity {
    const d = input.device
    const decodedAccount = d.account ? decodeAdvSignedDeviceIdentity(d.account) : null
    return {
        noiseKeyPair: d.noiseKey,
        signedIdentityKeyPair: d.identityKey,
        registrationId: d.registrationId,
        advSecretKey: d.advSecretKey,
        ...(decodedAccount ? { signedIdentity: decodedAccount } : {}),
        ...(d.pn ? { meJid: normalizeWaJid(d.pn) } : {}),
        ...(d.lid ? { meLid: normalizeWaJid(d.lid) } : {}),
        ...(d.pushName ? { meDisplayName: d.pushName } : {}),
        platform: 'rust',
        ...(d.edgeRoutingInfo ? { routingInfo: d.edgeRoutingInfo } : {}),
        ...(d.nextPreKeyId ? { nextPreKeyId: d.nextPreKeyId } : {}),
        ...(d.nctSalt?.length ? { nctSalt: d.nctSalt } : {}),
        ...(d.loginCounter !== undefined ? { loginCounter: d.loginCounter } : {})
    }
}

function signedPreKey(input: WhatsappRustInput): IrSignedPreKey {
    const d = input.device
    return {
        keyId: d.signedPreKeyId,
        keyPair: d.signedPreKey,
        signature: d.signedPreKeySignature,
        uploaded: true
    }
}

export const whatsappRustAdapter: StoreAdapter<
    WhatsappRustInput,
    WhatsappRustSnapshot,
    WhatsappRustWriteOptions
> = {
    id: 'whatsapp-rust',
    capabilities,
    toCanonical(input: WhatsappRustInput): WaSnapshot {
        const snap = emptySnapshot('whatsapp-rust', identityFromDevice(input), signedPreKey(input))

        if (input.preKeys) {
            for (const k of input.preKeys) {
                const pre: IrPreKey = {
                    keyId: k.keyId,
                    keyPair: 'keyPair' in k ? k.keyPair : decodePreKeyRecord(k.record, k.keyId),
                    uploaded: k.uploaded
                }
                snap.preKeys.set(k.keyId, pre)
            }
        }

        if (input.identities) {
            for (const id of input.identities) {
                const addr = rustAddrToIr(id.address)
                snap.signalIdentities.set(irAddressKey(addr), id.key)
            }
        }

        if (input.sessions) {
            for (const s of input.sessions) {
                const addr = rustAddrToIr(s.address)
                snap.sessions.set(irAddressKey(addr), {
                    address: addr,
                    record: { proto: deriveMissingMessageKeys(s.record) }
                })
            }
        }

        addSenderKeys(snap, input)
        const ownKeyIds = ownSenderKeyIds(snap)
        for (const row of input.senderKeyDevices ?? []) {
            const groupId = normalizeWaJid(row.groupJid)
            const keyId = ownKeyIds.get(groupId)
            const { user, device, server } = splitWaJid(row.deviceJid)
            const domain = normalizeWaServer(server)
            if (!row.hasKey || keyId === undefined || !domain) continue
            const groupSender = { groupId, sender: { user, device, server: domain } }
            snap.senderKeyDistributions.set(irGroupSenderKey(groupSender), {
                groupSender,
                keyId,
                timestampMs: 0
            })
        }

        if (input.appStateKeys) {
            for (const k of input.appStateKeys) {
                const wrapped = decodeSyncKeyData(k.keyData)
                const fingerprintBytes = k.fingerprint ?? wrapped?.fingerprint
                const timestamp = k.timestamp ?? wrapped?.timestamp
                const fingerprint = fingerprintBytes?.length
                    ? (decodeAppStateFingerprint(fingerprintBytes) as
                          | IrAppStateSyncKey['fingerprint']
                          | undefined)
                    : undefined
                const ir: IrAppStateSyncKey = {
                    keyId: k.keyId,
                    keyData: wrapped?.keyData ?? k.keyData,
                    ...(timestamp !== undefined ? { timestamp } : {}),
                    ...(fingerprint ? { fingerprint } : {})
                }
                snap.appStateSyncKeys.set(Buffer.from(k.keyId).toString('base64'), ir)
            }
        }

        if (input.appStateVersions) {
            const macsByCollection = new Map<string, Map<string, Uint8Array>>()
            const versionByCollection = new Map<string, number>()
            for (const m of input.appStateMutationMacs ?? []) {
                let map = macsByCollection.get(m.name)
                if (!map) {
                    map = new Map()
                    macsByCollection.set(m.name, map)
                }
                map.set(Buffer.from(m.indexMac).toString('base64'), m.valueMac)
                const cur = versionByCollection.get(m.name) ?? 0
                if (m.version > cur) versionByCollection.set(m.name, m.version)
            }

            for (const v of input.appStateVersions) {
                const decoded = decodeStateData(v.stateData)
                const indexValueMap =
                    macsByCollection.get(v.name) ??
                    (decoded ? new Map(decoded.indexValueMap) : new Map())
                const ir: IrLTHashState = {
                    collection: v.name,
                    version: decoded?.version ?? versionByCollection.get(v.name) ?? 0,
                    hash: decoded?.hash ?? new Uint8Array(0),
                    indexValueMap
                }
                snap.appStateVersions.set(v.name, ir)
            }
        }

        for (const m of input.lidPnMapping ?? []) {
            const lid = waUser(m.lid)
            snap.lidMappings.set(lid, {
                lid,
                pn: waUser(m.phoneNumber),
                updatedAtMs: m.updatedAt * 1000
            })
        }

        for (const m of input.msgSecrets ?? []) {
            snap.messageSecrets.set(m.msgId, {
                messageId: m.msgId,
                chatJid: normalizeWaJid(m.chat),
                senderJid: normalizeWaJid(m.sender),
                secret: m.secret,
                ...(m.messageTs ? { timestampS: m.messageTs } : {}),
                ...(m.expiresAt ? { expiresAtS: m.expiresAt } : {})
            })
        }

        const userJid = bareUserResolver(snap)
        for (const t of input.tcTokens ?? []) {
            const jid = userJid(t.jid)
            snap.privacyTokens.set(jid, {
                jid,
                // empty when only `sender_timestamp` is known
                ...(t.token.length > 0
                    ? { token: t.token, timestampMs: t.tokenTimestamp * 1000 }
                    : {}),
                ...(t.senderTimestamp !== undefined
                    ? { senderTimestampMs: t.senderTimestamp * 1000 }
                    : {})
            })
        }

        for (const dr of input.deviceRegistry ?? []) {
            const user = userJid(dr.userJid)
            const { server } = splitWaJid(user)
            snap.deviceLists.set(user, {
                userJid: user,
                deviceJids: parseDevicesJson(dr.devicesJson).map((device) =>
                    joinWaJid(waUser(user), device, server)
                ),
                updatedAtMs: dr.timestamp * 1000
            })
        }

        return snap
    },
    fromCanonical(snap: WaSnapshot, options: WhatsappRustWriteOptions = {}): WhatsappRustSnapshot {
        const blobFormat = options.targetVersion === '0.7' ? 'protobuf' : 'bincode'
        const id = snap.identity
        const spk = snap.signedPreKey

        const device: WhatsappRustDevice = {
            registrationId: id.registrationId,
            noiseKey: id.noiseKeyPair,
            identityKey: id.signedIdentityKeyPair,
            signedPreKey: spk.keyPair,
            signedPreKeyId: spk.keyId,
            signedPreKeySignature: spk.signature,
            advSecretKey: id.advSecretKey.length === 32 ? id.advSecretKey : new Uint8Array(32),
            ...(id.signedIdentity
                ? { account: encodeAdvSignedDeviceIdentity(id.signedIdentity) }
                : {}),
            ...(id.meJid ? { pn: id.meJid } : {}),
            ...(id.meLid ? { lid: id.meLid } : {}),
            ...(id.meDisplayName ? { pushName: id.meDisplayName } : {}),
            ...(id.routingInfo ? { edgeRoutingInfo: id.routingInfo } : {}),
            // rust continues counting here; starting over would reuse ids
            nextPreKeyId: preKeyCounters(snap).nextPreKeyId,
            serverHasPrekeys: [...snap.preKeys.values()].some((k) => k.uploaded),
            ...(id.nctSalt ? { nctSalt: id.nctSalt } : {}),
            ...(id.loginCounter !== undefined ? { loginCounter: id.loginCounter } : {})
        }

        const out: {
            -readonly [K in keyof WhatsappRustSnapshot]: WhatsappRustSnapshot[K] extends
                | readonly (infer U)[]
                | undefined
                ? U[]
                : WhatsappRustSnapshot[K]
        } = { device }

        if (snap.preKeys.size > 0) {
            out.preKeys = [...snap.preKeys.values()].map(
                (k): WhatsappRustPreKeyRow => ({
                    keyId: k.keyId,
                    keyPair: k.keyPair,
                    uploaded: k.uploaded ?? false,
                    record: encodePreKeyRecord(k.keyId, k.keyPair)
                })
            )
        }

        if (snap.signalIdentities.size > 0) {
            out.identities = [...snap.signalIdentities].map(
                ([key, identityKey]): WhatsappRustIdentityRow => ({
                    address: irAddrToRust(parseIdentityKey(key)),
                    key: identityKey
                })
            )
        }

        if (snap.sessions.size > 0) {
            out.sessions = [...snap.sessions.values()].map(
                ({ address, record }): WhatsappRustSessionRow => ({
                    address: irAddrToRust(address),
                    record: record.proto
                })
            )
        }

        if (snap.senderKeys.size > 0) out.senderKeys = senderKeyRows(snap)

        if (snap.senderKeyDistributions.size > 0) {
            const own = ownSenderKeyIds(snap)
            out.senderKeyDevices = [...snap.senderKeyDistributions.values()]
                .filter((d) => own.get(d.groupSender.groupId) === d.keyId)
                .map(({ groupSender: { groupId, sender } }) => ({
                    groupJid: groupId,
                    deviceJid: joinWaJid(
                        sender.user,
                        sender.device,
                        sender.server ?? 's.whatsapp.net'
                    ),
                    hasKey: true
                }))
        }

        if (snap.appStateSyncKeys.size > 0) {
            out.appStateKeys = [...snap.appStateSyncKeys.values()].map((k) => {
                const key = {
                    keyData: k.keyData,
                    fingerprint:
                        encodeAppStateFingerprint(
                            k.fingerprint as Parameters<typeof encodeAppStateFingerprint>[0]
                        ) ?? new Uint8Array(0),
                    timestamp: k.timestamp ?? 0
                }
                return { keyId: k.keyId, ...key, record: encodeSyncKeyData(key, blobFormat) }
            })
        }

        if (snap.appStateVersions.size > 0) {
            // `HashState` requires hash to be exactly 128 bytes;
            // pad/truncate when the IR carries a different size (e.g. a
            // wa-web migration before the first sync). The map field is
            // emitted empty — `app_state_mutation_macs` carries the entries.
            out.appStateVersions = [...snap.appStateVersions.values()].map(
                (v): WhatsappRustAppStateVersionRow => {
                    const hash =
                        v.hash.length === 128
                            ? v.hash
                            : (() => {
                                  const padded = new Uint8Array(128)
                                  padded.set(v.hash.slice(0, 128))
                                  return padded
                              })()
                    return {
                        name: v.collection,
                        stateData: encodeStateData({ version: v.version, hash }, blobFormat)
                    }
                }
            )
            const macs: WhatsappRustAppStateMutationMacRow[] = []
            for (const v of snap.appStateVersions.values()) {
                for (const [indexMacB64, valueMac] of v.indexValueMap) {
                    macs.push({
                        name: v.collection,
                        version: v.version,
                        indexMac: Uint8Array.from(Buffer.from(indexMacB64, 'base64')),
                        valueMac
                    })
                }
            }
            if (macs.length > 0) out.appStateMutationMacs = macs
        }

        const tcTokens = tcTokenRows(snap)
        if (tcTokens.length > 0) out.tcTokens = tcTokens

        if (snap.deviceLists.size > 0) {
            out.deviceRegistry = [...snap.deviceLists.values()].map(
                (dl): WhatsappRustDeviceRegistryRow => {
                    const devices = dl.deviceJids.map((jid) => ({
                        device_id: splitWaJid(jid).device,
                        key_index: null
                    }))
                    return {
                        userJid: dl.userJid,
                        userId: waUser(dl.userJid),
                        devicesJson: JSON.stringify(devices),
                        timestamp: Math.floor(dl.updatedAtMs / 1000)
                    }
                }
            )
        }

        if (snap.lidMappings.size > 0) {
            out.lidPnMapping = [...snap.lidMappings.values()].map((m) => {
                const seenAt = Math.floor((m.updatedAtMs ?? 0) / 1000)
                return {
                    lid: m.lid,
                    phoneNumber: m.pn,
                    createdAt: seenAt,
                    learningSource: 'migration_sync_latest',
                    updatedAt: seenAt
                }
            })
        }

        if (snap.messageSecrets.size > 0) {
            out.msgSecrets = [...snap.messageSecrets.values()].map((m) => ({
                chat: m.chatJid ?? m.senderJid,
                sender: m.senderJid,
                msgId: m.messageId,
                secret: m.secret,
                expiresAt: m.expiresAtS ?? 0,
                messageTs: m.timestampS ?? 0
            }))
        }

        return out
    }
}

export type * from './types.js'
