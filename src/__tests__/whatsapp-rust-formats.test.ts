import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { proto } from 'zapo-js/proto'

import { whatsappRustAdapter, type WhatsappRustSnapshot } from '@adapters/whatsapp-rust'
import {
    decodeStateData,
    decodeSyncKeyData,
    encodeStateData,
    encodeSyncKeyData
} from '@adapters/whatsapp-rust/wire'
import { snapshot } from '@api'
import { decodeSenderKeyStates } from '@codec/signal'

import { fb } from './fixtures.js'
import { STORE_NAMES, storeFixture } from './store-fixtures.js'

const GROUP = '120363000000000001@g.us'
const RUST = STORE_NAMES.filter((name) => name.startsWith('whatsapp-rust'))

function rewrite(name: string, targetVersion?: '0.6' | '0.7'): WhatsappRustSnapshot {
    const { library, state } = storeFixture(name)
    return snapshot.to(
        'whatsapp-rust',
        snapshot.from(library, state),
        targetVersion ? { targetVersion } : undefined
    )
}

function sorted(values: Iterable<string>): string[] {
    return [...values].sort()
}

for (const name of RUST) {
    const { state, version } = storeFixture<'whatsapp-rust'>(name)
    const targetVersion = version.startsWith('0.6.') ? '0.6' : '0.7'
    const out = rewrite(name, targetVersion)

    describe(`${name}: written rows match the ones rust wrote`, () => {
        test('addresses', () => {
            for (const table of ['sessions', 'identities', 'senderKeys'] as const) {
                const ours = new Set(out[table]?.map(({ address }) => address))
                for (const { address } of state[table] ?? []) {
                    assert.ok(ours.has(address), `${table}: ${address}`)
                }
            }
            assert.ok(out.sessions?.some(({ address }) => address === '15550100104@c.us.0'))
        })

        test('pre-keys', () => {
            const records = (rows: ReadonlyArray<{ record?: Uint8Array }>): string[] =>
                sorted(rows.map(({ record }) => Buffer.from(record!).toString('hex')))
            assert.deepEqual(records(out.preKeys!), records(state.preKeys as never))
            // 0.6 takes the public key without its type byte only
            for (const { record } of out.preKeys ?? []) {
                const { publicKey } = proto.PreKeyRecordStructure.decode(record!)
                assert.equal(publicKey?.length, 32)
            }
        })

        test('app state', () => {
            // on input `keyData` is the whole column
            assert.deepEqual(
                sorted(out.appStateKeys!.map((k) => Buffer.from(k.record!).toString('hex'))),
                sorted(state.appStateKeys!.map((k) => Buffer.from(k.keyData).toString('hex')))
            )
            assert.deepEqual(
                out.appStateVersions?.map((v) => Buffer.from(v.stateData)),
                state.appStateVersions?.map((v) => Buffer.from(v.stateData))
            )
        })

        test('tokens, devices and secrets', () => {
            assert.deepEqual(out.tcTokens, state.tcTokens)
            assert.equal(out.tcTokens?.[0]?.jid, '900000000000102')
            const ids = (rows: WhatsappRustSnapshot['deviceRegistry']): unknown =>
                rows?.map((r) =>
                    (JSON.parse(r.devicesJson) as Array<{ device_id: number }>).map(
                        ({ device_id }) => device_id
                    )
                )
            assert.deepEqual(ids(out.deviceRegistry), ids(state.deviceRegistry))
            assert.equal(out.deviceRegistry?.[0]?.userId, '900000000000102')
            if (state.msgSecrets) {
                const { chat, sender, msgId, secret } = out.msgSecrets![0]!
                assert.deepEqual([{ chat, sender, msgId, secret }], state.msgSecrets)
            }
        })
    })
}

