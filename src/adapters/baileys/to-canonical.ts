import {
    joinWaJid,
    normalizeWaServer,
    parseLibsignalAddress,
    serverFromAgent,
    splitWaJid,
    waUser
} from '@codec/address'
import { bufferJsonReviver } from '@codec/buffer-json'
import { asBytes, fromBase64 } from '@codec/bytes'
import { ownSenderKeyIds } from '@codec/own-keys'
import { deriveMissingMessageKeys } from '@codec/signal'
import {
    emptySnapshot,
    type IrAddress,
    irAddressKey,
    type IrAppStateSyncKey,
    type IrContact,
    type IrDeviceList,
    irGroupSenderKey,
    type IrIdentity,
    type IrLidMapping,
    type IrLTHashState,
    type IrMessageSecret,
    type IrPreKey,
    type IrPrivacyToken,
    type IrSignedPreKey,
    type WaSnapshot,
    type WaSnapshotMutable
} from '@ir'

import {
    fromBaileysProtocolAddress,
    fromBaileysSenderKeyName,
    fromBaileysSessionId
} from './address.js'
import { fromBaileysMessageSecretId } from './message-secret.js'
import { baileysSenderKeyToProto } from './sender-key.js'
import type { BaileysSerializedSenderKey, BaileysSerializedSessionRecord } from './session-types.js'
import {
    type BaileysSessionLocal,
    baileysSessionToProto,
    isEmptyBaileysSession
} from './session.js'
import type {
    BaileysAuthenticationCreds,
    BaileysAuthSnapshot,
    BaileysSenderKeyValue,
    BaileysSessionValue,
    BaileysSignalDataSet
} from './types.js'

const JSON_OBJECT_START = 0x7b // `{`
const JSON_ARRAY_START = 0x5b // `[`

/** Rows are libsignal-node JSON, or (7.1+) libsignal proto bytes. */
function sessionToProto(
    v: BaileysSessionValue,
    local: BaileysSessionLocal,
    field: string
): Uint8Array | null {
    const convert = (record: BaileysSerializedSessionRecord): Uint8Array | null =>
        isEmptyBaileysSession(record) ? null : baileysSessionToProto(record, local)
    if (!(v instanceof Uint8Array)) return convert(v)
    if (v.length === 0) return null
    if (v[0] !== JSON_OBJECT_START) return deriveMissingMessageKeys(v)
    let parsed: BaileysSerializedSessionRecord
    try {
        parsed = JSON.parse(Buffer.from(v).toString('utf-8')) as BaileysSerializedSessionRecord
    } catch (e) {
        throw new Error(`${field}: failed to parse JSON session blob (${(e as Error).message})`)
    }
    return convert(parsed)
}

/** `null` for a record without states: Baileys stores one before it creates the first key. */
function senderKeyToProto(v: BaileysSenderKeyValue, field: string): Uint8Array | null {
    let states: BaileysSerializedSenderKey
    if (v instanceof Uint8Array) {
        if (v.length === 0) return null
        if (v[0] !== JSON_ARRAY_START) return v
        try {
            // baileys stores via `JSON.stringify(states, BufferJSON.replacer)`.
            states = JSON.parse(
                Buffer.from(v).toString('utf-8'),
                bufferJsonReviver
            ) as BaileysSerializedSenderKey
        } catch (e) {
            throw new Error(
                `${field}: failed to parse JSON sender-key blob (${(e as Error).message})`
            )
        }
    } else {
        states = v
    }
    return states.length === 0 ? null : baileysSenderKeyToProto(states)
}

// Phone numbers have at most 15 digits, in practice 13 or fewer; LIDs have 14 or 15.
const MIN_LID_DIGITS = 14

const LID_REVERSE_SUFFIX = '_reverse'

/**
 * Tells LID users from phone numbers where Baileys only stores the user:
 * everywhere in 6.x, and in `device-list` in 7.x.
 */
class LidUsers {
    private readonly lid = new Set<string>()
    private readonly pn = new Set<string>()
    /** 6.x: no address in the store names its domain. */
    public readonly untagged: boolean

