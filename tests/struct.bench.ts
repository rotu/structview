/**
 * @file Benchmarks for structs: field access, construction, and arrays of structs. Each test
 *   compares struct code with hand-written DataView code doing the same work, and fails if the
 *   struct code is egregiously slower. The limits record where we are, not where we want to be:
 *   bring them down as performance improves. Before measuring, this file uses many other struct
 *   types. Field getters created by the same factory (every `f32(...)`, for example) share V8 type
 *   feedback, so this is the realistic case for a program with more than a couple of struct types,
 *   and the slowest one.
 */

import { test } from "vitest"

import {
  bool,
  defineArray,
  defineStruct,
  f32,
  f64,
  i32,
  string,
  substruct,
  u16,
  u32,
  u8,
} from "#src/mod.ts"

import { expectWithinRatio, interleaved } from "./bench-ratio.ts"

// ---- particles: { x, y, vx, vy: f32; flags: u32 }, 20 bytes each -------------------------------

const Particle = defineStruct({ x: f32(0), y: f32(4), vx: f32(8), vy: f32(12), flags: u32(16) })
const PARTICLE_BYTE_LENGTH = 20
const PARTICLE_COUNT = 2048
const DT = 0.016

const particleBuffer = new ArrayBuffer(PARTICLE_COUNT * PARTICLE_BYTE_LENGTH)
const particleDataView = new DataView(particleBuffer)
/** One struct per particle, created up front so field-access tests measure access only */
const particles = Array.from(
  { length: PARTICLE_COUNT },
  (_, i) =>
    new Particle({
      buffer: particleBuffer,
      byteOffset: i * PARTICLE_BYTE_LENGTH,
      byteLength: PARTICLE_BYTE_LENGTH,
    }),
)
for (const [i, p] of particles.entries()) {
  p.vx = (i % 7) * 0.5
  p.vy = (i % 5) * 0.25
  p.flags = i % 3 === 0 ? 0 : 1
}
/**
 * One DataView per particle, laid out like `particles`: the hand-written version of an object per
 * record, so comparing with it measures the library's own overhead
 */
const particleDataViews = Array.from(
  { length: PARTICLE_COUNT },
  (_, i) => new DataView(particleBuffer, i * PARTICLE_BYTE_LENGTH, PARTICLE_BYTE_LENGTH),
)
const ParticleArray = defineArray({ of: Particle, byteStride: PARTICLE_BYTE_LENGTH })
/** Where benchmarks copy the particles' x and flags, so that what they read is used */
const copiedX = new Float32Array(PARTICLE_COUNT)
const copiedFlags = new Uint32Array(PARTICLE_COUNT)
const particleArray = new ParticleArray({
  buffer: particleBuffer,
  byteOffset: 0,
  byteLength: particleBuffer.byteLength,
})

function copyXWithDataView(): void {
  const dv = particleDataView
  for (let i = 0; i < PARTICLE_COUNT; i++) {
    copiedX[i] = dv.getFloat32(i * PARTICLE_BYTE_LENGTH, true)
  }
}

// ---- a record with mixed field kinds, including a string ----------------------------------------

const MixedRecord = defineStruct({
  x1: f32(0),
  x2: f64(4),
  x3: u32(12),
  x4: u16(16),
  x5: u8(18),
  x6: string(19, 11),
})
const RECORD_BYTE_LENGTH = 30
/** Records per benchmark call, so each call is long enough to time accurately */
const RECORD_COUNT = 256
/** Where pack_record writes its records */
const recordBuffer = new ArrayBuffer(RECORD_COUNT * RECORD_BYTE_LENGTH)
// ignoreBOM: keep a leading byte order mark, as the library's string fields do
const textDecoder = new TextDecoder("utf-8", { ignoreBOM: true })
const textEncoder = new TextEncoder()
/**
 * The records unpack_record reads: varied numbers, and names of 8 to 10 bytes (one character takes
 * two), so each name has NUL padding to strip
 */
