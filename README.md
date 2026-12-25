# wa-store-migrate

Universal store migrator for WhatsApp libraries. Convert auth+session state
between **zapo**, **baileys**, **whatsmeow**, **hypermeow**, **wa-web**, and **whatsapp-rust**
without re-pairing — every direction, no I/O.

## Why

Switching WhatsApp libs (or shipping a tool that consumes them all) means
mapping between incompatible serialization shapes — different field names,
different libsignal session formats, different on-disk layouts. This library
collapses that work into:

```
sourceLib → IR (canonical snapshot) → destinationLib
```

You read your auth state into the source adapter's shape, call `migrate()`, and
write the result wherever your destination lib expects. No filesystem access,
no encryption keys handled internally, no global side effects. Pure conversion.

## Install

```sh
npm i wa-store-migrate
```

## Quick start

```ts
import { snapshot } from 'wa-store-migrate'

// 1. Build the source-shaped object (see Recipes below for per-lib readers)
const baileysAuth = await readBaileysAuthState('.auth/baileys')

// 2. Convert: source-lib → IR → destination-lib
const zapoData = snapshot.to('zapo', snapshot.from('baileys', baileysAuth))

// 3. Persist to your destination store (see Recipes below for per-lib writers)
await writeZapoSnapshot('.auth/zapo.sqlite', zapoData)
```

Need a loss report? Use `migrate` instead — same inputs, returns
`{ data, snapshot, losses }`:

```ts
import { migrate } from 'wa-store-migrate'

const { data, losses } = migrate({ from: 'baileys', to: 'zapo', data: baileysAuth })
```

Both `'baileys' | 'zapo' | 'whatsmeow' | 'hypermeow' | 'wa-web' | 'whatsapp-rust'` strings
and the adapter objects (`baileysAdapter`, etc.) are accepted everywhere.

## Library versions

Reading needs no configuration. The adapters recognise every format below from
the data itself.

| Library         | Versions                                                         |
| --------------- | ---------------------------------------------------------------- |
| `baileys`       | 6.7.21 to 6.7.24, 7.0.0-rc.9 to 7.3.1                            |
| `whatsmeow`     | schema v11 to v16 (May to December 2026)                         |
| `hypermeow`     | schema up to v22 (December 2026)                                 |
| `whatsapp-rust` | 0.6 to 0.9                                                       |
| `zapo`          | `zapo-js` 0.3 to 1.14                                            |
| `wa-web`        | IndexedDB layout of December 2026, and the older one of May 2026 |

Two libraries changed their format in a way that one output cannot serve all
versions. For those, say which version will open the result:

```ts
snapshot.to('baileys', ir, { targetVersion: '6' })
snapshot.to('whatsapp-rust', ir, { targetVersion: '0.7' })

// the same with migrate()
migrate({ from: 'zapo', to: 'baileys', data, writeOptions: { targetVersion: '6' } })
```

| Library         | `targetVersion`   | Use it for                                                         |
| --------------- | ----------------- | ------------------------------------------------------------------ |
| `baileys`       | `'7'` (default)   | 7.0.0-rc.9 and later                                               |
|                 | `'6'`             | 6.7.x. Contacts with a LID are filed under the name 6.x looks for. |
| `whatsapp-rust` | `'0.6'` (default) | 0.6. App-state blobs are bincode.                                  |
|                 | `'0.7'`           | 0.7 and later. App-state blobs are protobuf.                       |

If you pick the wrong one for whatsapp-rust it ignores the app-state rows and
syncs that state again. If you pick the wrong one for Baileys 6.x it does not
find the sessions of LID contacts.

## Working with the IR directly (custom storage backends)

If your auth state lives in MySQL / Postgres / Redis / MongoDB instead of one
of the supported libs' default formats, the **IR (`WaSnapshot`)** is your
interface. Read your store, build an IR, hand it to any adapter.

```ts
import { snapshot } from 'wa-store-migrate'

// MySQL → IR JSON → write to your DB
const ir = snapshot.from('baileys', state)
await redis.set(`wa:${userId}`, JSON.stringify(snapshot.toJSON(ir)))

// Read from your DB → IR → any destination lib
const ir2 = snapshot.fromJSON(JSON.parse(await redis.get(`wa:${userId}`)))
const zapoData = snapshot.to('zapo', ir2)

// Or construct IR from scratch (e.g. mapping arbitrary DB rows).
// `source` tags the IR with the LibId whose shape your data matches —
// it's diagnostic only (loss reports use the adapter, not this field).
const built = snapshot
    .build({ source: 'baileys', identity, signedPreKey })
    .addSessions(rows.map((r) => ({ address: r.addr, record: { proto: r.bytes } })))
    .addPreKeys(preKeyRows)
    .build()
```