    public constructor(input: BaileysAuthSnapshot) {
        const { keys, creds } = input
        for (const jid of [creds.me?.id, creds.me?.lid]) if (jid) this.learn(jid)
        for (const memory of Object.values(keys['sender-key-memory'] ?? {})) {
            for (const jid of Object.keys(memory ?? {})) this.learn(jid)
        }
        for (const jid of Object.keys(keys.tctoken ?? {})) this.learn(jid)
        for (const [id, value] of Object.entries(keys['lid-mapping'] ?? {})) {
            if (!value) continue
            const reverse = id.endsWith(LID_REVERSE_SUFFIX)
            this.lid.add(waUser(reverse ? id.slice(0, -LID_REVERSE_SUFFIX.length) : value))
            this.pn.add(waUser(reverse ? value : id))
        }
        const addresses = [
            ...Object.keys(keys.session ?? {}),
            ...Object.keys(keys['identity-key'] ?? {})
        ]
        const tagged = /^(\d+)_1(?:29)?\.\d+/
        for (const id of addresses) {
            const m = tagged.exec(id)
            if (m) this.lid.add(m[1]!)
        }
        this.untagged =
            !keys['lid-mapping'] &&
            !keys['device-list'] &&
            !keys['identity-key'] &&
            !addresses.some((id) => tagged.test(id)) &&
            !Object.keys(keys['sender-key'] ?? {}).some((id) => /::\d+_\d+::\d+$/.test(id))
    }

    public has(user: string): boolean {
        if (this.lid.has(user)) return true
        return !this.pn.has(user) && /^\d+$/.test(user) && user.length >= MIN_LID_DIGITS
    }

    /** Restores the server a 6.x address lost. */
    public tag(addr: IrAddress): IrAddress {
        return this.untagged && !addr.server && this.has(addr.user)
            ? { ...addr, server: 'lid' }
            : addr
    }

    private learn(jid: string): void {
        const { user, server } = splitWaJid(jid)
        if (server === 'lid' || server === 'hosted.lid') this.lid.add(user)
        else if (server === 's.whatsapp.net' || server === 'hosted') this.pn.add(user)
    }
}

function identityFromCreds(creds: BaileysAuthenticationCreds): IrIdentity {
    const me = creds.me
    return {
        noiseKeyPair: { pubKey: creds.noiseKey.public, privKey: creds.noiseKey.private },
        signedIdentityKeyPair: {
            pubKey: creds.signedIdentityKey.public,
            privKey: creds.signedIdentityKey.private
        },
        registrationId: creds.registrationId,
        advSecretKey: fromBase64(creds.advSecretKey),
        ...(creds.account
            ? {
                  // creds.json may store `account.*` as raw base64 strings
                  // instead of `{type:'Buffer',data:...}`; `asBytes` accepts both.
                  signedIdentity: {
                      ...(creds.account.details
                          ? {
                                details: asBytes(creds.account.details, 'creds.account.details')
                            }
                          : {}),
                      ...(creds.account.accountSignatureKey
                          ? {
                                accountSignatureKey: asBytes(
                                    creds.account.accountSignatureKey,
                                    'creds.account.accountSignatureKey'
                                )
                            }
                          : {}),
                      ...(creds.account.accountSignature
                          ? {
                                accountSignature: asBytes(
                                    creds.account.accountSignature,
                                    'creds.account.accountSignature'
                                )
                            }
                          : {}),
                      ...(creds.account.deviceSignature
                          ? {
                                deviceSignature: asBytes(
                                    creds.account.deviceSignature,
                                    'creds.account.deviceSignature'
                                )
                            }
                          : {})
                  }
              }
            : {}),
        ...(me?.id ? { meJid: me.id } : {}),
        ...(me?.lid ? { meLid: me.lid } : {}),
        ...((me?.name ?? me?.notify) ? { meDisplayName: me?.name ?? me?.notify } : {}),
        ...(creds.platform ? { platform: creds.platform } : {}),
        ...(creds.routingInfo ? { routingInfo: creds.routingInfo } : {}),
        ...(creds.accountSyncCounter !== undefined
            ? { accountSyncCounter: creds.accountSyncCounter }
            : {}),
        nextPreKeyId: creds.nextPreKeyId,
        firstUnuploadedPreKeyId: creds.firstUnuploadedPreKeyId,
        ...(creds.myAppStateKeyId ? { appStateKeyId: fromBase64(creds.myAppStateKeyId) } : {})
    }
}

