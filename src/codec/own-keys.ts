import type { WaSnapshot } from '@ir'

import { splitWaJid } from './address.js'
import { decodeSenderKeyStates } from './signal.js'

/**
 * Id of the sender key this device currently sends with, per group. Libraries
 * remember which devices already have it; that memory only counts for this id.
 */
export function ownSenderKeyIds(snap: WaSnapshot): Map<string, number> {
    const own = new Set<string>()
    for (const jid of [snap.identity.meJid, snap.identity.meLid]) {
        if (!jid) continue
        const { user, device } = splitWaJid(jid)
        own.add(`${user}:${device}`)
    }
    // the LID often comes without the device number
    if (snap.identity.meJid && snap.identity.meLid) {
        const { device } = splitWaJid(snap.identity.meJid)
        own.add(`${splitWaJid(snap.identity.meLid).user}:${device}`)
    }
    const out = new Map<string, number>()
    for (const { groupSender, record } of snap.senderKeys.values()) {
        const { user, device } = groupSender.sender
        if (!own.has(`${user}:${device}`)) continue
        const current = decodeSenderKeyStates(record.proto)[0]
        if (current?.signingPrivateKey) out.set(groupSender.groupId, current.keyId)
    }
    return out
}

/** Id (base64) of the app-state sync key to encrypt with: the given one, or else the newest. */
export function activeAppStateKeyId(snap: WaSnapshot): Uint8Array | undefined {
    const given = snap.identity.appStateKeyId
    if (given) return given
    let best: { keyId: Uint8Array; timestamp: number; epoch: number } | undefined
    for (const { keyId, timestamp = 0 } of snap.appStateSyncKeys.values()) {
        // key ids are a 2-byte device number and a 4-byte big-endian epoch
        const epoch = keyId.length === 6 ? Buffer.from(keyId).readUInt32BE(2) : 0
        if (
            !best ||
            timestamp > best.timestamp ||
            (timestamp === best.timestamp && epoch > best.epoch)
        ) {
            best = { keyId, timestamp, epoch }
        }
    }
    return best?.keyId
}

/** Pre-key counters that never hand out an id twice, whatever the source recorded. */
export function preKeyCounters(snap: WaSnapshot): {
    readonly firstUnuploadedPreKeyId: number
    readonly nextPreKeyId: number
} {
    let maxId = 0
    let firstUnuploaded = Number.POSITIVE_INFINITY
    for (const k of snap.preKeys.values()) {
        if (k.keyId > maxId) maxId = k.keyId
        if (!k.uploaded && k.keyId < firstUnuploaded) firstUnuploaded = k.keyId
    }
    const nextPreKeyId = Math.max(snap.identity.nextPreKeyId ?? 1, maxId + 1)
    return {
        nextPreKeyId,
        firstUnuploadedPreKeyId: Math.min(
            snap.identity.firstUnuploadedPreKeyId ?? nextPreKeyId,
            firstUnuploaded,
            nextPreKeyId
        )
    }
}
