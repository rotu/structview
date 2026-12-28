/**
 * @file A TCP header (RFC 9293, 3.1). Two kinds of option are a byte alone, and the others say how
 *   long they are. A type is not one or the other by what is in it, so `optionsOf` tells them
 *   apart.
 */
import { be } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

export const { Tcp, Option } = namespace(
  be,
  ({ struct, basic, bits, bitfields, u8, u16, u32, bytes }) => {
    /** An option of any kind but 0, which ends them, and 1, which is padding */
    const Option = struct((e) => {
      const length = e.field(u8)
      return { fields: { kind: u8, length, data: e.field(bytes, { to: length }) } }
    })
    const words = bits(u8, { from: 4, count: 4 })
    /** In bytes, though it is stored as a number of 32-bit words */
    const dataOffset = basic<number>({
      size: 1,
      get: (dataView, at, size) => words.get(dataView, at, size) * 4,
      set: (dataView, at, value, size) => words.set(dataView, at, value / 4, size),
    })
    const Flags = bitfields(u8, { fin: 0, syn: 1, rst: 2, psh: 3, ack: 4, urg: 5, ece: 6, cwr: 7 })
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
          flags: Flags,
          window: u16,
          checksum: u16,
          urgent: u16,
          options,
        },
      }
    })
    return { Tcp, Option }
  },
)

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