function signedPreKeyFromCreds(creds: BaileysAuthenticationCreds): IrSignedPreKey {
    return {
        keyId: creds.signedPreKey.keyId,
        keyPair: {
            pubKey: creds.signedPreKey.keyPair.public,
            privKey: creds.signedPreKey.keyPair.private
        },
        signature: creds.signedPreKey.signature,
        ...(creds.signedPreKey.timestampS !== undefined
            ? { timestampS: creds.signedPreKey.timestampS }
            : {}),
        uploaded: true
    }
}

function preKeysFromKeys(
    keys: BaileysSignalDataSet,
    firstUnuploaded: number
): Map<number, IrPreKey> {
    const out = new Map<number, IrPreKey>()
    const dict = keys['pre-key']
    if (!dict) return out
    for (const [idStr, kp] of Object.entries(dict)) {
        if (!kp) continue
        const keyId = Number(idStr)
        if (!Number.isFinite(keyId)) continue
        out.set(keyId, {
            keyId,
            keyPair: { pubKey: kp.public, privKey: kp.private },
            uploaded: keyId < firstUnuploaded
        })
    }
    return out
}

function parseIdentifier(name: string, deviceId: number): IrAddress | null {
    // Baileys stores our own JID here, device included, and leaves `deviceId` 0
    const { user, device, server } = splitWaJid(name)
    if (!user) return null
    const underscore = /_(\d+)$/.exec(name.split('@')[0]!.split(':')[0]!)
    const domain = normalizeWaServer(server) ?? serverFromAgent(Number(underscore?.[1] ?? 0))
    return {
        user,
        device: deviceId || device,
        // like the session and identity rows, which do not name this server either
        ...(domain && domain !== 's.whatsapp.net' ? { server: domain } : {})
    }
}

function signalIdentitiesFrom(
    creds: BaileysAuthenticationCreds,
    keys: BaileysSignalDataSet
): Map<string, Uint8Array> {
    const out = new Map<string, Uint8Array>()
    for (const id of creds.signalIdentities ?? []) {
        const addr = parseIdentifier(id.identifier.name, id.identifier.deviceId)
        if (addr) out.set(irAddressKey(addr), id.identifierKey)
    }
    for (const [id, key] of Object.entries(keys['identity-key'] ?? {})) {
        if (key) out.set(irAddressKey(fromBaileysProtocolAddress(id)), key)
    }
    return out
}

function appStateSyncKeysFromKeys(keys: BaileysSignalDataSet): Map<string, IrAppStateSyncKey> {
    const out = new Map<string, IrAppStateSyncKey>()
    const dict = keys['app-state-sync-key']
    if (!dict) return out
    for (const [keyIdB64, payload] of Object.entries(dict)) {
        if (!payload?.keyData) continue
        const keyId = fromBase64(keyIdB64)
        const ts =
            typeof payload.timestamp === 'string' ? Number(payload.timestamp) : payload.timestamp
        out.set(keyIdB64, {
            keyId,
            keyData: asBytes(payload.keyData, `app-state-sync-key[${keyIdB64}].keyData`),
            ...(ts !== undefined && Number.isFinite(ts) ? { timestamp: ts } : {}),
            ...(payload.fingerprint ? { fingerprint: payload.fingerprint } : {})
        })
    }
    return out
}

