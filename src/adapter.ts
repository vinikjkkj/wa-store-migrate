import type { IrSessionScope, LibId, WaSnapshot } from './ir/index.js'

export type IrDomain =
    | 'identity'
    | 'signedPreKey'
    | 'preKeys'
    | 'kyberPreKeys'
    | 'signalIdentities'
    | 'sessions'
    | 'senderKeys'
    | 'senderKeyDistributions'
    | 'appStateSyncKeys'
    | 'appStateVersions'
    | 'privacyTokens'
    | 'deviceLists'
    | 'lidMappings'
    | 'contacts'
    | 'messageSecrets'

export type DomainCapabilities = ReadonlySet<IrDomain>

export interface AdapterCapabilities {
    readonly read: DomainCapabilities
    readonly write: DomainCapabilities
    /** Domains exposed with reduced fidelity — surfaced as `warn` in LossReport. */
    readonly lossy?: DomainCapabilities
    /** Session scopes the library has besides the ordinary one. Others are not written. */
    readonly sessionScopes?: ReadonlySet<IrSessionScope>
}

// Pure-function contract — adapters never do I/O. The caller is responsible
// for reading from / writing to the actual stores.
export interface StoreAdapter<TIn, TOut = TIn, TOptions = unknown> {
    readonly id: LibId
    readonly capabilities: AdapterCapabilities
    /** Capabilities under write options that restrict the output. */
    capabilitiesFor?(options?: TOptions): AdapterCapabilities
    toCanonical(input: TIn): WaSnapshot
    /** `options` choose between output formats when versions of the library differ. */
    fromCanonical(snapshot: WaSnapshot, options?: TOptions): TOut
}

export const ALL_DOMAINS: readonly IrDomain[] = [
    'identity',
    'signedPreKey',
    'preKeys',
    'kyberPreKeys',
    'signalIdentities',
    'sessions',
    'senderKeys',
    'senderKeyDistributions',
    'appStateSyncKeys',
    'appStateVersions',
    'privacyTokens',
    'deviceLists',
    'lidMappings',
    'contacts',
    'messageSecrets'
]
