/**
 * @file A binary glTF 2.0 file (`.glb`): a header, a chunk of JSON, and the chunks after it, the
 *   first of which holds the buffer that the JSON describes, if there is one. The library is plain
 *   data, and what its own types mean, which JSON cannot hold, is beside it. It needs no imports.
 *   Bind it to an environment whose `types` include `gltfTypes`.
 */

/** The format, as data */
export const gltf = {
  types: {
    u32le: { size: 4 },
    utf8: {},
    bytes: {},
    "gltf.json": {},
    ChunkLength: { base: "u32le" },
    Glb: {
      size: { ref: "length" },
      params: { length: { ref: "length" } },
      fields: [
        { name: "magic", type: { base: "utf8", value: "glTF" }, size: 4 },
        { name: "version", type: { base: "u32le", value: 2 } },
        { name: "length", type: "u32le", role: "static" },
        { name: "json", type: "JsonChunk" },
        { name: "chunks", type: { array: "Chunk" } },
      ],
    },
    JsonChunk: {
      params: { length: { ref: "length" } },
      fields: [
        { name: "length", type: "ChunkLength", role: "static" },
        { name: "type", type: { base: "utf8", value: "JSON" }, size: 4 },
        { name: "data", type: "gltf.json", size: { ref: "length" } },
      ],
    },
    /** The buffer's has the type `"BIN"`. A reader skips those whose type it does not know. */
    Chunk: {
      params: { length: { ref: "length" } },
      fields: [
        { name: "length", type: "ChunkLength", role: "static" },
        { name: "type", type: "utf8", size: 4 },
        { name: "data", type: "bytes", size: { ref: "length" } },
      ],
    },
  },
} as const

/** What the types in `gltf` mean, where the library does not say */
export const gltfTypes = {
  /** Every chunk is padded to a multiple of 4 bytes, and its length counts the padding */
  ChunkLength: { accepts: (length: number): boolean => length % 4 === 0 },
  /** JSON as text. It is padded with spaces, where other text is padded with zeros. */
  "gltf.json": {
    read: (dataView: DataView, byteOffset: number, byteLength: number): string =>
      new TextDecoder()
        .decode(new Uint8Array(dataView.buffer, dataView.byteOffset + byteOffset, byteLength))
        .trimEnd(),
    write(dataView: DataView, byteOffset: number, value: string, byteLength: number): void {
      const text = new TextEncoder().encode(value)
      if (byteLength < text.length) {
        throw new RangeError(`The JSON is ${text.length} bytes, too long for ${byteLength}`)
      }
      const bytes = new Uint8Array(dataView.buffer, dataView.byteOffset + byteOffset, byteLength)
      bytes.set(text)
      bytes.fill(0x20, text.length)
    },
  },
}
