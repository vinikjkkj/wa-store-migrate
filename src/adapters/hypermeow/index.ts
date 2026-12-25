import type { AdapterCapabilities, IrDomain, StoreAdapter } from '@adapter'
import { whatsmeowAdapter } from '@adapters/whatsmeow'
import { rowsToSnapshot, snapshotToRows } from '@adapters/whatsmeow/convert'
import type { IrIdentity, IrSessionScope, WaSnapshot } from '@ir'

import type { HypermeowSnapshot } from './types.js'

const DOMAINS: ReadonlySet<IrDomain> = new Set<IrDomain>([
    ...whatsmeowAdapter.capabilities.read,
    'kyberPreKeys'
])

const SCOPES: ReadonlySet<IrSessionScope> = new Set(['status', 'pq'])

const capabilities: AdapterCapabilities = {
    read: DOMAINS,
    write: DOMAINS,
    sessionScopes: SCOPES
}

/** HyperMeow is a fork of whatsmeow: the same rows, and a few of its own. */
export const hypermeowAdapter: StoreAdapter<HypermeowSnapshot, HypermeowSnapshot> = {
    id: 'hypermeow',
    capabilities,
    toCanonical(input: HypermeowSnapshot): WaSnapshot {
        const snap = rowsToSnapshot(input, 'hypermeow')
        const { device, kyberState } = input
        const identity: IrIdentity = {
            ...snap.identity,
            ...(device.companionMetaNonce ? { companionMetaNonce: device.companionMetaNonce } : {}),
            ...(device.isHosted !== undefined ? { isHosted: device.isHosted } : {}),
            ...(kyberState
                ? {
                      nextKyberPreKeyId: kyberState.nextKeyId,
                      kyberPreKeysUploaded: kyberState.migrated
                  }
                : {})
        }
        for (const { createdAt, ...key } of input.kyberPreKeys ?? []) {
            snap.kyberPreKeys.set(key.keyId, { ...key, createdAtMs: createdAt })
        }
        for (const { jid, username } of input.contacts ?? []) {
            const contact = snap.contacts.get(jid)
            if (contact && username) snap.contacts.set(jid, { ...contact, username })
        }
        return { ...snap, identity }
    },
    fromCanonical(snap: WaSnapshot): HypermeowSnapshot {
        const rows = snapshotToRows(snap, SCOPES)
        const id = snap.identity
        const keys = [...snap.kyberPreKeys.values()]
        const nextKeyId = id.nextKyberPreKeyId ?? nextIdAfter(keys.map((k) => k.keyId))
        return {
            ...rows,
            device: {
                ...rows.device,
                ...(id.companionMetaNonce ? { companionMetaNonce: id.companionMetaNonce } : {}),
                ...(id.isHosted !== undefined ? { isHosted: id.isHosted } : {})
            },
            ...(rows.contacts
                ? {
                      contacts: rows.contacts.map((row) => {
                          const username = snap.contacts.get(row.jid)?.username
                          return username ? { ...row, username } : row
                      })
                  }
                : {}),
            ...(keys.length > 0
                ? {
                      kyberPreKeys: keys.map((k) => ({
                          keyId: k.keyId,
                          seed: k.seed,
                          signature: k.signature,
                          lastResort: k.lastResort,
                          uploaded: k.uploaded ?? false,
                          createdAt: k.createdAtMs ?? 0
                      }))
                  }
                : {}),
            // Without the keys the flag would stop HyperMeow from uploading new ones.
            ...(keys.length > 0 || id.nextKyberPreKeyId !== undefined
                ? {
                      kyberState: {
                          nextKeyId,
                          migrated: keys.length > 0 && (id.kyberPreKeysUploaded ?? false)
                      }
                  }
                : {})
        }
    }
}

// ids take 3 bytes and wrap below 2^24 - 1, where 1 is the first
const KYBER_ID_LIMIT = 0xffffff

function nextIdAfter(ids: readonly number[]): number {
    const next = Math.max(0, ...ids) + 1
    return next < KYBER_ID_LIMIT ? next : 1
}

export type * from './types.js'