`snapshot.toJSON()` produces a portable, JSON-serializable form (no Map,
no Uint8Array — Maps become `[key, value]` pairs, bytes become base64
strings). Stable across versions via `schemaVersion`. See
[`docs/IR.md`](docs/IR.md) for the full spec.

### Cross-language consumers (Go / Rust)

`docs/IR.md` is the contract for non-TS readers. A Go/Rust service can
read the JSON produced by `snapshot.toJSON()` directly:

```ts
// Node: serialize to portable IR JSON
const ir = snapshot.from('baileys', state)
fs.writeFileSync('ir.json', JSON.stringify(snapshot.toJSON(ir)))
```

```go
// Go: declare structs matching docs/IR.md and decode
var ir IRSnapshot
json.Unmarshal(data, &ir)
// ...populate your store
```

## Recipes

Each lib needs a **read** function (lib-specific store → adapter input shape)
and a **write** function (adapter output shape → lib-specific store). The
adapter itself is `migrate({ from, to, data })`. Below are minimal
implementations of both sides for every supported lib.

### baileys

**Read** — multi-file auth state (the format `useMultiFileAuthState` produces):

```ts
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { bufferJsonReviver, parseBaileysFileName, type BaileysAuthSnapshot } from 'wa-store-migrate'

function readBaileysMultiFile(dir: string): BaileysAuthSnapshot {
    const read = (file: string) =>
        JSON.parse(readFileSync(join(dir, file), 'utf-8'), bufferJsonReviver)
    const keys: Record<string, Record<string, unknown>> = {}
    for (const file of readdirSync(dir)) {
        // null for creds.json, the .bak and .tmp files of 7.1+ and unknown types
        const name = parseBaileysFileName(file)
        if (name) (keys[name.type] ??= {})[name.id] = read(file)
    }
    return { creds: read('creds.json'), keys: keys as never }
}
```

Do not undo the file names with a regular expression. Baileys replaces `:` with
`-` and `/` with `__`, but some ids contain a `-` of their own, such as the
ids of old groups (`<phone>-<timestamp>@g.us`).

**Read** from `useSqliteAuthState` (7.1+). Both tables hold the same JSON as the
files:

```ts
import Database from 'better-sqlite3'
import { bufferJsonReviver, type BaileysAuthSnapshot } from 'wa-store-migrate'

function readBaileysSqlite(dbPath: string): BaileysAuthSnapshot {
    const db = new Database(dbPath, { readonly: true })
    const { value } = db.prepare('SELECT value FROM creds').get() as { value: string }
    const keys: Record<string, Record<string, unknown>> = {}
    const rows = db.prepare('SELECT type, id, value FROM signal_keys').all() as {
        type: string
        id: string
        value: string
    }[]
    for (const row of rows) {
        ;(keys[row.type] ??= {})[row.id] = JSON.parse(row.value, bufferJsonReviver)
    }
    return { creds: JSON.parse(value, bufferJsonReviver), keys: keys as never }
}
```

With your own `SignalKeyStore`, pass what it returns. Session and sender-key
values may be the JSON objects, or bytes.

**Write** back to a multi-file dir consumable by `useMultiFileAuthState`:

```ts
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
    baileysFileName,
    bufferJsonReplacer,
    type BaileysAuthSnapshot,
    type BaileysKeyType
} from 'wa-store-migrate'

function writeBaileysMultiFile(dir: string, out: BaileysAuthSnapshot): void {
    const write = (file: string, value: unknown) =>
        writeFileSync(join(dir, file), JSON.stringify(value, bufferJsonReplacer), 'utf-8')
    mkdirSync(dir, { recursive: true })
    write('creds.json', out.creds)
    for (const [type, records] of Object.entries(out.keys)) {
        for (const [id, value] of Object.entries(records ?? {})) {
            if (value) write(baileysFileName(type as BaileysKeyType, id), value)
        }
    }
}
```

Or let Baileys do it, which works for every auth state:
`Object.assign(state.creds, out.creds)`, `await saveCreds()` and
`await state.keys.set(out.keys)`.

Full example: [`examples/wa-web-to-baileys.ts`](examples/wa-web-to-baileys.ts)

### zapo

**Read** — `WaStore`'s contract is by-key (`getPreKeyById`, `getSession`, …) with no
bulk iterator, so build a `ZapoStoreSnapshot` by querying the underlying storage
directly. The sqlite layout lives in `@zapo-js/store-sqlite`; see
[`examples/chain-zapo-to-whatsmeow.ts`](examples/chain-zapo-to-whatsmeow.ts) for a
working reader that decodes session/sender-key blobs via
`decodeSignalSessionRecord` / `decodeSenderKeyRecord` from `zapo-js/signal`.

**Write** — push into a fresh sqlite-backed `WaStore`:

