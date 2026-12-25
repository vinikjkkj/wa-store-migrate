// Just enough of the protobuf wire format for fields zapo's generated codecs do
// not know. Unlike those, it keeps unknown fields and the order of fields.

const WIRE_VARINT = 0
const WIRE_BYTES = 2

export type WireValue = bigint | Uint8Array
export type WireField = readonly [field: number, value: WireValue]

/** `null` when the bytes are not a well-formed message of varint and bytes fields. */
export function readWire(bytes: Uint8Array): WireField[] | null {
    const fields: WireField[] = []
    let p = 0
    const varint = (): bigint | null => {
        let v = 0n
        for (let shift = 0n; shift < 70n; shift += 7n) {
            const b = bytes[p]
            if (b === undefined) return null
            p += 1
            v |= BigInt(b & 0x7f) << shift
            if (b < 0x80) return v
        }
        return null
    }
    while (p < bytes.length) {
        const tag = varint()
        if (tag === null || tag >> 3n === 0n) return null
        const field = Number(tag >> 3n)
        const wire = Number(tag & 7n)
        const v = varint()
        if (v === null) return null
        if (wire === WIRE_BYTES) {
            const end = p + Number(v)
            if (end > bytes.length) return null
            fields.push([field, bytes.slice(p, end)])
            p = end
        } else if (wire === WIRE_VARINT) fields.push([field, v])
        else return null
    }
    return fields
}

function pushVarint(value: bigint, out: number[]): void {
    let v = BigInt.asUintN(64, value)
    while (v > 0x7fn) {
        out.push(Number(v & 0x7fn) | 0x80)
        v >>= 7n
    }
    out.push(Number(v))
}

export function writeWire(fields: readonly WireField[]): Uint8Array {
    const parts: Uint8Array[] = []
    for (const [field, value] of fields) {
        const head: number[] = []
        const isBytes = value instanceof Uint8Array
        pushVarint(BigInt(field * 8 + (isBytes ? WIRE_BYTES : WIRE_VARINT)), head)
        pushVarint(isBytes ? BigInt(value.length) : value, head)
        parts.push(Uint8Array.from(head))
        if (isBytes) parts.push(value)
    }
    return new Uint8Array(Buffer.concat(parts))
}

function lastValue(fields: readonly WireField[], field: number): WireValue | undefined {
    return fields.filter(([n]) => n === field).at(-1)?.[1]
}

/** Last value of a bytes field, as protobuf readers see it. */
export function wireBytes(fields: readonly WireField[], field: number): Uint8Array | undefined {
    const v = lastValue(fields, field)
    return v instanceof Uint8Array ? v : undefined
}

/** Last value of an int64 field; 0 when absent. */
export function wireNumber(fields: readonly WireField[], field: number): number {
    const v = lastValue(fields, field)
    return typeof v === 'bigint' ? Number(BigInt.asIntN(64, v)) : 0
}
