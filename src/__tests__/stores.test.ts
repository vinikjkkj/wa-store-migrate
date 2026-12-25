import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { snapshot } from '@api'
import { bufferJsonReplacer, coerceBufferJson } from '@codec/buffer-json'
import { toBase64 } from '@codec/bytes'
import type { LibId, WaSnapshot } from '@ir'
import { assertValidSnapshot } from '@ir/validate'

import { STORE_NAMES, type StoreFixture, storeFixture } from './store-fixtures.js'
import { splitSenderKeyStates, ZapoClient } from './zapo-client.js'

const TARGETS: ReadonlyArray<{ lib: LibId; options?: { readonly targetVersion: string } }> = [
    { lib: 'baileys' },
    { lib: 'baileys', options: { targetVersion: '6' } },
    { lib: 'whatsmeow' },
    { lib: 'hypermeow' },
    { lib: 'whatsapp-rust' },
    { lib: 'whatsapp-rust', options: { targetVersion: '0.7' } },
    { lib: 'wa-web' },
    { lib: 'zapo' }
]

function read(lib: LibId, state: unknown): WaSnapshot {
    return snapshot.from(lib, state as never)
}

/** Kinds of pending messages that `ir` cannot decrypt. */
async function unreadable(fixture: StoreFixture, ir: WaSnapshot): Promise<string[]> {
    const client = await ZapoClient.open(ir)
    const groupClients = await Promise.all(splitSenderKeyStates(ir).map((s) => ZapoClient.open(s)))
    const failed = new Set<string>()
    for (const m of fixture.pending) {
        // the client only opens ordinary sessions; the others are tested per library
        if (m.scope) continue
        const from = fixture.ids[m.from]
        const attempts = m.group
            ? groupClients.map((c) => () => c.decryptGroup(m.group!, from, m.ct))
            : [() => client.decrypt(from, { type: m.type!, ct: m.ct })]
        let text: string | undefined
        for (const attempt of attempts) {
            try {
                text = await attempt()
                break
            } catch {
                // the next sender-key state may have the key
            }
        }
        if (text !== m.plain) failed.add(m.kind)
    }
    return [...failed].sort()
}

// What the formats cannot hold, see "Limits" in the README.
function expectedLoss(source: LibId, version: string, target?: LibId): string[] {
    const lost: string[] = []
    if (source === 'zapo' || target === 'zapo') lost.push('group-old-state', 'group-skipped')
    const keepsSeeds =
        source === 'baileys' || (source === 'whatsapp-rust' && !version.startsWith('0.6.'))
    if (target === 'baileys' && !keepsSeeds) lost.push('skipped')
    return lost.sort()
}

for (const name of STORE_NAMES) {
    const fixture = storeFixture(name)
    const { library, version, ids } = fixture

    describe(`state written by ${name}`, () => {
        const ir = read(library, fixture.state)

        test('is a valid snapshot', () => {
            assertValidSnapshot(ir)
            assert.equal(ir.identity.meJid, '15550100101:3@s.whatsapp.net')
            assert.ok(ir.preKeys.size >= 3)
            for (const id of [ids.b, ids.c]) {
                const [user, device = '0'] = id.split('@')[0]!.split(':')
                const session = [...ir.sessions.values()].find(
                    ({ address }) => address.user === user
                )
                assert.equal(session?.address.device, Number(device))
                assert.equal(session?.address.server, 'lid')
            }
        })

        test('keeps app state, tokens and LID pairs', () => {
            const key = ir.appStateSyncKeys.get('AAMAAE4h')
            assert.equal(toBase64(key!.keyData), toBase64(new Uint8Array(32).fill(1)))
            assert.equal(key?.timestamp, 1765000000000)
            assert.deepEqual(
                {
                    ...key?.fingerprint,
                    deviceIndexes: [...(key?.fingerprint?.deviceIndexes ?? [])]
                },
                { rawId: 77, currentIndex: 1, deviceIndexes: [0, 1, 3] }
            )
            const collection = ir.appStateVersions.get('regular_high')
            assert.equal(collection?.version, 12)
            assert.equal(collection?.indexValueMap.size, 2)

            if (library === 'baileys' && version.startsWith('6.')) return // has neither
            const token = ir.privacyTokens.get('900000000000102@lid')
            assert.equal(token?.token?.length, 20)
            assert.equal(token?.timestampMs, 1765000000000)
            assert.equal(token?.senderTimestampMs, 1764999950000)
            assert.equal(ir.lidMappings.get('900000000000102')?.pn, '15550100102')
        })

        test('decrypts the messages that were on their way', async () => {
            assert.deepEqual(await unreadable(fixture, ir), expectedLoss(library, version))
        })

        for (const { lib, options } of TARGETS) {
            const label = options ? `${lib} (${options.targetVersion})` : lib
            test(`decrypts them after a detour through ${label}`, async () => {
                const written = JSON.stringify(
                    snapshot.to(lib, ir, options as never),
                    bufferJsonReplacer
                )
                const back = read(lib, coerceBufferJson(JSON.parse(written)))
                assert.deepEqual(
                    await unreadable(fixture, back),
                    expectedLoss(library, version, lib)
                )
                assert.equal(back.preKeys.size, ir.preKeys.size)
                assert.equal(back.identity.registrationId, ir.identity.registrationId)
            })
        }

        test('both sides keep talking', async () => {
            const a = await ZapoClient.open(ir)
            const b = await ZapoClient.open(read(library, fixture.peer))
            for (const text of ['one', 'two']) {
                assert.equal(await b.decrypt(ids.a, await a.encrypt(ids.b, text)), text)
                assert.equal(await a.decrypt(ids.b, await b.encrypt(ids.a, text)), text)
            }
        })
    })
}
