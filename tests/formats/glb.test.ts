/**
 * @file A binary glTF 2.0 file (`.glb`), read and written through its schema file. The chunks after
 *   the JSON are an array whose items each give their own size, as many as fill the file. The JSON
 *   says what is in the buffer, so a library made from it when the file is read gives the
 *   vertices.
 */
import { toObject, structByteLength, structBytes } from "#src/mod.ts"
import { bind, extend } from "#src/library-bind.ts"
import { standard } from "#src/library-standard.ts"
import { StreamReader } from "#src/library-stream.ts"
import { check, update } from "#src/library-write.ts"
import { describe, expect, expectTypeOf, test } from "vitest"
import { all } from "./all.ts"
import { glb as library, glbEnvironment } from "./glb.schema.ts"

const { Glb } = bind(library, extend(standard, glbEnvironment))

/** A triangle, whose vertices have a position and a color, interleaved */
const vertices = [
  { position: { x: 0, y: 0, z: 0 }, color: new Uint8Array([255, 0, 0, 255]) },
  { position: { x: 1, y: 0, z: 0 }, color: new Uint8Array([0, 255, 0, 255]) },
  { position: { x: 0, y: 1, z: 0.5 }, color: new Uint8Array([0, 0, 255, 255]) },
]
const asset = {
  asset: { version: "2.0" },
  buffers: [{ byteLength: 48 }],
  bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: 48, byteStride: 16 }],
  accessors: [
    { bufferView: 0, byteOffset: 0, componentType: 5126, count: 3, type: "VEC3" },
    { bufferView: 0, byteOffset: 12, componentType: 5121, count: 3, type: "VEC4" },
  ],
  meshes: [{ primitives: [{ attributes: { POSITION: 0, COLOR_0: 1 } }] }],
}

function vertexBytes(): Uint8Array {
  const bytes = new Uint8Array(48)
  const view = new DataView(bytes.buffer)
  vertices.forEach(({ position: { x, y, z }, color }, i) => {
    ;[x, y, z].forEach((value, axis) => view.setFloat32(16 * i + 4 * axis, value, true))
    bytes.set(color, 16 * i + 12)
  })
  return bytes
}

/** A file of the given JSON, and the chunks after it, each padded as it must be */
function glbBytes(json: string, chunks: readonly (readonly [string, Uint8Array])[]): Uint8Array {
  const parts = [["JSON", new TextEncoder().encode(json)] as const, ...chunks]
  const padded = (n: number) => Math.ceil(n / 4) * 4
  const length = 12 + parts.reduce((sum, [, data]) => sum + 8 + padded(data.length), 0)
  const bytes = new Uint8Array(length)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x46546c67, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, length, true)
  let at = 12
  for (const [type, data] of parts) {
    const size = padded(data.length)
    view.setUint32(at, size, true)
    bytes.set(new TextEncoder().encode(type), at + 4)
    bytes.fill(type === "JSON" ? 0x20 : 0, at + 8, at + 8 + size)
    bytes.set(data, at + 8)
    at += 8 + size
  }
  return bytes
}

const triangle = glbBytes(JSON.stringify(asset), [["BIN", vertexBytes()]])

