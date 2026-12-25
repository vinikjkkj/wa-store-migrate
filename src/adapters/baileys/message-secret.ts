// Ids of `message-secret` records (7.2+): chat, sender and message id joined
// with `_`. The first two are user JIDs without a device; anything a file name
// or the separator could trip over is percent-escaped.
import { splitWaJid } from '@codec/address'

function escapePart(part: string): string {
    return part.replace(/[%_:/\\<>"|?*\u0000-\u001f]/g, (c) => {
        return `%${c.charCodeAt(0).toString(16).padStart(2, '0')}`
    })
}

function unescapePart(part: string): string {
    return part.replace(/%([0-9a-f]{2})/gi, (_, hex: string) =>
        String.fromCharCode(parseInt(hex, 16))
    )
}

function plainJid(jid: string): string {
    const { user, server } = splitWaJid(jid)
    if (server === 'hosted.lid') return `${user}@lid`
    if (server === 'hosted') return `${user}@s.whatsapp.net`
    return `${user}@${server}`
}

export function toBaileysMessageSecretId(
    chatJid: string,
    senderJid: string,
    messageId: string
): string {
    return [plainJid(chatJid), plainJid(senderJid), messageId].map(escapePart).join('_')
}

export function fromBaileysMessageSecretId(
    id: string
): { readonly chatJid: string; readonly senderJid: string; readonly messageId: string } | null {
    const parts = id.split('_')
    if (parts.length !== 3) return null
    const [chatJid, senderJid, messageId] = parts.map(unescapePart) as [string, string, string]
    return { chatJid, senderJid, messageId }
}
