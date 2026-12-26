/**
 * @file A TCP header (RFC 9293, 3.1). Its options are a sequence that can end before its place
 *   does: an option of the kind 0 is the last, and what follows it is padding.
 */
import { be } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

export const { Tcp, Options } = namespace(
  be,
  ({ struct, packed, sequence, u8, u16, u32, bytes }) => {
    /** The kinds 0 (the end) and 1 (padding) are a byte alone. The rest say their length. */
    const Option = struct({
      fields: {
        kind: u8.at(0),
        length: u8.field({ optional: true }),
        data: bytes.field({ optional: true }),
      },
      /** The length counts the kind and itself */
      layout({ fields: { kind, length, data } }) {
        if (kind.value <= 1) return kind
        return data.place({ at: 2, size: length.place({ at: 1 }).value - 2 })
      },
    })
    const Options = sequence(Option, {
      next: ({ end, fields: { kind } }) => (kind.value === 0 ? undefined : { at: end }),
    })
    const header = packed({
      source_port: u16,
      destination_port: u16,
      sequence: u32,
      acknowledgment: u32,
      /** The high nibble is the header's length in 32-bit words */
      data_offset: u8,
      flags: u8,
      window: u16,
      checksum: u16,
      urgent: u16,
    })
    const Tcp = struct({
      fields: {
        ...header.fields,
        options: Options,
      },
      layout: ({ fields: { data_offset, options } }) =>
        options.place({ at: header.size, to: (data_offset.value >> 4) * 4 }),
    })
    return { Tcp, Options, Option }
  },
)
