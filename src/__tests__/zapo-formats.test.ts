import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { zapoAdapter } from '@adapters/zapo'

import { fb } from './fixtures.js'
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
})
