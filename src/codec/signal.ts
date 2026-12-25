// Conversions between the two ways libsignal implementations keep message
// keys, and the multi-state sender-key record. Everything else in the repo
// goes through zapo's codecs, which hold a single sender-key state.
import { createHmac, hkdfSync } from 'node:crypto'

import { proto } from 'zapo-js/proto'

import { ensurePrefixed33, toBase64 } from './bytes.js'
import { readWire, wireBytes, type WireField, wireNumber, writeWire } from './protowire.js'

const EMPTY_SALT = new Uint8Array(32)

function hkdf(seed: Uint8Array, info: string, length: number): Uint8Array {
    return new Uint8Array(hkdfSync('sha256', seed, EMPTY_SALT, info, length))
}

export interface SessionMessageKey {
    readonly index: number
    readonly cipherKey: Uint8Array
    readonly macKey: Uint8Array
    readonly iv: Uint8Array
    /** What the three keys were derived from. Unknown to most libraries. */
    readonly seed?: Uint8Array
}

/** libsignal-node keeps the 32-byte seed of a skipped message; the proto keeps the derived keys. */
export function deriveSessionMessageKey(index: number, seed: Uint8Array): SessionMessageKey {
    const okm = hkdf(seed, 'WhisperMessageKeys', 80)
    return {
        index,
        cipherKey: okm.slice(0, 32),
        macKey: okm.slice(32, 64),
        iv: okm.slice(64, 80),
        seed
    }
}

// Session records keep the seed next to the derived keys, in the field
// whatsapp-rust 0.7+ uses for it. Libsignal readers skip the field, and Baileys,
// which only stores seeds, can get its skipped messages back from it.
const SEED_FIELD = 100

type WirePath = readonly [ReadonlySet<number>, ...ReadonlySet<number>[]]

// RecordStructure.{currentSession,previousSessions} -> receiverChains -> messageKeys
const MESSAGE_KEY_PATH: WirePath = [new Set([1, 2]), new Set([7]), new Set([4])]
// SenderKeyRecordStructure.senderKeyStates -> senderMessageKeys
const SENDER_MESSAGE_KEY_PATH: WirePath = [new Set([1]), new Set([4])]

/** Rewrites the message keys of a record and leaves the rest as it is; `null` removes a key. */
function mapMessageKeys(
    bytes: Uint8Array,
    [fields, ...rest]: WirePath,
    fn: (key: WireField[]) => readonly WireField[] | null
): Uint8Array {
    const message = readWire(bytes)
    if (!message) return bytes // not ours to judge: whoever reads the record reports it
    return writeWire(
        message.flatMap(([n, v]): WireField[] => {
            if (!fields.has(n) || !(v instanceof Uint8Array)) return [[n, v]]
            const [next, ...deeper] = rest
            if (next) return [[n, mapMessageKeys(v, [next, ...deeper], fn)]]
            const key = readWire(v)
            if (!key) return [[n, v]]
            const mapped = fn(key)
            return mapped ? [[n, writeWire(mapped)]] : []
        })
    )
}

/** Adds the derived keys where a record only has seeds (whatsapp-rust 0.8+, Baileys 7.1+). */
export function deriveMissingMessageKeys(record: Uint8Array): Uint8Array {
    return mapMessageKeys(record, MESSAGE_KEY_PATH, (key) => {
        const seed = wireBytes(key, SEED_FIELD)
        if (!seed || wireBytes(key, 2)) return key
        const derived = deriveSessionMessageKey(wireNumber(key, 1), seed)
        return [
            [1, BigInt(derived.index)],
            [2, derived.cipherKey],
            [3, derived.macKey],
            [4, derived.iv],
            [SEED_FIELD, seed]
        ]
    })
}

/** Seeds of a record's skipped messages by their base64 cipher key. */
export function messageKeySeeds(record: Uint8Array): Map<string, Uint8Array> {
    const seeds = new Map<string, Uint8Array>()
    mapMessageKeys(record, MESSAGE_KEY_PATH, (key) => {
        const seed = wireBytes(key, SEED_FIELD)
        const cipherKey = wireBytes(key, 2)
        if (seed && cipherKey) seeds.set(toBase64(cipherKey), seed)
        return key
    })
    return seeds
}

/** Inverse of `messageKeySeeds`. */
export function addMessageKeySeeds(
    record: Uint8Array,
    seeds: ReadonlyMap<string, Uint8Array>
): Uint8Array {
    if (seeds.size === 0) return record
    return mapMessageKeys(record, MESSAGE_KEY_PATH, (key) => {
        const cipherKey = wireBytes(key, 2)
        const seed = cipherKey && seeds.get(toBase64(cipherKey))
        return seed && !wireBytes(key, SEED_FIELD) ? [...key, [SEED_FIELD, seed]] : key
    })
}

