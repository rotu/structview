// Generated from gltf_binary.json by scripts/json-const-types.ts. Do not edit.

declare const value: {
  readonly meta: {
    readonly id: "gltf_binary"
    readonly title: "GL Transmission Format, binary container"
    readonly "file-extension": "glb"
    readonly xref: {
      readonly justsolve: "GlTF"
      readonly mime: "model/gltf-binary"
      readonly wikidata: "Q28135989"
    }
    readonly license: "MIT"
    readonly endian: "le"
  }
  readonly doc: "glTF is a format for distribution of 3D models optimized for being used in software\n"
  readonly "doc-ref": "https://github.com/KhronosGroup/glTF/tree/2354846/specification/2.0#binary-gltf-layout"
  readonly seq: readonly [
    {
      readonly id: "header"
      readonly type: "header"
    },
    {
      readonly id: "chunks"
      readonly type: "chunk"
      readonly repeat: "eos"
    },
  ]
  readonly types: {
    readonly header: {
      readonly seq: readonly [
        {
          readonly id: "magic"
          readonly contents: "glTF"
        },
        {
          readonly id: "version"
          readonly type: "u4"
          readonly doc: "Indicates the version of the Binary glTF container format.\nFor this specification, should be set to 2.\n"
        },
        {
          readonly id: "length"
          readonly type: "u4"
          readonly doc: "Total length of the Binary glTF, including Header and all Chunks, in bytes."
        },
      ]
    }
    readonly chunk: {
      readonly seq: readonly [
        {
          readonly id: "len_data"
          readonly type: "u4"
        },
        {
          readonly id: "type"
          readonly type: "u4"
          readonly enum: "chunk_type"
        },
        {
          readonly id: "data"
          readonly size: "len_data"
          readonly type: {
            readonly "switch-on": "type"
            readonly cases: {
              readonly "chunk_type::json": "json"
              readonly "chunk_type::bin": "bin"
            }
          }
        },
      ]
    }
    readonly json: {
      readonly seq: readonly [
        {
          readonly id: "data"
          readonly "size-eos": true
          readonly type: "str"
          readonly encoding: "UTF-8"
          readonly doc: "This is where GLB deviates from being an elegant format.\nTo parse the rest of the file, you have to parse the JSON first.\n"
        },
      ]
    }
    readonly bin: {
      readonly seq: readonly [
        {
          readonly id: "data"
          readonly "size-eos": true
        },
      ]
    }
  }
  readonly enums: {
    readonly chunk_type: {
      readonly "5130562": "bin"
      readonly "1313821514": "json"
    }
  }
}

export default value
