/**
 * @file An IPv4 packet (RFC 791), read and written through its schema file. The header's length, in
 *   32-bit words, is the low nibble of its first byte, and says where its options end. The total
 *   length is the packet's size, so the payload is the rest of the packet. In a minimum-size
 *   Ethernet frame, padding follows it: read the packet by prefix.
 */
import { structByteLength, toObject } from "#src/mod.ts"
import { check } from "#src/library-views.ts"
import { describe, expect, test } from "vitest"
import { headerChecksum, Ipv4 } from "./ipv4.schema.ts"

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
    const ip = new Ipv4(ipv4Bytes({ payload: udpHeader }))
    expect([ip.version, ip.ihl]).toEqual([4, 5])
    expect(ip.total_length).toBe(28)
    expect(toObject(ip.fragment)).toEqual({
      offset: 0,
      more_fragments: false,
      dont_fragment: true,
    })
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
    expect(() => new Ipv4(bytes)).toThrow(RangeError) // the total length is 28, not 46
    const ip = Ipv4.viewPrefix(bytes)
    expect(structByteLength(ip)).toBe(28)
    expect([...ip.payload]).toEqual(udpHeader)
  })

  test("reads options, whose length comes from the header's length", () => {
    const routerAlert = [0x94, 0x04, 0x00, 0x00]
    const ip = new Ipv4(ipv4Bytes({ options: routerAlert, payload: udpHeader }))
    expect(ip.ihl).toBe(6)
    expect([...ip.options]).toEqual(routerAlert)
    expect([...ip.payload]).toEqual(udpHeader)
    expect(structByteLength(ip)).toBe(32)
  })

  test("a header length, or a total length, too short for the header is an error", () => {
    expect(() => new Ipv4(ipv4Bytes({ payload: udpHeader, versionIhl: 0x44 }))).toThrow(RangeError)
    expect(() => new Ipv4(ipv4Bytes({ payload: [], totalLength: 16 }))).toThrow(RangeError)
    // One that is given is what it is, if nothing is there to work it out from
    expect(() => Ipv4.alloc({ ihl: 5, total_length: 16 })).toThrow(
      /^payload: The size of e\.par is -4/,
    )
  })

  test("its lengths are those of its options and its payload, unless they are given", () => {
    const options = new Uint8Array([0x94, 0x04, 0x00, 0x00])
    const bytes = Ipv4.encode({
      version: 4,
      options,
      payload: new Uint8Array(udpHeader),
      ttl: 64,
    })
    expect([...bytes.subarray(0, 4)]).toEqual([0x46, 0, 0, 32])
    const value = Ipv4.read(bytes)
    expect(value).toMatchObject({ version: 4, ihl: 6, total_length: 32, options })
    // What was read has those of what was there, so a payload of another size needs another
    const shorter = { ...value, payload: new Uint8Array(1) }
    expect(() => Ipv4.encode(shorter)).toThrow(/^payload: It is 8 bytes, but its value is 1/)
    expect(Ipv4.encode({ ...shorter, total_length: undefined }).length).toBe(25)
    expect(() => Ipv4.encode({ options: new Uint8Array(3) })).toThrow(/4 bits cannot hold 5.75/)
    const other = ipv4Bytes({ payload: [], versionIhl: 0x65 })
    expect(check(new Ipv4(other))).toEqual(["version", "header_checksum"])
  })

  test("the header's checksum counts itself as 0", () => {
    // The example in Wikipedia's article on it: a packet of 115 bytes
    const header = [
      0x45, 0, 0, 0x73, 0, 0, 0x40, 0, 0x40, 0x11, 0xb8, 0x61, 0xc0, 0xa8, 0, 1, 0xc0, 0xa8, 0,
      0xc7,
    ]
    const bytes = new Uint8Array(115)
    bytes.set(header)
    const ip = new Ipv4(bytes)
    expect(headerChecksum(ip)).toBe(ip.header_checksum)
    ip.ttl -= 1
    expect(headerChecksum(ip)).toBe(0xb961)
    // The payload is not in it, and the options are
    ip.payload[0] = 1
    expect(headerChecksum(ip)).toBe(0xb961)
    const withOptions = Ipv4.alloc({ ihl: 6, total_length: 24 })
    const before = headerChecksum(withOptions)
    withOptions.options[3] = 1
    expect(headerChecksum(withOptions)).toBe(before - 1)
  })
})
