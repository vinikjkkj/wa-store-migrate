import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { LibInput } from '@adapters/registry'
import { coerceBufferJson } from '@codec/buffer-json'
import type { LibId } from '@ir'

/** State written by a released version of a library, see `stores/README.md`. */
export interface StoreFixture<L extends LibId = LibId> {
    readonly library: L
    readonly version: string
    /** JIDs of the account (`a`) and its contacts, as the library addresses them. */
    readonly ids: Readonly<Record<'a' | 'b' | 'c' | 'd', string>>
    /** Messages the library encrypted for the account that it has not read yet. */
    readonly pending: ReadonlyArray<{
        readonly kind: string
        readonly from: 'b' | 'c' | 'd'
        readonly plain: string
        readonly type?: string
        readonly ct: Uint8Array
        readonly group?: string
        readonly scope?: string
    }>
    readonly state: LibInput<L>
    /** Store of contact `b`. */
    readonly peer: LibInput<L>
}

const DIR = join(process.cwd(), 'src/__tests__/stores')

export const STORE_NAMES: readonly string[] = readdirSync(DIR)
    .filter((file) => file.endsWith('.json'))
    .map((file) => file.slice(0, -'.json'.length))

export function storeFixture<L extends LibId = LibId>(name: string): StoreFixture<L> {
    const text = readFileSync(join(DIR, `${name}.json`), 'utf-8')
    return coerceBufferJson(JSON.parse(text) as StoreFixture<L>)
}
