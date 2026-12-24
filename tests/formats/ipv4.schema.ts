/**
 * @file An IPv4 packet (RFC 791) as a library: plain data, with no imports. The environment gives
 *   `ihl_options`, the options' size from the low nibble of the first byte.
 */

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
