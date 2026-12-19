/** @file Pass/fail assertion shared by the benchmark files */

import { expect } from "vitest"
import type { BenchStorage } from "vitest"

/** Major version of the Node.js runtime the benchmarks are running on */
const nodeMajor = Number(process.versions.node.split(".")[0])

/**
 * Below this Node.js major version, ratios are printed but not checked. In Node 22 (V8 12.4), which
 * this package no longer supports, code shared by many struct classes reads a struct's symbol-keyed
 * properties the slow way, which makes struct code several times slower there.
 */
const firstCheckedNodeMajor = 24

/**
 * Options for a `bench.compare` call: run the benchmarks' iterations interleaved, one of each in
 * turn, and the same number of iterations of each. The machine's speed then changes for every
 * benchmark in the comparison alike: on a shared CI runner (and in a cloud container) it can change
 * by 2x from one second to the next.
 *
 * `concurrency: "bench"` starts every benchmark at once, and each awaits between its iterations, so
 * they take turns on the event loop. Each iteration is still timed on its own. Without it, Vitest
 * 5's default provider runs the benchmarks one after another, whatever the Vitest guide says about
 * interleaving.
 *
 * A fixed number of iterations (`time: 0`) rather than tinybench's default time budget: with a
 * budget of time per benchmark, a fast benchmark goes on alone, for most of its iterations, after
 * the slower ones have used up theirs. Its median then comes from a different stretch of the run
 * from theirs, and whether the machine was slow in that stretch decides the ratio.
 */
export function interleavedFor(iterations: number) {
  return {
    concurrency: "bench",
    time: 0,
    iterations,
    warmupTime: 0,
    warmupIterations: Math.max(16, Math.ceil(iterations / 5)),
  } as const
}

/** `interleavedFor` with enough iterations for benchmarks that take up to about 0.1 ms each */
export const interleaved = interleavedFor(3000)

/**
 * A limit on how many times as long the library may take. Either one number for every runtime, or a
 * default plus overrides for particular Node.js major versions, keyed like `node24`.
 */
export type RatioLimit =
  | number
  | { readonly default: number; readonly [node: `node${number}`]: number }

function resolveLimit(limit: RatioLimit): number {
  if (typeof limit === "number") {
    return limit
  }
  return limit[`node${nodeMajor}`] ?? limit.default
}

/**
 * Assert that the benchmark `ours` takes at most `limit` times as long as the benchmark `direct`,
 * which does the same work without this library, comparing median times per iteration.
 *
 * Both run in the same `bench.compare` call, with `interleaved`, so the check depends on their
 * ratio, not on how fast the machine is. The median ignores the few iterations a garbage collection
 * or another process slowed down, which moved the mean a lot. (Vitest's `toBeSlowerThan` compares
 * means.) Limits are deliberately loose: the point is to catch egregious slowdowns, not to hide
 * that hand-written DataView or TypedArray code can be faster.
 */
export function expectWithinRatio<Name extends string>(
  results: BenchStorage<Name>,
  ours: Name,
  direct: Name,
  limit: RatioLimit,
): void {
  const maxRatio = resolveLimit(limit)
  const ratio = results.get(ours).latency.p50 / results.get(direct).latency.p50
  // Printed so the current ratio is visible when deciding whether a limit can come down
  const testName = expect.getState().currentTestName ?? ""
  const checked = nodeMajor >= firstCheckedNodeMajor
  console.log(
    `${testName} [node${nodeMajor}]: "${ours}" / "${direct}" = ${ratio.toFixed(2)}x ` +
      (checked ? `(limit ${maxRatio}x)` : "(not checked in this Node version)"),
  )
  if (!checked) {
    return
  }
  expect(
    ratio,
    `"${ours}" should take at most ${maxRatio}x as long as "${direct}"`,
  ).toBeLessThanOrEqual(maxRatio)
}
