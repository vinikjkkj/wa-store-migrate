import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { whatsmeowAdapter } from '@adapters/whatsmeow'
import { snapshot } from '@api'

import { fb } from './fixtures.js'
import { storeFixture } from './store-fixtures.js'

const GROUP = '120363000000000001@g.us'

interface GoSenderKeys {
    SenderKeyStates: Array<{
        KeyID: number
        Keys: Array<{ Iteration: number; IV: string; CipherKey: string; Seed: string }> | null
    }>
}

const parse = (record: Uint8Array): GoSenderKeys =>
    JSON.parse(Buffer.from(record).toString()) as GoSenderKeys

describe('whatsmeow formats', () => {
    const { state } = storeFixture<'whatsmeow'>('whatsmeow-2026-12')

    test('its own rows come out with the same addresses', () => {
        const out = whatsmeowAdapter.fromCanonical(whatsmeowAdapter.toCanonical(state))
        const addrs = (rows?: ReadonlyArray<{ addr: string }>): string[] =>
            (rows ?? []).map(({ addr }) => addr).sort()
        assert.deepEqual(addrs(out.sessions), addrs(state.sessions))
        assert.deepEqual(addrs(out.identities), addrs(state.identities))
        assert.ok(addrs(out.sessions).includes('900000000000103_1:7'))
        assert.ok(addrs(out.sessions).includes('15550100104:0'))
        assert.deepEqual(out.lidMappings, [{ lid: '900000000000102', pn: '15550100102' }])
        assert.deepEqual(out.privacyTokens, state.privacyTokens)
        assert.deepEqual(out.device.nctSalt, fb(10, 32))
    })

    test('skipped group messages have the IV and cipher key whatsmeow decrypts with', () => {
        const find = (rows: typeof state.senderKeys): GoSenderKeys =>
            parse(
                rows!.find((r) => r.groupId === GROUP && r.senderAddr === '900000000000102_1:0')!
                    .record
            )
        const ir = whatsmeowAdapter.toCanonical(state)
        const ours = find(whatsmeowAdapter.fromCanonical(ir).senderKeys)
        const theirs = find(state.senderKeys)
        assert.equal(ours.SenderKeyStates.length, 2)
        const keys = (s: GoSenderKeys): unknown =>
            s.SenderKeyStates.map((x) => [x.KeyID, x.Keys ?? []])
        // derived again from the seed, and equal to what whatsmeow stored
        assert.ok(theirs.SenderKeyStates.some((x) => x.Keys?.length))
        assert.deepEqual(keys(ours), keys(theirs))
    })

    test('HyperMeow: status and post-quantum sessions have addresses of their own', () => {
        const base = state.sessions!.find((s) => s.addr === '900000000000102_1:0')!
        const input = {
            ...state,
            sessions: ['', '_status', '_pq'].map((x) => ({ ...base, addr: `${base.addr}${x}` }))
        }
        const ir = whatsmeowAdapter.toCanonical(input)
        assert.deepEqual(
            [...ir.sessions.keys()],
            ['900000000000102@lid:0', '900000000000102@lid:0#status', '900000000000102@lid:0#pq']
        )
        assert.deepEqual(
            whatsmeowAdapter.fromCanonical(ir).sessions?.map((s) => s.addr),
            input.sessions.map((s) => s.addr)
        )
        assert.deepEqual(Object.keys(snapshot.to('baileys', ir).keys.session ?? {}), [
            '900000000000102_1.0',
            '900000000000102_1.0_status'
        ])
    })
})