```ts
import { createSqliteStore } from '@zapo-js/store-sqlite'
import { createStore } from 'zapo-js'
import type { ZapoStoreSnapshot } from 'wa-store-migrate'

async function writeZapoStore(
    sqlitePath: string,
    sessionId: string,
    data: ZapoStoreSnapshot
): Promise<void> {
    const store = createStore({
        backends: { sqlite: createSqliteStore({ path: sqlitePath, driver: 'auto' }) },
        providers: {
            auth: 'sqlite',
            signal: 'sqlite',
            preKey: 'sqlite',
            session: 'sqlite',
            identity: 'sqlite',
            senderKey: 'sqlite',
            appState: 'sqlite',
            messages: 'sqlite',
            threads: 'sqlite',
            contacts: 'sqlite',
            privacyToken: 'sqlite'
        },
        cacheProviders: { deviceList: 'sqlite', messageSecret: 'sqlite' }
    })
    const s = store.session(sessionId)
    await s.auth.save(data.credentials)
    await s.signal.setRegistrationInfo(data.credentials.registrationInfo)
    await s.signal.setSignedPreKey(data.credentials.signedPreKey)
    for (const k of data.preKeys ?? []) await s.preKey.putPreKey(k)
    if (data.identities?.length) {
        await s.identity.setRemoteIdentities(
            data.identities.map((i) => ({ address: i.address, identityKey: i.identityKey }))
        )
    }
    if (data.sessions) {
        await s.session.setSessionsBatch(
            data.sessions.map((x) => ({ address: x.address, session: x.record as never }))
        )
    }
    for (const sk of data.senderKeys ?? []) {
        await s.senderKey.upsertSenderKey(sk.record as never)
    }
    if (data.appState) {
        await s.appState.upsertSyncKeys(data.appState.keys as never)
        await s.appState.setCollectionStates(
            Object.entries(data.appState.collections).map(([collection, c]) => ({
                collection: collection as never,
                version: c.version,
                hash: c.hash,
                indexValueMap: new Map(Object.entries(c.indexValueMap))
            }))
        )
    }
    if (data.privacyTokens?.length) await s.privacyToken.upsertBatch(data.privacyTokens)
    if (data.deviceLists?.length) await s.deviceList.upsertUserDevicesBatch(data.deviceLists)
    if (data.contacts?.length) await s.contacts.upsertBatch(data.contacts)
    if (data.messageSecrets?.length) {
        await s.messageSecret.setBatch(
            data.messageSecrets.map(({ messageId, secret, senderJid }) => ({
                messageId,
                entry: { secret, senderJid }
            }))
        )
    }
}
```

The contacts matter even if you do not show them: zapo 1.x stores which LID
belongs to which phone number there.

Full example: [`examples/wa-web-to-zapo.ts`](examples/wa-web-to-zapo.ts)

### whatsmeow

The Go side reads/writes whatsmeow's sqlstore; the Node side handles the
conversion. Bytes in the JSON crossing the boundary are **raw base64 strings**
(matches `base64.StdEncoding.DecodeString` in Go), NOT the `{type:'Buffer'}`
shape baileys uses. The `snapshot.toJSON('whatsmeow', ir)` overload handles
the encoding; reading back needs to base64-decode every leaf.

**Read** — dump from a running whatsmeow bot. Build a Go helper that emits
the `WhatsmeowSnapshot` shape (see `examples/whatsmeow-runner/main.go` for
the field mapping it uses on the import side — invert it for export):

```go
// Sketch — implement `keyPair`/`signedPreKey`/`account` against your sqlstore.
import "encoding/base64"
import "encoding/json"

func DumpDevice(client *whatsmeow.Client) ([]byte, error) {
    d := client.Store
    return json.Marshal(map[string]any{
        "device": map[string]any{
            "noiseKey":       keyPair(d.NoiseKey),
            "identityKey":    keyPair(d.IdentityKey),
            "signedPreKey":   signedPreKey(d.SignedPreKey),
            "registrationId": d.RegistrationID,
            "advSecretKey":   base64.StdEncoding.EncodeToString(d.AdvSecretKey),
            "account":        account(d.Account),
            "meJid":          d.ID.String(),
            "meLid":          d.LID.String(),
            "lidMigrationTs": d.LIDMigrationTimestamp,
            // "nctSalt": the row of whatsmeow_nct_salt
        },
        // sessions/sender-keys: read from sqlstore as raw bytes, then
        // base64-encode for the JSON wire.
        // "lidMappings": the rows of whatsmeow_lid_map. Do not leave them out:
        // sessions are filed under LIDs, and this says whose they are.
    })
}
```

[`examples/chain-whatsmeow-to-rust.ts`](examples/chain-whatsmeow-to-rust.ts) reads
every table from whatsmeow's sqlite file in Node instead, without Go.

On the Node side, decode the base64 byte fields back to `Uint8Array`:

