import { proto } from 'zapo-js/proto'
import { decodeSignalSessionRecord } from 'zapo-js/signal'

import {
    asBytes,
    asOptionalBytes,
    ensurePrefixed33,
    fromBase64,
    stripPrefix33,
    toBase64
} from '@codec/bytes'
import {
    addMessageKeySeeds,
    closedChainKey,
    deriveSessionMessageKey,
    messageKeySeeds,
    type SessionMessageKey
} from '@codec/signal'

import type {
    BaileysCurrentRatchet,
    BaileysIndexInfo,
    BaileysMessageKeys,
    BaileysSerializedSessionEntry,
    BaileysSerializedSessionRecord,
    MaybeSessionBytes
} from './session-types.js'

const CHAIN_TYPE_SENDING = 1
const CHAIN_TYPE_RECEIVING = 2
const BASE_KEY_TYPE_OURS = 1
const BASE_KEY_TYPE_THEIRS = 2

export interface BaileysSessionLocal {
    readonly regId: number
    readonly identityPubKey: Uint8Array // 32 or 33 bytes
}

function pickCurrentEntry(
    sessions: BaileysSerializedSessionRecord['_sessions']
): { key: string; entry: BaileysSerializedSessionEntry } | null {
    const entries = Object.entries(sessions)
    if (entries.length === 0) return null
    let openKey: string | null = null
    let openEntry: BaileysSerializedSessionEntry | null = null
    let fallbackKey: string | null = null
    let fallbackEntry: BaileysSerializedSessionEntry | null = null
    let fallbackUsed = -1
    for (const [k, e] of entries) {
        if (!e) continue
        if (e.indexInfo.closed === -1 && openEntry === null) {
            openKey = k
            openEntry = e
        }
        const used = e.indexInfo.used ?? 0
        if (used >= fallbackUsed) {
            fallbackKey = k
            fallbackEntry = e
            fallbackUsed = used
        }
    }
    if (openKey !== null && openEntry !== null) return { key: openKey, entry: openEntry }
    if (fallbackKey !== null && fallbackEntry !== null)
        return { key: fallbackKey, entry: fallbackEntry }
    return null
}

function findSendChain(
    entry: BaileysSerializedSessionEntry,
    ratchetPubKeyBytes: Uint8Array
): { key: string; chain: BaileysSerializedSessionEntry['_chains'][string] } | null {
    const expected = toBase64(ratchetPubKeyBytes)
    const direct = entry._chains[expected]
    if (direct) return { key: expected, chain: direct }
    for (const k of Object.keys(entry._chains)) {
        const c = entry._chains[k]
        if (c && c.chainType === CHAIN_TYPE_SENDING) return { key: k, chain: c }
    }
    return null
}

function optionalKey(
    input: MaybeSessionBytes | null | undefined,
    field: string
): Uint8Array | undefined {
    const bytes = asOptionalBytes(input, field)
    return bytes && bytes.length > 0 ? bytes : undefined
}

function messageKeysToProto(
    keys: BaileysMessageKeys | undefined,
    field: string
): SessionMessageKey[] {
    return Object.entries(keys ?? {}).map(([counter, seed]) =>
        deriveSessionMessageKey(Number(counter), asBytes(seed, `${field}.messageKeys[${counter}]`))
    )
}

