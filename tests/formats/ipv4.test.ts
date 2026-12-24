/**
 * @file An IPv4 packet (RFC 791): the header's length, in 32-bit words, is the low nibble of its
 *   first byte, and the options' length is a calc over it. (With bitfields, the header's length
 *   would be a field of its own.) The total length is the packet's size, so the payload is the rest
 *   of the packet. In a minimum-size Ethernet frame, padding follows it: the frame reads the packet
 *   by prefix.
 */
import { binary, layout, layoutOf, structByteLength, alloc, view, viewPrefix } from "#src/mod.ts"
import { describe, expect, test } from "vitest"

const be = binary({ endian: "big" })

const Ipv4 = be.obj((d) => {
  const version_ihl = d.static(d.u8) // the version (4) in the high nibble, the header's length in words in the low
  const total_length = d.static(d.u16) // header and payload, in bytes
  return {
    params: { version_ihl, total_length },
    byteLength: total_length,
    fields: {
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
      options: d.bytes({ length: d.calc([version_ihl], (v) => (v & 0xf) * 4 - 20) }),
      payload: d.bytes(),
    },
  }
})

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
  test("reads a header without options", () => {
    const ip = view(Ipv4, ipv4Bytes({ payload: udpHeader }))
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

  test("in a minimum-size Ethernet frame, padding follows the packet: read it by prefix", () => {
    const bytes = ipv4Bytes({ payload: udpHeader, padding: 18 })
    expect(() => view(Ipv4, bytes)).toThrow(RangeError) // the total length is 28, not 46
    const ip = viewPrefix(Ipv4, bytes)
    expect(structByteLength(ip)).toBe(28)
    expect([...ip.payload]).toEqual(udpHeader)
  })

  test("reads options, whose length comes from the header's length", () => {
    const routerAlert = [0x94, 0x04, 0x00, 0x00]
    const ip = view(Ipv4, ipv4Bytes({ options: routerAlert, payload: udpHeader }))
    expect(ip.version_ihl).toBe(0x46)
    expect([...ip.options]).toEqual(routerAlert)
    expect([...ip.payload]).toEqual(udpHeader)
    expect(structByteLength(ip)).toBe(32)
  })

  test("the fields the lengths come from are read-only; the others can be edited in place", () => {
    const ip = view(Ipv4, ipv4Bytes({ payload: udpHeader }))
    ip.ttl -= 1
    expect(ip.ttl).toBe(63)
    // @ts-expect-error read-only: the options' length reads it
    expect(() => (ip.version_ihl = 0x46)).toThrow(TypeError)
    // @ts-expect-error read-only: the packet's size reads it
    expect(() => (ip.total_length = 100)).toThrow(TypeError)
  })

  test("a header length, or a total length, too short for the header is an error", () => {
    expect(() => view(Ipv4, ipv4Bytes({ payload: udpHeader, versionIhl: 0x44 }))).toThrow(
      RangeError,
    )
    expect(() => view(Ipv4, ipv4Bytes({ payload: [], totalLength: 16 }))).toThrow(RangeError)
  })

  test("a packet longer than the bytes given is an error", () => {
    const bytes = ipv4Bytes({ payload: udpHeader, totalLength: 40 })
    expect(() => view(Ipv4, bytes)).toThrow(/needs 40 bytes, but only 28/)
  })

  test("alloc takes the header's length and the total length", () => {
    const ip = alloc(Ipv4, { version_ihl: 0x45, total_length: 28 })
    expect(structByteLength(ip)).toBe(28)
    expect([ip.version_ihl, ip.total_length]).toEqual([0x45, 28])
    expect(ip.options.length).toBe(0)
    expect(ip.payload.length).toBe(8)
    ip.ttl = 64
    ip.protocol = 17
    ip.payload.set(udpHeader)
    expect(view(Ipv4, ipv4Bytes({ payload: udpHeader })).payload).toEqual(ip.payload)
    const withOptions = alloc(Ipv4, { version_ihl: 0x46, total_length: 32 })
    expect(withOptions.options.length).toBe(4)
    // @ts-expect-error both are params
    expect(() => alloc(Ipv4, { version_ihl: 0x45 })).toThrow(/needs the param total_length/)
  })

  test("in an Ethernet frame: alloc takes the packet's params under its name", () => {
    const Frame = be.obj((d) => ({
      params: { size: d.space },
      fields: {
        destination: d.bytes({ length: 6 }),
        source: d.bytes({ length: 6 }),
        ethertype: d.const(d.u16, 0x0800),
        packet: d.as(d.bytes(), Ipv4, { prefix: true }), // padding may follow it
      },
    }))
    const frame = alloc(Frame, { size: 60, packet: { version_ihl: 0x45, total_length: 28 } })
    expect(frame.ethertype).toBe(0x0800)
    expect(frame.packet.total_length).toBe(28)
    expect(frame.packet.payload.length).toBe(8)
  })

  test("layout information: offsets are fixed up to the options; the payload is the rest", () => {
    const members = Ipv4[layout].members
    expect(Ipv4[layout].params).toEqual({
      version_ihl: "version_ihl",
      total_length: "total_length",
    })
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
      length: undefined,
    })
  })
})
