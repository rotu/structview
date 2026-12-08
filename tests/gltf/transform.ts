/**
 * @file The same GLB round trip written three ways, for the GLB benchmark and its test: read a GLB
 *   file, transform every mesh's positions (by an affine matrix) and normals (by its linear part,
 *   then normalized), set the positions' bounds, and write a new GLB file.
 *
 *   - `transformWithDataView`: hand-written DataView code
 *   - `transformWithStructview`: the same steps with structview
 *   - `transformWithGltfTransform`: glTF Transform reading and writing the file The first two write
 *     the same bytes: the JSON with the new bounds, and a copy of the binary chunk with the
 *     transformed vertices. glTF Transform lays its output out its own way, so the test compares
 *     its vertices and bounds instead. Every version computes each value with the same expression,
 *     so the results match exactly.
 */

import { array, defineArray, defineStruct, f32, u32 } from "#src/mod.ts"
import { NodeIO, type Accessor } from "@gltf-transform/core"
import { ALL_EXTENSIONS } from "@gltf-transform/extensions"

// ---- the transform: rotate about z, scale by 2, and move -----------------------------------------
// Linear part, row-major: [a b c; d e f; g h i], then the translation
const a = 1.6,
  b = -1.2,
  c = 0
const d = 1.2,
  e = 1.6,
  f = 0
const g = 0,
  h = 0,
  i = 2
const tx = 1,
  ty = 2,
  tz = 3

// ---- what both hand-made versions share: the GLB container and the glTF JSON ---------------------
const GLB_MAGIC = 0x46546c67 // "glTF"
const JSON_CHUNK = 0x4e4f534a // "JSON"
const BIN_CHUNK = 0x004e4942 // "BIN\0"
const FLOAT = 5126
const decoder = new TextDecoder()
const encoder = new TextEncoder()

type GltfJson = {
  accessors?: GltfAccessor[]
  bufferViews?: { byteOffset?: number; byteStride?: number }[]
  meshes?: { primitives: { attributes: Record<string, number> }[] }[]
}
type GltfAccessor = {
  bufferView?: number
  byteOffset?: number
  componentType: number
  count: number
  type: string
  sparse?: unknown
  min?: number[]
  max?: number[]
}

/** A VEC3 float attribute to transform: where it is in the binary chunk, and how it is laid out */
type Vec3Attribute = {
  accessor: GltfAccessor
  byteOffset: number
  byteStride: number
  count: number
}

/** The POSITION and NORMAL accessors of every mesh primitive, each once */
function vec3Attributes(json: GltfJson): { positions: Vec3Attribute[]; normals: Vec3Attribute[] } {
  const seen = new Set<number>()
  const positions: Vec3Attribute[] = []
  const normals: Vec3Attribute[] = []
  for (const mesh of json.meshes ?? []) {
    for (const primitive of mesh.primitives) {
      for (const [semantic, list] of [
        ["POSITION", positions],
        ["NORMAL", normals],
      ] as const) {
        const index = primitive.attributes[semantic]
        if (index === undefined || seen.has(index)) continue
        seen.add(index)
        const accessor = json.accessors![index]
        if (accessor.componentType !== FLOAT || accessor.type !== "VEC3" || accessor.sparse) {
          throw new Error(`${semantic} accessor ${index} is not a plain float VEC3`)
        }
        const view = json.bufferViews![accessor.bufferView!]
        list.push({
          accessor,
          byteOffset: (view.byteOffset ?? 0) + (accessor.byteOffset ?? 0),
          byteStride: view.byteStride ?? 12,
          count: accessor.count,
        })
      }
    }
  }
  return { positions, normals }
}

/** The JSON chunk's bytes, padded with spaces to a multiple of 4 as GLB requires */
function jsonChunkData(json: GltfJson): Uint8Array {
  const text = JSON.stringify(json)
  return encoder.encode(text + " ".repeat((4 - (encoder.encode(text).length % 4)) % 4))
}

// Both hand-made versions are split the same way, as real code would be: reading the file,
// transforming one accessor's positions or normals, and writing the file. Each loop then has a
// function to itself, so V8 has room to inline the struct accessors into it (see
// docs/performance.md on V8's inlining budget).

// ---- hand-written DataView ------------------------------------------------------------------------

export function transformWithDataView(glb: Uint8Array): Uint8Array {
  const { json, bin } = readGlbWithDataView(glb)
  const out = bin.slice()
  const { positions, normals } = vec3Attributes(json)
  for (const attribute of positions) transformPositionsWithDataView(out, attribute)
  for (const attribute of normals) transformNormalsWithDataView(out, attribute)
  return writeGlbWithDataView(json, out)
}

