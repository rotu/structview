/** @file An IPv4 packet (RFC 791) */
import { structBytes, type Struct } from "#src/mod.ts"
import { be } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

export const { Ipv4 } = namespace(be, ({ struct, bitfields, u8, u16, u32, bytes }) => {
  const Fragment = bitfields(2, {
    /** In units of 8 bytes */
    offset: { from: 0, count: 13 },
    more_fragments: 13,
    dont_fragment: 14,
  })
  const Ipv4 = struct(
    (e) => {
      const first = e.bitfields(1, {
        version: { from: 4, count: 4 },
        /** The header's length, in words of 4 bytes */
        ihl: { from: 0, count: 4 },
      })
      const total_length = e.field(u16)
      return {
        fields: {
          ...first,
          dscp_ecn: u8,
          total_length,
          identification: u16,
          fragment: Fragment,
          ttl: u8,
          protocol: u8,
          header_checksum: u16,
          source: u32,
          destination: u32,
          ...e.par({ end: [first.ihl, (words) => words * 4] }, { options: bytes }),
          ...e.par({ end: total_length }, { payload: bytes }),
        },
      }
    },
    {
      init: ({ options = new Uint8Array(), payload = new Uint8Array() }) => ({
        version: 4,
        ihl: 5 + options.length / 4,
        total_length: 20 + options.length + payload.length,
      }),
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
  ip: Struct & { readonly header_checksum: number; readonly ihl: number },
): number {
  const bytes = structBytes(ip)
  let sum = -ip.header_checksum
  for (let i = 0; i < 4 * ip.ihl; i += 2) sum += bytes[i]! * 256 + bytes[i + 1]!
  while (0xffff < sum) sum = (sum & 0xffff) + (sum >>> 16)
  return ~sum & 0xffff
}
