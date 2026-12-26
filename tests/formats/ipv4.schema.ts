/** @file An IPv4 packet (RFC 791) */
import { be } from "#src/library-tools.ts"
import { library } from "#src/library-types.ts"

export const { Ipv4 } = library(be, ({ struct, u8, u16, u32, bytes }) => ({
  Ipv4: struct({
    fields: {
      /** The low nibble is the header's length in 32-bit words */
      version_ihl: u8({ at: 0 }),
      dscp_ecn: u8({ at: 1 }),
      total_length: u16({ at: 2 }),
      identification: u16({ at: 4 }),
      flags_fragment_offset: u16({ at: 6 }),
      ttl: u8({ at: 8 }),
      protocol: u8({ at: 9 }),
      header_checksum: u16({ at: 10 }),
      source: u32({ at: 12 }),
      destination: u32({ at: 16 }),
      options: bytes,
      payload: bytes,
    },
    layout({ fields: { version_ihl, total_length, destination, options, payload } }) {
      const { end } = options.place({ at: destination.end, to: (version_ihl.value & 0xf) * 4 })
      return payload.place({ at: end, to: total_length.value })
    },
    /** The ones' complement of the header's sum in 16-bit words, in which the checksum counts as 0 */
    finish({ options, header_checksum }, packet) {
      let sum = -header_checksum
      for (let i = 0; i < 20 + options.length; i += 2) sum += packet[i]! * 256 + packet[i + 1]!
      while (0xffff < sum) sum = (sum & 0xffff) + (sum >>> 16)
      return { header_checksum: ~sum & 0xffff }
    },
  }),
}))
