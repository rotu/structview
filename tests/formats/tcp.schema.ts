/**
 * @file A TCP header (RFC 9293, 3.1). Its options are a sequence that can end before its place
 *   does: an option of the kind 0 is the last, and what follows it is padding. The library is plain
 *   data, and its hooks, which JSON cannot hold, are beside it: `bind(tcp, extend(standard,
 *   tcpEnvironment))`.
 */
import type { FieldsOf } from "#src/library-standard.ts"

/** The format, as data */
export const tcp = {
  types: {
    Tcp: {
      type: "struct",
      onSize: "tcp_header_size",
      fields: {
        source_port: { at: 0, type: "u16be" },
        destination_port: { at: 2, type: "u16be" },
        sequence: { at: 4, type: "u32be" },
        acknowledgment: { at: 8, type: "u32be" },
        /** The high nibble is the header's length in 32-bit words */
        data_offset: { at: 12, type: "u8", readonly: true },
        flags: { at: 13, type: "u8" },
        window: { at: 14, type: "u16be" },
        checksum: { at: 16, type: "u16be" },
        urgent: { at: 18, type: "u16be" },
        options: { type: "Options", onPlace: "tcp_options" },
      },
    },
    Options: { type: "sequence", of: "Option", onNext: "tcp_next_option" },
    /** The kinds 0 (the end) and 1 (padding) are a byte alone. The rest say their length. */
    Option: {
      type: "struct",
      onSize: "tcp_option_size",
      fields: {
        kind: { at: 0, type: "u8", readonly: true },
        length: { type: "u8", readonly: true, optional: true, onPlace: "tcp_option_length" },
        data: { type: "bytes", optional: true, onPlace: "tcp_option_data" },
      },
    },
  },
} as const

type OptionFields = FieldsOf<typeof tcp, "Option">

/** What `tcp` needs of its environment, besides the standard types */
export const tcpEnvironment = {
  hooks: {
    tcp_header_size: ({ options }: FieldsOf<typeof tcp, "Tcp">): number => options.end,
    tcp_options: ({ data_offset }: FieldsOf<typeof tcp, "Tcp">): { at: number; to: number } => ({
      at: 20,
      to: (data_offset.value >> 4) * 4,
    }),
    tcp_next_option: (previous: {
      readonly end: number
      readonly fields: OptionFields
    }): { at: number } | undefined =>
      previous.fields.kind.value === 0 ? undefined : { at: previous.end },
    tcp_option_length: ({ kind }: OptionFields): { at: number } | undefined =>
      1 < kind.value ? { at: 1 } : undefined,
    /** The length counts the kind and itself */
    tcp_option_data: ({ length }: OptionFields): { at: number; size: number } | undefined =>
      length && { at: 2, size: length.value! - 2 },
    tcp_option_size: ({ kind, data }: OptionFields): number => (data ?? kind).end,
  },
}
