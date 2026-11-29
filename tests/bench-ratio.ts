/** @file Pass/fail assertion shared by the benchmark files */

import { expect } from "vitest"
import type { BenchStorage } from "vitest"

/** Major version of the Node.js runtime the benchmarks are running on */
const nodeMajor = Number(process.versions.node.split(".")[0])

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
 * Assert that the benchmark `ours` takes at most `maxRatio` times as long (mean latency) as the
 * benchmark `direct`, which does the same work without this library.
 *
 * Both run in the same `bench.compare` call, so the check depends on their ratio, not on how fast
 * the machine is. Limits are deliberately loose: the point is to catch egregious slowdowns, not to
 * hide that hand-written DataView or TypedArray code can be faster.
 */
export function expectWithinRatio<Name extends string>(
  results: BenchStorage<Name>,
  ours: Name,
  direct: Name,
  limit: RatioLimit,
): void {
  const maxRatio = resolveLimit(limit)
  const ratio = results.get(ours).latency.mean / results.get(direct).latency.mean
  // Printed so the current ratio is visible when deciding whether a limit can come down
  const testName = expect.getState().currentTestName ?? ""
  console.log(
    `${testName} [node${nodeMajor}]: "${ours}" / "${direct}" = ${ratio.toFixed(2)}x (limit ${maxRatio}x)`,
  )
  expect(
    results.get(ours),
    `"${ours}" should take at most ${maxRatio}x as long as "${direct}"`,
  ).not.toBeSlowerThan(results.get(direct), { delta: maxRatio - 1 })
}
