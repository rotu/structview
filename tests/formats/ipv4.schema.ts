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
      size: { ref: "total_length" },
      params: {
        version_ihl: { ref: "version_ihl" },
        total_length: { ref: "total_length" },
      },
      fields: [
        { name: "version_ihl", type: "u8", role: "static" },
        { name: "dscp_ecn", type: "u8" },
        { name: "total_length", type: "u16be", role: "static" },
        { name: "identification", type: "u16be" },
        { name: "flags_fragment_offset", type: "u16be" },
        { name: "ttl", type: "u8" },
        { name: "protocol", type: "u8" },
        { name: "header_checksum", type: "u16be" },
        { name: "source", type: "u32be" },
        { name: "destination", type: "u32be" },
        {
          name: "options",
          type: "bytes",
          size: { calc: "ihl_options", args: [{ ref: "version_ihl" }] },
        },
        { name: "payload", type: "bytes" },
      ],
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
