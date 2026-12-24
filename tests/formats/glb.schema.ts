/**
 * @file A binary glTF 2.0 file (`.glb`): a header, a chunk of JSON, and the chunks after it, the
 *   first of which holds the buffer that the JSON describes, if there is one. The library is plain
 *   data, and what its own types mean, which JSON cannot hold, is beside it. It needs no imports.
 *   Bind it to an environment whose `types` include `glbTypes`.
 */

/** The format, as data */
export const glb = {
  types: {
    u32le: { size: 4 },
    utf8: {},
    bytes: {},
    "glb.json": {},
    ChunkLength: { base: "u32le" },
    Glb: {
      type: "struct",
      size: { ref: "length" },
      params: ["length"],
      fields: {
        magic: { at: 0, type: "utf8", size: 4, value: "glTF" },
        version: { at: 4, type: "u32le", value: 2 },
        length: { at: 8, type: "u32le", role: "static" },
        json: { at: 12, type: "JsonChunk" },
        chunks: { at: { end: "json" }, type: "array", of: "Chunk" },
      },
    },
    JsonChunk: {
      type: "struct",
      params: ["length"],
      fields: {
        length: { at: 0, type: "ChunkLength", role: "static" },
        type: { at: 4, type: "utf8", size: 4, value: "JSON" },
        data: { at: 8, type: "glb.json", size: { ref: "length" } },
      },
    },
    /** The buffer's has the type `"BIN"`. A reader skips those whose type it does not know. */
    Chunk: {
      type: "struct",
      params: ["length"],
      fields: {
        length: { at: 0, type: "ChunkLength", role: "static" },
        type: { at: 4, type: "utf8", size: 4 },
        data: { at: 8, type: "bytes", size: { ref: "length" } },
      },
    },
  },
} as const

/** What the types in `glb` mean, where the library does not say */
export const glbTypes = {
  /** Every chunk is padded to a multiple of 4 bytes, and its length counts the padding */
  ChunkLength: { accepts: (length: number): boolean => length % 4 === 0 },
  /** JSON as text. It is padded with spaces, where other text is padded with zeros. */
  "glb.json": {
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
