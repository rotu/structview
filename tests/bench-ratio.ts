/** @file Pass/fail assertion shared by the benchmark files */

import { expect } from "vitest"
import type { BenchRegistration } from "vitest"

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

/** Number of rounds `measureRatio` times both functions in */
const ROUNDS = 21
/** Each round times a batch of calls this long, in milliseconds, of each function */
const BATCH_MS = 10

/** Mean time per call, in milliseconds, of `calls` back-to-back calls to `fn` */
function timeBatch(fn: () => unknown, calls: number): number {
  const start = performance.now()
  for (let i = 0; i < calls; i++) fn()
  return (performance.now() - start) / calls
}

/** How many calls to `fn` take at least `BATCH_MS` */
function callsPerBatch(fn: () => unknown): number {
  let calls = 1
  while (timeBatch(fn, calls) * calls < BATCH_MS) calls *= 2
  return calls
}

/**
 * How many times as long `ours` takes as `direct`: the median of the ratios from `ROUNDS` rounds,
 * each timing a batch of calls to both, one right after the other. A slowdown of the machine for
 * part of the run then affects both sides of the rounds it falls in, and the median ignores rounds
 * that it skews anyway. Which function goes first alternates from round to round.
 */
function measureRatio(ours: () => unknown, direct: () => unknown): number {
  const oursCalls = callsPerBatch(ours)
  const directCalls = callsPerBatch(direct)
  const ratios: number[] = []
  for (let round = 0; round < ROUNDS; round++) {
    let oursTime: number
    let directTime: number
    if (round % 2 === 0) {
      oursTime = timeBatch(ours, oursCalls)
      directTime = timeBatch(direct, directCalls)
    } else {
      directTime = timeBatch(direct, directCalls)
      oursTime = timeBatch(ours, oursCalls)
    }
    ratios.push(oursTime / directTime)
  }
  ratios.sort((a, b) => a - b)
  return ratios[(ROUNDS - 1) / 2]
}

/**
 * Assert that the benchmark `ours` takes at most `limit` times as long as the benchmark `direct`,
 * which does the same work without this library.
 *
 * Call it after `bench.compare` has run both, so their code is already optimized. It times them
 * again itself, in interleaved rounds (see `measureRatio`), rather than comparing the means from
 * `bench.compare`, which runs each benchmark in one stretch: a few seconds of a busy machine during
 * one of them, or a few garbage collections, moved the ratio of the means a lot. The check depends
 * on the ratio, not on how fast the machine is. Limits are deliberately loose: the point is to
 * catch egregious slowdowns, not to hide that hand-written DataView or TypedArray code can be
 * faster.
 */
export function expectWithinRatio(
  ours: BenchRegistration<string>,
  direct: BenchRegistration<string>,
  limit: RatioLimit,
): void {
  if (!ours.fn || !direct.fn) {
    throw new TypeError("expectWithinRatio needs benchmarks with functions, not bench.from()")
  }
  const maxRatio = resolveLimit(limit)
  const ratio = measureRatio(ours.fn, direct.fn)
  // Printed so the current ratio is visible when deciding whether a limit can come down
  const testName = expect.getState().currentTestName ?? ""
  console.log(
    `${testName} [node${nodeMajor}]: "${ours.name}" / "${direct.name}" = ${ratio.toFixed(2)}x (limit ${maxRatio}x)`,
  )
  expect(
    ratio,
    `"${ours.name}" should take at most ${maxRatio}x as long as "${direct.name}"`,
  ).toBeLessThanOrEqual(maxRatio)
}
