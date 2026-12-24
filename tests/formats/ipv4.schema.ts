/**
 * @file An IPv4 packet (RFC 791): the library, which is plain data, and the calcs it declares,
 *   which JSON cannot hold. It needs no imports. Bind it to an environment whose `calcs` are
 *   `ipv4Calcs`.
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
      size: { ref: "total_length" },
      params: ["version_ihl", "total_length"],
      fields: {
        version_ihl: { at: 0, type: "u8", role: "static" },
        dscp_ecn: { at: 1, type: "u8" },
        total_length: { at: 2, type: "u16be", role: "static" },
        identification: { at: 4, type: "u16be" },
        flags_fragment_offset: { at: 6, type: "u16be" },
        ttl: { at: 8, type: "u8" },
        protocol: { at: 9, type: "u8" },
        header_checksum: { at: 10, type: "u16be" },
        source: { at: 12, type: "u32be" },
        destination: { at: 16, type: "u32be" },
        options: {
          at: 20,
          type: "bytes",
          size: { calc: "ihl_options", args: [{ ref: "version_ihl" }] },
        },
        payload: { at: { end: "options" }, type: "bytes" },
      },
    },
  },
  calcs: { ihl_options: { args: ["number"] } },
} as const

/** What the calcs in `ipv4` work out */
export const ipv4Calcs = {
  /**
   * The options' size. The low nibble of the first byte is the header's length in 32-bit words, and
   * 20 bytes of the header are not options.
   */
  ihl_options: (version_ihl: number): number => (version_ihl & 0xf) * 4 - 20,
}
