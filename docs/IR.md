# IR JSON Wire Format

The IR (Intermediate Representation) is `wa-store-migrate`'s lib-neutral shape
for a WhatsApp Multi-Device store. It carries everything Signal/WhatsApp needs
to keep a paired companion device functional after migration: identity, prekey
material, sessions, sender keys, app-state sync, contacts, etc.

This document specifies the **JSON wire format** of the IR — the portable form
produced by `snapshot.toJSON()` and consumed by `snapshot.fromJSON()`. It is
the contract for non-TypeScript consumers (Go/Rust services that read IR JSON
from disk / S3 / message queue and load it into their native store).

## Versioning

```json
{ "schemaVersion": 1, ... }
```

`schemaVersion` is an integer. Adding optional fields is non-breaking and does
not bump the version. Removing or changing the meaning of an existing field
bumps it. Consumers MUST refuse JSON whose `schemaVersion` they do not
recognize.

## Encoding rules

| TS shape             | JSON shape                       | Notes                                            |
| -------------------- | -------------------------------- | ------------------------------------------------ |
| `Uint8Array` / bytes | base64 string (RFC 4648, padded) | No `{type:'Buffer'}` wrapper. Just the string.   |
| `Map<K, V>`          | `Array<[K, V]>` (pair tuples)    | Preserves number keys. Order is insertion order. |
| Optional `T`         | field omitted when absent        | Never `null` and never explicit `undefined`.     |
| Number, string, bool | JSON native                      | —                                                |

## Top-level shape

```jsonc
{
  "schemaVersion": 1,
  "source": "baileys" | "zapo" | "wa-web" | "whatsmeow" | "hypermeow" | "whatsapp-rust",
  "identity":      <IrIdentity>,         // required (scalar)
  "signedPreKey":  <IrSignedPreKey>,     // required (scalar)
  "preKeys":                Array<[number, IrPreKey]>,
  "kyberPreKeys":           Array<[number, IrKyberPreKey]>,
  "signalIdentities":       Array<[string, base64]>,
  "sessions":               Array<[string, { address: IrAddress, record: { proto: base64 } }]>,
  "senderKeys":             Array<[string, { groupSender: IrGroupSender, record: { proto: base64 } }]>,
  "senderKeyDistributions": Array<[string, IrSenderKeyDistribution]>,
  "appStateSyncKeys":       Array<[string, IrAppStateSyncKey]>,
  "appStateVersions":       Array<[string, IrLTHashState]>,
  "privacyTokens":          Array<[string, IrPrivacyToken]>,
  "deviceLists":            Array<[string, IrDeviceList]>,
  "lidMappings":            Array<[string, IrLidMapping]>,
  "contacts":               Array<[string, IrContact]>,
  "messageSecrets":         Array<[string, IrMessageSecret]>
}
```

All array fields are present and may be empty (`[]`). Identity and
signedPreKey are required scalars.

`lidMappings` and `kyberPreKeys` were added without a version bump. JSON written
before that does not have them, and readers treat them as empty.

## Map keys

The IR uses string keys derived from the entry contents. Consumers do not need
to recompute them on read — the key is always present alongside the value. For
producers, the rules are:

| Domain                   | Key format                                                      |
| ------------------------ | --------------------------------------------------------------- |
| `preKeys`                | The `keyId` (number).                                           |
| `kyberPreKeys`           | The `keyId` (number).                                           |
| `signalIdentities`       | `irAddressKey(address)` — see below.                            |
| `sessions`               | `irAddressKey(address)`                                         |
| `senderKeys`             | `irGroupSenderKey(groupSender)`                                 |
| `senderKeyDistributions` | `irGroupSenderKey(groupSender)`                                 |
| `appStateSyncKeys`       | `base64(keyId)` — the bytes of the key id.                      |
| `appStateVersions`       | `collection` name (e.g. `"regular"`, `"critical_unblock_low"`). |
| `privacyTokens`          | `jid` (the target user JID).                                    |
| `deviceLists`            | `userJid`                                                       |
| `lidMappings`            | `lid`                                                           |
| `contacts`               | `jid`                                                           |
| `messageSecrets`         | `messageId`                                                     |

### `irAddressKey`

```text
`${address.user}${address.server ? '@' + address.server : ''}:${address.device}${address.agent !== undefined ? '_' + address.agent : ''}${address.scope ? '#' + address.scope : ''}`
```

Examples:

- `{ user: "5511999999999", device: 0 }` → `"5511999999999:0"`
- `{ user: "5511999999999", device: 1, server: "s.whatsapp.net" }` → `"5511999999999@s.whatsapp.net:1"`
- `{ user: "abc", device: 0, agent: 1 }` → `"abc:0_1"`
- `{ user: "abc", device: 2, server: "lid", scope: "pq" }` → `"abc@lid:2#pq"`

