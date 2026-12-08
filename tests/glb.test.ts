// The GLB round trip of glb.bench.ts gives the same result each way, for every sample model. Runs
// under Node only (see vitest.config.ts): it downloads the models on first use.

import { expect, test } from "vitest"

import { loadSampleModel, SAMPLE_MODELS } from "./gltf/models.ts"
import { transformWithDataView, transformWithStructview } from "./gltf/transform.ts"

/** Downloading the larger models takes a few seconds */
const TIMEOUT_MS = 60_000

for (const model of SAMPLE_MODELS) {
  test(
    `GLB round trip of ${model.name}: structview and DataView agree`,
    async () => {
      const glb = await loadSampleModel(model)
      const original = glb.slice()

      const viaDataView = transformWithDataView(glb)
      const viaStructview = transformWithStructview(glb)
      // Neither changes its input, so each benchmark iteration starts from the same file
      expect(glb).toEqual(original)
      // The two versions write exactly the same file...
      expect(viaStructview).toEqual(viaDataView)
      // ...which is not the file they read: the vertices and bounds changed
      expect(viaDataView).not.toEqual(original)
    },
    TIMEOUT_MS,
  )
}
