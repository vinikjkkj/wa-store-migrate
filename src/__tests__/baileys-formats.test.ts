import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { proto } from 'zapo-js/proto'

import {
    baileysAdapter,
    type BaileysAuthSnapshot,
    baileysFileName,
    parseBaileysFileName
} from '@adapters/baileys'
import { baileysSessionToProto, protoToBaileysSession } from '@adapters/baileys/session'
import type { BaileysSerializedSessionRecord } from '@adapters/baileys/session-types'
import { snapshot } from '@api'
import { bufferJsonReplacer } from '@codec/buffer-json'
import { toBase64 } from '@codec/bytes'
import { decodeSenderKeyStates } from '@codec/signal'

import { fb, pub33 } from './fixtures.js'
import { storeFixture } from './store-fixtures.js'

const GROUP = '120363000000000001@g.us'

function rewrite(name: string, targetVersion?: '6' | '7'): BaileysAuthSnapshot {
    const { library, state } = storeFixture(name)
    return snapshot.to(
        'baileys',
        snapshot.from(library, state),
        targetVersion ? { targetVersion } : undefined
    )
}

describe('baileys file names', () => {
    // names Baileys 6.7.24 and 7.3.1 gave their files
    const cases = [
        ['pre-key-12.json', 'pre-key', '12'],
        ['session-900000000000102_1.0.json', 'session', '900000000000102_1.0'],
        ['session-900000000000103_1.7_status.json', 'session', '900000000000103_1.7_status'],
        ['identity-key-15550100104.0.json', 'identity-key', '15550100104.0'],
        ['app-state-sync-version-regular_high.json', 'app-state-sync-version', 'regular_high'],
        ['app-state-sync-key-AAAA__E4h+w==.json', 'app-state-sync-key', 'AAAA/E4h+w=='],
        [`sender-key-memory-${GROUP}.json`, 'sender-key-memory', GROUP],
        [
            `sender-key-${GROUP}--900000000000103_1--7.json`,
            'sender-key',
            `${GROUP}::900000000000103_1::7`
        ],
        [
            'sender-key-15550100199-1700000000@g.us--15550100102--0.json',
            'sender-key',
            '15550100199-1700000000@g.us::15550100102::0'
        ],
        ['lid-mapping-900000000000102_reverse.json', 'lid-mapping', '900000000000102_reverse'],
        ['device-list-900000000000102.json', 'device-list', '900000000000102'],
        ['tctoken-__index.json', 'tctoken', '__index'],
        ['tctoken-900000000000102@lid.json', 'tctoken', '900000000000102@lid']
    ] as const

    for (const [file, type, id] of cases) {
        test(file, () => {
            assert.deepEqual(parseBaileysFileName(file), { type, id })
            assert.equal(baileysFileName(type, id), file)
        })
    }

    test('everything else in the folder is ignored', () => {
        for (const file of ['creds.json', 'creds.json.bak', 'pre-key-1.json.tmp', 'notes.json']) {
            assert.equal(parseBaileysFileName(file), null)
        }
    })
})

