import type { IrDomain, StoreAdapter } from '@adapter'
import type { WaSnapshot } from '@ir'

import { rowsToSnapshot, snapshotToRows } from './convert.js'
import type { WhatsmeowSnapshot } from './types.js'

const DOMAINS: ReadonlySet<IrDomain> = new Set<IrDomain>([
    'identity',
    'signedPreKey',
    'preKeys',
    'signalIdentities',
    'sessions',
    'senderKeys',
    'appStateSyncKeys',
    'appStateVersions',
    'contacts',
    'privacyTokens',
    'messageSecrets',
    'lidMappings'
])

export const whatsmeowAdapter: StoreAdapter<WhatsmeowSnapshot, WhatsmeowSnapshot> = {
    id: 'whatsmeow',
    capabilities: { read: DOMAINS, write: DOMAINS },
    toCanonical(input: WhatsmeowSnapshot): WaSnapshot {
        return rowsToSnapshot(input, 'whatsmeow')
    },
    fromCanonical(snap: WaSnapshot): WhatsmeowSnapshot {
        return snapshotToRows(snap)
    }
}

export type * from './types.js'
