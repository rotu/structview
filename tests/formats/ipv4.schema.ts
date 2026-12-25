/**
 * @file An IPv4 packet (RFC 791): the library, which is plain data, and its hooks, which JSON
 *   cannot hold. Bind it with `extend(standard, ipv4Environment)`.
 */
import type { FieldsOf } from "#src/library-standard.ts"

/** The format, as data */
export const ipv4 = {
  types: {
    Ipv4: {
      type: "struct",
      onSize: "ipv4_size",
      onFinish: "ipv4_checksum",
      fields: {
        version_ihl: { at: 0, type: "u8", readonly: true },
        dscp_ecn: { at: 1, type: "u8" },
        total_length: { at: 2, type: "u16be", readonly: true },
        identification: { at: 4, type: "u16be" },
        flags_fragment_offset: { at: 6, type: "u16be" },
        ttl: { at: 8, type: "u8" },
        protocol: { at: 9, type: "u8" },
        header_checksum: { at: 10, type: "u16be" },
        source: { at: 12, type: "u32be" },
        destination: { at: 16, type: "u32be" },
        options: { type: "bytes", onPlace: "ipv4_options" },
        payload: { type: "bytes", onPlace: "ipv4_payload" },
      },
    },
  },
} as const

type Ipv4Fields = FieldsOf<typeof ipv4, "Ipv4">

/** What `ipv4` needs of its environment, besides the standard types */
export const ipv4Environment = {
  hooks: {
    /** The low nibble of the first byte is the header's length in 32-bit words */
    ipv4_options: ({ version_ihl, destination }: Ipv4Fields): { at: number; to: number } => ({
      at: destination.end,
      to: (version_ihl.value & 0xf) * 4,
    }),
    ipv4_payload: ({ options, total_length }: Ipv4Fields): { at: number; to: number } => ({
      at: options.end,
      to: total_length.value,
    }),
    ipv4_size: ({ total_length }: Ipv4Fields): number => total_length.value,
    /** The ones' complement of the header's sum in 16-bit words, in which the checksum counts as 0 */
    ipv4_checksum(
      view: { readonly options: Uint8Array; readonly header_checksum: number },
      bytes: Uint8Array,
    ): { header_checksum: number } {
      let sum = -view.header_checksum
      for (let i = 0; i < 20 + view.options.length; i += 2) sum += bytes[i]! * 256 + bytes[i + 1]!
      while (0xffff < sum) sum = (sum & 0xffff) + (sum >>> 16)
      return { header_checksum: ~sum & 0xffff }
    },
  },
}