### `irGroupSenderKey`

```text
`${groupSender.groupId}//${irAddressKey(groupSender.sender)}`
```

Example: `"group@g.us//5511999999999:0"`

## Domain shapes

### `IrAddress`

```jsonc
{
  "user":   string,
  "device": number,         // 0 = primary device
  "agent"?:  number,
  "server"?: "lid" | "s.whatsapp.net" | "hosted" | "hosted.lid",
  "scope"?:  "status" | "pq"  // sessions only
}
```

`scope` marks a session some libraries keep next to the ordinary one of the same
device: `status` for status updates, `pq` for post-quantum encryption. Skip
entries with a scope you do not know. Do not store them as the ordinary session.

An address without a `server` is a phone number, unless `agent` says otherwise
(1 is a LID, 128 and 129 are hosted).

### `IrGroupSender`

```jsonc
{ "groupId": string, "sender": IrAddress }
```

### `IrKeyPair`

```jsonc
{ "pubKey": base64, "privKey": base64 }
```

Curve25519 public keys are 33 bytes (the libsignal `0x05` type prefix is
included). Private keys are 32 bytes.

### `IrSignedPreKey`

```jsonc
{
  "keyId":     number,
  "keyPair":   IrKeyPair,
  "signature": base64,        // 64 bytes
  "timestampS"?: number,
  "uploaded"?:   boolean
}
```

### `IrPreKey`

```jsonc
{
  "keyId":     number,
  "keyPair":   IrKeyPair,
  "uploaded"?: boolean
}
```

### `IrKyberPreKey`

A signed ML-KEM-1024 pre-key for post-quantum (PQXDH) sessions.

```jsonc
{
  "keyId":        number,       // below 2^24 - 1
  "seed":         base64,       // 64 bytes (d || z), both halves of the key come from it
  "signature":    base64,       // 64 bytes, by the identity key over the public key
  "lastResort":   boolean,      // stays valid after use, the others do not
  "uploaded"?:    boolean,
  "createdAtMs"?: number
}
```

### `IrSignedIdentity`

```jsonc
{
  "details"?:             base64,   // proto-encoded ADVSignedDeviceIdentity.details
  "accountSignatureKey"?: base64,   // 32 bytes
  "accountSignature"?:    base64,   // 64 bytes
  "deviceSignature"?:     base64    // 64 bytes
}
```

### `IrIdentity`

```jsonc
{
  "noiseKeyPair":          IrKeyPair,        // 32-byte keys (Noise XK)
  "signedIdentityKeyPair": IrKeyPair,        // pubKey is 33 bytes (0x05 prefixed)
  "registrationId":        number,           // unsigned 32-bit; libsignal itself stays below 16384
  "advSecretKey":          base64,           // 32 bytes
  "signedIdentity"?:       IrSignedIdentity,
  "meJid"?:                string,
  "meLid"?:                string,
  "meDisplayName"?:        string,
  "platform"?:             string,
  "routingInfo"?:          base64,
  "accountSyncCounter"?:   number,
  "accountCreationTs"?:    number,
  "nextPreKeyId"?:            number,        // ids below it were already generated
  "firstUnuploadedPreKeyId"?: number,        // lowest id the server does not have
  "appStateKeyId"?:           base64,        // key new app-state patches are encrypted with
  "nctSalt"?:                 base64,        // account salt for cs tokens
  "loginCounter"?:            number,
  "lidMigrationTs"?:          number,        // seconds
  "businessName"?:            string,
  "isHosted"?:                boolean,       // hosted business account
  "companionMetaNonce"?:      string,        // from the history sync
  "nextKyberPreKeyId"?:       number,
  "kyberPreKeysUploaded"?:    boolean        // whether WhatsApp has `kyberPreKeys`
}
```

### Sessions / sender keys

Both are stored as raw libsignal proto bytes (`SessionStructure` /
`SenderKeyRecord`). The wrapper carries the address so consumers don't have
to re-parse the key string.

```jsonc
// sessions entry
[ "<irAddressKey>",
  { "address": IrAddress, "record": { "proto": base64 } }
]

