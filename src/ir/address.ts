/** Address servers the IR distinguishes. `c.us` is normalized to `s.whatsapp.net`. */
export type IrServer = 'lid' | 's.whatsapp.net' | 'hosted' | 'hosted.lid'

/**
 * Pairwise sessions that live next to the ordinary one of the same device:
 * `status` for status updates, `pq` for the post-quantum (PQXDH) session.
 */
export type IrSessionScope = 'status' | 'pq'

// `user` is the bare LID/PN, `device` the libsignal device id (0 = primary).
// `agent`/`server` are optional — adapters disagree on whether to encode them.
export interface IrAddress {
    readonly user: string
    readonly device: number
    readonly agent?: number
    readonly server?: IrServer
    /** Only set on `sessions`; absent for the ordinary session. */
    readonly scope?: IrSessionScope
}

export interface IrGroupSender {
    readonly groupId: string
    readonly sender: IrAddress
}

export function irAddressKey(addr: IrAddress): string {
    const agent = addr.agent !== undefined ? `_${addr.agent}` : ''
    const server = addr.server ? `@${addr.server}` : ''
    const scope = addr.scope ? `#${addr.scope}` : ''
    return `${addr.user}${server}:${addr.device}${agent}${scope}`
}

/** Inverse of `irAddressKey`. */
export function parseIrAddressKey(key: string): IrAddress {
    const m =
        /^([^@:#]+)(?:@(lid|s\.whatsapp\.net|hosted|hosted\.lid))?:(\d+)(?:_(\d+))?(?:#(status|pq))?$/.exec(
            key
        )
    if (!m) throw new SyntaxError(`ir address key: cannot parse "${key}"`)
    return {
        user: m[1]!,
        device: Number(m[3]),
        ...(m[4] !== undefined ? { agent: Number(m[4]) } : {}),
        ...(m[2] !== undefined ? { server: m[2] as IrServer } : {}),
        ...(m[5] !== undefined ? { scope: m[5] as IrSessionScope } : {})
    }
}

export function irGroupSenderKey(s: IrGroupSender): string {
    return `${s.groupId}//${irAddressKey(s.sender)}`
}
