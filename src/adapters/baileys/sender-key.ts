import { asBytes } from '@codec/bytes'
import { decodeSenderKeyStates, encodeSenderKeyStates, type SenderKeyState } from '@codec/signal'

import type { BaileysSenderKeyStateStructure, BaileysSerializedSenderKey } from './session-types.js'

// Baileys appends new states, the proto prepends them. Both keep up to five:
// the older ones still decrypt messages sent before the sender changed keys.
export function baileysSenderKeyToProto(states: BaileysSerializedSenderKey): Uint8Array {
    const out: SenderKeyState[] = []
    for (let i = states.length - 1; i >= 0; i -= 1) {
        const state = states[i]!
        const field = `senderKeyStates[${i}]`
        const priv = state.senderSigningKey.private
        const signingPrivateKey = priv
            ? asBytes(priv, `${field}.senderSigningKey.private`)
            : new Uint8Array(0)
        out.push({
            keyId: state.senderKeyId,
            iteration: state.senderChainKey.iteration,
            chainKey: asBytes(state.senderChainKey.seed, `${field}.senderChainKey.seed`),
            signingPublicKey: asBytes(
                state.senderSigningKey.public,
                `${field}.senderSigningKey.public`
            ),
            // 7.1+ writes an empty private key for the keys of other people
            ...(signingPrivateKey.length > 0 ? { signingPrivateKey } : {}),
            messageKeys: (state.senderMessageKeys ?? []).flatMap((k, j) =>
                // very old records hold `{}` here
                k?.seed === undefined
                    ? []
                    : [
                          {
                              iteration: k.iteration,
                              seed: asBytes(k.seed, `${field}.senderMessageKeys[${j}].seed`)
                          }
                      ]
            )
        })
    }
    return encodeSenderKeyStates(out)
}

export function protoToBaileysSenderKey(proto: Uint8Array): BaileysSerializedSenderKey {
    return decodeSenderKeyStates(proto)
        .map(
            (s): BaileysSenderKeyStateStructure => ({
                senderKeyId: s.keyId,
                senderChainKey: { iteration: s.iteration, seed: s.chainKey },
                senderSigningKey: {
                    public: s.signingPublicKey,
                    ...(s.signingPrivateKey ? { private: s.signingPrivateKey } : {})
                },
                senderMessageKeys: s.messageKeys.map((k) => ({
                    iteration: k.iteration,
                    seed: k.seed
                }))
            })
        )
        .reverse()
}
