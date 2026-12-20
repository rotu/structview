import { describe, expect, expectTypeOf, test } from "vitest"
import { decodeRecord, encodeRecord, RecordError, structDocs, type Struct } from "#src/mod.ts"
import { fromKaitai, KaitaiUnsupportedError } from "#src/kaitai.ts"
import gltfBinary from "./kaitai/gltf_binary.ts"

const { root: GltfBinary, types, enums } = fromKaitai(gltfBinary)

/** A GLB file with a JSON chunk and a BIN chunk */
function glb(json: string, bin: Uint8Array): Uint8Array {
  const jsonBytes = new TextEncoder().encode(json.padEnd(Math.ceil(json.length / 4) * 4, " "))
  const length = 12 + 8 + jsonBytes.length + 8 + bin.length
  const out = new Uint8Array(length)
  const dv = new DataView(out.buffer)
  out.set(new TextEncoder().encode("glTF"), 0)
  dv.setUint32(4, 2, true)
  dv.setUint32(8, length, true)
  dv.setUint32(12, jsonBytes.length, true)
  dv.setUint32(16, 0x4e4f534a, true)
  out.set(jsonBytes, 20)
  const binAt = 20 + jsonBytes.length
  dv.setUint32(binAt, bin.length, true)
  dv.setUint32(binAt + 4, 0x004e4942, true)
  out.set(bin, binAt + 8)
  return out
}

describe("fromKaitai with gltf_binary.ksy", () => {
  const file = glb('{"asset":{"version":"2.0"}}', new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))
  const parsed = decodeRecord(GltfBinary, file)

  test("reads the header, checking its magic", () => {
    expect(new TextDecoder().decode(parsed.header.magic)).toBe("glTF")
    expect(parsed.header.version).toBe(2)
    expect(parsed.header.length).toBe(file.length)
    const bad = file.slice()
    bad[0] = 0
    expect(() => decodeRecord(GltfBinary, bad)).toThrow(
      expect.objectContaining({ reason: "contents" }),
    )
  })

  test("reads the chunks, choosing each one's data type with switch-on", () => {
    const [json, bin] = parsed.chunks
    expect(parsed.chunks.length).toBe(2)
    expect(json!.type).toBe(enums.chunk_type.json)
    expect(json!.len_data).toBe(28)
    expect(JSON.parse((json!.data as { data: string }).data)).toEqual({
      asset: { version: "2.0" },
    })
    expect(bin!.type).toBe(enums.chunk_type.bin)
    expect((bin!.data as { data: Uint8Array }).data).toEqual(
      new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    )
  })

  test("writes a file, filling in the chunks' lengths", () => {
    const json = '{"asset":{"version":"2.0"}}' + " "
    const written = encodeRecord(GltfBinary, {
      header: { version: 2, length: file.length },
      chunks: [
        { type: enums.chunk_type.json, data: { data: json } },
        { type: enums.chunk_type.bin, data: { data: new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]) } },
      ],
    })
    expect(written).toEqual(file)
  })

  test("reads an unknown chunk type as its bytes", () => {
    const bytes = file.slice()
    new DataView(bytes.buffer).setUint32(16, 7, true)
    const [chunk] = decodeRecord(GltfBinary, bytes).chunks
    expect(chunk!.data).toEqual(file.subarray(20, 48))
  })

  test("keeps the docs", () => {
    expect(GltfBinary.docs?.doc).toBe(
      "glTF is a format for distribution of 3D models optimized for being used in software\n\n" +
        "See https://github.com/KhronosGroup/glTF/tree/2354846/specification/2.0#binary-gltf-layout",
    )
    expect(types.header.docs?.fields).toEqual({
      version:
        "Indicates the version of the Binary glTF container format.\nFor this specification, should be set to 2.",
      length: "Total length of the Binary glTF, including Header and all Chunks, in bytes.",
    })
  })

  test("infers the record types from the spec's literal types", () => {
    expect(enums.chunk_type).toEqual({ json: 0x4e4f534an, bin: 0x004e4942n })
    expectTypeOf(enums.chunk_type).toEqualTypeOf<{
      readonly json: 1313821514n
      readonly bin: 5130562n
    }>()
    expectTypeOf(parsed.header.version).toEqualTypeOf<number>()
    expectTypeOf(parsed.header.magic).toEqualTypeOf<Uint8Array>()
    type Chunk = (typeof parsed.chunks)[number]
    expectTypeOf<Chunk["len_data"]>().toEqualTypeOf<number>()
    expectTypeOf<Chunk["data"]>().toEqualTypeOf<
      { readonly data: string } | { readonly data: Uint8Array } | Uint8Array
    >()
  })
})

