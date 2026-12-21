/**
 * @file An IPv4 packet (RFC 791): the header's length, in 32-bit words, is the low nibble of its
 *   first byte, and the total length covers the header and the payload. So the options' and the
 *   payload's lengths are calcs over two fields of the header. A calc is a value, so the header's
 *   length, which both read, is written once. (With bitfields, the header's length would be a field
 *   of its own.)
 */
import { binary, layout, layoutOf, structByteLength } from "#src/mod.ts"
import { describe, expect, test } from "vitest"

const be = binary({ endian: "big" })

class Ipv4 extends be.struct((d) => {
  const version_ihl = d.static(d.u8) // the version (4) in the high nibble, the header's length in words in the low
  const total_length = d.static(d.u16) // header and payload, in bytes
  const header_length = d.calc([version_ihl], (v) => (v & 0xf) * 4)
  return {
    version_ihl,
    dscp_ecn: d.u8(),
    total_length,
    identification: d.u16(),
    flags_fragment_offset: d.u16(),
    ttl: d.u8(),
    protocol: d.u8(),
    header_checksum: d.u16(),
    source: d.u32(),
    destination: d.u32(),
    options: d.bytes({ length: d.calc([header_length], (n) => n - 20) }),
    payload: d.bytes({ length: d.calc([total_length, header_length], (t, h) => t - h) }),
  }
}) {}

/** A UDP header: from port 12345 to port 53, 8 bytes long, no checksum */
const udpHeader = [0x30, 0x39, 0x00, 0x35, 0x00, 0x08, 0x00, 0x00]

function ipv4Bytes({
  options = [],
  payload,
  padding = 0,
  versionIhl = 0x45 + options.length / 4,
  totalLength = 20 + options.length + payload.length,
}: {
  options?: number[]
  payload: number[]
  padding?: number
  versionIhl?: number
  totalLength?: number
}): Uint8Array {
  const bytes = new Uint8Array(20 + options.length + payload.length + padding)
  const view = new DataView(bytes.buffer)
  view.setUint8(0, versionIhl)
  view.setUint16(2, totalLength)
  view.setUint16(4, 0x1c46)
  view.setUint16(6, 0x4000) // don't fragment
  view.setUint8(8, 64)
  view.setUint8(9, 17) // UDP
  view.setUint32(12, 0xc0a80001) // 192.168.0.1
  view.setUint32(16, 0xc0a800c7) // 192.168.0.199
  bytes.set(options, 20)
  bytes.set(payload, 20 + options.length)
  return bytes
}

describe("IPv4", () => {
  test("reads a header without options, and ignores the Ethernet padding after the packet", () => {
    const ip = new Ipv4(ipv4Bytes({ payload: udpHeader, padding: 18 }))
    expect(ip.version_ihl).toBe(0x45)
    expect(ip.total_length).toBe(28)
    expect(ip.ttl).toBe(64)
    expect(ip.protocol).toBe(17)
    expect(ip.source).toBe(0xc0a80001)
    expect(ip.destination).toBe(0xc0a800c7)
    expect([...ip.options]).toEqual([])
    expect([...ip.payload]).toEqual(udpHeader)
    expect(structByteLength(ip)).toBe(28)
  })

  test("reads options, whose length comes from the header's length", () => {
    const routerAlert = [0x94, 0x04, 0x00, 0x00]
    const ip = new Ipv4(ipv4Bytes({ options: routerAlert, payload: udpHeader }))
    expect(ip.version_ihl).toBe(0x46)
    expect([...ip.options]).toEqual(routerAlert)
    expect([...ip.payload]).toEqual(udpHeader)
    expect(structByteLength(ip)).toBe(32)
  })

  test("the fields the lengths come from are read-only; the others can be edited in place", () => {
    const ip = new Ipv4(ipv4Bytes({ payload: udpHeader }))
    ip.ttl -= 1
    expect(ip.ttl).toBe(63)
    // @ts-expect-error read-only: the options' and the payload's lengths read it
    expect(() => (ip.version_ihl = 0x46)).toThrow(TypeError)
    // @ts-expect-error read-only: the payload's length reads it
    expect(() => (ip.total_length = 100)).toThrow(TypeError)
  })

  test("a header length, or a total length, too short for the header is an error", () => {
    expect(() => new Ipv4(ipv4Bytes({ payload: udpHeader, versionIhl: 0x44 }))).toThrow(RangeError)
    expect(() => new Ipv4(ipv4Bytes({ payload: [], totalLength: 16 }))).toThrow(RangeError)
  })

  test("a packet longer than the bytes given is an error", () => {
    const bytes = ipv4Bytes({ payload: udpHeader, totalLength: 40 })
    expect(() => new Ipv4(bytes)).toThrow(/payload needs 20 bytes, but only 8 are left/)
  })

  test("alloc needs the header's length and the total length", () => {
    const ip = Ipv4.alloc({ version_ihl: 0x45, total_length: 28, ttl: 64, protocol: 17 })
    expect(structByteLength(ip)).toBe(28)
    expect(ip.options.length).toBe(0)
    expect(ip.payload.length).toBe(8)
    ip.payload.set(udpHeader)
    expect(new Ipv4(ipv4Bytes({ payload: udpHeader })).payload).toEqual(ip.payload)
    // @ts-expect-error total_length is needed: the payload's length reads it
    expect(() => Ipv4.alloc({ version_ihl: 0x45 })).toThrow(TypeError)
  })

  test("layout information: offsets are fixed up to the options; lengths name what they read", () => {
    const members = Ipv4[layout].members
    expect(members.map((m) => [m.name, m.byteOffset, m.setsLayout])).toEqual([
      ["version_ihl", 0, true],
      ["dscp_ecn", 1, false],
      ["total_length", 2, true],
      ["identification", 4, false],
      ["flags_fragment_offset", 6, false],
      ["ttl", 8, false],
      ["protocol", 9, false],
      ["header_checksum", 10, false],
      ["source", 12, false],
      ["destination", 16, false],
      ["options", 20, false],
      ["payload", undefined, false],
    ])
    expect(layoutOf(members[10]!.type)).toMatchObject({
      kind: "bytes",
      length: { kind: "calc", reads: ["version_ihl"] },
    })
    expect(layoutOf(members[11]!.type)).toMatchObject({
      kind: "bytes",
      length: { kind: "calc", reads: ["total_length", "version_ihl"] },
    })
  })
})