describe('whatsapp-rust adapter', () => {
    test('0.8+ stores the seeds of skipped messages only; the IR has the keys as well', () => {
        const { state } = storeFixture<'whatsapp-rust'>('whatsapp-rust-0.9.0')
        const keys = (record: Uint8Array): proto.SessionStructure.Chain.IMessageKey[] =>
            (proto.RecordStructure.decode(record).currentSession?.receiverChains ?? []).flatMap(
                (c) => c.messageKeys ?? []
            )
        const row = state.sessions!.find(({ address }) => address === '900000000000102@lid.0')!
        const ir = whatsappRustAdapter.toCanonical(state)
        const derived = keys(ir.sessions.get('900000000000102@lid:0')!.record.proto)
        assert.ok(keys(row.record).every((k) => !k.cipherKey?.length))
        assert.ok(derived.length > 0)
        assert.ok(derived.every((k) => k.cipherKey?.length === 32 && k.iv?.length === 16))
    })

    test('group keys: one row per device, plus one with all devices of a person', () => {
        const { state } = storeFixture<'zapo'>('zapo-1.14.0')
        const ir = snapshot.from('zapo', state)
        const rows = new Map(
            snapshot.to('whatsapp-rust', ir).senderKeys?.map((r) => [r.address, r.record])
        )
        const device = rows.get(`${GROUP}:900000000000103:7@lid.0`)
        const person = rows.get(`${GROUP}:900000000000103@lid.0`)
        assert.ok(device && person)
        assert.equal(
            decodeSenderKeyStates(person)[0]?.keyId,
            decodeSenderKeyStates(device)[0]?.keyId
        )
        // our own key is stored for our device only
        assert.ok(rows.has(`${GROUP}:900000000000101:3@lid.0`))
        assert.ok(!rows.has(`${GROUP}:900000000000101@lid.0`))
    })

    test('sender_key_devices are the devices that have our key, not the senders', () => {
        const { state } = storeFixture<'baileys'>('baileys-7.0.2')
        const keys = {
            ...state.keys,
            'sender-key-memory': { [GROUP]: { '900000000000102:5@lid': true } }
        }
        const ir = snapshot.from('baileys', { creds: state.creds, keys })
        const out = snapshot.to('whatsapp-rust', ir)
        assert.deepEqual(out.senderKeyDevices, [
            { groupJid: GROUP, deviceJid: '900000000000102:5@lid', hasKey: true }
        ])
        const back = snapshot.to('baileys', snapshot.from('whatsapp-rust', out))
        assert.deepEqual(back.keys['sender-key-memory'], keys['sender-key-memory'])
    })

    test('a token is filed under the LID when only the phone number was known', () => {
        const { state } = storeFixture<'zapo'>('zapo-1.14.0')
        const ir = snapshot.from('zapo', state)
        const jid = '15550100102@s.whatsapp.net'
        const token = { jid, token: fb(1, 8), timestampMs: 5000 }
        const { tcTokens } = snapshot.to('whatsapp-rust', {
            ...ir,
            privacyTokens: new Map([[jid, token]])
        })
        assert.deepEqual(tcTokens, [{ jid: '900000000000102', token: fb(1, 8), tokenTimestamp: 5 }])
    })

    test('snapshots made by wa-store-migrate 0.1.2 are still read', () => {
        const { state } = storeFixture<'whatsapp-rust'>('whatsapp-rust-0.6.0')
        const ir = whatsappRustAdapter.toCanonical({
            ...state,
            preKeys: [
                { keyId: 9, keyPair: { pubKey: fb(1, 32), privKey: fb(2, 32) }, uploaded: true }
            ],
            sessions: state.sessions!.map((s) => ({
                ...s,
                address: s.address.replace('@c.us', '@s.whatsapp.net')
            })),
            appStateKeys: [{ keyId: fb(3, 6), keyData: fb(4, 32), timestamp: 7 }],
            deviceRegistry: [
                {
                    userJid: '15550100104@s.whatsapp.net',
                    devicesJson: '[{"id":0},{"id":2}]',
                    timestamp: 1
                }
            ]
        })
        assert.deepEqual(ir.preKeys.get(9)?.keyPair.privKey, fb(2, 32))
        assert.equal(
            [...ir.sessions.values()].filter((s) => s.address.user === '15550100104').length,
            1
        )
        assert.deepEqual([...ir.appStateSyncKeys.values()][0]?.keyData, fb(4, 32))
        assert.deepEqual(ir.deviceLists.get('15550100104@s.whatsapp.net')?.deviceJids, [
            '15550100104@s.whatsapp.net',
            '15550100104:2@s.whatsapp.net'
        ])
    })
})

describe('whatsapp-rust blobs', () => {
    for (const format of ['bincode', 'protobuf'] as const) {
        test(`${format} hash state`, () => {
            const bytes = encodeStateData({ version: 300, hash: fb(9, 128) }, format)
            const back = decodeStateData(bytes)
            assert.equal(back?.version, 300)
            assert.deepEqual(back?.hash, fb(9, 128))
        })

        test(`${format} sync key`, () => {
            const key = { keyData: fb(8, 32), fingerprint: fb(7, 9), timestamp: 1765000000000 }
            assert.deepEqual(decodeSyncKeyData(encodeSyncKeyData(key, format)), key)
        })
    }

    test('a bare 32-byte key is not a blob', () => {
        assert.equal(decodeSyncKeyData(fb(8, 32)), null)
    })
})
