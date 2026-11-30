/** @file Pass/fail assertion shared by the benchmark files */

import { expect } from "vitest"
import type { BenchStorage } from "vitest"

/** Major version of the Node.js runtime the benchmarks are running on */
const nodeMajor = Number(process.versions.node.split(".")[0])

/**
 * Options for every `bench.compare` call: run the benchmarks' iterations interleaved, one of each
 * in turn, rather than each benchmark in one stretch. A few seconds of a busy machine then slow
 * every benchmark in the comparison alike, instead of only the one running at the time.
 *
 * `concurrency: "bench"` starts every benchmark at once, and each awaits between its iterations, so
 * they take turns on the event loop. Each iteration is still timed on its own. Without it, Vitest
 * 5's default provider runs the benchmarks one after another, whatever the Vitest guide says about
 * interleaving.
 */
export const interleaved = { concurrency: "bench" } as const

/**
 * A limit on how many times as long the library may take. Either one number for every runtime, or a
 * default plus overrides for particular Node.js major versions, keyed like `node22`.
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
  console.log(
    `${testName} [node${nodeMajor}]: "${ours}" / "${direct}" = ${ratio.toFixed(2)}x (limit ${maxRatio}x)`,
  )
  expect(
    ratio,
    `"${ours}" should take at most ${maxRatio}x as long as "${direct}"`,
  ).toBeLessThanOrEqual(maxRatio)
}
