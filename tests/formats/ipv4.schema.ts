/** @file An IPv4 packet (RFC 791) */
import { be } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

export const { Ipv4 } = namespace(be, ({ struct, packed, u8, u16, u32, bytes }) => {
  const header = packed({
    /** The low nibble is the header's length in 32-bit words */
    version_ihl: u8,
    dscp_ecn: u8,
    total_length: u16,
    identification: u16,
    flags_fragment_offset: u16,
    ttl: u8,
    protocol: u8,
    header_checksum: u16,
    source: u32,
    destination: u32,
  })
  const Ipv4 = struct({
    fields: {
      ...header.fields,
      options: bytes,
      payload: bytes,
    },
    layout({ fields: { version_ihl, total_length, options, payload } }) {
      const { end } = options.place({ at: header.size, to: (version_ihl.value & 0xf) * 4 })
      return payload.place({ at: end, to: total_length.value })
    },
    /** The ones' complement of the header's sum in 16-bit words, in which the checksum counts as 0 */
    finish({ options, header_checksum }, packet) {
      let sum = -header_checksum
      for (let i = 0; i < header.size + options.length; i += 2)
        sum += packet[i]! * 256 + packet[i + 1]!
      while (0xffff < sum) sum = (sum & 0xffff) + (sum >>> 16)
      return { header_checksum: ~sum & 0xffff }
    },
  })
  return { Ipv4 }
})
