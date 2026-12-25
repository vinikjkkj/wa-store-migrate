/**
 * On-disk shape of `whatsapp-rust` (jlucaso/whatsapp-rust). Mirrors
 * `storages/sqlite-storage/src/schema.rs` + the `Device` struct in
 * `wacore/src/store/device.rs`.
 *
 * Sessions/sender-keys are raw libsignal `RecordStructure` proto bytes
 * (same wire format zapo emits) — no JSON wrapper layer like whatsmeow.
 *
 * Signal addresses (`sessions`, `identities`, `sender_keys`) have the form
 * `<user>[:device]@<server>.0` and use `c.us` for phone numbers. JID columns
 * use `s.whatsapp.net`.
 */

export interface WhatsappRustKeyPair {
    readonly pubKey: Uint8Array
    readonly privKey: Uint8Array
}

export interface WhatsappRustServerCertChain {
    readonly bytes: Uint8Array
}

export interface WhatsappRustDevice {
    readonly registrationId: number
    readonly noiseKey: WhatsappRustKeyPair
    readonly identityKey: WhatsappRustKeyPair
    readonly signedPreKey: WhatsappRustKeyPair
    readonly signedPreKeyId: number
    readonly signedPreKeySignature: Uint8Array
    readonly advSecretKey: Uint8Array
    /** Encoded `AdvSignedDeviceIdentity` proto bytes. */
    readonly account?: Uint8Array
    readonly pn?: string
    readonly lid?: string
    readonly pushName?: string
    readonly appVersionPrimary?: number
    readonly appVersionSecondary?: number
    readonly appVersionTertiary?: number
    readonly appVersionLastFetchedMs?: number
    readonly edgeRoutingInfo?: Uint8Array
    readonly propsHash?: string
    readonly nextPreKeyId?: number
    readonly serverHasPrekeys?: boolean
    readonly nctSalt?: Uint8Array
    readonly serverCertChain?: WhatsappRustServerCertChain
    readonly loginCounter?: number
}

export interface WhatsappRustPreKeyRow {
    readonly keyId: number
    readonly keyPair: WhatsappRustKeyPair
    readonly uploaded: boolean
    /** The `prekeys.key` column: an encoded `PreKeyRecordStructure`. Always set on output. */
    readonly record?: Uint8Array
}

/** A `prekeys` row as it is in the database; `record` is the `key` column. */
export interface WhatsappRustPreKeyRecordRow {
    readonly keyId: number
    readonly record: Uint8Array
    readonly uploaded: boolean
}

export interface WhatsappRustIdentityRow {
    readonly address: string
    readonly key: Uint8Array
}

export interface WhatsappRustSessionRow {
    readonly address: string
    readonly record: Uint8Array
}

export interface WhatsappRustSenderKeyRow {
    readonly address: string
    readonly record: Uint8Array
}

/**
 * Rust's `sender_key_devices` table: the devices that already received OUR
 * sender key of a group. A device listed here is not sent the key again.
 */
export interface WhatsappRustSenderKeyDeviceRow {
    readonly groupJid: string
    readonly deviceJid: string
    readonly hasKey: boolean
}

export interface WhatsappRustAppStateKey {
    readonly keyId: Uint8Array
    /**
     * The 32-byte key. On input the `key_data` column is accepted as well; it
     * wraps the key together with `fingerprint` and `timestamp`.
     */
    readonly keyData: Uint8Array
    /** Encoded `AppStateSyncKeyFingerprint` proto bytes. */
    readonly fingerprint?: Uint8Array
    readonly timestamp?: number
    /** Output only: the `key_data` column, in the format of `targetVersion`. */
    readonly record?: Uint8Array
}

/**
 * `stateData` is an encoded `HashState`: bincode up to 0.6, protobuf from 0.7
 * on. Both are read; `targetVersion` picks the one that is written.
 * `app_state_mutation_macs` is the authoritative source of `indexValueMap`
 * — rust never populates `HashState.index_value_map` itself.
 */
export interface WhatsappRustAppStateVersionRow {
    readonly name: string
    readonly stateData: Uint8Array
}

export interface WhatsappRustAppStateMutationMacRow {
    readonly name: string
    readonly version: number
    readonly indexMac: Uint8Array
    readonly valueMac: Uint8Array
}

export interface WhatsappRustTcTokenRow {
    /** The bare user, in spite of the name: the LID when known, else the phone number. */
    readonly jid: string
    readonly token: Uint8Array
    readonly tokenTimestamp: number
    readonly senderTimestamp?: number
}

export interface WhatsappRustDeviceRegistryRow {
    /** On input the bare user of the `user_id` column works too. */
    readonly userJid: string
    /** Output only: the `user_id` column. */
    readonly userId?: string
    /** `[{"device_id":0,"key_index":null}]` */
    readonly devicesJson: string
    readonly timestamp: number
    readonly phash?: string
    readonly rawId?: number
}

export interface WhatsappRustLidPnMappingRow {
    readonly lid: string
    readonly phoneNumber: string
    readonly createdAt: number
    readonly learningSource: string
    readonly updatedAt: number
}

/** `msg_secrets` (0.7+). Times are in seconds. */
export interface WhatsappRustMsgSecretRow {
    readonly chat: string
    readonly sender: string
    readonly msgId: string
    readonly secret: Uint8Array
    readonly expiresAt?: number
    readonly messageTs?: number
}

export interface WhatsappRustWriteOptions {
    /**
     * whatsapp-rust version that will open the database:
     *
     *   - `'0.6'` (default): 0.5 and 0.6. App-state blobs are bincode.
     *   - `'0.7'`: 0.7 and later. App-state blobs are protobuf.
     *
     * With the wrong one nothing breaks for good, but rust ignores the
     * app-state rows and has to sync that state again.
     */
    readonly targetVersion?: '0.6' | '0.7'
}

export interface WhatsappRustSnapshot {
    readonly device: WhatsappRustDevice
    readonly preKeys?: readonly WhatsappRustPreKeyRow[]
    readonly identities?: readonly WhatsappRustIdentityRow[]
    readonly sessions?: readonly WhatsappRustSessionRow[]
    readonly senderKeys?: readonly WhatsappRustSenderKeyRow[]
    readonly senderKeyDevices?: readonly WhatsappRustSenderKeyDeviceRow[]
    readonly appStateKeys?: readonly WhatsappRustAppStateKey[]
    readonly appStateVersions?: readonly WhatsappRustAppStateVersionRow[]
    readonly appStateMutationMacs?: readonly WhatsappRustAppStateMutationMacRow[]
    readonly tcTokens?: readonly WhatsappRustTcTokenRow[]
    readonly deviceRegistry?: readonly WhatsappRustDeviceRegistryRow[]
    readonly lidPnMapping?: readonly WhatsappRustLidPnMappingRow[]
    readonly msgSecrets?: readonly WhatsappRustMsgSecretRow[]
}

/** What the adapter reads: a snapshot whose pre-keys may still be database records. */
export interface WhatsappRustInput extends Omit<WhatsappRustSnapshot, 'preKeys'> {
    readonly preKeys?: readonly (WhatsappRustPreKeyRow | WhatsappRustPreKeyRecordRow)[]
}
