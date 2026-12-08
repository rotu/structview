// The GLB round trip of glb.bench.ts gives the same result each way, for every sample model. Runs
// under Node only (see vitest.config.ts): it downloads the models on first use.

import { expect, test } from "vitest"

import { loadSampleModel, SAMPLE_MODELS } from "./gltf/models.ts"
import {
  gltfIO,
  transformWithDataView,
  transformWithGltfTransform,
  transformWithStructview,
} from "./gltf/transform.ts"

/** Downloading the larger models, and reading files through glTF Transform, take a few seconds */
const TIMEOUT_MS = 60_000

for (const model of SAMPLE_MODELS) {
  test(
    `GLB round trip of ${model.name}: structview, DataView, and glTF Transform agree`,
    async () => {
      const glb = await loadSampleModel(model)
      const original = glb.slice()

      const viaDataView = transformWithDataView(glb)
      const viaStructview = transformWithStructview(glb)
      const viaGltfTransform = await transformWithGltfTransform(glb)
      // None of them changes its input, so each benchmark iteration starts from the same file
      expect(glb).toEqual(original)

      // The two hand-made versions write exactly the same file
      expect(viaStructview).toEqual(viaDataView)

      // glTF Transform lays its file out its own way: compare what both files hold, in mesh order
      const ours = await gltfIO.readBinary(viaDataView)
      const theirs = await gltfIO.readBinary(viaGltfTransform)
      const before = await gltfIO.readBinary(original)
      const primitives = (document: typeof ours) =>
        document
          .getRoot()
          .listMeshes()
          .flatMap((mesh) => mesh.listPrimitives())
      const [oursPrimitives, theirsPrimitives, beforePrimitives] = [ours, theirs, before].map(
        primitives,
      )
      expect(oursPrimitives.length).toBe(theirsPrimitives.length)
      for (const [n, primitive] of oursPrimitives.entries()) {
        for (const semantic of ["POSITION", "NORMAL"]) {
          const mine = primitive.getAttribute(semantic)
          const other = theirsPrimitives[n].getAttribute(semantic)
          expect(mine?.getArray()).toEqual(other?.getArray())
          // ...and the vertices did change
          if (mine !== null) {
            expect(mine.getArray()).not.toEqual(
              beforePrimitives[n].getAttribute(semantic)?.getArray(),
            )
          }
        }
        const position = primitive.getAttribute("POSITION")
        if (position !== null) {
          const other = theirsPrimitives[n].getAttribute("POSITION")!
          expect(position.getMin([])).toEqual(other.getMin([]))
          expect(position.getMax([])).toEqual(other.getMax([]))
        }
      }
    },
    TIMEOUT_MS,
  )
}