describe("fromKaitai", () => {
  test("makes a struct class of a type of fixed size", () => {
    const { root: Point, types } = fromKaitai({
      meta: { id: "point", endian: "be" },
      doc: "A point",
      seq: [
        { id: "x", type: "u2", doc: "Across" },
        { id: "y", type: "s2" },
        { id: "label", type: "str", size: 3, encoding: "ASCII" },
        { id: "extra", type: "pair" },
      ],
      types: {
        pair: {
          seq: [
            { id: "a", type: "u1" },
            { id: "b", size: 2 },
          ],
        },
      },
    } as const)
    expect(Point.BYTE_LENGTH).toBe(10)
    expect(types.pair.BYTE_LENGTH).toBe(3)
    const p = new Point({ buffer: new Uint8Array([0, 1, 0xff, 0xfe, 97, 98, 99, 4, 5, 6]).buffer })
    expect([p.x, p.y, p.label, p.extra.a, p.extra.b]).toEqual([
      1,
      -2,
      "abc",
      4,
      new Uint8Array([5, 6]),
    ])
    p.x = 3
    expect(p.x).toBe(3)
    expect(Point.name).toBe("Point")
    expect(structDocs(Point)).toEqual({ doc: "A point", fields: { x: "Across" } })
    expectTypeOf(p).toExtend<Struct>()
    expectTypeOf(p.extra.a).toEqualTypeOf<number>()
  })

  test("reads and writes big-endian primitives, and repeat-expr from an earlier attribute", () => {
    const { root: Message } = fromKaitai({
      meta: { id: "message", endian: "be" },
      seq: [
        { id: "count", type: "u1" },
        { id: "values", type: "u2", repeat: "expr", "repeat-expr": "count" },
        { id: "name", type: "strz", encoding: "UTF-8" },
      ],
    } as const)
    const m = decodeRecord(Message, new Uint8Array([2, 0, 1, 0, 2, 104, 105, 0]))
    expect(m).toEqual({ count: 2, values: [1, 2], name: "hi" })
    expectTypeOf(m.values).toEqualTypeOf<number[]>()
    expect(encodeRecord(Message, { values: [1, 2, 3], name: "" })).toEqual(
      new Uint8Array([3, 0, 1, 0, 2, 0, 3, 0]),
    )
    expect(() => encodeRecord(Message, { count: 1, values: [1, 2], name: "" })).toThrow(RecordError)
  })

  test("keeps 64-bit enum values exact, and switches on a 64-bit field", () => {
    const { root: Record64, enums } = fromKaitai({
      meta: { id: "record64", endian: "le" },
      seq: [
        { id: "kind", type: "u8", enum: "kind" },
        {
          id: "body",
          size: 2,
          type: { "switch-on": "kind", cases: { "kind::small": "u2", "kind::huge": "u1" } },
        },
      ],
      enums: {
        kind: { 7: "small", "0xFFFF_FFFF_FFFF_FFF0": "huge", "18446744073709551615": "max" },
      },
    } as const)
    expect(enums.kind).toEqual({ small: 7n, huge: 0xffff_ffff_ffff_fff0n, max: 2n ** 64n - 1n })
    expectTypeOf(enums.kind.small).toEqualTypeOf<7n>()
    expectTypeOf(enums.kind.max).toEqualTypeOf<18446744073709551615n>()
    expectTypeOf(enums.kind.huge).toEqualTypeOf<bigint>()

    const bytes = new Uint8Array(10)
    const dv = new DataView(bytes.buffer)
    dv.setBigUint64(0, 7n, true)
    dv.setUint16(8, 0x0201, true)
    const r = decodeRecord(Record64, bytes)
    expect(r.kind).toBe(enums.kind.small)
    expect(r.body).toBe(0x0201)
    expectTypeOf(r.kind).toEqualTypeOf<bigint>()

    const huge = encodeRecord(Record64, { kind: enums.kind.huge, body: 0x01 })
    expect(new DataView(huge.buffer).getBigUint64(0, true)).toBe(0xffff_ffff_ffff_fff0n)
    expect(decodeRecord(Record64, huge)).toEqual({ kind: enums.kind.huge, body: 1 })
    const max = encodeRecord(Record64, { kind: enums.kind.max, body: new Uint8Array([1, 2]) })
    expect(decodeRecord(Record64, max).body).toEqual(new Uint8Array([1, 2]))
  })

  test("gives an enum as a bigint, whatever the size of its integer", () => {
    const spec = {
      meta: { id: "pair", endian: "le" },
      seq: [
        { id: "small", type: "u1", enum: "color" },
        { id: "large", type: "u8", enum: "color" },
      ],
      enums: { color: { 1: "red", 2: { id: "green", doc: "Grass" } } },
    } as const
    const { root: Pair, enums } = fromKaitai(spec)
    // A struct: its fields read and write bigints
    const pair = new Pair({ buffer: new Uint8Array([2, 1, 0, 0, 0, 0, 0, 0, 0]).buffer })
    expect([pair.small, pair.large]).toEqual([enums.color.green, enums.color.red])
    expectTypeOf(pair.small).toEqualTypeOf<bigint>()
    pair.small = enums.color.red
    expect(pair.small).toBe(1n)

    // A record: the same, and a switch-on over the small one
    const { root: Tagged } = fromKaitai({
      ...spec,
      seq: [
        ...spec.seq,
        {
          id: "body",
          type: { "switch-on": "small", cases: { "color::red": "u1", "color::green": "u2" } },
        },
        { id: "more", type: "u1", enum: "color", repeat: "expr", "repeat-expr": 2 },
      ],
    } as const)
    const bytes = encodeRecord(Tagged, {
      small: enums.color.green,
      large: enums.color.red,
      body: 0x0102,
      more: [enums.color.red, 9n],
    })
    expect(bytes).toEqual(new Uint8Array([2, 1, 0, 0, 0, 0, 0, 0, 0, 2, 1, 1, 9]))
    const tagged = decodeRecord(Tagged, bytes)
    expect(tagged).toEqual({ small: 2n, large: 1n, body: 0x0102, more: [1n, 9n] })
    expectTypeOf(tagged.more).toEqualTypeOf<bigint[]>()

    // A value the integer cannot hold throws, rather than being cut down to fit
    expect(() => (pair.small = 256n)).toThrow(RangeError)
    expect(() =>
      encodeRecord(Tagged, { small: 2n, large: 2n ** 64n, body: 0, more: [1n, 1n] }),
    ).toThrow(RangeError)
  })

  test("throws for what it does not support yet", () => {
    expect(() =>
      fromKaitai({
        meta: { id: "x" },
        seq: [
          { id: "a", size: "b + 1" },
          { id: "b", type: "u1" },
        ],
      }),
    ).toThrow(KaitaiUnsupportedError)
    expect(() =>
      fromKaitai({
        meta: { id: "x" },
        seq: [
          { id: "a", size: "n" },
          { id: "n", type: "u1" },
        ],
      }),
    ).toThrow(/not an earlier attribute/)
  })
})
