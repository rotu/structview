/**
 * @file Benchmarks comparing ArrayView (unaligned-capable, DataView-backed) against native
 *   TypedArrays. Each `bench.compare` lists the native baseline first.
 */

import { test } from "vitest"

import { scalars } from "#src/scalars.ts"
import { ArrayView } from "#src/views.ts"

const ARRAY_SIZE = 1000
const buffer = new ArrayBuffer(ARRAY_SIZE * 4) // Enough for 1000 32-bit values

/** Results are folded in here so benchmarked loops are not dead code */
export let sink = 0

// Test data
const testValues = Array.from({ length: ARRAY_SIZE }, (_, i) => i * 1.5)

test("read_u32", async ({ bench }) => {
  await bench.compare(
    bench("read U32 with native Uint32Array", () => {
      const arr = new Uint32Array(buffer)
      let sum = 0
      for (let i = 0; i < ARRAY_SIZE; i++) {
        sum += arr[i]
      }
      sink ^= sum
    }),

    bench("read U32 with ArrayView getAt", () => {
      const arr = new ArrayView(scalars.u32, { buffer })
      let sum = 0
      for (let i = 0; i < ARRAY_SIZE; i++) {
        sum += arr.getAt(i)
      }
      sink ^= sum
    }),
  )
})

test("write_u32", async ({ bench }) => {
  await bench.compare(
    bench("write U32 with native Uint32Array", () => {
      const arr = new Uint32Array(buffer)
      for (let i = 0; i < ARRAY_SIZE; i++) {
        arr[i] = i
      }
    }),

    bench("write U32 with ArrayView setAt", () => {
      const arr = new ArrayView(scalars.u32, { buffer })
      for (let i = 0; i < ARRAY_SIZE; i++) {
        arr.setAt(i, i)
      }
    }),
  )
})

test("read_f32", async ({ bench }) => {
  await bench.compare(
    bench("read F32 with native Float32Array", () => {
      const arr = new Float32Array(buffer)
      let sum = 0
      for (let i = 0; i < ARRAY_SIZE; i++) {
        sum += arr[i]
      }
      sink ^= sum
    }),

    bench("read F32 with ArrayView getAt", () => {
      const arr = new ArrayView(scalars.f32, { buffer })
      let sum = 0
      for (let i = 0; i < ARRAY_SIZE; i++) {
        sum += arr.getAt(i)
      }
      sink ^= sum
    }),
  )
})

test("write_f32", async ({ bench }) => {
  await bench.compare(
    bench("write F32 with native Float32Array", () => {
      const arr = new Float32Array(buffer)
      for (let i = 0; i < ARRAY_SIZE; i++) {
        arr[i] = testValues[i]
      }
    }),

    bench("write F32 with ArrayView setAt", () => {
      const arr = new ArrayView(scalars.f32, { buffer })
      for (let i = 0; i < ARRAY_SIZE; i++) {
        arr.setAt(i, testValues[i])
      }
    }),
  )
})

test("iterate_u16", async ({ bench }) => {
  await bench.compare(
    bench("iterate native Uint16Array", () => {
      const arr = new Uint16Array(buffer)
      let sum = 0
      for (const value of arr) {
        sum += value
      }
      sink ^= sum
    }),

    bench("iterate ArrayView u16", () => {
      const arr = new ArrayView(scalars.u16, { buffer })
      let sum = 0
      for (const value of arr) {
        sum += value
      }
      sink ^= sum
    }),
  )
})

// Bulk operation benchmarks
const BULK_SIZE = 10000
const bulkBuffer = new ArrayBuffer(BULK_SIZE * 4)

test("bulk_sum", async ({ bench }) => {
  await bench.compare(
    bench("native bulk sum", () => {
      const arr = new Uint32Array(bulkBuffer)
      let sum = 0
      for (let i = 0; i < BULK_SIZE; i++) {
        sum += arr[i]
      }
      sink ^= sum
    }),

    bench("ArrayView bulk sum", () => {
      const arr = new ArrayView(scalars.u32, { buffer: bulkBuffer })
      let sum = 0
      for (let i = 0; i < BULK_SIZE; i++) {
        sum += arr.getAt(i)
      }
      sink ^= sum
    }),
  )
})

test("bulk_fill", async ({ bench }) => {
  await bench.compare(
    bench("native bulk fill", () => {
      const arr = new Uint32Array(bulkBuffer)
      arr.fill(42)
    }),

    bench("ArrayView bulk fill", () => {
      const arr = new ArrayView(scalars.u32, { buffer: bulkBuffer })
      for (let i = 0; i < BULK_SIZE; i++) {
        arr.setAt(i, 42)
      }
    }),
  )
})

test("bulk_transform", async ({ bench }) => {
  await bench.compare(
    bench("native bulk transform (x2)", () => {
      const arr = new Uint32Array(bulkBuffer)
      for (let i = 0; i < BULK_SIZE; i++) {
        arr[i] *= 2
      }
    }),

    bench("ArrayView bulk transform (x2)", () => {
      const arr = new ArrayView(scalars.u32, { buffer: bulkBuffer })
      for (let i = 0; i < BULK_SIZE; i++) {
        const value = arr.getAt(i)
        arr.setAt(i, value * 2)
      }
    }),
  )
})