describe('baileys reader', () => {
    test('6.x: LID users are recognised although their addresses do not say so', () => {
        const { state } = storeFixture<'baileys'>('baileys-6.7.24-lid')
        assert.ok(state.keys.session?.['900000000000102.0'])
        const ir = baileysAdapter.toCanonical(state)
        assert.ok(ir.sessions.has('900000000000102@lid:0'))
        assert.ok(ir.sessions.has('15550100104:0'))
        assert.ok(ir.senderKeys.has(`${GROUP}//900000000000103@lid:7`))
    })

    test('7.1+: rows that are libsignal protobufs instead of JSON', () => {
        const { state } = storeFixture<'baileys'>('baileys-7.3.1-sqlite')
        const ir = baileysAdapter.toCanonical(state)
        const native: BaileysAuthSnapshot = {
            creds: state.creds,
            keys: {
                ...state.keys,
                session: {
                    '900000000000102_1.0': ir.sessions.get('900000000000102@lid:0')!.record.proto
                },
                'sender-key': {
                    [`${GROUP}::900000000000102_1::0`]: ir.senderKeys.get(
                        `${GROUP}//900000000000102@lid:0`
                    )!.record.proto
                }
            }
        }
        const again = baileysAdapter.toCanonical(native)
        assert.deepEqual(
            again.sessions.get('900000000000102@lid:0'),
            ir.sessions.get('900000000000102@lid:0')
        )
        assert.deepEqual(
            again.senderKeys.get(`${GROUP}//900000000000102@lid:0`),
            ir.senderKeys.get(`${GROUP}//900000000000102@lid:0`)
        )
    })

    test('7.2+: status sessions and message secrets', () => {
        const { state } = storeFixture<'baileys'>('baileys-7.3.1-sqlite')
        const ir = baileysAdapter.toCanonical(state)
        assert.equal(ir.sessions.get('900000000000103@lid:7#status')?.address.scope, 'status')
        assert.ok(ir.sessions.has('900000000000103@lid:7'))
        assert.deepEqual(ir.messageSecrets.get('3EB0AABBCCDDEEFF'), {
            messageId: '3EB0AABBCCDDEEFF',
            chatJid: '900000000000102@lid',
            senderJid: '900000000000102@lid',
            secret: fb(9, 32),
            timestampS: 1765000000,
            expiresAtS: 1766000000
        })
    })

    test('older sender-key states are kept, newest first', () => {
        const { state } = storeFixture<'baileys'>('baileys-7.0.2')
        const row = baileysAdapter
            .toCanonical(state)
            .senderKeys.get(`${GROUP}//900000000000102@lid:0`)
        const states = decodeSenderKeyStates(row!.record.proto)
        assert.equal(states.length, 2)
        assert.equal(states[0]?.messageKeys.length, 0)
        assert.ok(states[1]!.messageKeys.length > 0)
    })

    test('the token index is not a token', () => {
        const { state } = storeFixture<'baileys'>('baileys-7.0.2')
        assert.ok(state.keys.tctoken?.__index)
        assert.deepEqual(
            [...baileysAdapter.toCanonical(state).privacyTokens.keys()],
            ['900000000000102@lid']
        )
    })

    test('an erased chain key is derived from the root key', () => {
        const chain = (key?: Uint8Array) => ({
            chainKey: { counter: 4, ...(key ? { key } : {}) },
            chainType: 2,
            messageKeys: key ? {} : { '3': fb(0x77, 32) }
        })
        const session = (rootKey: Uint8Array): BaileysSerializedSessionRecord => ({
            version: 'v1',
            _sessions: {
                x: {
                    registrationId: 2,
                    currentRatchet: {
                        ephemeralKeyPair: { pubKey: pub33(1), privKey: fb(2, 32) },
                        lastRemoteEphemeralKey: pub33(3),
                        previousCounter: 0,
                        rootKey
                    },
                    indexInfo: {
                        baseKey: pub33(4),
                        baseKeyType: 2,
                        closed: -1,
                        used: 1,
                        created: 1,
                        remoteIdentityKey: pub33(5)
                    },
                    _chains: { [toBase64(pub33(3))]: chain() }
                }
            }
        })
        const chainKeys = [fb(6, 32), fb(7, 32)].map((rootKey) => {
            const local = { regId: 1, identityPubKey: pub33(8) }
            const { currentSession } = proto.RecordStructure.decode(
                baileysSessionToProto(session(rootKey), local)
            )
            return [currentSession?.receiverChains?.[0], currentSession?.senderChain].map((c) =>
                toBase64(c!.chainKey!.key!)
            )
        })
        const all = chainKeys.flat()
        assert.equal(new Set(all).size, 4)
        assert.ok(!all.includes(toBase64(new Uint8Array(32))))
    })
})

