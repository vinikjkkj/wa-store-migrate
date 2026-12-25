import { type IrAddress, type IrServer, parseIrAddressKey } from '@ir/address'

// IR collapses legacy `c.us` (still emitted by wa-web for self/peer JIDs)
// onto `s.whatsapp.net` — same logical PN identity, every other lib only
// knows the modern form.
export const WA_DOMAIN_PN = 's.whatsapp.net'
export const WA_DOMAIN_LID = 'lid'

/**
 * The suffix some libraries put after the user (`<user>_<agent>`). It names
 * the domain: absent or 0 is a phone number, 1 a LID, 128/129 the hosted forms.
 */
const SERVER_BY_AGENT: ReadonlyMap<number, IrServer> = new Map([
    [1, 'lid'],
    [128, 'hosted'],
    [129, 'hosted.lid']
])
const AGENT_BY_SERVER: ReadonlyMap<string, number> = new Map(
    [...SERVER_BY_AGENT].map(([agent, server]) => [server, agent])
)

export function serverFromAgent(agent: number): IrServer | undefined {
    return SERVER_BY_AGENT.get(agent)
}

/** `undefined` for phone numbers, which carry no suffix. */
export function agentFromServer(server: IrServer | undefined): number | undefined {
    return server === undefined ? undefined : AGENT_BY_SERVER.get(server)
}

export function normalizeWaServer(srv: string): IrServer | null {
    if (srv === 'lid' || srv === 'hosted' || srv === 'hosted.lid') return srv
    if (srv === 's.whatsapp.net' || srv === 'c.us') return 's.whatsapp.net'
    return null
}

export function normalizeWaJid(jid: string): string {
    const at = jid.lastIndexOf('@')
    if (at < 0) return jid
    const srv = jid.slice(at + 1)
    if (srv === 'c.us') return `${jid.slice(0, at)}@s.whatsapp.net`
    return jid
}

export interface WaJidParts {
    readonly user: string
    readonly device: number
    /** `''` when the JID has no server. */
    readonly server: string
}

/** Splits `<user>[_<agent>][:<device>]@<server>`; `c.us` becomes `s.whatsapp.net`. */
export function splitWaJid(jid: string): WaJidParts {
    const at = jid.lastIndexOf('@')
    const rawServer = at >= 0 ? jid.slice(at + 1) : ''
    let user = at >= 0 ? jid.slice(0, at) : jid
    let device = 0
    const colon = user.indexOf(':')
    if (colon >= 0) {
        const parsed = Number(user.slice(colon + 1))
        if (Number.isInteger(parsed) && parsed >= 0) device = parsed
        user = user.slice(0, colon)
    }
    const underscore = user.indexOf('_')
    if (underscore >= 0) user = user.slice(0, underscore)
    return { user, device, server: rawServer === 'c.us' ? WA_DOMAIN_PN : rawServer }
}

export function joinWaJid(user: string, device: number, server: string): string {
    return device === 0 ? `${user}@${server}` : `${user}:${device}@${server}`
}

/** The user part of a JID, or of a bare user. */
export function waUser(jidOrUser: string): string {
    return splitWaJid(jidOrUser).user
}

/**
 * Parses both libsignal address shapes used across the libs:
 *   - `<user>[@<server>][_<agent>]:<device>`  (whatsmeow + our own)
 *   - `<user>[@<server>][_<agent>].<device>`  (libsignal-node, baileys)
 *
 * The `:`/`.` separating `<head>` from `<device>` is identified by its last
 * occurrence — mid-string `.` or `:` inside `<server>` is OK as long as the
 * device suffix uses a different delimiter.
 */
export function parseLibsignalAddress(
    s: string,
    defaults: { server?: 'lid' | 's.whatsapp.net' } = {}
): IrAddress {
    const colon = s.lastIndexOf(':')
    const dot = s.lastIndexOf('.')
    const sep = colon >= 0 ? colon : dot
    if (sep < 0) {
        throw new SyntaxError(`libsignal address: missing :device or .device in "${s}"`)
    }
    const head = s.slice(0, sep)
    const deviceStr = s.slice(sep + 1)
    const device = Number(deviceStr)
    if (!Number.isFinite(device) || device < 0) {
        throw new SyntaxError(`libsignal address: bad device "${deviceStr}" in "${s}"`)
    }

    let user = head
    let agent: number | undefined
    let server: IrServer | undefined = defaults.server

    const at = user.indexOf('@')
    if (at >= 0) {
        const srv = user.slice(at + 1)
        user = user.slice(0, at)
        const normalized = normalizeWaServer(srv)
        if (normalized === null) {
            throw new SyntaxError(`libsignal address: unknown server "${srv}" in "${s}"`)
        }
        server = normalized
    }

    const underscore = user.indexOf('_')
    if (underscore >= 0) {
        const agentStr = user.slice(underscore + 1)
        user = user.slice(0, underscore)
        const a = Number(agentStr)
        if (!Number.isFinite(a)) {
            throw new SyntaxError(`libsignal address: bad agent "${agentStr}" in "${s}"`)
        }
        agent = a
    }

    return {
        user,
        device,
        ...(agent !== undefined ? { agent } : {}),
        ...(server !== undefined ? { server } : {})
    }
}

export function toLibsignalAddress(addr: IrAddress): string {
    const agent = addr.agent !== undefined ? `_${addr.agent}` : ''
    const server = addr.server ? `@${addr.server}` : ''
    return `${addr.user}${server}${agent}:${addr.device}`
}

/**
 * Address of a `signalIdentities` entry. Accepts the raw store addresses that
 * wa-store-migrate <= 0.1.2 used as keys for some sources, too.
 */
export function parseIdentityKey(key: string): IrAddress {
    let addr: IrAddress
    try {
        addr = parseIrAddressKey(key)
    } catch {
        addr = parseLibsignalAddress(key)
    }
    if (addr.server !== undefined || addr.agent === undefined) return addr
    const server = serverFromAgent(addr.agent)
    return { user: addr.user, device: addr.device, ...(server ? { server } : {}) }
}
