/**
 * @file A TCP header, read and written through its schema file. Its options end at one that says
 *   so, or where their place does, so there can be bytes after them that are not options.
 */
import { assign, toObject, structBytes, structByteLength } from "#src/mod.ts"
import { remainder } from "#src/library-views.ts"
import { StreamReader } from "#src/library-stream.ts"
import { be } from "#src/library-tools.ts"
import { check } from "#src/library-views.ts"
import { describe, expect, expectTypeOf, test } from "vitest"
import { all } from "./all.ts"
import { Option, Options, Tcp } from "./tcp.schema.ts"

/** A header with these bytes in the place of its options, which must be whole 32-bit words */
function header(options: readonly number[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(20 + options.length)
  bytes[12] = (bytes.length / 4) << 4
  bytes.set(options, 20)
  return bytes
}
const Rest = be.struct({ size: 3, fields: { bytes: be.bytes.at(0, { size: 3 }) } })
/** The largest segment, padding, and the window's scale */
const syn = [2, 4, 5, 0xb4, 1, 3, 3, 7]

describe("TCP", () => {
  test("options that fill their place leave nothing", () => {
    const { options } = new Tcp(header(syn))
    expect([...options].map((o) => [o.kind, o.data && [...o.data]])).toEqual([
      [2, [5, 0xb4]],
      [1, undefined],
      [3, [7]],
    ])
    expect(remainder(options).length).toBe(0)
    expect([...new Tcp(header([])).options]).toEqual([])
  })

  test("what follows the last option is not one, and is there to look at", () => {
    const bytes = header([...syn, 0, 9, 9, 9])
    const tcp = new Tcp(bytes)
    expect([...tcp.options].map((o) => o.kind)).toEqual([2, 1, 3, 0])
    const rest = remainder(tcp.options)
    expect([...rest]).toEqual([9, 9, 9])
    // The bytes themselves, and not a copy
    rest.fill(0)
    expect([...bytes.subarray(-4)]).toEqual([0, 0, 0, 0])
    // It is still in the place of the options, and the format allows it
    expect(structByteLength(tcp)).toBe(32)
    expect(check(tcp)).toEqual([])
  })

  test("options that are cut off are an error when they are gone through", () => {
    const { options } = new Tcp(header([2, 4, 5, 0xb4, 1, 1, 3, 3]))
    const kinds: number[] = []
    expect(() => {
      for (const { kind } of options) kinds.push(kind)
    }).toThrow(RangeError)
    expect(kinds).toEqual([2, 1, 1])
    expect(() => remainder(options)).toThrow(RangeError)
  })

  test("alloc makes them with padding after the last", () => {
    const options = [{ kind: 3, length: 3 }, { kind: 0 }]
    expect(structBytes(Tcp.alloc({ options }))).toEqual(header([3, 3, 0, 0]))
    const made = Tcp.alloc({ options: [...options.slice(0, 1), ...options] })
    expect(structBytes(made)).toEqual(header([3, 3, 0, 3, 3, 0, 0, 0]))
    expect([made.data_offset, remainder(made.options).length]).toEqual([28, 1])
    expect(toObject(made).options.length).toBe(3)
  })

  test("an option of a kind without data has its members, and they are undefined", () => {
    const pad = Option.view(new Uint8Array([1]))
    expect(toObject(pad)).toEqual({ kind: 1, length: undefined, data: undefined })
    expect(Object.keys(toObject(pad))).toEqual(["kind", "length", "data"])
    expectTypeOf(pad.length).toEqualTypeOf<number | undefined>()
    expect(() => assign(pad, { length: 2 })).toThrow(/not in this struct/)
    expect(() => Option.encode({ kind: 1, data: new Uint8Array(1) })).toThrow(
      /^data: .*not in this/,
    )
    const scale = Option.view(new Uint8Array([3, 3, 7]))
    assign(scale, { data: new Uint8Array([8]) })
    expect(structBytes(scale)).toEqual(new Uint8Array([3, 3, 8]))
  })

  test("encode takes the header as a value", () => {
    const options = [{ kind: 3, length: 3, data: new Uint8Array([7]) }, { kind: 0 }]
    const bytes = Tcp.encode({ source_port: 443, options })
    expect([...bytes.subarray(0, 2), ...bytes.subarray(20)]).toEqual([1, 187, 3, 3, 7, 0])
    expect(Tcp.encode(Tcp.read(bytes))).toEqual(bytes)
  })

  test("in a stream, what follows them is what is read next", async () => {
    const bytes = [...syn, 0, 9, 9, 9]
    for (const chunks of [[new Uint8Array(bytes)], bytes.map((byte) => new Uint8Array([byte]))]) {
      const input = new StreamReader(chunks)
      const kinds: number[] = []
      for await (const { kind } of input.readItems(Options)) kinds.push(kind)
      expect(kinds).toEqual([2, 1, 3, 0])
      expect([...(await input.read(Rest))!.bytes]).toEqual([9, 9, 9])
    }
    // Without the last, there is no telling whether there are more
    const cut = new StreamReader([new Uint8Array(syn)]).readItems(Options)
    await expect(all(cut)).rejects.toThrow(/The stream ends 0 bytes into an item/)
  })
})