describe('baileys writer', () => {
    test('session bytes are base64 text, the only form 7.1+ takes', () => {
        const { keys } = rewrite('whatsmeow-2026-12')
        const text = JSON.stringify(keys.session)
        assert.ok(!text.includes('Buffer'))
        for (const record of Object.values(keys.session ?? {})) {
            const { _sessions } = record as BaileysSerializedSessionRecord
            for (const entry of Object.values(_sessions)) {
                assert.equal(typeof entry?.currentRatchet.rootKey, 'string')
                assert.equal(typeof entry?.currentRatchet.ephemeralKeyPair.privKey, 'string')
            }
        }
    })

    test('bytes inside sender keys are base64 text, the only form 7.0.x takes', () => {
        const { keys } = rewrite('whatsapp-rust-0.9.0')
        const row = keys['sender-key']?.[`${GROUP}::900000000000102_1::0`] as Uint8Array
        const states = JSON.parse(Buffer.from(row).toString()) as Array<{
            senderChainKey: { seed: { type: string; data: unknown } }
        }>
        assert.equal(states.length, 2)
        for (const { senderChainKey } of states) {
            assert.equal(senderChainKey.seed.type, 'Buffer')
            assert.equal(typeof senderChainKey.seed.data, 'string')
        }
    })

    test('the replacer turns Buffers into base64 as well', () => {
        assert.equal(
            JSON.stringify({ key: Buffer.from([1, 2, 3]) }, bufferJsonReplacer),
            '{"key":{"type":"Buffer","data":"AQID"}}'
        )
    })

    test('targetVersion picks the address form and the record types', () => {
        const v7 = rewrite('zapo-1.14.0').keys
        assert.ok(v7.session?.['900000000000102_1.0'])
        assert.ok(v7['sender-key']?.[`${GROUP}::900000000000103_1::7`])
        assert.deepEqual(v7['lid-mapping'], {
            '15550100102': '900000000000102',
            '900000000000102_reverse': '15550100102'
        })
        assert.deepEqual(v7['device-list']?.['900000000000102'], ['0', '3', '5'])
        assert.deepEqual(Object.keys(v7.tctoken ?? {}), ['900000000000102@lid', '__index'])

        const v6 = rewrite('zapo-1.14.0', '6').keys
        assert.ok(v6.session?.['900000000000102.0'])
        assert.ok(v6['sender-key']?.[`${GROUP}::900000000000103::7`])
        for (const type of ['lid-mapping', 'device-list', 'tctoken', 'identity-key'] as const) {
            assert.equal(v6[type], undefined)
        }
    })

    test('creds name our own identity and the app-state key to use', () => {
        const { creds } = rewrite('whatsmeow-2026-12')
        assert.equal(creds.myAppStateKeyId, 'AAMAAE4i')
        assert.equal(creds.signedIdentityKey.public.length, 32)
        assert.equal(creds.registered, true)
        assert.ok(creds.signalIdentities?.every(({ identifier }) => identifier.deviceId === 0))
        assert.deepEqual(
            creds.signalIdentities?.map(({ identifier }) => identifier.name),
            ['900000000000101:3@lid']
        )
    })

    test('no receiver chain for a signed pre-key nobody sends on', () => {
        // `c` never answered, so its ratchet key is still its signed pre-key
        const { keys } = rewrite('whatsmeow-2026-12')
        const record = keys.session?.['900000000000103_1.7'] as BaileysSerializedSessionRecord
        const [entry] = Object.values(record._sessions)
        assert.ok(entry?.pendingPreKey)
        assert.deepEqual(
            Object.values(entry._chains).map((c) => c?.chainType),
            [1]
        )
        assert.notEqual(
            entry.currentRatchet.lastRemoteEphemeralKey,
            entry.currentRatchet.ephemeralKeyPair.pubKey
        )
    })

    test('7.1+ needs the ratchet key of a contact that never answered', () => {
        // 6.x keeps it in this field only; the chain list has our own chain
        const { state } = storeFixture<'baileys'>('baileys-6.7.24-lid')
        const id = '900000000000103.7'
        const before = Object.values(
            (state.keys.session![id] as BaileysSerializedSessionRecord)._sessions
        )[0]!
        const after = Object.values(
            (
                rewrite('baileys-6.7.24-lid').keys.session![
                    '900000000000103_1.7'
                ] as BaileysSerializedSessionRecord
            )._sessions
        )[0]!
        assert.ok(before.pendingPreKey)
        assert.equal(
            after.currentRatchet.lastRemoteEphemeralKey,
            before.currentRatchet.lastRemoteEphemeralKey
        )
        assert.deepEqual(after._chains, before._chains)
    })

    test('skipped messages survive when the source has their seeds', () => {
        const count = (record: BaileysSerializedSessionRecord): number =>
            Object.values(record._sessions)
                .flatMap((entry) => Object.values(entry?._chains ?? {}))
                .reduce((n, chain) => n + Object.keys(chain?.messageKeys ?? {}).length, 0)
        const { state } = storeFixture<'baileys'>('baileys-7.0.2')
        const before = state.keys.session?.['900000000000102_1.0'] as BaileysSerializedSessionRecord
        const ir = baileysAdapter.toCanonical(state)
        const { proto: bytes } = ir.sessions.get('900000000000102@lid:0')!.record
        assert.ok(count(before) > 0)
        assert.equal(count(protoToBaileysSession(bytes)), count(before))
    })
})
