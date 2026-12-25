/**
 * Codecs for the two blob columns of the app-state tables. Up to 0.6 both are
 * bincode, from 0.7 on protobuf (`storages/sqlite-storage/proto/wire.proto`).
 * A version treats a blob in the other format as if the row did not exist.
 *
 *   app_state_versions.state_data   HashState
 *   app_state_keys.key_data         AppStateSyncKey { key_data, fingerprint, timestamp }
 */
import { readWire, wireBytes, type WireField, wireNumber, writeWire } from '@codec/protowire'

import {
    decodeRustHashState,
    encodeRustHashState,
    readBincodeVarint,
    type RustHashState,
    writeBincodeVarint
} from './bincode.js'

export type RustBlobFormat = 'bincode' | 'protobuf'

export interface RustAppStateSyncKey {
    readonly keyData: Uint8Array
    readonly fingerprint: Uint8Array
    readonly timestamp: number
}

const HASH_LEN = 128

/** proto3 leaves default values out. */
function protoFields(...fields: readonly WireField[]): Uint8Array {
    return writeWire(fields.filter(([, v]) => (v instanceof Uint8Array ? v.length > 0 : v !== 0n)))
}

function decodeProtoHashState(bytes: Uint8Array): RustHashState | null {
    const m = readWire(bytes)
    const hash = m && wireBytes(m, 2)
    if (!m || hash?.length !== HASH_LEN) return null
    const indexValueMap = new Map<string, Uint8Array>()
    for (const [field, raw] of m) {
        const entry = field === 3 && raw instanceof Uint8Array ? readWire(raw) : null
        const key = entry && wireBytes(entry, 1)
        if (!entry || !key) continue
        indexValueMap.set(
            Buffer.from(key).toString('utf-8'),
            wireBytes(entry, 2) ?? new Uint8Array(0)
        )
    }
    return { version: wireNumber(m, 1), hash, indexValueMap }
}

export function decodeStateData(bytes: Uint8Array): RustHashState | null {
    // the two formats cannot be confused: only one of them has 128 bytes of hash in place
    return decodeProtoHashState(bytes) ?? decodeRustHashState(bytes)
}

export function encodeStateData(
    state: { readonly version: number; readonly hash: Uint8Array },
    format: RustBlobFormat
): Uint8Array {
    if (format === 'bincode') return encodeRustHashState(state)
    if (state.hash.length !== HASH_LEN) {
        throw new RangeError(`HashState.hash must be ${HASH_LEN} bytes, got ${state.hash.length}`)
    }
    return protoFields([1, BigInt(state.version)], [2, state.hash])
}

const SYNC_KEY_LEN = 32

function decodeBincodeSyncKey(bytes: Uint8Array): RustAppStateSyncKey | null {
    let p = 0
    const chunk = (): Uint8Array | null => {
        const len = readBincodeVarint(bytes, p)
        if (!len || len.next + len.value > bytes.length) return null
        p = len.next + len.value
        return bytes.slice(len.next, p)
    }
    const keyData = chunk()
    const fingerprint = keyData && chunk()
    const ts = fingerprint && readBincodeVarint(bytes, p)
    if (!ts || ts.next !== bytes.length) return null
    // bincode stores signed integers zigzag-encoded
    const timestamp = ts.value % 2 === 0 ? ts.value / 2 : -(ts.value + 1) / 2
    return { keyData, fingerprint, timestamp }
}

/** Decodes `app_state_keys.key_data`; `null` when it is neither format (e.g. already the raw key). */
export function decodeSyncKeyData(bytes: Uint8Array): RustAppStateSyncKey | null {
    if (bytes.length <= SYNC_KEY_LEN) return null
    const m = readWire(bytes)
    const keyData = m && wireBytes(m, 1)
    if (m && keyData) {
        return {
            keyData,
            fingerprint: wireBytes(m, 2) ?? new Uint8Array(0),
            timestamp: wireNumber(m, 3)
        }
    }
    return decodeBincodeSyncKey(bytes)
}

export function encodeSyncKeyData(key: RustAppStateSyncKey, format: RustBlobFormat): Uint8Array {
    if (format === 'protobuf') {
        return protoFields([1, key.keyData], [2, key.fingerprint], [3, BigInt(key.timestamp)])
    }
    const out: number[] = []
    for (const bytes of [key.keyData, key.fingerprint]) {
        writeBincodeVarint(bytes.length, out)
        for (const b of bytes) out.push(b)
    }
    writeBincodeVarint(key.timestamp >= 0 ? key.timestamp * 2 : -key.timestamp * 2 - 1, out)
    return new Uint8Array(out)
}
