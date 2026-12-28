/** @file A TCP header, read and written through its schema file, and its options by a function */
import { structBytes, structByteLength } from "#src/mod.ts"
import { check } from "#src/library-views.ts"
import { describe, expect, test } from "vitest"
import { Option, optionsOf, Tcp } from "./tcp.schema.ts"

/** A header with these bytes in the place of its options, which must be whole 32-bit words */
function header(options: readonly number[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(20 + options.length)
  bytes[12] = (bytes.length / 4) << 4
  bytes.set(options, 20)
  return bytes
}
/** The largest segment, padding, and the window's scale */
const syn = [2, 4, 5, 0xb4, 1, 3, 3, 7]
const optionsIn = (bytes: Uint8Array<ArrayBuffer>) =>
  [...optionsOf(new Tcp(bytes))].map(({ kind, data }) => [kind, [...data]])

describe("TCP", () => {
  test("its options are gone through, up to the last", () => {
    const options = [
      [2, [5, 0xb4]],
      [3, [7]],
    ]
    expect(optionsIn(header(syn))).toEqual(options)
    // What follows the kind 0 is not one
    expect(optionsIn(header([...syn, 0, 9, 9, 9]))).toEqual(options)
    expect(optionsIn(header([]))).toEqual([])
  })

  test("they are the bytes themselves, and not a copy", () => {
    const bytes = header(syn)
    for (const { data } of optionsOf(new Tcp(bytes))) data.fill(9)
    expect([...bytes.subarray(20)]).toEqual([2, 4, 9, 9, 1, 3, 3, 9])
  })

  test("one that is cut off, or shorter than it can be, is an error when it is reached", () => {
    for (const last of [
      [3, 3],
      [3, 1],
    ]) {
      const kinds: number[] = []
      expect(() => {
        const tcp = new Tcp(header([2, 4, 5, 0xb4, 1, 1, ...last]))
        for (const { kind } of optionsOf(tcp)) kinds.push(kind)
      }).toThrow(RangeError)
      expect(kinds).toEqual([2])
    }
  })

  test("its flags are bits, each by name", () => {
    const bytes = Tcp.encode({ flags: { syn: true, ack: true }, options: new Uint8Array() })
    expect(bytes[13]).toBe(0x12)
    const { flags } = new Tcp(bytes)
    expect([flags.syn, flags.fin]).toEqual([true, false])
    flags.syn = false
    flags.fin = true
    expect(bytes[13]).toBe(0x11)
  })

  test("the size of the header is written from them", () => {
    const scale = Option.encode({ kind: 3, data: new Uint8Array([7]) })
    expect([...scale]).toEqual([3, 3, 7])
    const bytes = Tcp.encode({ source_port: 443, options: new Uint8Array([...scale, 0]) })
    expect([...bytes.subarray(0, 2), ...bytes.subarray(20)]).toEqual([1, 187, 3, 3, 7, 0])
    const tcp = new Tcp(bytes)
    expect([tcp.data_offset, structByteLength(tcp)]).toEqual([24, 24])
    expect(check(tcp)).toEqual([])
    expect(Tcp.encode(Tcp.read(bytes))).toEqual(bytes)
    expect(structBytes(Tcp.alloc({ options: new Uint8Array(4) }))).toEqual(header([0, 0, 0, 0]))
    // It is a number of words, so they are padded by whoever makes them
    expect(() => Tcp.encode({ options: scale })).toThrow(/4 bits cannot hold 5.75/)
  })
})
