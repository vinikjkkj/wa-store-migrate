import { joinWaJid, parseIdentityKey, splitWaJid, waUser } from '@codec/address'
import { bufferJsonReplacer } from '@codec/buffer-json'
import { ensurePrefixed33, toBase64 } from '@codec/bytes'
import { activeAppStateKeyId, ownSenderKeyIds, preKeyCounters } from '@codec/own-keys'
import { withSeededSenderKeys } from '@codec/signal'
import type { WaSnapshot } from '@ir'

import { toBaileysProtocolAddress, toBaileysSenderKeyName, toBaileysSessionId } from './address.js'
import { toBaileysMessageSecretId } from './message-secret.js'
import { protoToBaileysSenderKey } from './sender-key.js'
import { protoToBaileysSession } from './session.js'
import type {
    BaileysAuthenticationCreds,
    BaileysAuthSnapshot,
    BaileysMessageSecretEntry,
    BaileysSignalDataSet,
    BaileysSignalIdentity,
    BaileysWriteOptions
} from './types.js'

// Baileys works with raw 32-byte public keys in creds and pre-keys.
function rawPublicKey(key: Uint8Array): Uint8Array {
    return key.length === 33 && key[0] === 0x05 ? key.subarray(1) : key
}

/**
 * `creds.signalIdentities` only holds the account's own identity key, under our
 * JID. The keys of contacts have rows of their own.
 */
function ownSignalIdentities(snap: WaSnapshot): readonly BaileysSignalIdentity[] {
    const { meJid, meLid, signedIdentity } = snap.identity
    const name = meLid ?? meJid
    if (!name) return []
    const own = new Set([meJid, meLid].flatMap((jid) => (jid ? [splitWaJid(jid).user] : [])))
    let key = signedIdentity?.accountSignatureKey
    for (const [irKey, identityKey] of snap.signalIdentities) {
        const addr = parseIdentityKey(irKey)
        if (own.has(addr.user) && addr.device === 0) key = identityKey
    }
    if (!key?.length) return []
    return [
        {
            identifier: { name, deviceId: 0 },
            identifierKey: ensurePrefixed33(key, 'account identity key')
        }
    ]
}

function credsFromSnapshot(snap: WaSnapshot): BaileysAuthenticationCreds {
    const id = snap.identity
    const spk = snap.signedPreKey
    const { firstUnuploadedPreKeyId, nextPreKeyId } = preKeyCounters(snap)
    const appStateKeyId = activeAppStateKeyId(snap)
    const signalIdentities = ownSignalIdentities(snap)
    const creds: BaileysAuthenticationCreds = {
        noiseKey: {
            public: rawPublicKey(id.noiseKeyPair.pubKey),
            private: id.noiseKeyPair.privKey
        },
        // Required field; not load-bearing once authenticated — regenerated on
        // any future re-pair.
        pairingEphemeralKeyPair: { public: new Uint8Array(32), private: new Uint8Array(32) },
        signedIdentityKey: {
            public: rawPublicKey(id.signedIdentityKeyPair.pubKey),
            private: id.signedIdentityKeyPair.privKey
        },
        signedPreKey: {
            keyPair: { public: rawPublicKey(spk.keyPair.pubKey), private: spk.keyPair.privKey },
            signature: spk.signature,
            keyId: spk.keyId,
            ...(spk.timestampS !== undefined ? { timestampS: spk.timestampS } : {})
        },
        registrationId: id.registrationId,
        advSecretKey: toBase64(id.advSecretKey),
        ...(id.signedIdentity
            ? {
                  account: {
                      ...(id.signedIdentity.details ? { details: id.signedIdentity.details } : {}),
                      ...(id.signedIdentity.accountSignatureKey
                          ? { accountSignatureKey: id.signedIdentity.accountSignatureKey }
                          : {}),
                      ...(id.signedIdentity.accountSignature
                          ? { accountSignature: id.signedIdentity.accountSignature }
                          : {}),
                      ...(id.signedIdentity.deviceSignature
                          ? { deviceSignature: id.signedIdentity.deviceSignature }
                          : {})
                  }
              }
            : {}),
        ...(id.meJid
            ? {
                  me: {
                      id: id.meJid,
                      ...(id.meLid ? { lid: id.meLid } : {}),
                      ...(id.meDisplayName ? { name: id.meDisplayName } : {})
                  }
              }
            : {}),
        ...(signalIdentities.length > 0 ? { signalIdentities } : {}),
        // without it no app-state change (mute, pin, archive...) can be sent
        ...(appStateKeyId ? { myAppStateKeyId: toBase64(appStateKeyId) } : {}),
        processedHistoryMessages: [],
        accountSettings: { unarchiveChats: false },
        registered: id.meJid !== undefined,
        firstUnuploadedPreKeyId,
        nextPreKeyId,
        ...(id.platform ? { platform: id.platform } : {}),
        ...(id.routingInfo ? { routingInfo: id.routingInfo } : {}),
        ...(id.accountSyncCounter !== undefined
            ? { accountSyncCounter: id.accountSyncCounter }
            : {})
    }
    return creds
}