function entryToStructure(
    entry: BaileysSerializedSessionEntry,
    recordRegistrationId: number | undefined,
    local: BaileysSessionLocal,
    seeds: Map<string, Uint8Array>,
    field: string
): proto.ISessionStructure {
    const ratchetPubKey = ensurePrefixed33(
        asBytes(entry.currentRatchet.ephemeralKeyPair.pubKey, `${field}.currentRatchet.pubKey`),
        `${field}.currentRatchet.pubKey`
    )
    const ratchetPrivKey = asBytes(
        entry.currentRatchet.ephemeralKeyPair.privKey,
        `${field}.currentRatchet.privKey`
    )
    const rootKey = asBytes(entry.currentRatchet.rootKey, `${field}.currentRatchet.rootKey`)
    const remotePubKey = ensurePrefixed33(
        asBytes(entry.indexInfo.remoteIdentityKey, `${field}.indexInfo.remoteIdentityKey`),
        `${field}.indexInfo.remoteIdentityKey`
    )
    const remoteRegistrationId = entry.registrationId ?? recordRegistrationId
    if (remoteRegistrationId === undefined) {
        throw new Error(`baileys session: ${field}: missing registrationId`)
    }

    const sendInfo = findSendChain(entry, ratchetPubKey)
    const sendChainKey = optionalKey(sendInfo?.chain.chainKey?.key, `${field}.sendChain.key`)

    const receiverChains: NonNullable<proto.ISessionStructure['receiverChains']> = []
    for (const k of Object.keys(entry._chains)) {
        if (k === sendInfo?.key) continue
        const chain = entry._chains[k]
        if (!chain || chain.chainType === CHAIN_TYPE_SENDING) continue
        const chainField = `${field}.recvChain[${k}]`
        const key = optionalKey(chain.chainKey?.key, `${chainField}.chainKey.key`)
        const messageKeys = messageKeysToProto(chain.messageKeys, chainField)
        for (const { cipherKey, seed } of messageKeys) seeds.set(toBase64(cipherKey), seed!)
        // libsignal-node erases `chainKey.key` after a ratchet step. Such a
        // chain is only worth keeping for the messages that were skipped.
        if (!key && messageKeys.length === 0) continue
        const ratchet = ensurePrefixed33(fromBase64(k), `${chainField}.senderRatchetKey`)
        receiverChains.push({
            senderRatchetKey: ratchet,
            chainKey: {
                index: (chain.chainKey?.counter ?? -1) + 1,
                key: key ?? closedChainKey(rootKey, ratchet)
            },
            messageKeys: messageKeys.map(({ index, cipherKey, macKey, iv }) => ({
                index,
                cipherKey,
                macKey,
                iv
            }))
        })
    }

    // As long as a session we started is unanswered, 6.x and 7.0 only keep the
    // contact's signed pre-key here. Everyone else has an unused chain for it.
    const lastRemote = entry.currentRatchet.lastRemoteEphemeralKey
    if (entry.pendingPreKey && lastRemote && receiverChains.length === 0) {
        const ratchet = ensurePrefixed33(
            asBytes(lastRemote, `${field}.lastRemoteEphemeralKey`),
            `${field}.lastRemoteEphemeralKey`
        )
        receiverChains.push({
            senderRatchetKey: ratchet,
            chainKey: { index: 0, key: closedChainKey(rootKey, ratchet) }
        })
    }

    return {
        sessionVersion: 3,
        localRegistrationId: local.regId,
        localIdentityPublic: ensurePrefixed33(local.identityPubKey, 'local.identityPubKey'),
        remoteRegistrationId,
        remoteIdentityPublic: remotePubKey,
        rootKey,
        // -1 when the previous sending chain was never used; the proto is unsigned
        previousCounter: Math.max(entry.currentRatchet.previousCounter ?? 0, 0),
        senderChain: {
            senderRatchetKey: ratchetPubKey,
            senderRatchetKeyPrivate: ratchetPrivKey,
            chainKey: {
                // libsignal-node `counter` (-1=fresh) → proto `index` (0=fresh).
                // -1 left as-is wraps to u32::MAX downstream.
                index: sendChainKey ? (sendInfo?.chain.chainKey.counter ?? -1) + 1 : 0,
                key: sendChainKey ?? closedChainKey(rootKey, ratchetPubKey)
            },
            messageKeys: []
        },
        receiverChains,
        ...(entry.pendingPreKey
            ? {
                  pendingPreKey: {
                      ...(entry.pendingPreKey.preKeyId !== undefined &&
                      entry.pendingPreKey.preKeyId !== null
                          ? { preKeyId: entry.pendingPreKey.preKeyId }
                          : {}),
                      signedPreKeyId: entry.pendingPreKey.signedKeyId,
                      baseKey: ensurePrefixed33(
                          asBytes(entry.pendingPreKey.baseKey, `${field}.pendingPreKey.baseKey`),
                          `${field}.pendingPreKey.baseKey`
                      )
                  }
              }
            : {}),
        // The proto's `aliceBaseKey` field stores the X3DH initiator's base
        // key regardless of role — both sides know it. go.mau.fi/libsignal
        // requires it populated on both ends.
        aliceBaseKey: ensurePrefixed33(
            asBytes(entry.indexInfo.baseKey, `${field}.indexInfo.baseKey`),
            `${field}.indexInfo.baseKey`
        )
    }
}

/** Baileys leaves a record without sessions behind after a reset. */
export function isEmptyBaileysSession(serialized: BaileysSerializedSessionRecord): boolean {
    return !Object.values(serialized._sessions ?? {}).some(Boolean)
}

