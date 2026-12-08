/**
 * @file The Kaitai Struct spec of binary glTF (GLB), gltf_binary.ksy beside this file, converted
 *   from YAML to JSON and wrapped in `as const`, so that `fromKaitai` can infer the struct types
 *   from its literal types. A JSON import would not do: TypeScript widens the types it infers for a
 *   JSON module (`"u4"` becomes `string`), and has no `as const` for one. The enum keys are written
 *   in hex, with the .ksy's comments, as the conversion to JSON made them decimal strings. From
 *   https://github.com/kaitai-io/kaitai_struct_formats/blob/master/3d/gltf_binary.ksy (MIT); if the
 *   .ksy changes, convert it again and paste the result below.
 */

// To consider in the future: import gltf_binary.ksy directly with Motherload
// (https://github.com/colinhacks/motherload), which types a YAML import as `as const` would, and
// drop this file. It needs TypeScript 7.1 (a nightly for now) type checking with
// `tsc --runExternalCode`, its Vite plugin for Vitest, and a check that oxlint's type-aware rules
// (tsgolint) see the types.

export default {
  meta: {
    id: "gltf_binary",
    title: "GL Transmission Format, binary container",
    "file-extension": "glb",
    xref: {
      justsolve: "GlTF",
      mime: "model/gltf-binary",
      wikidata: "Q28135989",
    },
    license: "MIT",
    endian: "le",
  },
  doc: "glTF is a format for distribution of 3D models optimized for being used in software\n",
  "doc-ref":
    "https://github.com/KhronosGroup/glTF/tree/2354846/specification/2.0#binary-gltf-layout",
  seq: [
    {
      id: "header",
      type: "header",
    },
    {
      id: "chunks",
      type: "chunk",
      repeat: "eos",
    },
  ],
  types: {
    header: {
      seq: [
        {
          id: "magic",
          contents: "glTF",
        },
        {
          id: "version",
          type: "u4",
          doc: "Indicates the version of the Binary glTF container format.\nFor this specification, should be set to 2.\n",
        },
        {
          id: "length",
          type: "u4",
          doc: "Total length of the Binary glTF, including Header and all Chunks, in bytes.",
        },
      ],
    },
    chunk: {
      seq: [
        {
          id: "len_data",
          type: "u4",
        },
        {
          id: "type",
          type: "u4",
          enum: "chunk_type",
        },
        {
          id: "data",
          size: "len_data",
          type: {
            "switch-on": "type",
            cases: {
              "chunk_type::json": "json",
              "chunk_type::bin": "bin",
            },
          },
        },
      ],
    },
    json: {
      seq: [
        {
          id: "data",
          "size-eos": true,
          type: "str",
          encoding: "UTF-8",
          doc: "This is where GLB deviates from being an elegant format.\nTo parse the rest of the file, you have to parse the JSON first.\n",
        },
      ],
    },
    bin: {
      seq: [
        {
          id: "data",
          "size-eos": true,
        },
      ],
    },
  },
  enums: {
    chunk_type: {
      0x4e4f534a: "json", // "JSON"
      0x004e4942: "bin", // "BIN\0"
    },
  },
} as const
