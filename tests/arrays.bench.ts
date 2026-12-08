/**
 * @file Benchmarks for arrays of scalars, such as `defineArray({ of: u32 })`. Each test compares
 *   one with hand-written DataView code doing the same work (DataView has the same unaligned and
 *   endianness capabilities), and fails if the array is egregiously slower. The TypedArray version
 *   is included for reference only: it is expected to be faster and is not asserted against. The
 *   limits record where we are, not where we want to be: bring them down as performance improves.
 */

import { test } from "vitest"

import { defineArray, f32, f64, u32 } from "#src/mod.ts"

import { expectWithinRatio, interleaved } from "./bench-ratio.ts"

const LENGTH = 1024
const buffer = new ArrayBuffer(LENGTH * 8)
const dataView = new DataView(buffer)
const values = Array.from({ length: LENGTH }, (_, i) => i * 0.5)
/** Where the reading benchmarks copy what they read, each version alike */
const copiedU32 = new Uint32Array(LENGTH)
const copiedF64 = new Float64Array(LENGTH)

test("get_at", async ({ bench }) => {
  const typed = new Uint32Array(buffer, 0, LENGTH)
  const view = new (defineArray({ of: u32 }))({ buffer, byteLength: LENGTH * 4 })
  const results = await bench.compare(
    bench("Uint32Array[i] (reference)", () => {
      for (let i = 0; i < LENGTH; i++) copiedU32[i] = typed[i]
    }),
    bench("DataView getUint32", () => {
      for (let i = 0; i < LENGTH; i++) copiedU32[i] = dataView.getUint32(i * 4, true)
    }),
    bench("array item", () => {
      for (let i = 0; i < LENGTH; i++) copiedU32[i] = view.item(i)
    }),
    interleaved,
  )
  expectWithinRatio(results, "array item", "DataView getUint32", 4)
})

test("set_at", async ({ bench }) => {
  const typed = new Float32Array(buffer, 0, LENGTH)
  const view = new (defineArray({ of: f32 }))({ buffer, byteLength: LENGTH * 4 })
  const results = await bench.compare(
    bench("Float32Array[i] = v (reference)", () => {
      for (let i = 0; i < LENGTH; i++) typed[i] = values[i]
    }),
    bench("DataView setFloat32", () => {
      for (let i = 0; i < LENGTH; i++) dataView.setFloat32(i * 4, values[i], true)
    }),
    bench("array setItem", () => {
      for (let i = 0; i < LENGTH; i++) view.setItem(i, values[i])
    }),
    interleaved,
  )
  expectWithinRatio(results, "array setItem", "DataView setFloat32", 5)
})

test("set_from_array", async ({ bench }) => {
  const typed = new Float64Array(buffer, 0, LENGTH)
  const view = new (defineArray({ of: f64 }))({ buffer, byteLength: LENGTH * 8 })
  const results = await bench.compare(
    bench("Float64Array set (reference)", () => {
      typed.set(values)
    }),
    bench("DataView setFloat64 loop", () => {
      for (let i = 0; i < LENGTH; i++) dataView.setFloat64(i * 8, values[i], true)
    }),
    bench("array set", () => {
      view.set(values)
    }),
    interleaved,
  )
  expectWithinRatio(results, "array set", "DataView setFloat64 loop", 4)
})

test("iterate", async ({ bench }) => {
  const typed = new Float64Array(buffer, 0, LENGTH)
  const view = new (defineArray({ of: f64 }))({ buffer, byteLength: LENGTH * 8 })
  const results = await bench.compare(
    bench("Float64Array for..of (reference)", () => {
      let i = 0
      for (const value of typed) copiedF64[i++] = value
    }),
    bench("DataView getFloat64 loop", () => {
      for (let i = 0; i < LENGTH; i++) copiedF64[i] = dataView.getFloat64(i * 8, true)
    }),
    bench("array for..of", () => {
      let i = 0
      for (const value of view) copiedF64[i++] = value
    }),
    interleaved,
  )
  expectWithinRatio(results, "array for..of", "DataView getFloat64 loop", 6)
})
