import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { hypermeowAdapter } from '@adapters/hypermeow'
import { whatsmeowAdapter } from '@adapters/whatsmeow'
import { snapshot } from '@api'
import type { WaSnapshot } from '@ir'
import { validateSnapshot } from '@ir/validate'
import { migrate } from '@migrate'

import { storeFixture } from './store-fixtures.js'

const B = '900000000000102_1:0'
const C = '900000000000103_1:7'

describe('HyperMeow formats', () => {
    const { state } = storeFixture<'hypermeow'>('hypermeow-2026-12')
    const ir = hypermeowAdapter.toCanonical(state)
    const addrs = (rows?: ReadonlyArray<{ addr: string }>): string[] =>
        (rows ?? []).map(({ addr }) => addr).sort()

    test('its own rows come out as they went in', () => {
        const out = hypermeowAdapter.fromCanonical(ir)
        assert.deepEqual(out.device, state.device)
        assert.deepEqual(out.kyberPreKeys, state.kyberPreKeys)
        assert.deepEqual(out.kyberState, state.kyberState)
        // an empty `first_name` is the same as none
        assert.deepEqual(
            out.contacts,
            state.contacts!.map(({ jid, fullName, pushName, username }) => ({
                jid,
                fullName,
                pushName,
                username
            }))
        )
        assert.deepEqual(addrs(out.sessions), addrs(state.sessions))
        assert.deepEqual(addrs(out.identities), addrs(state.identities))
    })

    test('status and post-quantum sessions stay apart from the ordinary one', () => {
        assert.deepEqual(
            addrs(state.sessions),
            ['15550100104:0', B, `${B}_pq`, C, `${C}_status`].sort()
        )
        for (const key of [
            '900000000000102@lid:0',
            '900000000000102@lid:0#pq',
            '900000000000103@lid:7',
            '900000000000103@lid:7#status'
        ]) {
            assert.ok(ir.sessions.has(key), key)
        }
        assert.deepEqual(Object.keys(snapshot.to('baileys', ir).keys.session ?? {}).sort(), [
            '15550100104.0',
            '900000000000102_1.0',
            '900000000000103_1.7',
            '900000000000103_1.7_status'
        ])
    })

    test('whatsmeow gets the ordinary sessions only, and the report says so', () => {
        const { data, losses } = migrate({ from: 'hypermeow', to: 'whatsmeow', data: state })
        assert.deepEqual(addrs(data.sessions), ['15550100104:0', B, C].sort())
        assert.deepEqual(
            losses.filter((l) => l.severity === 'drop').map((l) => [l.domain, l.count]),
            [
                ['kyberPreKeys', state.kyberPreKeys!.length],
                ['sessions', 2]
            ]
        )
    })

    test('a HyperMeow store read as whatsmeow keeps its session scopes', () => {
        const read = whatsmeowAdapter.toCanonical(state)
        assert.deepEqual([...read.sessions.keys()], [...ir.sessions.keys()])
    })

    test('without the Kyber keys HyperMeow is told to upload new ones', () => {
        const { data } = migrate({
            from: 'hypermeow',
            to: 'hypermeow',
            data: state,
            domains: ['sessions']
        })
        assert.equal(data.kyberPreKeys, undefined)
        assert.deepEqual(data.kyberState, { nextKeyId: 6, migrated: false })
        // from a library without such keys there is nothing to say
        const baileys = storeFixture<'baileys'>('baileys-7.3.1-sqlite').state
        const fresh = migrate({ from: 'baileys', to: 'hypermeow', data: baileys }).data
        assert.equal(fresh.kyberState, undefined)
    })

    test('the next Kyber id follows the keys when the source does not say', () => {
        const identity = { ...ir.identity, nextKyberPreKeyId: undefined }
        const out = hypermeowAdapter.fromCanonical({ ...ir, identity } as unknown as WaSnapshot)
        assert.equal(out.kyberState?.nextKeyId, 6)
    })

    test('a truncated Kyber key is reported', () => {
        const [id, key] = [...ir.kyberPreKeys][0]!
        const broken = { ...key, seed: key.seed.subarray(1) }
        const issues = validateSnapshot({ ...ir, kyberPreKeys: new Map([[id, broken]]) })
        assert.deepEqual(
            issues.map((i) => i.path),
            [`kyberPreKeys[${id}].seed`]
        )
    })
})