```ts
import { readFileSync } from 'node:fs'
import type { WhatsmeowSnapshot } from 'wa-store-migrate'

// every other string is a JID, a name or an id
const BYTES = new Set(
    (
        'pubKey privKey signature advSecretKey details accountSignatureKey accountSignature ' +
        'deviceSignature nctSalt identityKey session record keyId keyData fingerprint hash ' +
        'indexMac valueMac token key seed'
    ).split(' ')
)

function decodeBytes(value: unknown, name = ''): unknown {
    if (typeof value === 'string') {
        return BYTES.has(name) ? new Uint8Array(Buffer.from(value, 'base64')) : value
    }
    if (Array.isArray(value)) return value.map((v) => decodeBytes(v))
    if (value === null || typeof value !== 'object') return value
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, decodeBytes(v, k)]))
}

const raw = JSON.parse(readFileSync(jsonPath, 'utf-8'))
const dump = decodeBytes(raw) as WhatsmeowSnapshot
```

If you instead persisted via `snapshot.toJSON(ir)` (lib-agnostic IR JSON),
use `snapshot.fromJSON()` and run `snapshot.to('whatsmeow', ir)` to get the
typed `WhatsmeowSnapshot`.

**Write** — the working end-to-end pipeline is the Go runner in
[`examples/whatsmeow-runner/`](examples/whatsmeow-runner/) driven by
[`examples/chain-zapo-to-whatsmeow.ts`](examples/chain-zapo-to-whatsmeow.ts):
the chain script emits a JSON dump in `WhatsmeowSnapshot` shape and spawns
the Go runner, which calls `device.Save` + per-domain `Put*` methods on the
sqlstore. Rolling your own writer: same Go pattern, but you decide where to
get the input from.

### hypermeow

HyperMeow is a fork of whatsmeow with the same tables, so everything above
applies to it. Use `'hypermeow'` as the library. It carries what whatsmeow does
not have:

| Table or column                                        | Field                           |
| ------------------------------------------------------ | ------------------------------- |
| `whatsmeow_kyber_pre_keys`                             | `kyberPreKeys[]`                |
| `whatsmeow_kyber_state`                                | `kyberState`                    |
| `whatsmeow_sessions`, ids ending in `_status` or `_pq` | `sessions[]`, with the same ids |
| `whatsmeow_device.companion_meta_nonce`                | `device.companionMetaNonce`     |
| `whatsmeow_device.is_hosted`                           | `device.isHosted`               |
| `whatsmeow_contacts.username`                          | `contacts[].username`           |

**Read** the shared tables as in
[`examples/chain-whatsmeow-to-rust.ts`](examples/chain-whatsmeow-to-rust.ts),
then add the rest:

```ts
import Database from 'better-sqlite3'
import type { HypermeowSnapshot } from 'wa-store-migrate'

interface KyberRow {
    key_id: number
    seed: Buffer
    signature: Buffer
    last_resort: number
    uploaded: number
    created_at: number
}

function readKyber(
    db: Database.Database,
    jid: string
): Pick<HypermeowSnapshot, 'kyberPreKeys' | 'kyberState'> {
    const keys = db
        .prepare('SELECT * FROM whatsmeow_kyber_pre_keys WHERE jid = ?')
        .all(jid) as KyberRow[]
    const state = db
        .prepare('SELECT next_key_id, migrated FROM whatsmeow_kyber_state WHERE jid = ?')
        .get(jid) as { next_key_id: number; migrated: number } | undefined
    return {
        kyberPreKeys: keys.map((k) => ({
            keyId: k.key_id,
            seed: new Uint8Array(k.seed),
            signature: new Uint8Array(k.signature),
            lastResort: Boolean(k.last_resort),
            uploaded: Boolean(k.uploaded),
            createdAt: k.created_at
        })),
        ...(state
            ? { kyberState: { nextKeyId: state.next_key_id, migrated: Boolean(state.migrated) } }
            : {})
    }
}
```

**Write** with the Go runner in
[`examples/whatsmeow-runner/`](examples/whatsmeow-runner/), after you change its
imports to `github.com/polymorfa/hypermeow`. Feed it
`snapshot.toJSON('hypermeow', ir)`. Set `CompanionMetaNonce` and `IsHosted` on
the device before you save it, and add the post-quantum keys:

