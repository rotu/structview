/** @file An IPv4 packet (RFC 791) */
import { be } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

export const { Ipv4 } = namespace(be, ({ struct, constant, basic, u8, u16, u32, bytes }) => {
  const version = basic({
    size: 1,
    get: (dataView: DataView, at: number): number => dataView.getUint8(at) >> 4,
    set: (dataView: DataView, at: number, value: number): void => {
      dataView.setUint8(at, (value << 4) | (dataView.getUint8(at) & 0xf))
    },
  })
  /** In bytes, though it is stored as a number of 32-bit words */
  const headerLength = basic({
    size: 1,
    get: (dataView: DataView, at: number): number => (dataView.getUint8(at) & 0xf) * 4,
    set: (dataView: DataView, at: number, value: number): void => {
      if (value % 4 !== 0 || value < 0 || 60 < value) {
        throw new RangeError(`A header is up to 15 words of 4 bytes, not ${value} bytes`)
      }
      dataView.setUint8(at, (dataView.getUint8(at) & 0xf0) | (value / 4))
    },
  })
  const Ipv4 = struct(
    (e) => {
      const header_length = e.field(headerLength)
      const options = e.field(bytes, { to: header_length })
      const total_length = e.field(u16)
      const payload = e.field(bytes, { to: total_length })
      return {
        fields: {
          header_length,
          /** The other half of the same byte */
          version: constant(version, 4).at(0),
          dscp_ecn: u8,
          total_length,
          identification: u16,
          flags_fragment_offset: u16,
          ttl: u8,
          protocol: u8,
          header_checksum: u16,
          source: u32,
          destination: u32,
          options,
          payload,
        },
      }
    },
    {
      /** The ones' complement of the header's sum in 16-bit words, with the checksum as 0 */
      finish: ({ header_length, header_checksum }, packet) => {
        let sum = -header_checksum
        for (let i = 0; i < header_length; i += 2) sum += packet[i]! * 256 + packet[i + 1]!
        while (0xffff < sum) sum = (sum & 0xffff) + (sum >>> 16)
        return { header_checksum: ~sum & 0xffff }
      },
    },
  )
  return { Ipv4 }
})