const unpackBuffer = new ArrayBuffer(RECORD_COUNT * RECORD_BYTE_LENGTH)
const unpackBytes = new Uint8Array(unpackBuffer)
for (let i = 0; i < RECORD_COUNT; i++) {
  const r = new MixedRecord({
    buffer: unpackBuffer,
    byteOffset: i * RECORD_BYTE_LENGTH,
    byteLength: RECORD_BYTE_LENGTH,
  })
  r.x1 = i * 0.25
  r.x2 = i * Math.PI
  r.x3 = i * 7919
  r.x4 = i * 13
  r.x5 = i
  r.x6 = `#${i} café`
}
/** Where unpack_record copies the records' fields, one array per field */
const copiedX1 = new Float32Array(RECORD_COUNT)
const copiedX2 = new Float64Array(RECORD_COUNT)
const copiedX3 = new Uint32Array(RECORD_COUNT)
const copiedX4 = new Uint16Array(RECORD_COUNT)
const copiedX5 = new Uint8Array(RECORD_COUNT)
const copiedX6 = Array.from({ length: RECORD_COUNT }, () => "")

// ---- a mesh as binary STL stores it: nested structs at unaligned offsets ------------------------

/** A point or direction: three f32 */
class Vec3 extends defineStruct({ x: f32(0), y: f32(4), z: f32(8) }) {
  static BYTE_LENGTH = 12
}
class Vertices extends defineArray({ of: Vec3, length: 3 }) {}
/** A binary STL triangle: a normal, three vertices, and a u16 attribute; 50 bytes, so unaligned */
class Triangle extends defineStruct({
  normal: substruct(Vec3, 0),
  vertices: substruct(Vertices, 12),
  attribute: u16(48),
}) {
  static BYTE_LENGTH = 50
}
const TRIANGLE_COUNT = 1024
const meshBuffer = new ArrayBuffer(TRIANGLE_COUNT * Triangle.BYTE_LENGTH)
const meshDataView = new DataView(meshBuffer)
for (let i = 0; i < TRIANGLE_COUNT * 12; i++) {
  meshDataView.setFloat32((i % 12) * 4 + Math.floor(i / 12) * 50, (i % 97) * 0.5, true)
}
const mesh = new (defineArray({ of: Triangle }))({ buffer: meshBuffer })
/** Where the nested-access benchmarks copy the coordinates they read: at most 12 per triangle */
const copiedMesh = new Float32Array(TRIANGLE_COUNT * 12)

// ---- use many other struct types, as a larger program would ------------------------------------

{
  const fieldKinds = [
    [u8, 1],
    [u16, 2],
    [u32, 4],
    [i32, 4],
    [f32, 4],
    [f64, 8],
    [bool, 1],
  ] as const
  const others: Record<string, unknown>[] = []
  /** Arrays of those types, so the code shared by every array type sees more than one */
  const otherArrays: Iterable<Record<string, unknown>>[] = []
  for (let t = 0; t < 8; t++) {
    const descriptors: PropertyDescriptorMap = {}
    let offset = 0
    for (let k = 0; k < 6; k++) {
      const [field, size] = fieldKinds[(t * 3 + k) % fieldKinds.length]
      descriptors[`p${k}`] = field(offset)
      offset += size
    }
    const Other = defineStruct(descriptors)
    for (let n = 0; n < 64; n++) {
      others.push(new Other({ byteLength: offset }) as unknown as Record<string, unknown>)
    }
    const OtherArray = defineArray({ of: Other, byteStride: offset })
    const byteLength = offset * 64
    const otherArray = new OtherArray({
      buffer: new ArrayBuffer(byteLength),
      byteOffset: 0,
      byteLength,
    })
    otherArrays.push(otherArray as unknown as Iterable<Record<string, unknown>>)
  }
  /** Where the loops below copy the fields they read */
  const copied = new Float64Array(others.length * 3)
  for (let round = 0; round < 500; round++) {
    let n = 0
    for (const o of others) {
      o.p0 = o.p1
      o.p2 = o.p3
      o.p4 = o.p5
      copied[n++] = Number(o.p0)
      copied[n++] = Number(o.p2)
      copied[n++] = Number(o.p4)
    }
    n = 0
    for (const a of otherArrays) {
      for (const o of a) {
        copied[n++] = Number(o.p0)
      }
    }
  }
}

// ---- benchmarks ---------------------------------------------------------------------------------

