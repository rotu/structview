import { describe, expect, expectTypeOf, test } from "vitest"
import { structDocs, type Struct } from "#src/mod.ts"
import { fromKaitai, KaitaiUnsupportedError, type KaitaiList } from "#src/kaitai.ts"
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
  const parsed = new GltfBinary({ buffer: file.buffer })

  test("reads the header", () => {
    expect(new TextDecoder().decode(parsed.header.magic)).toBe("glTF")
    expect(parsed.header.version).toBe(2)
    expect(parsed.header.length).toBe(file.length)
    expect(types.header.BYTE_LENGTH).toBe(12)
  })

  test("reads the chunks, choosing each one's data type with switch-on", () => {
    const [json, bin] = parsed.chunks
    expect(parsed.chunks.length).toBe(2)
    expect(json!.type).toBe(enums.chunk_type.json)
    expect(json!.data).toBeInstanceOf(types.json)
    expect(JSON.parse((json!.data as InstanceType<typeof types.json>).data)).toEqual({
      asset: { version: "2.0" },
    })
    expect(bin!.type).toBe(enums.chunk_type.bin)
    expect((bin!.data as InstanceType<typeof types.bin>).data).toEqual(
      new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]),
    )
  })

  test("writes through the views", () => {
    const copy = new GltfBinary({ buffer: file.slice().buffer })
    copy.header.version = 3
    const bin = [...copy.chunks][1]!.data as InstanceType<typeof types.bin>
    bin.data[0] = 99
    const dv = new DataView(copy.header.magic.buffer)
    expect(dv.getUint32(4, true)).toBe(3)
    expect(new Uint8Array(dv.buffer).at(-8)).toBe(99)
  })

  test("names the classes and keeps the docs", () => {
    expect(GltfBinary.name).toBe("GltfBinary")
    expect(structDocs(GltfBinary)?.doc).toBe(
      "glTF is a format for distribution of 3D models optimized for being used in software\n\n" +
        "See https://github.com/KhronosGroup/glTF/tree/2354846/specification/2.0#binary-gltf-layout",
    )
    expect(structDocs(types.header)?.fields).toEqual({
      version:
        "Indicates the version of the Binary glTF container format.\nFor this specification, should be set to 2.",
      length: "Total length of the Binary glTF, including Header and all Chunks, in bytes.",
    })
  })

  test("infers the struct types from the spec's literal types", () => {
    expect(enums.chunk_type).toEqual({ json: 0x4e4f534a, bin: 0x004e4942 })
    expectTypeOf(enums.chunk_type).toEqualTypeOf<{
      readonly json: 1313821514
      readonly bin: 5130562
    }>()
    expectTypeOf(parsed.header.version).toEqualTypeOf<number>()
    expectTypeOf(parsed.header.magic).toEqualTypeOf<Uint8Array>()
    expectTypeOf(parsed.chunks).toEqualTypeOf<KaitaiList<InstanceType<typeof types.chunk>>>()
    type Data = InstanceType<typeof types.chunk>["data"]
    expectTypeOf<Data>().toEqualTypeOf<
      InstanceType<typeof types.json> | InstanceType<typeof types.bin> | Uint8Array
    >()
    expectTypeOf<InstanceType<typeof types.json>["data"]>().toEqualTypeOf<string>()
    expectTypeOf(parsed).toExtend<Struct>()
  })
})

describe("fromKaitai", () => {
  test("reads big-endian primitives, repeat-expr, and a size from a field", () => {
    const { root: Message } = fromKaitai({
      meta: { id: "message", endian: "be" },
      seq: [
        { id: "count", type: "u1" },
        { id: "values", type: "u2", repeat: "expr", "repeat-expr": "count" },
      ],
    } as const)
    const m = new Message({ buffer: new Uint8Array([2, 0, 1, 0, 2, 0xff]).buffer })
    expect([...m.values]).toEqual([1, 2])
    m.count = 1
    expect(m.values.length).toBe(1)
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
    expect(enums.kind).toEqual({ small: 7, huge: 0xffff_ffff_ffff_fff0n, max: 2n ** 64n - 1n })
    expectTypeOf(enums.kind.small).toEqualTypeOf<7>()
    expectTypeOf(enums.kind.max).toEqualTypeOf<18446744073709551615n>()
    expectTypeOf(enums.kind.huge).toEqualTypeOf<number | bigint>()

    const bytes = new Uint8Array(10)
    const dv = new DataView(bytes.buffer)
    dv.setBigUint64(0, 7n, true)
    dv.setUint16(8, 0x0201, true)
    const r = new Record64({ buffer: bytes.buffer })
    expect(r.kind).toBe(enums.kind.small)
    expect(r.body).toBe(0x0201)
    r.kind = enums.kind.huge
    expect(dv.getBigUint64(0, true)).toBe(0xffff_ffff_ffff_fff0n)
    expect(r.kind).toBe(enums.kind.huge)
    expect(r.body).toBe(0x01)
    r.kind = enums.kind.max
    expect(r.body).toEqual(new Uint8Array([1, 2]))
    expectTypeOf<InstanceType<typeof Record64>["kind"]>().toEqualTypeOf<number | bigint>()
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