// The `seed` of a skipped group message means two things. Baileys, whatsmeow and
// whatsapp-rust store the 32-byte seed, zapo and WhatsApp Web the 50 bytes derived
// from it: IV, cipher key and two unused ones. Records in the IR may hold either.
const SENDER_SEED_LEN = 32
const SENDER_DERIVED_LEN = 50

function expandSenderSeed(seed: Uint8Array): Uint8Array {
    return seed.length === SENDER_SEED_LEN ? hkdf(seed, 'WhisperGroup', SENDER_DERIVED_LEN) : seed
}

/** Group equivalent of `deriveSessionMessageKey`; takes both forms of the seed. */
export function deriveSenderMessageKey(seed: Uint8Array): {
    iv: Uint8Array
    cipherKey: Uint8Array
} {
    const okm = expandSenderSeed(seed)
    return { iv: okm.slice(0, 16), cipherKey: okm.slice(16, 48) }
}

const SENDER_SEED_FIELD = 2

/** The record as zapo and WhatsApp Web read it, with derived message keys. */
export function withDerivedSenderKeys(record: Uint8Array): Uint8Array {
    return mapMessageKeys(record, SENDER_MESSAGE_KEY_PATH, (key) =>
        key.map(([n, v]) =>
            n === SENDER_SEED_FIELD && v instanceof Uint8Array ? [n, expandSenderSeed(v)] : [n, v]
        )
    )
}

/** The record for libraries that derive from the seed; keys that lost theirs are left out. */
export function withSeededSenderKeys(record: Uint8Array): Uint8Array {
    return mapMessageKeys(record, SENDER_MESSAGE_KEY_PATH, (key) =>
        wireBytes(key, SENDER_SEED_FIELD)?.length === SENDER_SEED_LEN ? key : null
    )
}

/**
 * Chain key for a chain whose own key was erased or never stored. The proto
 * needs 32 bytes there, which are derived from the session's root key.
 */
export function closedChainKey(rootKey: Uint8Array, ratchetKey: Uint8Array): Uint8Array {
    return new Uint8Array(
        createHmac('sha256', rootKey)
            .update('wa-store-migrate closed chain')
            .update(ratchetKey)
            .digest()
    )
}

export interface SenderKeyState {
    readonly keyId: number
    /** Iteration of the next message. */
    readonly iteration: number
    readonly chainKey: Uint8Array
    readonly signingPublicKey: Uint8Array
    /** Only on keys this device created. */
    readonly signingPrivateKey?: Uint8Array
    readonly messageKeys: ReadonlyArray<{ readonly iteration: number; readonly seed: Uint8Array }>
}

/** Encodes a `SenderKeyRecordStructure`. `states` is newest first, as every proto-based library expects. */
export function encodeSenderKeyStates(states: readonly SenderKeyState[]): Uint8Array {
    return proto.SenderKeyRecordStructure.encode({
        senderKeyStates: states.map((s) => ({
            senderKeyId: s.keyId,
            senderChainKey: { iteration: s.iteration, seed: s.chainKey },
            senderSigningKey: {
                public: ensurePrefixed33(s.signingPublicKey, 'senderSigningKey.public'),
                ...(s.signingPrivateKey && s.signingPrivateKey.length > 0
                    ? { private: s.signingPrivateKey }
                    : {})
            },
            senderMessageKeys: s.messageKeys.map((k) => ({ iteration: k.iteration, seed: k.seed }))
        }))
    }).finish()
}

/** Decodes a `SenderKeyRecordStructure`, newest state first. Incomplete states are skipped. */
export function decodeSenderKeyStates(bytes: Uint8Array): SenderKeyState[] {
    const out: SenderKeyState[] = []
    for (const s of proto.SenderKeyRecordStructure.decode(bytes).senderKeyStates ?? []) {
        const seed = s.senderChainKey?.seed
        const pub = s.senderSigningKey?.public
        const priv = s.senderSigningKey?.private
        if (!seed?.length || !pub?.length) continue
        out.push({
            keyId: s.senderKeyId ?? 0,
            iteration: s.senderChainKey?.iteration ?? 0,
            chainKey: seed,
            signingPublicKey: pub,
            ...(priv?.length ? { signingPrivateKey: priv } : {}),
            messageKeys: (s.senderMessageKeys ?? []).flatMap((k) =>
                k.seed?.length ? [{ iteration: k.iteration ?? 0, seed: k.seed }] : []
            )
        })
    }
    return out
}