function readGlbWithDataView(glb: Uint8Array): { json: GltfJson; bin: Uint8Array } {
  const view = new DataView(glb.buffer, glb.byteOffset, glb.byteLength)
  if (view.getUint32(0, true) !== GLB_MAGIC) throw new Error("Not a GLB file")
  const length = view.getUint32(8, true)
  let json: GltfJson | undefined
  let bin: Uint8Array | undefined
  for (let o = 12; o < length;) {
    const chunkLength = view.getUint32(o, true)
    const chunkType = view.getUint32(o + 4, true)
    const data = glb.subarray(o + 8, o + 8 + chunkLength)
    if (chunkType === JSON_CHUNK) json = JSON.parse(decoder.decode(data)) as GltfJson
    else if (chunkType === BIN_CHUNK) bin = data
    o += 8 + chunkLength
  }
  if (json === undefined || bin === undefined) throw new Error("No JSON or BIN chunk")
  return { json, bin }
}

function transformPositionsWithDataView(out: Uint8Array, attribute: Vec3Attribute): void {
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength)
  const { byteOffset, byteStride, count } = attribute
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity
  for (let n = 0, o = byteOffset; n < count; n++, o += byteStride) {
    const x = dv.getFloat32(o, true),
      y = dv.getFloat32(o + 4, true),
      z = dv.getFloat32(o + 8, true)
    const nx = Math.fround(a * x + b * y + c * z + tx)
    const ny = Math.fround(d * x + e * y + f * z + ty)
    const nz = Math.fround(g * x + h * y + i * z + tz)
    dv.setFloat32(o, nx, true)
    dv.setFloat32(o + 4, ny, true)
    dv.setFloat32(o + 8, nz, true)
    if (nx < minX) minX = nx
    if (ny < minY) minY = ny
    if (nz < minZ) minZ = nz
    if (nx > maxX) maxX = nx
    if (ny > maxY) maxY = ny
    if (nz > maxZ) maxZ = nz
  }
  attribute.accessor.min = [minX, minY, minZ]
  attribute.accessor.max = [maxX, maxY, maxZ]
}

function transformNormalsWithDataView(out: Uint8Array, attribute: Vec3Attribute): void {
  const dv = new DataView(out.buffer, out.byteOffset, out.byteLength)
  const { byteOffset, byteStride, count } = attribute
  for (let n = 0, o = byteOffset; n < count; n++, o += byteStride) {
    const x = dv.getFloat32(o, true),
      y = dv.getFloat32(o + 4, true),
      z = dv.getFloat32(o + 8, true)
    const nx = a * x + b * y + c * z
    const ny = d * x + e * y + f * z
    const nz = g * x + h * y + i * z
    const scale = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
    dv.setFloat32(o, nx * scale, true)
    dv.setFloat32(o + 4, ny * scale, true)
    dv.setFloat32(o + 8, nz * scale, true)
  }
}

function writeGlbWithDataView(json: GltfJson, bin: Uint8Array): Uint8Array {
  const jsonData = jsonChunkData(json)
  const total = 12 + 8 + jsonData.length + 8 + bin.length
  const result = new Uint8Array(total)
  const view = new DataView(result.buffer)
  view.setUint32(0, GLB_MAGIC, true)
  view.setUint32(4, 2, true)
  view.setUint32(8, total, true)
  view.setUint32(12, jsonData.length, true)
  view.setUint32(16, JSON_CHUNK, true)
  result.set(jsonData, 20)
  const binAt = 20 + jsonData.length
  view.setUint32(binAt, bin.length, true)
  view.setUint32(binAt + 4, BIN_CHUNK, true)
  result.set(bin, binAt + 8)
  return result
}

// ---- structview -----------------------------------------------------------------------------------

class GlbHeader extends defineStruct({ magic: u32(0), version: u32(4), length: u32(8) }) {
  static BYTE_LENGTH = 12
}
class ChunkHeader extends defineStruct({ length: u32(0), type: u32(4) }) {
  static BYTE_LENGTH = 8
}
class Vec3 extends defineStruct({ x: f32(0), y: f32(4), z: f32(8) }) {
  static BYTE_LENGTH = 12
}

