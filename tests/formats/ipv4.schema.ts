/** @file An IPv4 packet (RFC 791) */
import { structBytes, type Struct } from "#src/mod.ts"
import { be } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

export const { Ipv4 } = namespace(be, ({ struct, basic, bits, bitfields, u8, u16, u32, bytes }) => {
  const words = bits(1, { from: 0, count: 4 })
  /** In bytes, though it is stored as a number of 32-bit words */
  const headerLength = basic<number>({
    size: 1,
    get: (dataView, at, size) => words.get(dataView, at, size) * 4,
    set: (dataView, at, value, size) => words.set(dataView, at, value / 4, size),
  })
  const Fragment = bitfields(2, {
    /** In units of 8 bytes */
    offset: { from: 0, count: 13 },
    more_fragments: 13,
    dont_fragment: 14,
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
          version: bits(1, { from: 4, count: 4 }).at(0),
          dscp_ecn: u8,
          total_length,
          identification: u16,
          fragment: Fragment,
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
      init: () => ({ version: 4 }),
      check: (ip) => ({
        version: ip.version === 4,
        header_checksum: ip.header_checksum === headerChecksum(ip),
      }),
    },
  )
  return { Ipv4 }
})

/** The ones' complement of the header's sum in 16-bit words, with the checksum as 0 */
export function headerChecksum(
  ip: Struct & { readonly header_checksum: number; readonly header_length: number },
): number {
  const bytes = structBytes(ip)
  let sum = -ip.header_checksum
  for (let i = 0; i < ip.header_length; i += 2) sum += bytes[i]! * 256 + bytes[i + 1]!
  while (0xffff < sum) sum = (sum & 0xffff) + (sum >>> 16)
  return ~sum & 0xffff
}
