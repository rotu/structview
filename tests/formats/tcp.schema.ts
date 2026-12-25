/**
 * @file A TCP header (RFC 9293, 3.1). Its options are a sequence that can end before its place
 *   does: an option of the kind 0 is the last, and what follows it is padding. The library is plain
 *   data, and its hooks, which JSON cannot hold, are beside it: `bind(tcp, extend(standard,
 *   tcpEnvironment))`.
 */
import type { LayoutContext } from "#src/library-standard.ts"

/** The format, as data */
export const tcp = {
  types: {
    Tcp: {
      type: "struct",
      onLayout: "tcp_header",
      fields: {
        source_port: { at: 0, type: "u16be" },
        destination_port: { at: 2, type: "u16be" },
        sequence: { at: 4, type: "u32be" },
        acknowledgment: { at: 8, type: "u32be" },
        /** The high nibble is the header's length in 32-bit words */
        data_offset: { at: 12, type: "u8" },
        flags: { at: 13, type: "u8" },
        window: { at: 14, type: "u16be" },
        checksum: { at: 16, type: "u16be" },
        urgent: { at: 18, type: "u16be" },
        options: { type: "Options" },
      },
    },
    Options: { type: "sequence", of: "Option", onNext: "tcp_next_option" },
    /** The kinds 0 (the end) and 1 (padding) are a byte alone. The rest say their length. */
    Option: {
      type: "struct",
      onLayout: "tcp_option",
      fields: {
        kind: { at: 0, type: "u8" },
        length: { type: "u8", optional: true },
        data: { type: "bytes", optional: true },
      },
    },
  },
} as const

/** What `tcp` needs of its environment, besides the standard types */
export const tcpEnvironment = {
  hooks: {
    tcp_header: ({
      fields: { data_offset, options },
    }: LayoutContext<typeof tcp, "Tcp">): { end: number } =>
      options.place({ at: 20, to: (data_offset.value >> 4) * 4 }),
    tcp_next_option: (previous: {
      readonly end: number
      readonly fields: { readonly kind: { readonly value: number } }
    }): { at: number } | undefined =>
      previous.fields.kind.value === 0 ? undefined : { at: previous.end },
    /** The length counts the kind and itself */
    tcp_option(c: LayoutContext<typeof tcp, "Option">): { end: number } {
      const { kind, data } = c.fields
      if (kind.value <= 1) return kind
      const length = c.fields.length.place({ at: 1 })
      return data.place({ at: 2, size: length.value - 2 })
    },
  },
}
