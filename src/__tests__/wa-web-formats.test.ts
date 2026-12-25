import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { proto } from 'zapo-js/proto'

import { waWebAdapter, type WaWebSnapshot } from '@adapters/wa-web'
import { decodeSenderKeyStates } from '@codec/signal'

import { fakeWaWebSnapshot, fb, pub33 } from './fixtures.js'

// Shapes from the WASignalSessions, WASignalGroupSession and
// WAWebSignalProtocolStore modules of WhatsApp Web, December 2026.
const session = {
    sessionVersion: 3,
    local: { regId: 1, pubKey: pub33(1) },
    remote: { regId: 2, pubKey: pub33(2) },
    rootKey: fb(3, 32),
    sendChain: {
        ratchetKey: { serializedPubKey: pub33(4), privateKey: fb(5, 32) },
        nextMsgIndex: 2,
        chainKey: fb(6, 32)
    },
    recvChains: [
        {
            ratchetPubKey: pub33(7),
            nextMsgIndex: 5,
            chainKey: fb(8, 32),
            unusedMsgKeys: [{ index: 3, cipherKey: fb(9, 32), macKey: fb(10, 32), iv: fb(11, 16) }]
        }
    ],
    initialExchangeInfo: null,
    prevSendChainHighestIndex: 1,
    prevSessions: [],
    aliceBaseKey: pub33(12)
}

const senderKeyState = (keyId: number): Record<string, unknown> => ({
    senderKeyId: keyId,
    senderKeyChainKey: { nextMsgIndex: 4, chainKey: fb(keyId, 32) },
    senderSigningKeyPublic: pub33(keyId),
    unusedMsgKeys: [{ iteration: 2, seed: fb(keyId, 50) }]
})

const input: WaWebSnapshot = {
    ...fakeWaWebSnapshot(),
    sessions: [
        { jid: '900000000000102@lid', device: 0, session },
        { jid: '900000000000102@lid_status', device: 0, session },
        { jid: '900000000000102@lid_pq', device: 0, session: { ...session, sessionVersion: 4 } }
    ],
    senderKeys: [
        {
            groupId: '120363000000000001@g.us',
            senderJid: '900000000000102@lid',
            senderDevice: 0,
            record: { senderKeyStates: [senderKeyState(1), senderKeyState(2)] }
        }
    ],
    contacts: [{ jid: '900000000000102@lid', phoneNumber: '15550100102@c.us', username: 'b' }]
}

describe('wa-web formats', () => {
    const ir = waWebAdapter.toCanonical(input)
    const out = waWebAdapter.fromCanonical(ir)

    test('status and post-quantum sessions stay apart from the ordinary one', () => {
        assert.deepEqual(
            [...ir.sessions.keys()],
            ['900000000000102@lid:0', '900000000000102@lid:0#status', '900000000000102@lid:0#pq']
        )
        assert.deepEqual(
            out.sessions?.map(({ jid }) => jid),
            input.sessions?.map(({ jid }) => jid)
        )
        const pq = proto.RecordStructure.decode(
            ir.sessions.get('900000000000102@lid:0#pq')!.record.proto
        )
        assert.equal(pq.currentSession?.sessionVersion, 4)
    })

    test('keys of skipped messages are kept', () => {
        const { currentSession } = proto.RecordStructure.decode(
            ir.sessions.get('900000000000102@lid:0')!.record.proto
        )
        const [key] = currentSession?.receiverChains?.[0]?.messageKeys ?? []
        assert.equal(key?.index, 3)
        assert.deepEqual(new Uint8Array(key.cipherKey!), fb(9, 32))
    })

    test('all sender-key states are kept, newest first', () => {
        const [row] = [...ir.senderKeys.values()]
        const states = decodeSenderKeyStates(row!.record.proto)
        assert.deepEqual(
            states.map((s) => s.keyId),
            [2, 1]
        )
        // WhatsApp Web refuses a record whose message seeds are not 50 bytes
        const written = decodeSenderKeyStates(out.senderKeys![0]!.record as Uint8Array)
        assert.ok(written.every((s) => s.messageKeys.every((k) => k.seed.length === 50)))
    })

    test('contacts carry the LID pair and the username', () => {
        assert.deepEqual(
            [...ir.lidMappings.values()],
            [{ lid: '900000000000102', pn: '15550100102' }]
        )
        assert.equal(out.contacts?.[0]?.username, 'b')
    })
})