test("update_particles", async ({ bench }) => {
  const results = await bench.compare(
    // Not asserted: one view over every particle avoids loading a different object per particle,
    // which structs and per-particle DataViews both do (about 1.5x as long in Node 22 to 26)
    bench("one DataView over the buffer (reference)", () => {
      const dv = particleDataView
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const o = i * PARTICLE_BYTE_LENGTH
        if (dv.getUint32(o + 16, true) & 1) {
          dv.setFloat32(o, dv.getFloat32(o, true) + dv.getFloat32(o + 8, true) * DT, true)
          dv.setFloat32(o + 4, dv.getFloat32(o + 4, true) + dv.getFloat32(o + 12, true) * DT, true)
        }
      }
    }),
    bench("DataView per particle", () => {
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const dv = particleDataViews[i]
        if (dv.getUint32(16, true) & 1) {
          dv.setFloat32(0, dv.getFloat32(0, true) + dv.getFloat32(8, true) * DT, true)
          dv.setFloat32(4, dv.getFloat32(4, true) + dv.getFloat32(12, true) * DT, true)
        }
      }
    }),
    bench("struct per particle", () => {
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const p = particles[i]
        if (p.flags & 1) {
          p.x += p.vx * DT
          p.y += p.vy * DT
        }
      }
    }),
    interleaved,
  )
  // About 1.2-1.5x: each struct read or write loads the struct's DataView and offset, which a
  // DataView per particle does not need
  expectWithinRatio(results, "struct per particle", "DataView per particle", 2)
})

test("copy_field", async ({ bench }) => {
  const results = await bench.compare(
    // Not asserted, as in update_particles (about 5x as long per particle)
    bench("one DataView over the buffer (reference)", copyXWithDataView),
    bench("DataView per particle", () => {
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        copiedX[i] = particleDataViews[i].getFloat32(0, true)
      }
    }),
    bench("struct per particle", () => {
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        copiedX[i] = particles[i].x
      }
    }),
    interleaved,
  )
  expectWithinRatio(results, "struct per particle", "DataView per particle", 1.5)
})

test("construct_views", async ({ bench }) => {
  const results = await bench.compare(
    bench("new DataView", () => {
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const o = i * PARTICLE_BYTE_LENGTH
        copiedFlags[i] = new DataView(particleBuffer, o, PARTICLE_BYTE_LENGTH).getUint32(16, true)
      }
    }),
    bench("new struct", () => {
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        const byteOffset = i * PARTICLE_BYTE_LENGTH
        const p = new Particle({
          buffer: particleBuffer,
          byteOffset,
          byteLength: PARTICLE_BYTE_LENGTH,
        })
        copiedFlags[i] = p.flags
      }
    }),
    interleaved,
  )
  expectWithinRatio(results, "new struct", "new DataView", 2)
})

test("unpack_record", async ({ bench }) => {
  const results = await bench.compare(
    bench("DataView", () => {
      for (let i = 0; i < RECORD_COUNT; i++) {
        const o = i * RECORD_BYTE_LENGTH
        const dv = new DataView(unpackBuffer, o, RECORD_BYTE_LENGTH)
        copiedX1[i] = dv.getFloat32(0, true)
        copiedX2[i] = dv.getFloat64(4, true)
        copiedX3[i] = dv.getUint32(12, true)
        copiedX4[i] = dv.getUint16(16, true)
        copiedX5[i] = dv.getUint8(18)
        // The name without its NUL padding, as the string field reads it
        let nameLength = 11
        while (nameLength > 0 && unpackBytes[o + 19 + nameLength - 1] === 0) nameLength--
        copiedX6[i] = textDecoder.decode(new Uint8Array(unpackBuffer, o + 19, nameLength))
      }
    }),
    bench("struct", () => {
      for (let i = 0; i < RECORD_COUNT; i++) {
        const byteOffset = i * RECORD_BYTE_LENGTH
        const r = new MixedRecord({
          buffer: unpackBuffer,
          byteOffset,
          byteLength: RECORD_BYTE_LENGTH,
        })
        copiedX1[i] = r.x1
        copiedX2[i] = r.x2
        copiedX3[i] = r.x3
        copiedX4[i] = r.x4
        copiedX5[i] = r.x5
        copiedX6[i] = r.x6
      }
    }),
    interleaved,
  )
  expectWithinRatio(results, "struct", "DataView", 2.5)
})

test("pack_record", async ({ bench }) => {
  const results = await bench.compare(
    bench("DataView", () => {
      for (let i = 0; i < RECORD_COUNT; i++) {
        const o = i * RECORD_BYTE_LENGTH
        const dv = new DataView(recordBuffer, o, RECORD_BYTE_LENGTH)
        dv.setFloat32(0, 1.5, true)
        dv.setFloat64(4, Math.PI, true)
        dv.setUint32(12, i, true)
        dv.setUint16(16, 3, true)
        dv.setUint8(18, 1)
        const bytes = new Uint8Array(recordBuffer, o + 19, 11)
        bytes.fill(0)
        textEncoder.encodeInto("Hello world", bytes)
      }
    }),
    bench("struct", () => {
      for (let i = 0; i < RECORD_COUNT; i++) {
        const byteOffset = i * RECORD_BYTE_LENGTH
        const r = new MixedRecord({
          buffer: recordBuffer,
          byteOffset,
          byteLength: RECORD_BYTE_LENGTH,
        })
        r.x1 = 1.5
        r.x2 = Math.PI
        r.x3 = i
        r.x4 = 3
        r.x5 = 1
        r.x6 = "Hello world"
      }
    }),
    interleaved,
  )
  expectWithinRatio(results, "struct", "DataView", 2.5)
})

