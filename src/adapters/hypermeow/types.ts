import type {
    WhatsmeowContactRow,
    WhatsmeowDeviceRow,
    WhatsmeowSnapshot
} from '@adapters/whatsmeow/types'

export interface HypermeowDeviceRow extends WhatsmeowDeviceRow {
    /** `whatsmeow_device.companion_meta_nonce` (schema v15+). */
    readonly companionMetaNonce?: string
    /** `whatsmeow_device.is_hosted` (schema v20+). */
    readonly isHosted?: boolean
}

export interface HypermeowContactRow extends WhatsmeowContactRow {
    /** `whatsmeow_contacts.username` (schema v18+). */
    readonly username?: string
}

/** `whatsmeow_kyber_pre_keys` (schema v22+). */
export interface HypermeowKyberPreKeyRow {
    readonly keyId: number
    /** 64-byte ML-KEM-1024 seed. The public key is derived from it. */
    readonly seed: Uint8Array
    readonly signature: Uint8Array
    readonly lastResort: boolean
    readonly uploaded: boolean
    /** Milliseconds, as in the table. */
    readonly createdAt: number
}

/** `whatsmeow_kyber_state` (schema v22+). */
export interface HypermeowKyberState {
    readonly nextKeyId: number
    /** Whether WhatsApp has this device's post-quantum keys. */
    readonly migrated: boolean
}

/**
 * The rows of HyperMeow's `sqlstore`. The tables are whatsmeow's, with more
 * columns and two more tables. Session addresses can end in `_status` or `_pq`.
 */
export interface HypermeowSnapshot extends Omit<WhatsmeowSnapshot, 'device' | 'contacts'> {
    readonly device: HypermeowDeviceRow
    readonly contacts?: readonly HypermeowContactRow[]
    readonly kyberPreKeys?: readonly HypermeowKyberPreKeyRow[]
    readonly kyberState?: HypermeowKyberState
}