```go
type dumpKyberPreKey struct {
    KeyID      uint32 `json:"keyId"`
    Seed       string `json:"seed"`
    Signature  string `json:"signature"`
    LastResort bool   `json:"lastResort"`
    Uploaded   bool   `json:"uploaded"`
    CreatedAt  int64  `json:"createdAt"`
}

type dumpKyberState struct {
    NextKeyID uint32 `json:"nextKeyId"`
    Migrated  bool   `json:"migrated"`
}

// Add to dump:
//   KyberPreKeys []dumpKyberPreKey `json:"kyberPreKeys"`
//   KyberState   *dumpKyberState   `json:"kyberState"`

func importKyber(ctx context.Context, db *sql.DB, device *store.Device, d *dump) error {
    preKeys := make([]*store.KyberPreKey, len(d.KyberPreKeys))
    for i, k := range d.KyberPreKeys {
        preKeys[i] = &store.KyberPreKey{
            KeyID: k.KeyID, Seed: decode(k.Seed), Signature: *decodeArr64(k.Signature),
            LastResort: k.LastResort, Uploaded: k.Uploaded, CreatedAt: time.UnixMilli(k.CreatedAt),
        }
    }
    if err := device.KyberPreKeys.PutKyberPreKeys(ctx, preKeys); err != nil {
        return err
    }
    if d.KyberState == nil {
        return nil
    }
    _, err := db.ExecContext(ctx, `
        INSERT INTO whatsmeow_kyber_state (jid, next_key_id, migrated) VALUES ($1, $2, $3)
        ON CONFLICT (jid) DO UPDATE SET next_key_id=excluded.next_key_id, migrated=excluded.migrated`,
        device.ID.String(), d.KyberState.NextKeyID, d.KyberState.Migrated)
    return err
}
```

### wa-web

**Read** — paste [`examples/wa-web-dump.js`](examples/wa-web-dump.js) into the
DevTools console of a logged-in `web.whatsapp.com` tab. It downloads
`wa-web-dump.json` directly from the browser. Then on the Node side:

```ts
import { readFileSync } from 'node:fs'
import { bufferJsonReviver, type WaWebSnapshot } from 'wa-store-migrate'

const dump = JSON.parse(
    readFileSync('.auth/wa-web-dump.json', 'utf-8'),
    bufferJsonReviver
) as WaWebSnapshot
```

**Write** — experimental and not shipped. Injecting a `WaWebSnapshot` back
into a fresh logged-in tab requires writing the corresponding IDB rows
from an in-page script that mirrors the dumper — none of the live-pair
flows have been validated end-to-end on the write side yet.

### whatsapp-rust

**Read** — `whatsapp-rust` uses a SQLite database (via `diesel`). Use
`better-sqlite3` to pull the rows:

```ts
import Database from 'better-sqlite3'
import type { LibInput } from 'wa-store-migrate'

function readRustDb(dbPath: string, deviceId = 1): LibInput<'whatsapp-rust'> {
    const db = new Database(dbPath, { readonly: true })
    const dev = db.prepare('SELECT * FROM device WHERE id = ?').get(deviceId) as any
    const splitKp = (b: Buffer) => ({
        privKey: new Uint8Array(b.subarray(0, 32)),
        pubKey: new Uint8Array(b.subarray(32, 64))
    })
    return {
        device: {
            registrationId: dev.registration_id,
            noiseKey: splitKp(dev.noise_key),
            identityKey: splitKp(dev.identity_key),
            signedPreKey: splitKp(dev.signed_pre_key),
            signedPreKeyId: dev.signed_pre_key_id,
            signedPreKeySignature: new Uint8Array(dev.signed_pre_key_signature),
            advSecretKey: new Uint8Array(dev.adv_secret_key),
            ...(dev.account ? { account: new Uint8Array(dev.account) } : {}),
            ...(dev.pn ? { pn: dev.pn } : {}),
            ...(dev.lid ? { lid: dev.lid } : {}),
            pushName: dev.push_name,
            nextPreKeyId: dev.next_pre_key_id,
            serverHasPrekeys: !!dev.server_has_prekeys,
            ...(dev.nct_salt ? { nctSalt: new Uint8Array(dev.nct_salt) } : {})
        },
        preKeys: db
            .prepare('SELECT id, key, uploaded FROM prekeys WHERE device_id = ?')
            .all(deviceId)
            .map((r: any) => ({
                keyId: r.id,
                // an encoded record, not 64 bytes like the device keys
                record: new Uint8Array(r.key),
                uploaded: !!r.uploaded
            })),
        sessions: db
            .prepare('SELECT address, record FROM sessions WHERE device_id = ?')
            .all(deviceId)
            .map((r: any) => ({ address: r.address, record: new Uint8Array(r.record) }))
        // …repeat for sender_keys, sender_key_devices, identities, app_state_*,
        // tc_tokens, device_registry, lid_pn_mapping and msg_secrets (0.7+)
    }
}
```

[`examples/chain-rust-to-baileys.ts`](examples/chain-rust-to-baileys.ts) has the
complete reader.

**Write** — two paths, pick by where you want the work to happen:

1. **Rust runner via `Backend` trait** (recommended) —
   [`examples/whatsapp-rust-runner/`](examples/whatsapp-rust-runner/) imports
   a JSON dump (`WA_IR_JSON` env var) into any `Backend` impl, so storage
   internals (diesel migrations, hash encoding, schema drift) stay on the
   rust side. [`examples/chain-whatsmeow-to-rust.ts`](examples/chain-whatsmeow-to-rust.ts)
   shows the driver: emit a `WhatsappRustSnapshot` JSON, spawn the runner.

