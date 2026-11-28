/** @file Pass/fail assertion shared by the benchmark files */

import { expect } from "vitest"
import type { BenchStorage } from "vitest"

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
  maxRatio: number,
): void {
  const ratio = results.get(ours).latency.mean / results.get(direct).latency.mean
  // Printed so the current ratio is visible when deciding whether a limit can come down
  const testName = expect.getState().currentTestName ?? ""
  console.log(`${testName}: "${ours}" / "${direct}" = ${ratio.toFixed(2)}x (limit ${maxRatio}x)`)
  expect(
    results.get(ours),
    `"${ours}" should take at most ${maxRatio}x as long as "${direct}"`,
  ).not.toBeSlowerThan(results.get(direct), { delta: maxRatio - 1 })
}