// --- Copying to and from number[], with every access aligned --------------------
// Each typed array and view starts at byte offset 0 of its own buffer. The cases are written
// out per type (not generated in a loop) so each native call site only ever sees one array kind.

const u8Source = Array.from({ length: ARRAY_SIZE }, (_, i) => i & 0xff)
const u8Native = new Uint8Array(ARRAY_SIZE)
const u8View = new ArrayView(scalars.u8, { byteLength: ARRAY_SIZE * Uint8Array.BYTES_PER_ELEMENT })
u8Native.set(u8Source)
u8View.set(u8Source)

test("copy_u8_to_array", async ({ bench }) => {
  await bench.compare(
    bench("native u8 index loop", () => {
      const out: number[] = []
      for (let i = 0; i < ARRAY_SIZE; i++) {
        out.push(u8Native[i])
      }
      sink ^= out.length
    }),
    bench("native u8 Array.from", () => {
      sink ^= Array.from(u8Native).length
    }),
    bench("ArrayView u8 getAt loop", () => {
      const out: number[] = []
      for (let i = 0; i < ARRAY_SIZE; i++) {
        out.push(u8View.getAt(i))
      }
      sink ^= out.length
    }),
    bench("ArrayView u8 Array.from", () => {
      sink ^= Array.from(u8View).length
    }),
  )
})

test("copy_u8_from_array", async ({ bench }) => {
  await bench.compare(
    bench("native u8 set(array)", () => {
      u8Native.set(u8Source)
    }),
    bench("native u8 index loop", () => {
      for (let i = 0; i < ARRAY_SIZE; i++) {
        u8Native[i] = u8Source[i]
      }
    }),
    bench("ArrayView u8 set(array)", () => {
      u8View.set(u8Source)
    }),
    bench("ArrayView u8 setAt loop", () => {
      for (let i = 0; i < ARRAY_SIZE; i++) {
        u8View.setAt(i, u8Source[i])
      }
    }),
  )
})

const u32Source = Array.from({ length: ARRAY_SIZE }, (_, i) => i * 7)
const u32Native = new Uint32Array(ARRAY_SIZE)
const u32View = new ArrayView(scalars.u32, {
  byteLength: ARRAY_SIZE * Uint32Array.BYTES_PER_ELEMENT,
})
u32Native.set(u32Source)
u32View.set(u32Source)

test("copy_u32_to_array", async ({ bench }) => {
  await bench.compare(
    bench("native u32 index loop", () => {
      const out: number[] = []
      for (let i = 0; i < ARRAY_SIZE; i++) {
        out.push(u32Native[i])
      }
      sink ^= out.length
    }),
    bench("native u32 Array.from", () => {
      sink ^= Array.from(u32Native).length
    }),
    bench("ArrayView u32 getAt loop", () => {
      const out: number[] = []
      for (let i = 0; i < ARRAY_SIZE; i++) {
        out.push(u32View.getAt(i))
      }
      sink ^= out.length
    }),
    bench("ArrayView u32 Array.from", () => {
      sink ^= Array.from(u32View).length
    }),
  )
})

test("copy_u32_from_array", async ({ bench }) => {
  await bench.compare(
    bench("native u32 set(array)", () => {
      u32Native.set(u32Source)
    }),
    bench("native u32 index loop", () => {
      for (let i = 0; i < ARRAY_SIZE; i++) {
        u32Native[i] = u32Source[i]
      }
    }),
    bench("ArrayView u32 set(array)", () => {
      u32View.set(u32Source)
    }),
    bench("ArrayView u32 setAt loop", () => {
      for (let i = 0; i < ARRAY_SIZE; i++) {
        u32View.setAt(i, u32Source[i])
      }
    }),
  )
})

const f64Source = Array.from({ length: ARRAY_SIZE }, (_, i) => i * 1.5)
const f64Native = new Float64Array(ARRAY_SIZE)
const f64View = new ArrayView(scalars.f64, {
  byteLength: ARRAY_SIZE * Float64Array.BYTES_PER_ELEMENT,
})
f64Native.set(f64Source)
f64View.set(f64Source)

test("copy_f64_to_array", async ({ bench }) => {
  await bench.compare(
    bench("native f64 index loop", () => {
      const out: number[] = []
      for (let i = 0; i < ARRAY_SIZE; i++) {
        out.push(f64Native[i])
      }
      sink ^= out.length
    }),
    bench("native f64 Array.from", () => {
      sink ^= Array.from(f64Native).length
    }),
    bench("ArrayView f64 getAt loop", () => {
      const out: number[] = []
      for (let i = 0; i < ARRAY_SIZE; i++) {
        out.push(f64View.getAt(i))
      }
      sink ^= out.length
    }),
    bench("ArrayView f64 Array.from", () => {
      sink ^= Array.from(f64View).length
    }),
  )
})

test("copy_f64_from_array", async ({ bench }) => {
  await bench.compare(
    bench("native f64 set(array)", () => {
      f64Native.set(f64Source)
    }),
    bench("native f64 index loop", () => {
      for (let i = 0; i < ARRAY_SIZE; i++) {
        f64Native[i] = f64Source[i]
      }
    }),
    bench("ArrayView f64 set(array)", () => {
      f64View.set(f64Source)
    }),
    bench("ArrayView f64 setAt loop", () => {
      for (let i = 0; i < ARRAY_SIZE; i++) {
        f64View.setAt(i, f64Source[i])
      }
    }),
  )
})
