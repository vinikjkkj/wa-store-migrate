// Structural mirror of zapo-js store shapes (no runtime dep on zapo-js).
// See `zapo-js/src/store/contracts/`, `zapo-js/src/auth/types.ts`.
export interface ZapoKeyPair {
    readonly pubKey: Uint8Array
    readonly privKey: Uint8Array
}

export interface ZapoSignedPreKey {
    readonly keyId: number
    readonly keyPair: ZapoKeyPair
    readonly signature: Uint8Array
    readonly uploaded?: boolean
}

export interface ZapoRegistrationInfo {
    readonly registrationId: number
    readonly identityKeyPair: ZapoKeyPair
}

export interface ZapoSignedDeviceIdentity {
    readonly details?: Uint8Array | null
    readonly accountSignatureKey?: Uint8Array | null
    readonly accountSignature?: Uint8Array | null
    readonly deviceSignature?: Uint8Array | null
}

export interface ZapoAuthCredentials {
    readonly noiseKeyPair: ZapoKeyPair
    readonly registrationInfo: ZapoRegistrationInfo
    readonly signedPreKey: ZapoSignedPreKey
    readonly advSecretKey: Uint8Array
    readonly signedIdentity?: ZapoSignedDeviceIdentity
    readonly meJid?: string
    readonly meLid?: string
    readonly meDisplayName?: string
    readonly companionEncStatic?: Uint8Array
    readonly platform?: string
    readonly serverStaticKey?: Uint8Array
    readonly serverHasPreKeys?: boolean
    readonly routingInfo?: Uint8Array
    readonly lastSuccessTs?: number
    readonly accountCreationTs?: number
    readonly pushName?: string
    /** 1.x: login counter, the server's post-quantum Noise key and the ADV account type. */
    readonly loginCounter?: number
    readonly serverStaticPqKey?: Uint8Array
    readonly advAccountType?: number
}

export interface ZapoSignalAddress {
    readonly user: string
    readonly server?: string
    readonly device: number
}

export interface ZapoPreKeyRecord {
    readonly keyId: number
    readonly keyPair: ZapoKeyPair
    readonly uploaded?: boolean
}

export interface ZapoIdentity {
    readonly address: ZapoSignalAddress
    readonly identityKey: Uint8Array
}

export interface ZapoAppStateSyncKey {
    readonly keyId: Uint8Array
    readonly keyData: Uint8Array
    readonly timestamp: number
    readonly fingerprint?: {
        readonly rawId?: number
        readonly currentIndex?: number
        readonly deviceIndexes?: readonly number[]
    }
}

export interface ZapoAppStateCollectionVersion {
    readonly version: number
    readonly hash: Uint8Array
    readonly indexValueMap: Readonly<Record<string, Uint8Array>>
}

export interface ZapoAppStateData {
    readonly keys: readonly ZapoAppStateSyncKey[]
    readonly collections: Readonly<Record<string, ZapoAppStateCollectionVersion>>
}

export interface ZapoPrivacyToken {
    readonly jid: string
    readonly tcToken?: Uint8Array
    /** Seconds, unlike `updatedAtMs`. */
    readonly tcTokenTimestamp?: number
    /** Seconds. */
    readonly tcTokenSenderTimestamp?: number
    /** Only on the row with the jid `__nct_salt__`; it belongs to the account. */
    readonly nctSalt?: Uint8Array
    readonly updatedAtMs: number
}

export interface ZapoDeviceListSnapshot {
    readonly userJid: string
    readonly deviceJids: readonly string[]
    readonly updatedAtMs: number
    /** 1.x: the same user in the other addressing form. */
    readonly altUserJid?: string
}

export interface ZapoContact {
    readonly jid: string
    readonly displayName?: string
    readonly pushName?: string
    readonly lid?: string
    readonly phoneNumber?: string
    /** 1.x. */
    readonly username?: string
    readonly lastUpdatedMs: number
}

export interface ZapoMessageSecret {
    readonly messageId: string
    readonly senderJid: string
    readonly secret: Uint8Array
}

// `record` is `SignalSessionRecord` / `SenderKeyRecord` at runtime — opaque
// here to avoid pinning zapo-js's internal types.
export interface ZapoSessionEntry {
    readonly address: ZapoSignalAddress
    readonly record: unknown
}

export interface ZapoSenderKeyEntry {
    readonly groupId: string
    readonly sender: ZapoSignalAddress
    readonly record: unknown
}

/** A device that already received our sender key of a group. */
export interface ZapoSenderKeyDistribution {
    readonly groupId: string
    readonly sender: ZapoSignalAddress
    readonly keyId: number
    readonly timestampMs: number
}

export interface ZapoStoreSnapshot {
    readonly credentials: ZapoAuthCredentials
    readonly preKeys?: readonly ZapoPreKeyRecord[]
    readonly identities?: readonly ZapoIdentity[]
    readonly sessions?: readonly ZapoSessionEntry[]
    readonly senderKeys?: readonly ZapoSenderKeyEntry[]
    readonly senderKeyDistributions?: readonly ZapoSenderKeyDistribution[]
    readonly appState?: ZapoAppStateData
    readonly privacyTokens?: readonly ZapoPrivacyToken[]
    readonly deviceLists?: readonly ZapoDeviceListSnapshot[]
    readonly contacts?: readonly ZapoContact[]
    readonly messageSecrets?: readonly ZapoMessageSecret[]
}