/**
 * An array class per stride and count. A fixed `length`: in an interleaved buffer the last item
 * ends `byteStride - 12` bytes before a whole stride would, and an array without a fixed length
 * would count one item fewer.
 */
const vec3ArrayClasses = new Map<string, ReturnType<typeof vec3ArrayClass>>()
function vec3ArrayClass(byteStride: number, count: number) {
  return defineArray({ of: Vec3, byteStride, length: count })
}
function vec3Array(out: Uint8Array, { byteOffset, byteStride, count }: Vec3Attribute) {
  const key = `${byteStride}:${count}`
  let ArrayClass = vec3ArrayClasses.get(key)
  if (ArrayClass === undefined) {
    ArrayClass = vec3ArrayClass(byteStride, count)
    vec3ArrayClasses.set(key, ArrayClass)
  }
  return new ArrayClass({
    buffer: out.buffer,
    byteOffset: out.byteOffset + byteOffset,
    byteLength: (count - 1) * byteStride + 12,
  })
}

export function transformWithStructview(glb: Uint8Array): Uint8Array {
  const { json, bin } = readGlbWithStructview(glb)
  const out = bin.slice()
  const { positions, normals } = vec3Attributes(json)
  for (const attribute of positions) transformPositionsWithStructview(out, attribute)
  for (const attribute of normals) transformNormalsWithStructview(out, attribute)
  return writeGlbWithStructview(json, out)
}

function readGlbWithStructview(glb: Uint8Array): { json: GltfJson; bin: Uint8Array } {
  const header = new GlbHeader({ buffer: glb.buffer, byteOffset: glb.byteOffset })
  if (header.magic !== GLB_MAGIC) throw new Error("Not a GLB file")
  let json: GltfJson | undefined
  let bin: Uint8Array | undefined
  for (let o = 12; o < header.length;) {
    const chunk = new ChunkHeader({ buffer: glb.buffer, byteOffset: glb.byteOffset + o })
    const data = glb.subarray(o + 8, o + 8 + chunk.length)
    if (chunk.type === JSON_CHUNK) json = JSON.parse(decoder.decode(data)) as GltfJson
    else if (chunk.type === BIN_CHUNK) bin = data
    o += 8 + chunk.length
  }
  if (json === undefined || bin === undefined) throw new Error("No JSON or BIN chunk")
  return { json, bin }
}

function transformPositionsWithStructview(out: Uint8Array, attribute: Vec3Attribute): void {
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity
  for (const p of vec3Array(out, attribute)) {
    const x = p.x,
      y = p.y,
      z = p.z
    const nx = Math.fround(a * x + b * y + c * z + tx)
    const ny = Math.fround(d * x + e * y + f * z + ty)
    const nz = Math.fround(g * x + h * y + i * z + tz)
    p.x = nx
    p.y = ny
    p.z = nz
    if (nx < minX) minX = nx
    if (ny < minY) minY = ny
    if (nz < minZ) minZ = nz
    if (nx > maxX) maxX = nx
    if (ny > maxY) maxY = ny
    if (nz > maxZ) maxZ = nz
  }
  attribute.accessor.min = [minX, minY, minZ]
  attribute.accessor.max = [maxX, maxY, maxZ]
}

function transformNormalsWithStructview(out: Uint8Array, attribute: Vec3Attribute): void {
  for (const v of vec3Array(out, attribute)) {
    const x = v.x,
      y = v.y,
      z = v.z
    const nx = a * x + b * y + c * z
    const ny = d * x + e * y + f * z
    const nz = g * x + h * y + i * z
    const scale = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
    v.x = nx * scale
    v.y = ny * scale
    v.z = nz * scale
  }
}

function writeGlbWithStructview(json: GltfJson, bin: Uint8Array): Uint8Array {
  const jsonData = jsonChunkData(json)
  const total = 12 + 8 + jsonData.length + 8 + bin.length
  const result = new Uint8Array(total)
  const header = new GlbHeader({ buffer: result.buffer })
  header.magic = GLB_MAGIC
  header.version = 2
  header.length = total
  const jsonHeader = new ChunkHeader({ buffer: result.buffer, byteOffset: 12 })
  jsonHeader.length = jsonData.length
  jsonHeader.type = JSON_CHUNK
  result.set(jsonData, 20)
  const binAt = 20 + jsonData.length
  const binHeader = new ChunkHeader({ buffer: result.buffer, byteOffset: binAt })
  binHeader.length = bin.length
  binHeader.type = BIN_CHUNK
  result.set(bin, binAt + 8)
  return result
}

