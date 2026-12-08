/**
 * @file A real workload: read a GLB file, transform every mesh's positions and normals, set the
 *   positions' bounds, and write a new GLB file (see gltf/transform.ts). Done for sample models
 *   from tiny to large, with structview and with hand-written DataView code. Fails if structview is
 *   egregiously slower than the DataView version. The models are downloaded on first use (see
 *   gltf/models.ts).
 */

import { expect, test } from "vitest"

import { expectWithinRatio, interleavedFor } from "./bench-ratio.ts"
import { loadSampleModel, SAMPLE_MODELS } from "./gltf/models.ts"
import { transformWithDataView, transformWithStructview } from "./gltf/transform.ts"

/** Results are kept here, so the benchmarked round trips are not dead code */
const results: (Uint8Array | undefined)[] = []

/** About how long each benchmark should run, in ms, however large the model */
const TARGET_MS = 1000

for (const model of SAMPLE_MODELS) {
  test(`glb_${model.name}`, async ({ bench }) => {
    const glb = await loadSampleModel(model)
    // The models take from microseconds to milliseconds: as many iterations as fit in the target
    const start = performance.now()
    for (let n = 0; n < 5; n++) results[0] = transformWithDataView(glb)
    const each = (performance.now() - start) / 5
    const iterations = Math.min(3000, Math.max(50, Math.round(TARGET_MS / each)))
    const timings = await bench.compare(
      bench("DataView", () => {
        results[0] = transformWithDataView(glb)
      }),
      bench("structview", () => {
        results[1] = transformWithStructview(glb)
      }),
      interleavedFor(iterations),
    )
    expect(results[1]?.length).toBe(results[0]?.length)
    // About 1.0-1.2x in Node 24 and 26: the transform loops read and write vertices through structs as
    // fast as through a DataView, and the rest (JSON, copying the binary chunk) is the same code
    expectWithinRatio(timings, "structview", "DataView", 3)
  }, 120_000)
}