function appStateVersionsFromKeys(keys: BaileysSignalDataSet): Map<string, IrLTHashState> {
    const out = new Map<string, IrLTHashState>()
    const dict = keys['app-state-sync-version']
    if (!dict) return out
    for (const [collection, state] of Object.entries(dict)) {
        if (!state) continue
        const indexValueMap = new Map<string, Uint8Array>()
        for (const [indexMacB64, entry] of Object.entries(state.indexValueMap)) {
            indexValueMap.set(
                indexMacB64,
                asBytes(entry.valueMac, `${collection}.indexValueMap[${indexMacB64}]`)
            )
        }
        out.set(collection, {
            collection,
            version: state.version,
            hash: asBytes(state.hash, `${collection}.hash`),
            indexValueMap
        })
    }
    return out
}

function secondsToMs(value: string | number | undefined): number | undefined {
    const n = typeof value === 'string' ? Number(value) : value
    return n !== undefined && Number.isFinite(n) ? n * 1000 : undefined
}

function privacyTokensFromKeys(keys: BaileysSignalDataSet): Map<string, IrPrivacyToken> {
    const out = new Map<string, IrPrivacyToken>()
    const dict = keys.tctoken
    if (!dict) return out
    for (const [jid, entry] of Object.entries(dict)) {
        // `__index` lists the other ids of this record type
        if (!entry || !jid.includes('@')) continue
        const ts = secondsToMs(entry.timestamp)
        const senderTs = secondsToMs(entry.senderTimestamp)
        const token = asBytes(entry.token, `tctoken[${jid}].token`)
        // an expired token is emptied, but `senderTimestamp` stays
        if (token.length === 0 && senderTs === undefined) continue
        out.set(jid, {
            jid,
            ...(token.length > 0 ? { token } : {}),
            ...(ts !== undefined ? { timestampMs: ts } : {}),
            ...(senderTs !== undefined ? { senderTimestampMs: senderTs } : {})
        })
    }
    return out
}

function deviceListsFromKeys(
    keys: BaileysSignalDataSet,
    lidUsers: LidUsers
): Map<string, IrDeviceList> {
    const out = new Map<string, IrDeviceList>()
    for (const [id, devices] of Object.entries(keys['device-list'] ?? {})) {
        if (!devices) continue
        const { user, server: given } = splitWaJid(id)
        const server = given || (lidUsers.has(user) ? 'lid' : 's.whatsapp.net')
        const userJid = joinWaJid(user, 0, server)
        out.set(userJid, {
            userJid,
            // Baileys stores device numbers; wa-store-migrate <= 0.1.2 wrote JIDs
            deviceJids: devices.map((d) =>
                d.includes('@') ? d : joinWaJid(user, Number(d) || 0, server)
            ),
            updatedAtMs: 0
        })
    }
    return out
}

function lidMappingsFromKeys(keys: BaileysSignalDataSet): Map<string, IrLidMapping> {
    // both directions are stored: `<pn user>` → LID, `<lid user>_reverse` → PN
    const out = new Map<string, IrLidMapping>()
    for (const [id, value] of Object.entries(keys['lid-mapping'] ?? {})) {
        if (!value) continue
        const reverse = id.endsWith(LID_REVERSE_SUFFIX)
        const lid = waUser(reverse ? id.slice(0, -LID_REVERSE_SUFFIX.length) : value)
        const pn = waUser(reverse ? value : id)
        out.set(lid, { lid, pn })
    }
    return out
}

function messageSecretsFromKeys(keys: BaileysSignalDataSet): Map<string, IrMessageSecret> {
    const out = new Map<string, IrMessageSecret>()
    for (const [id, entry] of Object.entries(keys['message-secret'] ?? {})) {
        if (!entry) continue
        const parsed = fromBaileysMessageSecretId(id)
        if (!parsed) continue
        out.set(parsed.messageId, {
            ...parsed,
            secret: asBytes(entry.secret, `message-secret[${id}].secret`),
            ...(entry.timestampS !== undefined ? { timestampS: entry.timestampS } : {}),
            ...(entry.expiresAtS !== undefined ? { expiresAtS: entry.expiresAtS } : {})
        })
    }
    return out
}

