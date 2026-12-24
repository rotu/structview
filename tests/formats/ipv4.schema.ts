/**
 * @file An IPv4 packet (RFC 791): the library, which is plain data, and its hook, which JSON cannot
 *   hold. It needs no imports. Bind it to an environment whose `hooks` are `ipv4Hooks`.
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
      size: "total_length",
      vars: ["version_ihl", "total_length", "header_size"],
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
        options: { at: 20, to: "header_size", type: "bytes" },
        payload: { at: "header_size", to: "total_length", type: "bytes" },
      },
    },
  },
} as const

/** What sets the vars in `ipv4` that are not fields */
export const ipv4Hooks = {
  /** The low nibble of the first byte is the header's length in 32-bit words */
  Ipv4(vars: { readonly version_ihl: number; header_size: number }): void {
    vars.header_size = (vars.version_ihl & 0xf) * 4
  },
}
