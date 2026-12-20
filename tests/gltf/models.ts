/**
 * @file Real glTF sample models for the GLB benchmark and its test, downloaded on first use from
 *   the Khronos glTF-Sample-Assets repository, pinned to one commit, and checked against their
 *   SHA-256. They are cached in tests/gltf/.cache/ (ignored by git), so the repository carries no
 *   model files.
 */

import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile } from "node:fs/promises"

/** The glTF-Sample-Assets commit the models are taken from */
const COMMIT = "e124e8d8d7330a5372bc2b4d00d39a4a9d7997ea"

/** A sample model, its checksum, and its license and credits as given in its metadata.json */
export type SampleModel = {
  readonly name: string
  readonly sha256: string
  readonly license: string
  readonly credit: string
  /** What makes this model a different case from the others */
  readonly why: string
}

/** From smallest to largest. All are CC0 or CC BY 4.0. */
export const SAMPLE_MODELS: readonly SampleModel[] = [
  {
    name: "BoxInterleaved",
    sha256: "b2ae631f118f1d13f829cdf9d9dc0fe7cb582de20b8c51d17f81f77a1cbf290c",
    license: "CC-BY-4.0",
    credit: "Cesium, 2017",
    why: "24 vertices, positions and normals interleaved in one 24-byte stride: per-file overhead",
  },
  {
    name: "MetalRoughSpheresNoTextures",
    sha256: "5e677f260ec0f366967a6e9545de2f3dab2a160e307b9bcb9d050cd2028f63f8",
    license: "CC0-1.0",
    credit: "Krill Gavrilov; CAD model generated with Open CASCADE Technology, 2019",
    why: "7,013 vertices in 26 accessors: many small accessors",
  },
  {
    name: "ToyCar",
    sha256: "01a60862de55cd4b9f3acfab0b0def86451800f9c42467fcd61052c16cb9838c",
    license: "CC0-1.0",
    credit: "Guido Odendahl (model) and Eric Chadwick (extensions and scene), 2020",
    why: "77,429 vertices in 3 accessors: a typical model",
  },
  {
    name: "ScatteringSkull",
    sha256: "88a385136eb874ca1b598965e0d673c055e2860e135408a8cd40b586e46f0c3a",
    license: "CC0-1.0",
    credit: "Vladimir Petkovic, 2025",
    why: "97,880 vertices in 1 accessor: one large accessor",
  },
]

const CACHE = new URL("./.cache/", import.meta.url)

/** The bytes of a sample model's GLB file, downloaded once and then read from the cache */
export async function loadSampleModel(model: SampleModel): Promise<Uint8Array> {
  const file = new URL(`${model.name}.glb`, CACHE)
  try {
    const cached = new Uint8Array(await readFile(file))
    if (sha256(cached) === model.sha256) return cached
  } catch {
    // Not cached yet
  }
  const url =
    `https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/${COMMIT}` +
    `/Models/${model.name}/glTF-Binary/${model.name}.glb`
  const response = await fetch(url)
  if (!response.ok) throw new Error(`Downloading ${url} failed: ${response.status}`)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (sha256(bytes) !== model.sha256) throw new Error(`${url} does not have the expected SHA-256`)
  await mkdir(CACHE, { recursive: true })
  await writeFile(file, bytes)
  return bytes
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex")
}
