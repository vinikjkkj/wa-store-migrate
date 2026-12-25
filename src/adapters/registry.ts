import type { StoreAdapter } from '@adapter'
import { baileysAdapter } from '@adapters/baileys'
import type { BaileysAuthSnapshot, BaileysWriteOptions } from '@adapters/baileys/types'
import { hypermeowAdapter } from '@adapters/hypermeow'
import type { HypermeowSnapshot } from '@adapters/hypermeow/types'
import { waWebAdapter } from '@adapters/wa-web'
import type { WaWebSnapshot } from '@adapters/wa-web/types'
import { whatsappRustAdapter } from '@adapters/whatsapp-rust'
import type {
    WhatsappRustInput,
    WhatsappRustSnapshot,
    WhatsappRustWriteOptions
} from '@adapters/whatsapp-rust/types'
import { whatsmeowAdapter } from '@adapters/whatsmeow'
import type { WhatsmeowSnapshot } from '@adapters/whatsmeow/types'
import { zapoAdapter } from '@adapters/zapo'
import type { ZapoStoreSnapshot } from '@adapters/zapo/types'
import type { LibId } from '@ir'

export const ADAPTERS = {
    baileys: baileysAdapter,
    zapo: zapoAdapter,
    'wa-web': waWebAdapter,
    whatsmeow: whatsmeowAdapter,
    hypermeow: hypermeowAdapter,
    'whatsapp-rust': whatsappRustAdapter
} as const satisfies Record<LibId, StoreAdapter<unknown, unknown>>

export interface LibShapeMap {
    baileys: BaileysAuthSnapshot
    zapo: ZapoStoreSnapshot
    'wa-web': WaWebSnapshot
    whatsmeow: WhatsmeowSnapshot
    hypermeow: HypermeowSnapshot
    'whatsapp-rust': WhatsappRustSnapshot
}

/** Options of `fromCanonical` per library. Libraries with one format have none. */
export interface LibWriteOptionsMap {
    baileys: BaileysWriteOptions
    zapo: Record<string, never>
    'wa-web': Record<string, never>
    whatsmeow: Record<string, never>
    hypermeow: Record<string, never>
    'whatsapp-rust': WhatsappRustWriteOptions
}

export type LibWriteOptions<L extends LibId> = LibWriteOptionsMap[L]

/** What `toCanonical` accepts; whatsapp-rust also takes pre-keys as they are in its database. */
export interface LibInputMap extends Omit<LibShapeMap, 'whatsapp-rust'> {
    'whatsapp-rust': WhatsappRustInput
}

export type LibInput<L extends LibId> = LibInputMap[L]
export type LibOutput<L extends LibId> = LibShapeMap[L]

export type AdapterRef<L extends LibId = LibId> = L | StoreAdapter<LibInput<L>, LibOutput<L>>

export function resolveAdapter<L extends LibId>(
    ref: AdapterRef<L>
): StoreAdapter<LibInput<L>, LibOutput<L>> {
    return typeof ref === 'string'
        ? (ADAPTERS[ref] as unknown as StoreAdapter<LibInput<L>, LibOutput<L>>)
        : ref
}