/** `sender-key-memory`: the devices that already have our sender key of a group. */
function addSenderKeyDistributions(snap: WaSnapshotMutable, keys: BaileysSignalDataSet): void {
    const memory = keys['sender-key-memory']
    if (!memory) return
    const own = ownSenderKeyIds(snap)
    for (const [groupId, devices] of Object.entries(memory)) {
        const keyId = own.get(groupId)
        if (keyId === undefined) continue
        for (const [jid, sent] of Object.entries(devices ?? {})) {
            if (!sent) continue
            const { user, device, server } = splitWaJid(jid)
            const domain = normalizeWaServer(server)
            if (!domain) continue
            const groupSender = { groupId, sender: { user, device, server: domain } }
            snap.senderKeyDistributions.set(irGroupSenderKey(groupSender), {
                groupSender,
                keyId,
                timestampMs: 0
            })
        }
    }
}

function contactsFromCreds(creds: BaileysAuthenticationCreds): Map<string, IrContact> {
    const out = new Map<string, IrContact>()
    const me = creds.me
    if (me?.id) {
        const c: IrContact = {
            jid: me.id,
            ...((me.name ?? me.notify) ? { displayName: me.name ?? me.notify } : {}),
            ...(me.notify ? { pushName: me.notify } : {}),
            ...(me.verifiedName ? { verifiedName: me.verifiedName } : {}),
            ...(me.lid ? { lid: me.lid } : {})
        }
        out.set(me.id, c)
    }
    return out
}

/** Snapshot from baileys' `AuthenticationState`. */
export function baileysToCanonical(input: BaileysAuthSnapshot): WaSnapshot {
    const identity = identityFromCreds(input.creds)
    const signedPreKeyIr = signedPreKeyFromCreds(input.creds)
    const snap = emptySnapshot('baileys', identity, signedPreKeyIr)
    snap.preKeys = preKeysFromKeys(input.keys, input.creds.firstUnuploadedPreKeyId)
    const lidUsers = new LidUsers(input)
    snap.signalIdentities = signalIdentitiesFrom(input.creds, input.keys)
    snap.appStateSyncKeys = appStateSyncKeysFromKeys(input.keys)
    snap.appStateVersions = appStateVersionsFromKeys(input.keys)
    snap.privacyTokens = privacyTokensFromKeys(input.keys)
    snap.deviceLists = deviceListsFromKeys(input.keys, lidUsers)
    snap.lidMappings = lidMappingsFromKeys(input.keys)
    snap.messageSecrets = messageSecretsFromKeys(input.keys)
    snap.contacts = contactsFromCreds(input.creds)

    const local: BaileysSessionLocal = {
        regId: input.creds.registrationId,
        identityPubKey: input.creds.signedIdentityKey.public
    }

    const sessionDict = input.keys.session
    if (sessionDict) {
        for (const [addrStr, value] of Object.entries(sessionDict)) {
            if (!value) continue
            const proto = sessionToProto(value, local, `session[${addrStr}]`)
            if (!proto) continue
            const irAddr = lidUsers.tag(parseBaileysSessionKey(addrStr))
            snap.sessions.set(irAddressKey(irAddr), { address: irAddr, record: { proto } })
        }
    }

    const senderKeyDict = input.keys['sender-key']
    if (senderKeyDict) {
        for (const [encoded, value] of Object.entries(senderKeyDict)) {
            if (!value) continue
            const parsed = fromBaileysSenderKeyName(encoded)
            if (!parsed) continue
            const proto = senderKeyToProto(value, `sender-key[${encoded}]`)
            if (!proto) continue
            const groupSender = { groupId: parsed.groupId, sender: lidUsers.tag(parsed.sender) }
            snap.senderKeys.set(irGroupSenderKey(groupSender), { groupSender, record: { proto } })
        }
    }

    addSenderKeyDistributions(snap, input.keys)

    return snap
}

function parseBaileysSessionKey(key: string): IrAddress {
    if (key.includes('.') && !key.includes('@')) {
        return fromBaileysSessionId(key)
    }
    return parseLibsignalAddress(key)
}