// ---- structview, array field (experiment) ---------------------------------------------------------

/** A struct per stride over one attribute's bytes, whose `items` field runs to the struct's end */
const attributeClasses = new Map<number, ReturnType<typeof attributeClass>>()
function attributeClass(byteStride: number) {
  return defineStruct({ items: array(Vec3, 0, { byteStride }) })
}
function vec3Items(out: Uint8Array, { byteOffset, byteStride, count }: Vec3Attribute) {
  let Attribute = attributeClasses.get(byteStride)
  if (Attribute === undefined) {
    Attribute = attributeClass(byteStride)
    attributeClasses.set(byteStride, Attribute)
  }
  return new Attribute({
    buffer: out.buffer,
    byteOffset: out.byteOffset + byteOffset,
    byteLength: (count - 1) * byteStride + 12,
  }).items
}

export function transformWithArrayField(glb: Uint8Array): Uint8Array {
  const { json, bin } = readGlbWithStructview(glb)
  const out = bin.slice()
  const { positions, normals } = vec3Attributes(json)
  for (const attribute of positions) transformPositionsWithArrayField(out, attribute)
  for (const attribute of normals) transformNormalsWithArrayField(out, attribute)
  return writeGlbWithStructview(json, out)
}

function transformPositionsWithArrayField(out: Uint8Array, attribute: Vec3Attribute): void {
  let minX = Infinity,
    minY = Infinity,
    minZ = Infinity
  let maxX = -Infinity,
    maxY = -Infinity,
    maxZ = -Infinity
  for (const p of vec3Items(out, attribute)) {
    const x = p.x,
      y = p.y,
      z = p.z
    const nx = Math.fround(a * x + b * y + c * z + tx)
    const ny = Math.fround(d * x + e * y + f * z + ty)
    const nz = Math.fround(g * x + h * y + i * z + tz)
    p.x = nx
    p.y = ny
    p.z = nz
    if (nx < minX) minX = nx
    if (ny < minY) minY = ny
    if (nz < minZ) minZ = nz
    if (nx > maxX) maxX = nx
    if (ny > maxY) maxY = ny
    if (nz > maxZ) maxZ = nz
  }
  attribute.accessor.min = [minX, minY, minZ]
  attribute.accessor.max = [maxX, maxY, maxZ]
}

function transformNormalsWithArrayField(out: Uint8Array, attribute: Vec3Attribute): void {
  for (const v of vec3Items(out, attribute)) {
    const x = v.x,
      y = v.y,
      z = v.z
    const nx = a * x + b * y + c * z
    const ny = d * x + e * y + f * z
    const nz = g * x + h * y + i * z
    const scale = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
    v.x = nx * scale
    v.y = ny * scale
    v.z = nz * scale
  }
}

// ---- glTF Transform -------------------------------------------------------------------------------

/** Every extension glTF Transform knows, so that the round trip keeps them */
export const gltfIO: NodeIO = new NodeIO().registerExtensions(ALL_EXTENSIONS)

export async function transformWithGltfTransform(glb: Uint8Array): Promise<Uint8Array> {
  const document = await gltfIO.readBinary(glb)
  const seen = new Set<Accessor>()
  for (const mesh of document.getRoot().listMeshes()) {
    for (const primitive of mesh.listPrimitives()) {
      const position = primitive.getAttribute("POSITION")
      if (position !== null && !seen.has(position)) {
        seen.add(position)
        const array = position.getArray()!
        for (let o = 0; o < array.length; o += 3) {
          const x = array[o],
            y = array[o + 1],
            z = array[o + 2]
          array[o] = a * x + b * y + c * z + tx
          array[o + 1] = d * x + e * y + f * z + ty
          array[o + 2] = g * x + h * y + i * z + tz
        }
      }
      const normal = primitive.getAttribute("NORMAL")
      if (normal !== null && !seen.has(normal)) {
        seen.add(normal)
        const array = normal.getArray()!
        for (let o = 0; o < array.length; o += 3) {
          const x = array[o],
            y = array[o + 1],
            z = array[o + 2]
          const nx = a * x + b * y + c * z
          const ny = d * x + e * y + f * z
          const nz = g * x + h * y + i * z
          const scale = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz)
          array[o] = nx * scale
          array[o + 1] = ny * scale
          array[o + 2] = nz * scale
        }
      }
    }
  }
  // glTF Transform sets every POSITION accessor's min and max as it writes
  return gltfIO.writeBinary(document)
}
