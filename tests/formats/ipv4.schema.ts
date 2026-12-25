/**
 * @file An IPv4 packet (RFC 791): the library, which is plain data, and its hooks, which JSON
 *   cannot hold. It needs no imports. Bind it to an environment whose `hooks` are `ipv4Hooks`.
 */

/** The format, as data */
export const ipv4 = {
  types: {
    u8: { size: 1 },
    u16be: { size: 2 },
    u32be: { size: 4 },
    bytes: {},
    Ipv4: {
      type: "struct",
      onLayout: "ipv4_header_size",
      onFinish: "ipv4_checksum",
      size: "$total_length",
      vars: ["$version_ihl", "$total_length", "$header_size"],
      fields: {
        version_ihl: { at: 0, type: "u8", value: "$version_ihl" },
        dscp_ecn: { at: 1, type: "u8" },
        total_length: { at: 2, type: "u16be", value: "$total_length" },
        identification: { at: 4, type: "u16be" },
        flags_fragment_offset: { at: 6, type: "u16be" },
        ttl: { at: 8, type: "u8" },
        protocol: { at: 9, type: "u8" },
        header_checksum: { at: 10, type: "u16be" },
        source: { at: 12, type: "u32be" },
        destination: { at: 16, type: "u32be" },
        options: { at: 20, to: "$header_size", type: "bytes" },
        payload: { at: "$header_size", to: "$total_length", type: "bytes" },
      },
    },
  },
} as const

/** The hooks that `ipv4` names */
export const ipv4Hooks = {
  /** The low nibble of the first byte is the header's length in 32-bit words */
  ipv4_header_size: (vars: { readonly $version_ihl: number }): { $header_size: number } => ({
    $header_size: (vars.$version_ihl & 0xf) * 4,
  }),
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
}