// senderKeys entry
[ "<irGroupSenderKey>",
  { "groupSender": IrGroupSender, "record": { "proto": base64 } }
]
```

What the proto messages must look like:

- **Skipped one-to-one messages** (`Chain.messageKeys`) always have `cipherKey`,
  `macKey` and `iv`. If the source kept the 32-byte seed they come from, it is in
  field 100 of the `MessageKey`, where whatsapp-rust writes it too. libsignal-node
  can only use the seed. Everyone else ignores the field.
- **Skipped group messages** (`SenderMessageKey.seed`) hold either the 32-byte
  seed or the 50 bytes derived from it with HKDF-SHA256 and the info
  `WhisperGroup`: 16 bytes IV, 32 bytes key, 2 unused. Tell them apart by length.
  The seed gives you the derived form, not the other way round.
- **`SenderKeyRecord.senderKeyStates`** starts with the newest state.
- **`RecordStructure.previousSessions`** starts with the newest session.

### `IrSenderKeyDistribution`

A device that already has **our** sender key of a group. `groupSender.sender` is
that device, not the owner of the key. A library that finds an entry here does
not send the key to the device again, so only write what is certain.

```jsonc
{
  "groupSender": IrGroupSender,
  "keyId":       number,
  "timestampMs": number
}
```

### `IrAppStateSyncKey`

```jsonc
{
  "keyId":     base64,
  "keyData":   base64,
  "timestamp"?: number,
  "fingerprint"?: {
    "rawId"?:         number,
    "currentIndex"?:  number,
    "deviceIndexes"?: number[]
  }
}
```

### `IrLTHashState`

```jsonc
{
  "collection":     string,        // e.g. "regular", "critical_unblock_low"
  "version":        number,
  "hash":           base64,        // 128 bytes
  "indexValueMap":  Array<[string, base64]>   // base64(indexMac) → valueMac bytes
}
```

### `IrPrivacyToken`

```jsonc
{
  "jid":                string,
  "token"?:             base64,
  "timestampMs"?:       number,
  "senderTimestampMs"?: number,
  "nctSalt"?:           base64
}
```

### `IrDeviceList`

```jsonc
{
  "userJid":     string,
  "deviceJids":  string[],
  "updatedAtMs": number,
  "altUserJid"?: string          // the same user as a LID or phone number
}
```

### `IrLidMapping`

Which LID belongs to which phone number. Sessions are filed under LIDs, so a
library without the pair cannot find the session of a phone number and starts a
new one. Both sides are bare users without server and device.

```jsonc
{
  "lid":          string,
  "pn":           string,
  "updatedAtMs"?: number
}
```

### `IrContact`

```jsonc
{
  "jid":              string,
  "displayName"?:     string,
  "pushName"?:        string,
  "verifiedName"?:    string,
  "lid"?:             string,
  "phoneNumber"?:     string,
  "username"?:        string,
  "lastUpdatedMs"?:   number
}
```

### `IrMessageSecret`

```jsonc
{
  "messageId":  string,
  "senderJid":  string,
  "chatJid"?:   string,           // defaults to senderJid for 1-on-1
  "secret":     base64,
  "timestampS"?: number,          // of the message
  "expiresAtS"?: number
}
```

## Minimal example

```json
{
    "schemaVersion": 1,
    "source": "baileys",
    "identity": {
        "noiseKeyPair": { "pubKey": "ERER...", "privKey": "EhIS..." },
        "signedIdentityKeyPair": { "pubKey": "BQEC...", "privKey": "MjIy..." },
        "registrationId": 1111,
        "advSecretKey": "qwsr..."
    },
    "signedPreKey": {
        "keyId": 1,
        "keyPair": { "pubKey": "QUFB...", "privKey": "QkJC..." },
        "signature": "UVFR...",
        "uploaded": true
    },
    "preKeys": [],
    "kyberPreKeys": [],
    "signalIdentities": [],
    "sessions": [],
    "senderKeys": [],
    "senderKeyDistributions": [],
    "appStateSyncKeys": [],
    "appStateVersions": [],
    "privacyTokens": [],
    "deviceLists": [],
    "lidMappings": [],
    "contacts": [],
    "messageSecrets": []
}
```

## Implementing a reader in Go / Rust

The shape maps cleanly onto idiomatic struct decoders:

**Go**: declare structs with `json` tags. Decode `base64` fields with
`base64.StdEncoding.DecodeString`. The pair-array maps decode into
`[][2]any` and you split them in code, or model each as a struct with two
positional fields via a custom `UnmarshalJSON`.

**Rust**: use `serde` with `#[derive(Deserialize)]`. Bytes can be
`#[serde(with = "serde_bytes")]` over a base64 string (or decode in a
custom function). The pair arrays decode into `Vec<(K, V)>`.

In both cases, treat the JSON as the **source of truth**. Do not attempt to
re-derive map keys — trust the keys present in the wire data.

## Versioning policy

`schemaVersion` is owned by this repo. Bumps will:

- Always be announced in `CHANGELOG.md`.
- Be accompanied by a migration note when a value's semantics changes.
- Never silently change the JSON shape of an existing field within a
  version.

Consumers should pin a `schemaVersion` and reject unknown values explicitly.
