import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { decodeSenderKeyRecord } from 'zapo-js/signal'

import { zapoAdapter } from '@adapters/zapo'
import { snapshot } from '@api'
import { encodeSenderKeyStates } from '@codec/signal'

import { fb, pub33 } from './fixtures.js'
import { storeFixture } from './store-fixtures.js'

describe('zapo formats', () => {
    for (const name of ['zapo-0.3.0', 'zapo-1.14.0']) {
        const { state } = storeFixture<'zapo'>(name)
        const ir = zapoAdapter.toCanonical(state)

        test(`${name}: token times are seconds`, () => {
            const token = ir.privacyTokens.get('900000000000102@lid')
            assert.equal(token?.timestampMs, 1765000000000)
            const out = zapoAdapter
                .fromCanonical(ir)
                .privacyTokens?.find((t) => t.jid === '900000000000102@lid')
            assert.equal(out?.tcTokenTimestamp, 1765000000)
            assert.equal(out?.tcTokenSenderTimestamp, 1764999950)
        })

        test(`${name}: the account salt is not a contact's token`, () => {
            assert.deepEqual(ir.identity.nctSalt, fb(10, 32))
            assert.equal(ir.privacyTokens.size, 1)
            const rows = zapoAdapter.fromCanonical(ir).privacyTokens
            assert.deepEqual(rows?.find((t) => t.jid === '__nct_salt__')?.nctSalt, fb(10, 32))
        })
    }

    test('a LID pair becomes the contact zapo looks it up in', () => {
        const { state } = storeFixture<'baileys'>('baileys-7.0.2')
        const { contacts } = snapshot.to('zapo', snapshot.from('baileys', state))
        const contact = contacts?.find((c) => c.jid === '900000000000102@lid')
        assert.equal(contact?.phoneNumber, '15550100102@s.whatsapp.net')
    })

    test('post-quantum sessions are filed under a server of their own', () => {
        const { state } = storeFixture<'zapo'>('zapo-1.14.0')
        const session = state.sessions!.find((s) => s.address.user === '900000000000102')!
        const pq = { ...session, address: { ...session.address, server: 'lid_pq' } }
        const ir = zapoAdapter.toCanonical({ ...state, sessions: [session, pq] })
        assert.deepEqual(
            [...ir.sessions.keys()],
            ['900000000000102@lid:0', '900000000000102@lid:0#pq']
        )
        assert.deepEqual(
            zapoAdapter.fromCanonical(ir).sessions?.map((s) => s.address.server),
            ['lid', 'lid_pq']
        )
    })

    test('skipped group messages: 32-byte seeds are derived, derived ones left alone', () => {
        const record = encodeSenderKeyStates([
            {
                keyId: 1,
                iteration: 3,
                chainKey: fb(1, 32),
                signingPublicKey: pub33(2),
                messageKeys: [{ iteration: 1, seed: fb(3, 32) }]
            }
        ])
        const { state } = storeFixture<'zapo'>('zapo-1.14.0')
        const ir = zapoAdapter.toCanonical(state)
        const sender = { user: '15550100102', device: 0 }
        const groupSender = { groupId: 'g@g.us', sender }
        const out = zapoAdapter.fromCanonical({
            ...ir,
            senderKeys: new Map([['k', { groupSender, record: { proto: record } }]])
        })
        type Keys = { unusedMessageKeys?: ReadonlyArray<{ iteration: number; seed: Uint8Array }> }
        const [key] = (out.senderKeys![0]!.record as Keys).unusedMessageKeys!
        assert.equal(key?.seed.length, 50)

        const again = zapoAdapter.toCanonical(out)
        const { proto } = [...again.senderKeys.values()][0]!.record
        const reread = decodeSenderKeyRecord(proto, 'g@g.us', {
            ...sender,
            server: 's.whatsapp.net'
        })
        assert.deepEqual((reread as Keys).unusedMessageKeys, [key])
        // Baileys and Rust would derive from the derived bytes a second time
        const row = Object.values(snapshot.to('baileys', again).keys['sender-key'] ?? {})[0]
        const [written] = JSON.parse(Buffer.from(row as Uint8Array).toString()) as Array<{
            senderMessageKeys: unknown[]
        }>
        assert.deepEqual(written?.senderMessageKeys, [])
    })
})