test("iterate_struct_array", async ({ bench }) => {
  const results = await bench.compare(
    bench("DataView", copyXWithDataView),
    bench("defineArray for..of", () => {
      let i = 0
      for (const p of particleArray) {
        copiedX[i++] = p.x
      }
    }),
    // Not asserted: the same items without the iterator, to show what the iterator itself costs
    bench("defineArray item(i) (reference)", () => {
      for (let i = 0; i < PARTICLE_COUNT; i++) {
        copiedX[i] = particleArray.item(i).x
      }
    }),
    interleaved,
  )
  // About 3x. Each item is a small object that V8 can avoid allocating, and every array class's
  // iterator has the same shape, so its fields are read directly however many array types the
  // program iterates (the arrays of other struct types above). item(i) is about 2.5-3x.
  expectWithinRatio(results, "defineArray for..of", "DataView", 5)
})

test("nested_access", async ({ bench }) => {
  const results = await bench.compare(
    bench("DataView", () => {
      const dv = meshDataView
      let k = 0
      for (let o = 0; o < TRIANGLE_COUNT * 50; o += 50) {
        copiedMesh[k++] = dv.getFloat32(o + 8, true) // normal.z
        for (let v = o + 12; v < o + 48; v += 12) {
          copiedMesh[k++] = dv.getFloat32(v, true)
          copiedMesh[k++] = dv.getFloat32(v + 4, true)
          copiedMesh[k++] = dv.getFloat32(v + 8, true)
        }
      }
    }),
    bench("nested structs", () => {
      let k = 0
      for (const t of mesh) {
        copiedMesh[k++] = t.normal.z
        for (const v of t.vertices) {
          copiedMesh[k++] = v.x
          copiedMesh[k++] = v.y
          copiedMesh[k++] = v.z
        }
      }
    }),
    interleaved,
  )
  // Each triangle makes six structs: itself, its normal, its vertices array, and the three vertices.
  // About 2x. A DataView per struct would make it hundreds of times as slow: `new DataView` is a call
  // into C++ that V8 never optimizes away.
  expectWithinRatio(results, "nested structs", "DataView", 10)
})

test("nested_access_repeated", async ({ bench }) => {
  const results = await bench.compare(
    bench("DataView", () => {
      const dv = meshDataView
      let k = 0
      for (let o = 0; o < TRIANGLE_COUNT * 50; o += 50) {
        for (let v = o; v < o + 48; v += 12) {
          copiedMesh[k++] = dv.getFloat32(v, true)
          copiedMesh[k++] = dv.getFloat32(v + 4, true)
          copiedMesh[k++] = dv.getFloat32(v + 8, true)
        }
      }
    }),
    bench("nested structs, reached again for each field", () => {
      let k = 0
      for (let i = 0; i < mesh.length; i++) {
        const t = mesh.item(i)
        copiedMesh[k++] = t.normal.x
        copiedMesh[k++] = t.normal.y
        copiedMesh[k++] = t.normal.z
        for (let j = 0; j < 3; j++) {
          copiedMesh[k++] = t.vertices.item(j).x
          copiedMesh[k++] = t.vertices.item(j).y
          copiedMesh[k++] = t.vertices.item(j).z
        }
      }
    }),
    interleaved,
  )
  // Many struct accesses in one function. V8 inlines only so much bytecode into one optimized
  // function (920 bytes in Node 22-26), and past that, item() and substruct getters are calls and
  // the structs they make are allocated. Keep the code on this path small. About 1.5x in Node 26,
  // which needs about 700 bytes for this loop. Node 24 needs about 1200 (40-80x): it charges
  // functions over 27 bytes to the budget, where Node 26 inlines up to 30 bytes for free, and Maker
  // is 29 (three symbol-keyed stores, which cannot be written smaller).
  expectWithinRatio(results, "nested structs, reached again for each field", "DataView", {
    default: 10,
    node24: 150,
  })
})
