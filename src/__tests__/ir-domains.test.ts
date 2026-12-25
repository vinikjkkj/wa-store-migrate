import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { snapshot } from '@api'
import { readWire, writeWire } from '@codec/protowire'
import { deriveMissingMessageKeys, deriveSessionMessageKey, messageKeySeeds } from '@codec/signal'
import { irAddressKey, parseIrAddressKey } from '@ir'
import { assertValidSnapshot } from '@ir/validate'
import { migrate } from '@migrate'

import { fb } from './fixtures.js'
import { STORE_NAMES, storeFixture } from './store-fixtures.js'

describe('IR', () => {
    test('address keys can be read back', () => {
        for (const addr of [
            { user: '900000000000102', device: 0, server: 'lid' },
            { user: '900000000000102', device: 7, server: 'lid', scope: 'status' },
            { user: '15550100102', device: 99, server: 'hosted', agent: 1 },
            { user: '15550100102', device: 0 }
        ] as const) {
            assert.deepEqual(parseIrAddressKey(irAddressKey(addr)), addr)
        }
        assert.throws(() => parseIrAddressKey('nonsense'), SyntaxError)
    })

    for (const name of STORE_NAMES) {
        test(`${name} survives the portable JSON`, () => {
            const { library, state } = storeFixture(name)
            const ir = snapshot.from(library, state)
            const text = JSON.stringify(snapshot.toJSON(ir))
            const back = snapshot.fromJSON(JSON.parse(text) as never)
            assert.equal(JSON.stringify(snapshot.toJSON(back)), text)
            assert.equal(back.lidMappings.size, ir.lidMappings.size)
            assert.deepEqual(back.kyberPreKeys, ir.kyberPreKeys)
            assert.deepEqual(back.identity, ir.identity)
            assertValidSnapshot(back)
        })
    }

    test('JSON written before lidMappings and kyberPreKeys existed is still read', () => {
        const { state } = storeFixture<'zapo'>('zapo-0.3.0')
        const old = { ...snapshot.toJSON(snapshot.from('zapo', state)) }
        delete old.lidMappings
        delete old.kyberPreKeys
        const ir = snapshot.fromJSON(old)
        assert.equal(ir.lidMappings.size, 0)
        assert.equal(ir.kyberPreKeys.size, 0)
    })

    test('sessions a library has no place for are reported', () => {
        const { state } = storeFixture<'baileys'>('baileys-7.3.1-sqlite')
        const dropped = (
            to: 'zapo' | 'whatsmeow' | 'hypermeow' | 'baileys',
            writeOptions?: never
        ): unknown =>
            migrate({ from: 'baileys', to, data: state, ...(writeOptions ? { writeOptions } : {}) })
                .losses.filter((l) => l.domain === 'sessions' && l.severity === 'drop')
                .map((l) => l.count)
        assert.deepEqual(dropped('zapo'), [1])
        assert.deepEqual(dropped('whatsmeow'), [1])
        assert.deepEqual(dropped('hypermeow'), [])
        assert.deepEqual(dropped('baileys'), [])
        assert.deepEqual(dropped('baileys', { targetVersion: '6' } as never), [1])
    })
})

describe('message-key seeds', () => {
    const key = (fields: Parameters<typeof writeWire>[0]): Uint8Array =>
        // RecordStructure { currentSession { receiverChains { messageKeys } } }
        [4, 7, 1].reduce((bytes, field) => writeWire([[field, bytes]]), writeWire(fields))

    test('derived keys are added next to a seed, once', () => {
        const seed = fb(5, 32)
        const record = deriveMissingMessageKeys(
            key([
                [1, 6n],
                [100, seed]
            ])
        )
        const { cipherKey, macKey, iv } = deriveSessionMessageKey(6, seed)
        assert.deepEqual(
            record,
            key([
                [1, 6n],
                [2, cipherKey],
                [3, macKey],
                [4, iv],
                [100, seed]
            ])
        )
        assert.deepEqual(deriveMissingMessageKeys(record), record)
        assert.deepEqual([...messageKeySeeds(record).values()], [seed])
    })

    test('unknown fields and malformed records are left alone', () => {
        const record = writeWire([
            [1, writeWire([[12, 1n]])],
            [102, 1n]
        ])
        assert.deepEqual(deriveMissingMessageKeys(record), record)
        const broken = new Uint8Array([0x0a, 0xff])
        assert.equal(readWire(broken), null)
        assert.equal(deriveMissingMessageKeys(broken), broken)
    })
})
