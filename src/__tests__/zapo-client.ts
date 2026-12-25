import { createStore } from 'zapo-js'
import { SenderKeyManager, SignalProtocol } from 'zapo-js/signal'

import { zapoAdapter } from '@adapters/zapo'
import { splitWaJid } from '@codec/address'
import { decodeSenderKeyStates, encodeSenderKeyStates } from '@codec/signal'
import type { WaSnapshot } from '@ir'

type Address = Parameters<SignalProtocol['encryptMessage']>[0]

/** Encrypts and decrypts with zapo's own Signal code on the state of a snapshot. */
export class ZapoClient {
    private constructor(
        private readonly signal: SignalProtocol,
        private readonly groups: SenderKeyManager
    ) {}

    public static async open(snapshot: WaSnapshot): Promise<ZapoClient> {
        const store = createStore().session('test')
        const data = zapoAdapter.fromCanonical(snapshot)
        const { registrationInfo, signedPreKey } = data.credentials
        await store.signal.setRegistrationInfo(registrationInfo)
        await store.signal.setSignedPreKey(signedPreKey)
        for (const key of data.preKeys ?? []) await store.preKey.putPreKey(key)
        await store.identity.setRemoteIdentities([...(data.identities ?? [])])
        await store.session.setSessionsBatch(
            (data.sessions ?? []).map(({ address, record }) => ({
                address,
                session: record as never
            }))
        )
        for (const { record } of data.senderKeys ?? []) {
            await store.senderKey.upsertSenderKey(record as never)
        }
        return new ZapoClient(new SignalProtocol(store), new SenderKeyManager(store.senderKey))
    }

    public async encrypt(jid: string, text: string): Promise<{ type: string; ct: Uint8Array }> {
        const { type, ciphertext } = await this.signal.encryptMessage(
            address(jid),
            new Uint8Array(Buffer.from(text))
        )
        return { type, ct: ciphertext }
    }

    public async decrypt(
        jid: string,
        message: { readonly type: string; readonly ct: Uint8Array }
    ): Promise<string> {
        const plain = await this.signal.decryptMessage(address(jid), {
            type: message.type as 'msg' | 'pkmsg',
            ciphertext: new Uint8Array(message.ct)
        })
        return Buffer.from(plain).toString()
    }

    public async decryptGroup(groupId: string, author: string, ct: Uint8Array): Promise<string> {
        const plain = await this.groups.decryptGroupMessage({
            groupId,
            sender: address(author),
            ciphertext: new Uint8Array(ct)
        })
        return Buffer.from(plain).toString()
    }
}

function address(jid: string): Address {
    const { user, device, server } = splitWaJid(jid)
    return { user, device, ...(server ? { server } : {}) }
}

/**
 * zapo keeps one state per sender key, the other libraries up to five. To test
 * the older ones as well this returns one snapshot per state, newest first.
 */
export function splitSenderKeyStates(snapshot: WaSnapshot): WaSnapshot[] {
    const depth = Math.max(
        0,
        ...[...snapshot.senderKeys.values()].map(
            ({ record }) => decodeSenderKeyStates(record.proto).length
        )
    )
    return Array.from({ length: depth }, (_, i) => {
        const senderKeys = new Map(
            [...snapshot.senderKeys].flatMap(([key, { groupSender, record }]) => {
                const state = decodeSenderKeyStates(record.proto)[i]
                return state
                    ? [[key, { groupSender, record: { proto: encodeSenderKeyStates([state]) } }]]
                    : []
            })
        )
        return { ...snapshot, senderKeys }
    })
}
