# Stores written by real libraries

Each file is the state a released version of a library wrote to its own store.
Nothing in here was typed by hand, and nothing belongs to a real account. The
library generated the keys, the phone numbers are 555-01xx numbers, and no
client connected to WhatsApp.

| File                        | Written by                                                          | Store                   |
| --------------------------- | ------------------------------------------------------------------- | ----------------------- |
| `baileys-6.7.24-lid.json`   | npm `baileys` 6.7.24, contacts addressed by LID                     | `useMultiFileAuthState` |
| `baileys-7.0.2.json`        | npm `baileys` 7.0.2 (libsignal-node)                                | `useMultiFileAuthState` |
| `baileys-7.3.1-sqlite.json` | npm `baileys` 7.3.1 (WebAssembly core)                              | `useSqliteAuthState`    |
| `hypermeow-2026-12.json`    | `github.com/polymorfa/hypermeow` v0.0.0-20261221141218-16af0ec7cff6 | `sqlstore` (sqlite)     |
| `whatsapp-rust-0.6.0.json`  | `whatsapp-rust` 0.6.0                                               | `SqliteStore`           |
| `whatsapp-rust-0.9.0.json`  | `whatsapp-rust` 0.9.0                                               | `SqliteStore`           |
| `whatsmeow-2026-12.json`    | `go.mau.fi/whatsmeow` v0.0.0-20261222190848-64f7de68a738            | `sqlstore` (sqlite)     |
| `zapo-0.3.0.json`           | `zapo-js` 0.3.0                                                     | `@zapo-js/store-sqlite` |
| `zapo-1.14.0.json`          | `zapo-js` 1.14.0                                                    | `@zapo-js/store-sqlite` |

## How they were made

Four clients of the same version, `a` to `d`, exchanged messages through the
library's own encrypt and decrypt functions:

- `a` and `b` talked in both directions. `a` read some messages out of order, so
  its store holds the keys of the ones it skipped.
- `a` wrote to `c` and got no answer.
- `d` wrote to `a` and got no answer. `a` knows `d` only by phone number.
- `a`, `b` and `c` wrote in a group, and `b` changed its sender key halfway.
- In Baileys 7.3.1 and HyperMeow `c` also has a status session with `a`.
- In HyperMeow `b` and `c` opened post-quantum sessions with `a`. `c` used a
  one-time key and the last-resort key in messages `a` has not read.

App-state keys, privacy tokens, device lists, LID pairs, contacts and message
secrets were then stored with the library's own functions, as far as it has
them.

## Contents

- `library`, `version`: what wrote the state.
- `ids`: the JIDs of the four clients, as the library addresses them.
- `pending`: messages encrypted for `a` that `a` had not read. A migrated store
  must be able to decrypt them.
- `state`: the store of `a`, in the shape the adapter reads.
- `peer`: the store of `b`. The tests use it to answer messages.

Bytes are written as `{ "type": "Buffer", "data": "<base64>" }`.

To add a version, repeat the steps above with it and save the result here. The
tests in `stores.test.ts` pick up every `.json` file.
