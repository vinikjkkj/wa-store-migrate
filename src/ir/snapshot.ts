import type { IrAddress, IrGroupSender } from './address.js'
import type { IrSenderKeyRecord, IrSessionRecord } from './session.js'

export type LibId = 'zapo' | 'baileys' | 'whatsmeow' | 'hypermeow' | 'wa-web' | 'whatsapp-rust'

export interface IrKeyPair {
    readonly pubKey: Uint8Array
    readonly privKey: Uint8Array
}

export interface IrSignedPreKey {
    readonly keyId: number
    readonly keyPair: IrKeyPair
    readonly signature: Uint8Array
    readonly timestampS?: number
    readonly uploaded?: boolean
}

export interface IrPreKey {
    readonly keyId: number
    readonly keyPair: IrKeyPair
    readonly uploaded?: boolean
}

/** A signed ML-KEM-1024 pre-key, for post-quantum (PQXDH) sessions. */
export interface IrKyberPreKey {
    readonly keyId: number
    /** 64-byte seed (`d || z`) both halves of the key are derived from. */
    readonly seed: Uint8Array
    /** By the identity key, over the 1568-byte public key. */
    readonly signature: Uint8Array
    /** Stays valid after use. The others are deleted once a contact used them. */
    readonly lastResort: boolean
    readonly uploaded?: boolean
    readonly createdAtMs?: number
}

/** Split fields of `proto.ADVSignedDeviceIdentity`, kept un-decoded. */
export interface IrSignedIdentity {
    readonly details?: Uint8Array
    readonly accountSignatureKey?: Uint8Array
    readonly accountSignature?: Uint8Array
    readonly deviceSignature?: Uint8Array
}

export interface IrIdentity {
    readonly noiseKeyPair: IrKeyPair
    readonly signedIdentityKeyPair: IrKeyPair
    readonly registrationId: number
    readonly advSecretKey: Uint8Array
    readonly signedIdentity?: IrSignedIdentity
    readonly meJid?: string
    readonly meLid?: string
    readonly meDisplayName?: string
    /** Verified name of the account when it is a business. */
    readonly businessName?: string
    readonly platform?: string
    readonly routingInfo?: Uint8Array
    readonly accountSyncCounter?: number
    readonly accountCreationTs?: number
    /** Next one-time pre-key id to generate; ids below it were already used. */
    readonly nextPreKeyId?: number
    /** Lowest one-time pre-key id that was never uploaded. */
    readonly firstUnuploadedPreKeyId?: number
    /** Id of the app-state sync key new patches are encrypted with. */
    readonly appStateKeyId?: Uint8Array
    /** Account salt used to derive cs tokens. */
    readonly nctSalt?: Uint8Array
    readonly loginCounter?: number
    /** When the account's chats moved to LID addressing (whatsmeow's `lid_migration_ts`). */
    readonly lidMigrationTs?: number
    /** Hosted business account, which the Cloud API uses next to the phone. */
    readonly isHosted?: boolean
    /** Nonce the phone sent with the history sync. */
    readonly companionMetaNonce?: string
    /** Next post-quantum pre-key id to generate. */
    readonly nextKyberPreKeyId?: number
    /** Whether WhatsApp has the `kyberPreKeys` of this device. */
    readonly kyberPreKeysUploaded?: boolean
}

export interface IrSenderKeyDistribution {
    readonly groupSender: IrGroupSender
    readonly keyId: number
    readonly timestampMs: number
}

export interface IrAppStateSyncKey {
    readonly keyId: Uint8Array
    readonly keyData: Uint8Array
    readonly timestamp?: number
    readonly fingerprint?: {
        readonly rawId?: number
        readonly currentIndex?: number
        readonly deviceIndexes?: readonly number[]
    }
}

export interface IrLTHashState {
    readonly collection: string
    readonly version: number
    readonly hash: Uint8Array
    readonly indexValueMap: ReadonlyMap<string, Uint8Array>
}

export interface IrPrivacyToken {
    readonly jid: string
    readonly token?: Uint8Array
    readonly timestampMs?: number
    readonly senderTimestampMs?: number
    readonly nctSalt?: Uint8Array
}

export interface IrDeviceList {
    readonly userJid: string
    readonly deviceJids: readonly string[]
    readonly updatedAtMs: number
    /** The same user in the other addressing form, when the source stores it. */
    readonly altUserJid?: string
}

/** One LID ↔ phone-number pair. Both sides are bare users, without server or device. */
export interface IrLidMapping {
    readonly lid: string
    readonly pn: string
    readonly updatedAtMs?: number
}

export interface IrContact {
    readonly jid: string
    readonly displayName?: string
    readonly pushName?: string
    readonly verifiedName?: string
    readonly lid?: string
    readonly phoneNumber?: string
    readonly username?: string
    readonly lastUpdatedMs?: number
}

export interface IrMessageSecret {
    readonly messageId: string
    readonly senderJid: string
    /** Distinct chat JID for group-scoped messages; equals `senderJid` in 1-on-1. */
    readonly chatJid?: string
    readonly secret: Uint8Array
    readonly timestampS?: number
    readonly expiresAtS?: number
}

// Map keys are pre-encoded to strings (libsignal address for sessions,
// base64 for byte-keyed entries) so the snapshot survives JSON round-trips.
export interface WaSnapshot {
    readonly schemaVersion: 1
    readonly source: LibId
    readonly identity: IrIdentity
    readonly signedPreKey: IrSignedPreKey
    readonly preKeys: ReadonlyMap<number, IrPreKey>
    readonly kyberPreKeys: ReadonlyMap<number, IrKyberPreKey>
    readonly signalIdentities: ReadonlyMap<string, Uint8Array>
    readonly sessions: ReadonlyMap<
        string,
        { readonly address: IrAddress; readonly record: IrSessionRecord }
    >
    readonly senderKeys: ReadonlyMap<
        string,
        { readonly groupSender: IrGroupSender; readonly record: IrSenderKeyRecord }
    >
    readonly senderKeyDistributions: ReadonlyMap<string, IrSenderKeyDistribution>
    readonly appStateSyncKeys: ReadonlyMap<string, IrAppStateSyncKey>
    readonly appStateVersions: ReadonlyMap<string, IrLTHashState>
    readonly privacyTokens: ReadonlyMap<string, IrPrivacyToken>
    readonly deviceLists: ReadonlyMap<string, IrDeviceList>
    readonly lidMappings: ReadonlyMap<string, IrLidMapping>
    readonly contacts: ReadonlyMap<string, IrContact>
    readonly messageSecrets: ReadonlyMap<string, IrMessageSecret>
}

export type WaSnapshotMutable = {
    -readonly [K in keyof WaSnapshot]: WaSnapshot[K] extends ReadonlyMap<infer K2, infer V>
        ? Map<K2, V>
        : WaSnapshot[K]
}

export function emptySnapshot(
    source: LibId,
    identity: IrIdentity,
    signedPreKey: IrSignedPreKey
): WaSnapshotMutable {
    return {
        schemaVersion: 1,
        source,
        identity,
        signedPreKey,
        preKeys: new Map(),
        kyberPreKeys: new Map(),
        signalIdentities: new Map(),
        sessions: new Map(),
        senderKeys: new Map(),
        senderKeyDistributions: new Map(),
        appStateSyncKeys: new Map(),
        appStateVersions: new Map(),
        privacyTokens: new Map(),
        deviceLists: new Map(),
        lidMappings: new Map(),
        contacts: new Map(),
        messageSecrets: new Map()
    }
}