describe("GLB", () => {
  test("reads the header, the JSON, and the buffer", () => {
    const glb = new Glb(triangle)
    expect(check(glb)).toEqual([])
    expect([glb.magic, glb.version, glb.length]).toEqual(["glTF", 2, triangle.length])
    expectTypeOf(glb.json.data).toBeString()
    expect(JSON.parse(glb.json.data)).toEqual(asset)
    const [buffer, ...others] = glb.chunks
    expect(others).toEqual([])
    expect(buffer!.type).toBe("BIN")
    expect(buffer!.data).toEqual(vertexBytes())
    expect(structByteLength(glb)).toBe(triangle.length)
  })

  test("the chunks after the JSON are as many as fill the file, of any size", () => {
    expect([...new Glb(glbBytes("{}", [])).chunks]).toEqual([])
    const bytes = glbBytes("{}", [
      ["BIN", new Uint8Array(5).fill(1)],
      ["", new Uint8Array(0)],
      ["MINE", new Uint8Array([7, 8, 9, 10])],
    ])
    const { chunks } = new Glb(bytes)
    expect([...chunks].map((c) => [c.type, c.data.length])).toEqual([
      ["BIN", 8],
      ["", 0],
      ["MINE", 4],
    ])
    expect([...[...chunks][2]!.data]).toEqual([7, 8, 9, 10])
  })

  test("a library made from the JSON reads the vertices, over the same bytes", () => {
    const bytes = triangle.slice()
    const glb = new Glb(bytes)
    const { accessors, bufferViews } = JSON.parse(glb.json.data) as typeof asset
    const [position, color] = accessors
    const { byteStride } = bufferViews[0]!
    const mesh = {
      types: {
        Vec3: {
          type: "struct",
          size: 12,
          fields: {
            x: { at: 0, type: "f32le" },
            y: { at: 4, type: "f32le" },
            z: { at: 8, type: "f32le" },
          },
        },
        Vertex: {
          type: "struct",
          size: byteStride,
          fields: {
            position: { type: "Vec3", at: position!.byteOffset },
            color: { type: "bytes", size: 4, at: color!.byteOffset },
          },
        },
        Vertices: { type: "array", of: "Vertex", length: position!.count, stride: byteStride },
      },
    } as const
    const read = bind(mesh, standard).Vertices.read([...glb.chunks][0]!.data)
    expect(toObject(read)).toEqual(vertices)
    read.item(2).position.z = 2
    expect(new DataView(bytes.buffer).getFloat32(bytes.length - 8, true)).toBe(2)
  })

  test("alloc makes a file from the size of each chunk", () => {
    const text = JSON.stringify(asset)
    const jsonLength = Math.ceil(text.length / 4) * 4
    const glb = Glb.alloc({
      length: 12 + 8 + jsonLength + 8 + 48,
      json: { length: jsonLength },
      chunks: [{ length: 48 }],
    })
    glb.json.data = text // padded with spaces
    const buffer = [...glb.chunks][0]!
    buffer.type = "BIN"
    buffer.data.set(vertexBytes())
    expect(structBytes(glb)).toEqual(triangle)
    // with no buffer, it says so
    expect([...Glb.alloc({ length: 20, json: { length: 0 }, chunks: [] }).chunks]).toEqual([])
    // @ts-expect-error the chunks need their sizes
    expect(() => Glb.alloc({ length: 20, json: { length: 0 } })).toThrow(/chunks has 0 items/)
    // @ts-expect-error a type error too
    expect(() => Glb.alloc({ length: 28, json: { length: 0 }, chunks: [{}] })).toThrow(
      /Chunk needs length/,
    )
    expect(() => (glb.json.data = `${text}      `)).toThrow(/too long/)
  })

  test("what a file should hold is checked, and not needed to read it", () => {
    const bytes = glbBytes("{}  ", [])
    bytes[4] = 1
    const glb = new Glb(bytes)
    expect(check(glb)).toEqual(["version"])
    expect(update(glb).version).toBe(2)
    // a chunk of 3 bytes, which is not padded
    const odd = new Uint8Array([...glbBytes("", []), 3, 0, 0, 0, 0x42, 0x49, 0x4e, 0, 1, 2, 3])
    odd[8] = odd.length
    expect(check(new Glb(odd))).toEqual(["chunks.0.length"])
    const oddJson = glbBytes("{}  ", [])
    oddJson[8]! -= 1
    oddJson[12]! -= 1
    expect(check(Glb.readPrefix(oddJson))).toEqual(["json.length"])
  })

  test("its chunks can be read as they arrive", async () => {
    const { JsonChunk, Chunk } = library.types
    const { JsonChunk: Json, Chunks } = bind(
      { types: { JsonChunk, Chunk, Chunks: { type: "sequence", of: "Chunk" } } } as const,
      extend(standard, glbEnvironment),
    )
    const bytes = glbBytes("{}", [
      ["BIN", new Uint8Array(5).fill(1)],
      ["MINE", new Uint8Array([7, 8, 9, 10])],
    ])
    const input = new StreamReader(Array.from(bytes.subarray(12), (byte) => new Uint8Array([byte])))
    expect((await input.read(Json))?.data).toBe("{}")
    const chunks = await all(input.readItems(Chunks))
    expect(chunks.map((c) => toObject(c))).toEqual(toObject(new Glb(bytes)).chunks)
    // One that is too large is not waited for
    const large = new StreamReader([new Uint8Array([255, 255, 255, 255, 0, 0, 0, 0])], {
      maxSize: 99,
    })
    await expect(all(large.readItems(Chunks))).rejects.toThrow(/at most 99 are read/)
  })

  test("a file that is cut off, or whose chunks do not fill it, is an error", () => {
    for (let n = 0; n < triangle.length; n++) {
      expect(() => new Glb(triangle.subarray(0, n))).toThrow(RangeError)
    }
    const bytes = triangle.slice()
    bytes[12]! += 4 // the JSON chunk's length
    const { chunks } = new Glb(bytes)
    expect(() => [...chunks]).toThrow(RangeError)
  })
})
