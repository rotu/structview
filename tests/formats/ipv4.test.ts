/**
 * @file An IPv4 packet (RFC 791), read and written through its schema file. The header's length, in
 *   32-bit words, is the low nibble of its first byte, and a hook works out from it where the
 *   header ends. The total length is the packet's size, so the payload is the rest of the packet.
 *   In a minimum-size Ethernet frame, padding follows it: read the packet by prefix.
 */
import { structByteLength } from "#src/mod.ts"
import { bind, extend } from "#src/library-bind.ts"
import { check, update } from "#src/library-write.ts"
import { standard } from "#src/library-standard.ts"
import { describe, expect, test } from "vitest"
import { ipv4, ipv4Environment } from "./ipv4.schema.ts"

const { Ipv4 } = bind(ipv4, extend(standard, ipv4Environment))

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
    expect(() => new Ipv4(bytes)).toThrow(RangeError) // the total length is 28, not 46
    const ip = Ipv4.readPrefix(bytes)
    expect(structByteLength(ip)).toBe(28)
    expect([...ip.payload]).toEqual(udpHeader)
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
    // @ts-expect-error read-only: the options' length reads it
    expect(() => (ip.version_ihl = 0x46)).toThrow(TypeError)
    // @ts-expect-error read-only: the packet's size reads it
    expect(() => (ip.total_length = 100)).toThrow(TypeError)
  })

  test("a header length, or a total length, too short for the header is an error", () => {
    expect(() => new Ipv4(ipv4Bytes({ payload: udpHeader, versionIhl: 0x44 }))).toThrow(RangeError)
    expect(() => new Ipv4(ipv4Bytes({ payload: [], totalLength: 16 }))).toThrow(RangeError)
  })

  test("a packet longer than the bytes given is an error", () => {
    const bytes = ipv4Bytes({ payload: udpHeader, totalLength: 40 })
    expect(() => new Ipv4(bytes)).toThrow(RangeError)
  })

  test("alloc takes the header's length and the total length", () => {
    const ip = Ipv4.alloc({ version_ihl: 0x45, total_length: 28 })
    expect(structByteLength(ip)).toBe(28)
    expect([ip.version_ihl, ip.total_length]).toEqual([0x45, 28])
    expect(ip.options.length).toBe(0)
    expect(ip.payload.length).toBe(8)
    ip.ttl = 64
    ip.protocol = 17
    ip.payload.set(udpHeader)
    expect(new Ipv4(ipv4Bytes({ payload: udpHeader })).payload).toEqual(ip.payload)
    const withOptions = Ipv4.alloc({ version_ihl: 0x46, total_length: 32 })
    expect(withOptions.options.length).toBe(4)
    // @ts-expect-error it needs both
    expect(() => Ipv4.alloc({ version_ihl: 0x45 })).toThrow(/Ipv4 needs total_length/)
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
    expect(check(ip)).toEqual([])
    ip.ttl -= 1
    expect(check(ip)).toEqual(["header_checksum"])
    expect(update(ip).header_checksum).toBe(0xb961)
    // The payload is not in it, and the options are
    ip.payload[0] = 1
    expect(check(ip)).toEqual([])
    const withOptions = update(Ipv4.alloc({ version_ihl: 0x46, total_length: 24 }))
    withOptions.options[3] = 1
    expect(check(withOptions)).toEqual(["header_checksum"])
  })
})
