/**
 * @file A TCP header (RFC 9293, 3.1). Its options are a sequence that can end before its place
 *   does: an option of the kind 0 is the last, and what follows it is padding.
 */
import { be } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

export const { Tcp, Options, Option } = namespace(
  be,
  ({ struct, basic, sequence, none, u8, u16, u32, bytes }) => {
    const Option = struct((e) => {
      const kind = e.field(u8)
      /** The kinds 0 (the end) and 1 (padding) are a byte alone. The rest say their length. */
      const length = e.field((get) => (get(kind) <= 1 ? none : u8))
      const data = e.field((get) => (get(kind) <= 1 ? none : bytes), { to: length })
      return { fields: { kind, length, data } }
    })
    const Options = sequence(Option, {
      next: ({ end, fields: { kind } }) => (kind.value === 0 ? undefined : { at: end }),
    })
    /** In bytes, though it is stored as a number of 32-bit words, in the high half of a byte */
    const dataOffset = basic({
      size: 1,
      get: (dataView: DataView, at: number): number => (dataView.getUint8(at) >> 4) * 4,
      set(dataView: DataView, at: number, value: number): void {
        if (value % 4 !== 0 || value < 0 || 60 < value) {
          throw new RangeError(`A header is up to 15 words of 4 bytes, not ${value} bytes`)
        }
        dataView.setUint8(at, (value << 2) | (dataView.getUint8(at) & 0xf))
      },
    })
    const Tcp = struct((e) => {
      const data_offset = e.field(dataOffset)
      const options = e.field(Options, { to: data_offset, align: 4 })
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
    return { Tcp, Options, Option }
  },
)
