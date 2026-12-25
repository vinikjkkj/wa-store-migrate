import type { AdapterCapabilities, IrDomain, StoreAdapter } from '@adapter'
import { coerceBufferJson } from '@codec/buffer-json'
import type { WaSnapshot } from '@ir'

import { baileysFromCanonical } from './from-canonical.js'
import { baileysToCanonical } from './to-canonical.js'
import type { BaileysAuthSnapshot, BaileysWriteOptions } from './types.js'

const WRITE: ReadonlySet<IrDomain> = new Set<IrDomain>([
    'identity',
    'signedPreKey',
    'preKeys',
    'signalIdentities',
    'sessions',
    'senderKeys',
    'senderKeyDistributions',
    'appStateSyncKeys',
    'appStateVersions',
    'privacyTokens',
    'deviceLists',
    'lidMappings',
    'messageSecrets'
])

const READ: ReadonlySet<IrDomain> = new Set<IrDomain>([...WRITE, 'contacts'])

// Sessions: libsignal-node stores the seed of a skipped message. whatsmeow, zapo
// and WhatsApp Web only have the keys derived from it, so those are dropped.
// privacyTokens lose sub-second precision.
const LOSSY: ReadonlySet<IrDomain> = new Set<IrDomain>(['sessions', 'privacyTokens'])

const capabilities: AdapterCapabilities = {
    read: READ,
    write: WRITE,
    lossy: LOSSY,
    sessionScopes: new Set(['status'])
}

// What 6.7.x has no record type for.
const SINCE_V7: ReadonlySet<IrDomain> = new Set<IrDomain>([
    'privacyTokens',
    'deviceLists',
    'lidMappings',
    'messageSecrets'
])

const capabilitiesV6: AdapterCapabilities = {
    read: READ,
    write: new Set([...WRITE].filter((domain) => !SINCE_V7.has(domain))),
    lossy: LOSSY
}

export const baileysAdapter: StoreAdapter<
    BaileysAuthSnapshot,
    BaileysAuthSnapshot,
    BaileysWriteOptions
> = {
    id: 'baileys',
    capabilities,
    capabilitiesFor(options?: BaileysWriteOptions): AdapterCapabilities {
        return options?.targetVersion === '6' ? capabilitiesV6 : capabilities
    },
    toCanonical(input: BaileysAuthSnapshot): WaSnapshot {
        // Accept both shapes: already-revived `Uint8Array` and the
        // baileys `{type:'Buffer', data:'<base64>'}` JSON shape (common
        // when input comes from a DB driver that auto-parses JSON columns,
        // skipping the `bufferJsonReviver` opportunity).
        return baileysToCanonical(coerceBufferJson(input))
    },
    fromCanonical(snapshot: WaSnapshot, options?: BaileysWriteOptions): BaileysAuthSnapshot {
        return baileysFromCanonical(snapshot, options)
    }
}

export { baileysFileName, type BaileysKeyType, parseBaileysFileName } from './files.js'
export type {
    BaileysADVSignedDeviceIdentity,
    BaileysAppStateSyncKeyData,
    BaileysAuthSnapshot,
    BaileysAuthenticationCreds,
    BaileysContact,
    BaileysKeyPair,
    BaileysLTHashState,
    BaileysMessageSecretEntry,
    BaileysSignalDataSet,
    BaileysSignalIdentity,
    BaileysSignedKeyPair,
    BaileysTcTokenEntry,
    BaileysWriteOptions
} from './types.js'