2. **Node-side direct SQL** — if you can't run the rust binary, apply the
   diesel migrations and INSERT yourself:

```ts
import Database from 'better-sqlite3'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { WhatsappRustSnapshot } from 'wa-store-migrate'

function writeRustDb(
    dbPath: string,
    migrationsDir: string, // path to whatsapp-rust/storages/sqlite-storage/migrations
    snap: WhatsappRustSnapshot,
    deviceId = 1
): void {
    const db = new Database(dbPath)
    db.pragma('journal_mode = WAL')
    db.exec('PRAGMA foreign_keys = OFF')
    db.exec(`CREATE TABLE IF NOT EXISTS __diesel_schema_migrations (
        version VARCHAR(50) PRIMARY KEY NOT NULL,
        run_on TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
    )`)
    const recordVersion = db.prepare(
        'INSERT OR IGNORE INTO __diesel_schema_migrations (version) VALUES (?)'
    )
    for (const d of readdirSync(migrationsDir).sort()) {
        db.exec(readFileSync(join(migrationsDir, d, 'up.sql'), 'utf-8'))
        const version = d.split('_')[0]!.replace(/-/g, '')
        recordVersion.run(version)
    }
    db.exec('PRAGMA foreign_keys = ON')
    // INSERT rows from `snap.device`, `snap.preKeys`, `snap.sessions`,
    // `snap.senderKeys`, `snap.identities`, `snap.appStateKeys`,
    // `snap.appStateVersions`, `snap.appStateMutationMacs`,
    // `snap.senderKeyDevices`, `snap.tcTokens`, `snap.deviceRegistry`,
    // `snap.lidPnMapping`, `snap.msgSecrets` — all FK'd to `device_id`.
    db.close()
}
```

Four columns take something other than the field of the same name:

| Column                          | Value                                                       |
| ------------------------------- | ----------------------------------------------------------- |
| `prekeys.key`                   | `preKeys[].record`                                          |
| `app_state_keys.key_data`       | `appStateKeys[].record`                                     |
| `app_state_versions.state_data` | `appStateVersions[].stateData`, made with the right version |
| `device_registry.user_id`       | `deviceRegistry[].userId`                                   |

Pass `{ targetVersion: '0.7' }` when the database is for 0.7 or later. The Rust
runner does not need it, because the `Backend` picks the format itself.

## Direction matrix (30 routes)

|                     | → zapo | → baileys | → whatsmeow | → hypermeow | → wa-web | → whatsapp-rust |
| ------------------- | :----: | :-------: | :---------: | :---------: | :------: | :-------------: |
| **zapo →**          |   —    |     ✓     |      ✓      |      ✓      |    ✓     |        ✓        |
| **baileys →**       |   ✓    |     —     |      ✓      |      ✓      |    ✓     |        ✓        |
| **whatsmeow →**     |   ✓    |     ✓     |      —      |      ✓      |    ✓     |        ✓        |
| **hypermeow →**     |   ✓    |     ✓     |      ✓      |      —      |    ✓     |        ✓        |
| **wa-web →**        |   ✓    |     ✓     |      ✓      |      ✓      |    —     |        ✓        |
| **whatsapp-rust →** |   ✓    |     ✓     |      ✓      |      ✓      |    ✓     |        —        |

All 30 cross-direction routes are covered by the matrix test suite.

## Loss matrix

`migrate()` returns a `losses[]` array describing what didn't survive. There
are two severities:

- **`drop`** — destination cannot persist this domain at all
- **`warn`** — round-trip is structurally lossy (still works, fidelity reduced)

Drops per destination (when the source carries data in that domain):

| Destination                     | Drops                                                                                 |
| ------------------------------- | ------------------------------------------------------------------------------------- |
| `zapo`                          | status sessions                                                                       |
| `baileys`                       | `contacts`, post-quantum sessions                                                     |
| `baileys`, `targetVersion: '6'` | also `privacyTokens`, `deviceLists`, `lidMappings`, `messageSecrets`, status sessions |
| `whatsmeow`                     | `deviceLists`, status and post-quantum sessions                                       |
| `hypermeow`                     | `deviceLists`                                                                         |
| `wa-web`                        | none (post-`c.us` normalization)                                                      |
| `whatsapp-rust`                 | `contacts`                                                                            |

