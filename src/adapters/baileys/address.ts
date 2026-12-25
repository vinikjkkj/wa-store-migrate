// Baileys keys sessions/identities/sender-keys by `<user>[_<agent>].<device>`,
// where agent encodes the WA domainType (LID=1, hosted=128/129, PN=0/absent).
// Diverges from the generic IR address shape — bridged here.
//
// 6.x drops the domain: a LID user is written as `<lid user>.<device>`, just
// like a phone number.

import { agentFromServer, serverFromAgent } from '@codec/address'
import type { IrAddress, IrServer } from '@ir/address'

const STATUS_SUFFIX = '_status'

function signalUser(addr: IrAddress, withDomain: boolean): string {
    const agent = withDomain ? agentFromServer(addr.server) : undefined
    return agent !== undefined ? `${addr.user}_${agent}` : addr.user
}

export function toBaileysProtocolAddress(addr: IrAddress, withDomain = true): string {
    return `${signalUser(addr, withDomain)}.${addr.device}`
}

/** Id of a `session` row. Since 7.2 status updates have a session of their own. */
export function toBaileysSessionId(addr: IrAddress, withDomain = true): string {
    const base = toBaileysProtocolAddress(addr, withDomain)
    return addr.scope === 'status' ? `${base}${STATUS_SUFFIX}` : base
}

export function toBaileysSenderKeyName(
    groupId: string,
    sender: IrAddress,
    withDomain = true
): string {
    return `${groupId}::${signalUser(sender, withDomain)}::${sender.device}`
}

export function fromBaileysProtocolAddress(key: string): IrAddress {
    const sep = key.lastIndexOf('.')
    const colonFallback = sep < 0 ? key.lastIndexOf(':') : sep
    if (colonFallback < 0) {
        throw new SyntaxError(`baileys protocol address: missing separator in "${key}"`)
    }
    const head = key.slice(0, colonFallback)
    const deviceStr = key.slice(colonFallback + 1)
    const device = Number(deviceStr)
    if (!Number.isFinite(device) || device < 0) {
        throw new SyntaxError(`baileys protocol address: bad device "${deviceStr}" in "${key}"`)
    }
    let user = head
    let server: IrServer | undefined
    const underscore = head.lastIndexOf('_')
    if (underscore >= 0) {
        const dtStr = head.slice(underscore + 1)
        const dt = Number(dtStr)
        if (Number.isFinite(dt)) {
            user = head.slice(0, underscore)
            server = serverFromAgent(dt)
        }
    }
    return {
        user,
        device,
        ...(server !== undefined ? { server } : {})
    }
}

export function fromBaileysSessionId(id: string): IrAddress {
    if (!id.endsWith(STATUS_SUFFIX)) return fromBaileysProtocolAddress(id)
    return { ...fromBaileysProtocolAddress(id.slice(0, -STATUS_SUFFIX.length)), scope: 'status' }
}

export function fromBaileysSenderKeyName(
    encoded: string
): { groupId: string; sender: IrAddress } | null {
    const firstSep = encoded.indexOf('::')
    const lastSep = encoded.lastIndexOf('::')
    if (firstSep < 0 || lastSep <= firstSep) return null
    const groupId = encoded.slice(0, firstSep)
    const senderHead = encoded.slice(firstSep + 2, lastSep)
    const deviceStr = encoded.slice(lastSep + 2)
    const device = Number(deviceStr)
    if (!Number.isFinite(device)) return null
    return { groupId, sender: fromBaileysProtocolAddress(`${senderHead}.${device}`) }
}