export function baileysSessionToProto(
    serialized: BaileysSerializedSessionRecord,
    local: BaileysSessionLocal
): Uint8Array {
    const current = pickCurrentEntry(serialized._sessions)
    if (!current) throw new Error('baileys session: empty _sessions')

    const regId = serialized.registrationId
    const seeds = new Map<string, Uint8Array>()
    const previous = Object.entries(serialized._sessions)
        .filter(([k, entry]) => k !== current.key && Boolean(entry))
        // proto order is newest first
        .sort(([, a], [, b]) => (b.indexInfo.used ?? 0) - (a.indexInfo.used ?? 0))
        .map(([k, entry]) => entryToStructure(entry, regId, local, seeds, `prevSession[${k}]`))

    const record = proto.RecordStructure.encode({
        currentSession: entryToStructure(current.entry, regId, local, seeds, 'currentSession'),
        previousSessions: previous
    }).finish()
    return addMessageKeySeeds(record, seeds)
}

interface DecodedSnapshot {
    local: { regId: number; pubKey: Uint8Array }
    remote: { regId: number; pubKey: Uint8Array }
    rootKey: Uint8Array
    sendChain: {
        ratchetKey: { pubKey: Uint8Array; privKey: Uint8Array }
        nextMsgIndex: number
        chainKey: Uint8Array
    }
    recvChains: ReadonlyArray<{
        senderRatchetKey?: Uint8Array
        chainKey?: { index?: number; key?: Uint8Array }
        messageKeys?: ReadonlyArray<{ index?: number; cipherKey?: Uint8Array }>
    }>
    initialExchangeInfo: {
        remoteOneTimeId: number | null
        remoteSignedId: number
        localOneTimePubKey: Uint8Array
    } | null
    prevSendChainHighestIndex: number
    aliceBaseKey: Uint8Array | null
}

// `decodeSignalSessionRecord` only maps the current session and returns
// `prevSessions` as protos.
function sessionStructureToSnapshot(
    structure: proto.ISessionStructure,
    field: string
): DecodedSnapshot {
    const encoded = proto.RecordStructure.encode({ currentSession: structure }).finish()
    try {
        return decodeSignalSessionRecord(encoded) as DecodedSnapshot
    } catch (err) {
        throw new Error(`baileys session: ${field}: ${(err as Error).message}`, { cause: err })
    }
}