`kyberPreKeys`, the post-quantum pre-keys, are dropped everywhere except in
`hypermeow`. See [Limits](#limits).

Some libraries keep a separate session per device for status updates, or for
post-quantum encryption. If the destination has no place for one, the entry in
`losses` names it. The ordinary session with that device is migrated either way.

Warns (declared via `capabilities.lossy`):

| Adapter         | Domains                                   | Why                                                                                                                                                       |
| --------------- | ----------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `baileys`       | `sessions`, `senderKeys`, `privacyTokens` | Keys of skipped messages survive only when the source kept their seeds (see [Limits](#limits)); privacyToken timestamps lose sub-second precision         |
| `zapo`          | `senderKeys`                              | One sender-key state per sender. The newest is kept                                                                                                       |
| `whatsapp-rust` | `appStateVersions`                        | `state_data` is a `HashState`; the `index_value_map` field rides in `app_state_mutation_macs` — round-trip preserves `(version, hash, mutationMacs)` only |

### Limits

The stores do not all save the same things, so a few old messages can become
unreadable. New messages are not affected in any direction.

- **Skipped one-to-one messages into Baileys.** When messages arrive out of
  order, the keys of the missing ones are saved for later. Baileys saves a seed.
  whatsmeow, zapo, WA Web and whatsapp-rust 0.6 save only the keys derived from
  it, and the seed cannot be computed back. If such a message arrives after the
  move, Baileys cannot decrypt it and asks the sender to send it again.
- **Skipped group messages out of zapo and WA Web.** The same, with Baileys,
  whatsmeow and whatsapp-rust saving the seed.
- **Older group keys and zapo.** zapo keeps only the newest key of each sender.
  Messages sent with an earlier one and delivered late cannot be read after a
  move to or from zapo.
- **Status sessions.** Baileys 7.2 and later, whatsapp-rust and HyperMeow can keep
  a second session per device for status posts. Older versions of Baileys have
  none, so they cannot read a status post sent on one.
- **Post-quantum pre-keys.** Only the `hypermeow` adapter reads and writes them.
  Any other library that uses them creates and uploads new ones, and a first
  message encrypted with an old one has to be sent again. If HyperMeow uploaded
  such keys (`kyberState.migrated`) and you move to a library without
  post-quantum support, WhatsApp may keep handing them out until they are
  replaced or the device is linked again.

## Filtering domains

Migrate only a subset:

```ts
migrate({
    from: waWebAdapter,
    to: baileysAdapter,
    data: dump,
    domains: ['preKeys', 'sessions', 'senderKeys'] // identity + signedPreKey always included
})
```

Excluded domains are cleared from the IR before the destination receives it,
and are not reported in `losses`.

## Validation

Catch shape/size bugs before they hit your store:

```ts
import { migrate } from 'wa-store-migrate'

const result = migrate({
    from: zapoAdapter,
    to: baileysAdapter,
    data,
    validate: true // throws SnapshotValidationError if structurally invalid
})
```

The validator is structural (key sizes, signature length, `registrationId`
range, empty proto bytes) — not cryptographic. `registrationId` may be any
unsigned 32-bit number, because whatsmeow and whatsapp-rust use all of them.

## Per-adapter notes

### `baileys`

Snapshot shape mirrors `AuthenticationState` from `baileys/src/Types/Auth.ts`:

```ts
{
    creds: BaileysAuthenticationCreds,
    keys: BaileysSignalDataSet
}
```

Both forms accepted on input: libsignal-node's JS object form (what
`SignalKeyStore` returns) or raw `Uint8Array`. Bytes may be the UTF-8 JSON of
6.x and 7.0, or the libsignal protobuf 7.1+ can store.

Output is always the JSON form, which every version reads.

### `zapo`

Mirrors `zapo-js`'s store contracts. Sessions/sender-keys carry zapo's
`SignalSessionRecord` / `SenderKeyRecord` directly — no conversion needed
on adapter boundary, the IR stores them as proto bytes via zapo-js's encoder.

### `whatsmeow`

Sessions and sender-keys are persisted as the UTF-8 bytes of
`go.mau.fi/libsignal`'s JSON struct serialization (NOT proto wire format).
The adapter contains a hand-written codec for that mapping
([`go-libsignal-codec.ts`](src/adapters/whatsmeow/go-libsignal-codec.ts)).

### `hypermeow`

The `whatsmeow` adapter plus HyperMeow's own rows, listed in
[the recipe](#hypermeow). A HyperMeow store can also be read as `'whatsmeow'`,
but then the post-quantum pre-keys and usernames are lost.

When the source has no post-quantum pre-keys, the output says that none are
uploaded, and HyperMeow creates them itself if your app turns them on.

Per-chat settings, such as mute and wallpaper, are not migrated.

### `wa-web`

Reading from a logged-in `web.whatsapp.com` browser tab. Use the dumper at
[`examples/wa-web-dump.js`](examples/wa-web-dump.js) — it walks the
`signal-storage` and `model-storage` IndexedDB databases via wa-web's own
internal modules (so encrypted columns like `WANoiseInfo` and
`orphan-tc-token.tcToken` decrypt transparently).

Notes:

- wa-web emits `c.us` for legacy PN JIDs; the IR normalizes to
  `s.whatsapp.net` so other libs accept the migrated session.
- wa-web wipes `advSecretKey` after pair-success (see
  `WAWebCompanionRegUtils.clearADVSecretKey`). Empty `advSecretKey` is a
  legitimate state — the validator accepts length 0.
- LID ↔ phone-number pairs are part of the `contact` table and privacy tokens
  part of the `chat` table. If you dumped a session with an older copy of
  `wa-web-dump.js`, dump it again to get both.

### `whatsapp-rust`

Sessions/sender-keys are raw libsignal `RecordStructure` proto bytes (same
wire format as zapo — no codec layer). Address strings carry rust's
`<user>[:device]@<server>.0` form. Rust looks phone numbers up under `c.us`, so
that is what the adapter writes. The IR has `s.whatsapp.net`.

The `whatsapp-rust/whatsapp.db` SQLite schema is documented in
[`storages/sqlite-storage/migrations/`](https://github.com/jlucaso1/whatsapp-rust).
The example at [`examples/wa-web-to-rust.ts`](examples/wa-web-to-rust.ts)
shows a full wa-web → rust pipeline.

## API

```ts
import {
    // High-level namespace — covers 90% of use cases
    snapshot, // { from, to, toJSON, fromJSON, build }
    buildSnapshot, // standalone alias for snapshot.build

    // Migration with loss report
    migrate, // { from, to, data } → { data, snapshot, losses }
    planLosses,

    // Adapters (advanced — string LibIds work everywhere)
    baileysAdapter,
    zapoAdapter,
    whatsmeowAdapter,
    hypermeowAdapter,
    waWebAdapter,
    whatsappRustAdapter,
    ADAPTERS, // string → adapter map

    // Validation
    validateSnapshot,
    assertValidSnapshot,
    SnapshotValidationError,

    // Codecs
    bufferJsonReviver,
    bufferJsonReplacer,
    coerceBufferJson, // walk an object and turn `{type:'Buffer'}` leaves into Uint8Array
    encodeBufferJson, // inverse: walk and turn Uint8Array leaves into `{type:'Buffer'}`
    encodeBytesAsBase64, // walk and turn Uint8Array leaves into raw base64 strings
    parseLibsignalAddress,
    toLibsignalAddress,
    asBytes,
    ensurePrefixed33,
    stripPrefix33,
    parseBaileysFileName, // 'session-123.0.json' → { type: 'session', id: '123.0' }
    baileysFileName, // (type, id) → file name

    // IR types
    type WaSnapshot,
    type WaSnapshotJson,
    type JsonSerializableLib,
    type IrAddress,
    type IrIdentity,
    type LibId,
    type LibInput,
    type LibOutput,
    type LibWriteOptions,
    type StoreAdapter,
    type AdapterCapabilities,
    type IrDomain
} from 'wa-store-migrate'
```

`snapshot.toJSON()` has two forms:

- `snapshot.toJSON(ir)` — portable lib-agnostic IR JSON (round-trips through
  `snapshot.fromJSON()`).
- `snapshot.toJSON(lib, ir, options?)` — JSON shape of a specific lib (`'baileys' |
'wa-web' | 'whatsmeow' | 'hypermeow' | 'whatsapp-rust'`). `baileys`/`wa-web` emit the
  `{type:'Buffer', data:'<base64>'}` convention; `whatsmeow`/`hypermeow`/`whatsapp-rust`
  emit raw base64 strings (matches Go's `base64.StdEncoding` and rust's
  `base64::engine::general_purpose::STANDARD`).

The library is a **pure conversion lib**. It never reads files, opens
sockets, or holds global state. The user owns I/O — both reading the source
state into the adapter shape and persisting the result on the destination
side.

## Custom adapters

You can register a new lib by implementing the `StoreAdapter` contract.
Since adapters operate on plain data shapes (not store interfaces), no
I/O is required. The contract:

```ts
interface StoreAdapter<TIn, TOut = TIn, TOptions = unknown> {
    readonly id: LibId
    readonly capabilities: AdapterCapabilities
    toCanonical(input: TIn): WaSnapshot
    fromCanonical(snapshot: WaSnapshot, options?: TOptions): TOut
    // only when `options` can switch domains off
    capabilitiesFor?(options?: TOptions): AdapterCapabilities
}
```

Three guarantees:

- No I/O, no async, no global state.
- Bytes are always `Uint8Array` in the snapshot shape.
- Identity, signedPreKey, and the per-domain Maps are required by the
  snapshot type — adapters never produce a partial snapshot.

## Caveats

- **wa-web → \***: requires a logged-in browser tab. The dumper script must
  run inside that tab (DevTools console). Migrating off wa-web kicks the
  live tab out (WhatsApp permits one companion device at a time).
- **\* → wa-web**: experimental. The reverse-direction adapter is wired but
  the live injection path (browser-side load script) hasn't been validated
  end-to-end.
- **`advSecretKey` empty**: only matters for re-pair operations
  (companion-add). wa-web sources never carry it; sessions still work for
  every other operation (sending/receiving messages, app-state sync, etc).

## License

MIT
