// File names of `useMultiFileAuthState`. Baileys builds them as
// `<type>-<id>.json` after replacing `/` with `__` and `:` with `-` in the id
// (7.0.2+ also turns `\` into `__`). That cannot be undone without knowing the
// type, because `-` and `__` also occur in ids that were never escaped.
import type { BaileysSignalDataSet } from './types.js'

export type BaileysKeyType = keyof BaileysSignalDataSet

// `sender-key-memory` before `sender-key`, `app-state-sync-*` spelled out:
// the first prefix that matches wins.
const KEY_TYPES: readonly BaileysKeyType[] = [
    'app-state-sync-version',
    'app-state-sync-key',
    'sender-key-memory',
    'sender-key',
    'pre-key',
    'session',
    'lid-mapping',
    'device-list',
    'tctoken',
    'identity-key',
    'message-secret'
]

function restoreId(type: BaileysKeyType, id: string): string {
    // base64, whose alphabet has `/` but neither `_` nor `:`
    if (type === 'app-state-sync-key') return id.replace(/__/g, '/')
    // `<group>::<user>::<device>`; old group ids contain a single `-`
    if (type === 'sender-key') return id.replace(/--/g, '::')
    return id
}

/**
 * Splits the name of a `useMultiFileAuthState` file into record type and id.
 * Returns `null` for everything that is not a record: `creds.json`, the
 * `.bak` and `.tmp` files newer versions keep next to it, and unknown types.
 */
export function parseBaileysFileName(
    fileName: string
): { readonly type: BaileysKeyType; readonly id: string } | null {
    if (!fileName.endsWith('.json')) return null
    const stem = fileName.slice(0, -'.json'.length)
    for (const type of KEY_TYPES) {
        if (!stem.startsWith(`${type}-`)) continue
        const id = stem.slice(type.length + 1)
        return id === '' ? null : { type, id: restoreId(type, id) }
    }
    return null
}

/** The file `useMultiFileAuthState` stores a record in. */
export function baileysFileName(type: BaileysKeyType, id: string): string {
    return `${type}-${id}.json`.replace(/[/\\]/g, '__').replace(/:/g, '-')
}