function snapshotToBaileysEntry(
    snap: DecodedSnapshot,
    seeds: ReadonlyMap<string, Uint8Array>,
    options: { isOpen: boolean; closedAtMs?: number }
): BaileysSerializedSessionEntry | null {
    // baileys can't represent a session without a populated sendChain.
    if (!snap?.sendChain?.ratchetKey?.pubKey || !snap.sendChain.ratchetKey.privKey) {
        return null
    }
    const sendKeyB64 = toBase64(
        asOptionalBytes(snap.sendChain.ratchetKey.pubKey, 'sendChain.ratchetKey.pubKey')!
    )

    const chains: Record<
        string,
        {
            chainKey: { counter: number; key: string }
            chainType: number
            messageKeys: Record<string, string>
        }
    > = {}
    // Inverse of `entryToStructure`: counter = nextMsgIndex - 1, floored at -1.
    chains[sendKeyB64] = {
        chainKey: {
            counter: Math.max(snap.sendChain.nextMsgIndex - 1, -1),
            key: toBase64(snap.sendChain.chainKey)
        },
        chainType: CHAIN_TYPE_SENDING,
        messageKeys: {}
    }

    for (const r of snap.recvChains) {
        if (!r.senderRatchetKey || !r.chainKey?.key) continue
        const index = r.chainKey.index ?? 0
        // Other libraries prepare a chain for the contact's signed pre-key when we
        // start a session. Nobody ever sends on it, and libsignal-node would try to
        // fill it up to the `previousCounter` of the first reply, which whatsmeow
        // sets to 2^32-1.
        if (snap.initialExchangeInfo && index === 0 && !r.messageKeys?.length) continue
        const messageKeys: Record<string, string> = {}
        for (const key of r.messageKeys ?? []) {
            // Without the seed the key cannot be stored: libsignal-node derives from it.
            const seed = key.cipherKey && seeds.get(toBase64(key.cipherKey))
            if (seed) messageKeys[String(key.index ?? 0)] = toBase64(seed)
        }
        chains[toBase64(r.senderRatchetKey)] = {
            chainKey: { counter: Math.max(index - 1, -1), key: toBase64(r.chainKey.key) },
            chainType: CHAIN_TYPE_RECEIVING,
            messageKeys
        }
    }

    const baseKey =
        snap.aliceBaseKey ??
        stripPrefix33(snap.remote.pubKey, 'remote.pubKey (used as baseKey fallback)')
    // libsignal-node refuses a pre-key message whose base key is marked as ours.
    // The proto does not say who started the session, but only the side that did
    // has an unanswered pre-key.
    const baseKeyType = snap.initialExchangeInfo ? BASE_KEY_TYPE_OURS : BASE_KEY_TYPE_THEIRS

    // libsignal-node convention: open = `closed === -1`, prev = close ts.
    // The proto doesn't carry the close ts, so prev entries get a fresh one.
    const now = Date.now()
    const closed = options.isOpen ? -1 : (options.closedAtMs ?? now - 1)

    const indexInfo: BaileysIndexInfo = {
        baseKey: toBase64(baseKey),
        baseKeyType,
        closed,
        used: options.isOpen ? now : closed,
        created: options.isOpen ? now : closed,
        remoteIdentityKey: toBase64(snap.remote.pubKey)
    }

    // proto recv chains are chronological (push-to-end); the newest one is what
    // libsignal needs for the next DH ratchet step. Without one, any key that has
    // no chain will do, but 7.1+ refuses the record unless it is a valid one.
    const lastRemote =
        snap.recvChains[snap.recvChains.length - 1]?.senderRatchetKey ?? snap.remote.pubKey

    const currentRatchet: BaileysCurrentRatchet = {
        ephemeralKeyPair: {
            pubKey: toBase64(snap.sendChain.ratchetKey.pubKey),
            privKey: toBase64(snap.sendChain.ratchetKey.privKey)
        },
        lastRemoteEphemeralKey: toBase64(lastRemote),
        previousCounter: snap.prevSendChainHighestIndex,
        rootKey: toBase64(snap.rootKey)
    }

    const entry: BaileysSerializedSessionEntry = {
        registrationId: snap.remote.regId,
        currentRatchet,
        indexInfo,
        _chains: chains,
        ...(snap.initialExchangeInfo
            ? {
                  pendingPreKey: {
                      ...(snap.initialExchangeInfo.remoteOneTimeId !== null &&
                      snap.initialExchangeInfo.remoteOneTimeId !== undefined
                          ? { preKeyId: snap.initialExchangeInfo.remoteOneTimeId }
                          : {}),
                      signedKeyId: snap.initialExchangeInfo.remoteSignedId,
                      baseKey: toBase64(snap.initialExchangeInfo.localOneTimePubKey)
                  }
              }
            : {})
    }
    return entry
}

// Bytes are base64 text, as libsignal-node writes them. 6.x would take Buffers
// as well, 7.1+ would not.
//
// Empty `_sessions` is a legitimate result — the next PreKey message
// rebuilds the session. Prev entries get fabricated close timestamps
// (the proto doesn't carry them); libsignal-node re-prunes on access.
export function protoToBaileysSession(bytes: Uint8Array): BaileysSerializedSessionRecord {
    const record = decodeSignalSessionRecord(bytes)
    const seeds = messageKeySeeds(bytes)
    const _sessions: Record<string, BaileysSerializedSessionEntry> = {}

    const mainEntry = snapshotToBaileysEntry(record as DecodedSnapshot, seeds, { isOpen: true })
    if (!mainEntry) return { _sessions, version: 'v1' }
    const mainKey = mainEntry.indexInfo.baseKey as string
    _sessions[mainKey] = mainEntry

    const closedBase = Date.now() - 1
    for (let i = 0; i < record.prevSessions.length; i += 1) {
        const prev = record.prevSessions[i]!
        // Same limit as the current session: no sender chain, no baileys entry.
        // wa-store-migrate <= 0.1.1 wrote archived states from baileys that way.
        if (!prev.senderChain) continue
        const snapshot = sessionStructureToSnapshot(prev, `prevSession[${i}]`)
        const entry = snapshotToBaileysEntry(snapshot, seeds, {
            isOpen: false,
            closedAtMs: closedBase - i
        })
        if (!entry) continue
        const key = entry.indexInfo.baseKey as string
        if (!(key in _sessions)) _sessions[key] = entry
    }

    return { _sessions, version: 'v1' }
}
