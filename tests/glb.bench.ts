/**
 * @file A real workload: read a GLB file, transform every mesh's positions and normals, set the
 *   positions' bounds, and write a new GLB file (see gltf/transform.ts). Done for sample models
 *   from tiny to large, with structview, with hand-written DataView code, and with glTF Transform
 *   for reference. Fails if structview is egregiously slower than the DataView version; glTF
 *   Transform is printed, not checked. The models are downloaded on first use (see
 *   gltf/models.ts).
 */

import { expect, test } from "vitest"

import { expectWithinRatio, interleaved } from "./bench-ratio.ts"
import { loadSampleModel, SAMPLE_MODELS } from "./gltf/models.ts"
import {
  transformWithArrayField,
  transformWithDataView,
  transformWithGltfTransform,
  transformWithStructview,
} from "./gltf/transform.ts"

/** Results are kept here, so the benchmarked round trips are not dead code */
const results: (Uint8Array | undefined)[] = []

for (const model of SAMPLE_MODELS) {
  test(`glb_${model.name}`, async ({ bench }) => {
    const glb = await loadSampleModel(model)
    const timings = await bench.compare(
      bench("DataView", () => {
        results[0] = transformWithDataView(glb)
      }),
      bench("structview", () => {
        results[1] = transformWithStructview(glb)
      }),
      bench("array field", () => {
        results[3] = transformWithArrayField(glb)
      }),
      bench("glTF Transform (reference)", async () => {
        results[2] = await transformWithGltfTransform(glb)
      }),
      interleaved,
    )
    expect(results[1]?.length).toBe(results[0]?.length)
    // Printed so that the comparison with a widely used library is visible, but not checked
    const reference =
      timings.get("glTF Transform (reference)").latency.p50 / timings.get("DataView").latency.p50
    console.log(`glb_${model.name}: "glTF Transform" / "DataView" = ${reference.toFixed(2)}x`)
    // About 1.0-1.2x in Node 24 and 26: the transform loops read and write vertices through structs as
    // fast as through a DataView, and the rest (JSON, copying the binary chunk) is the same code
    expectWithinRatio(timings, "structview", "DataView", 3)
    expect(results[3]).toEqual(results[0])
    expectWithinRatio(timings, "array field", "DataView", 3)
  }, 120_000)
}