interface BaileysTcTokenRow {
    token: Uint8Array
    timestamp?: string
    senderTimestamp?: number
}

function keysFromSnapshot(
    snap: WaSnapshot,
    targetVersion: NonNullable<BaileysWriteOptions['targetVersion']>
): BaileysSignalDataSet {
    const v7 = targetVersion !== '6'
    const out: {
        'pre-key'?: Record<string, { public: Uint8Array; private: Uint8Array }>
        session?: Record<string, unknown>
        'sender-key'?: Record<string, unknown>
        'app-state-sync-key'?: Record<
            string,
            { keyData: Uint8Array; fingerprint?: unknown; timestamp?: number }
        >
        'app-state-sync-version'?: Record<
            string,
            {
                version: number
                hash: Uint8Array
                indexValueMap: Record<string, { valueMac: Uint8Array }>
            }
        >
        tctoken?: Record<string, BaileysTcTokenRow>
        'sender-key-memory'?: Record<string, Record<string, boolean>>
        'lid-mapping'?: Record<string, string>
        'message-secret'?: Record<string, BaileysMessageSecretEntry>
        'device-list'?: Record<string, readonly string[]>
        'identity-key'?: Record<string, Uint8Array>
    } = {}

    if (snap.sessions.size > 0) {
        const dict: Record<string, unknown> = {}
        for (const { address, record } of snap.sessions.values()) {
            // no Baileys version has post-quantum sessions, and 6.x has none for status
            if (address.scope === 'pq' || (address.scope && !v7)) continue
            dict[toBaileysSessionId(address, v7)] = protoToBaileysSession(record.proto)
        }
        out.session = dict
    }

    if (snap.senderKeys.size > 0) {
        const dict: Record<string, unknown> = {}
        for (const { groupSender, record } of snap.senderKeys.values()) {
            const key = toBaileysSenderKeyName(groupSender.groupId, groupSender.sender, v7)
            const states = protoToBaileysSenderKey(withSeededSenderKeys(record.proto))
            if (states.length === 0) continue
            // baileys' `loadSenderKey` runs `JSON.parse(utf-8, BufferJSON.reviver)`,
            // so byte fields must be in `{type:'Buffer', data}` form on disk.
            const serialized = JSON.stringify(states, bufferJsonReplacer)
            dict[key] = new Uint8Array(Buffer.from(serialized, 'utf-8'))
        }
        out['sender-key'] = dict
    }

    if (snap.preKeys.size > 0) {
        const dict: Record<string, { public: Uint8Array; private: Uint8Array }> = {}
        for (const k of snap.preKeys.values()) {
            dict[String(k.keyId)] = {
                public: rawPublicKey(k.keyPair.pubKey),
                private: k.keyPair.privKey
            }
        }
        out['pre-key'] = dict
    }

    if (snap.appStateSyncKeys.size > 0) {
        const dict: Record<
            string,
            { keyData: Uint8Array; fingerprint?: unknown; timestamp?: number }
        > = {}
        for (const [keyIdB64, k] of snap.appStateSyncKeys) {
            const entry: { keyData: Uint8Array; fingerprint?: unknown; timestamp?: number } = {
                keyData: k.keyData
            }
            if (k.fingerprint) entry.fingerprint = k.fingerprint
            if (k.timestamp !== undefined) entry.timestamp = k.timestamp
            dict[keyIdB64] = entry
        }
        out['app-state-sync-key'] = dict
    }

    if (snap.appStateVersions.size > 0) {
        const dict: Record<
            string,
            {
                version: number
                hash: Uint8Array
                indexValueMap: Record<string, { valueMac: Uint8Array }>
            }
        > = {}
        for (const [collection, st] of snap.appStateVersions) {
            const indexValueMap: Record<string, { valueMac: Uint8Array }> = {}
            for (const [k, v] of st.indexValueMap) indexValueMap[k] = { valueMac: v }
            dict[collection] = { version: st.version, hash: st.hash, indexValueMap }
        }
        out['app-state-sync-version'] = dict
    }

    if (snap.senderKeyDistributions.size > 0) {
        // Only true for the key we send with now: a device listed here gets no copy of it.
        const own = ownSenderKeyIds(snap)
        const dict: Record<string, Record<string, boolean>> = {}
        for (const { groupSender, keyId } of snap.senderKeyDistributions.values()) {
            const { groupId, sender } = groupSender
            if (own.get(groupId) !== keyId) continue
            const jid = joinWaJid(sender.user, sender.device, sender.server ?? 's.whatsapp.net')
            ;(dict[groupId] ??= {})[jid] = true
        }
        if (Object.keys(dict).length > 0) out['sender-key-memory'] = dict
    }

    // Everything below is unknown to 6.x.
    if (!v7) return out as BaileysSignalDataSet

    const tokens: Record<string, BaileysTcTokenRow> = {}
    for (const [jid, tok] of snap.privacyTokens) {
        if (!tok.token && tok.senderTimestampMs === undefined) continue
        tokens[jid] = {
            token: tok.token ?? new Uint8Array(0),
            ...(tok.token && tok.timestampMs !== undefined
                ? { timestamp: String(Math.floor(tok.timestampMs / 1000)) }
                : {}),
            ...(tok.senderTimestampMs !== undefined
                ? { senderTimestamp: Math.floor(tok.senderTimestampMs / 1000) }
                : {})
        }
    }
    const tokenJids = Object.keys(tokens)
    if (tokenJids.length > 0) {
        // the list Baileys goes through when it deletes expired tokens
        tokens.__index = { token: new Uint8Array(Buffer.from(JSON.stringify(tokenJids), 'utf-8')) }
        out.tctoken = tokens
    }

    if (snap.deviceLists.size > 0) {
        const dict: Record<string, readonly string[]> = {}
        for (const dl of snap.deviceLists.values()) {
            const devices = dl.deviceJids.map((jid) => String(splitWaJid(jid).device))
            for (const jid of [dl.altUserJid, dl.userJid]) if (jid) dict[waUser(jid)] = devices
        }
        out['device-list'] = dict
    }

    if (snap.lidMappings.size > 0) {
        const dict: Record<string, string> = {}
        for (const { lid, pn } of snap.lidMappings.values()) {
            dict[pn] = lid
            dict[`${lid}_reverse`] = pn
        }
        out['lid-mapping'] = dict
    }

    if (snap.signalIdentities.size > 0) {
        const dict: Record<string, Uint8Array> = {}
        for (const [irKey, identityKey] of snap.signalIdentities) {
            // baileys' saveIdentity does byte-equality against 33-byte keys;
            // a raw 32-byte form trips a spurious "identity key changed".
            dict[toBaileysProtocolAddress(parseIdentityKey(irKey))] = ensurePrefixed33(
                identityKey,
                `signalIdentities[${irKey}]`
            )
        }
        out['identity-key'] = dict
    }

    if (snap.messageSecrets.size > 0) {
        const dict: Record<string, BaileysMessageSecretEntry> = {}
        for (const m of snap.messageSecrets.values()) {
            dict[toBaileysMessageSecretId(m.chatJid ?? m.senderJid, m.senderJid, m.messageId)] = {
                secret: m.secret,
                ...(m.timestampS !== undefined ? { timestampS: m.timestampS } : {}),
                ...(m.expiresAtS !== undefined ? { expiresAtS: m.expiresAtS } : {})
            }
        }
        out['message-secret'] = dict
    }

    return out as BaileysSignalDataSet
}

export function baileysFromCanonical(
    snap: WaSnapshot,
    options: BaileysWriteOptions = {}
): BaileysAuthSnapshot {
    return {
        creds: credsFromSnapshot(snap),
        keys: keysFromSnapshot(snap, options.targetVersion ?? '7')
    }
}
