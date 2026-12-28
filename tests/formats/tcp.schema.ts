/**
 * @file A TCP header (RFC 9293, 3.1). Two kinds of option are a byte alone, and the others say how
 *   long they are. A type is not one or the other by what is in it, so `optionsOf` tells them
 *   apart.
 */
import { be } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

export const { Tcp, Option } = namespace(be, ({ struct, basic, u8, u16, u32, bytes }) => {
  /** An option of any kind but 0, which ends them, and 1, which is padding */
  const Option = struct((e) => {
    const length = e.field(u8)
    return { fields: { kind: u8, length, data: e.field(bytes, { to: length }) } }
  })
  /** In bytes, though it is stored as a number of 32-bit words, in the high half of a byte */
  const dataOffset = basic({
    size: 1,
    get: (dataView: DataView, at: number): number => (dataView.getUint8(at) >> 4) * 4,
    set: (dataView: DataView, at: number, value: number): void => {
      if (value % 4 !== 0 || value < 0 || 60 < value) {
        throw new RangeError(`A header is up to 15 words of 4 bytes, not ${value} bytes`)
      }
      dataView.setUint8(at, (value << 2) | (dataView.getUint8(at) & 0xf))
    },
  })
  const Tcp = struct((e) => {
    const data_offset = e.field(dataOffset)
    const options = e.field(bytes, { to: data_offset })
    return {
      fields: {
        source_port: u16,
        destination_port: u16,
        sequence: u32,
        acknowledgment: u32,
        data_offset,
        flags: u8,
        window: u16,
        checksum: u16,
        urgent: u16,
        options,
      },
    }
  })
  return { Tcp, Option }
})

/** Those of a header that hold something, up to the end or the option that says so */
export function* optionsOf({
  options,
}: InstanceType<typeof Tcp>): Generator<InstanceType<typeof Option>, void, undefined> {
  for (let at = 0; at < options.length && options[at] !== 0;) {
    if (options[at] === 1) {
      at++
      continue
    }
    const option = Option.viewPrefix(options.subarray(at))
    yield option
    at += option.length
  }
}
