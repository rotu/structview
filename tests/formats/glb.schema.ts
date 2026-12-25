/**
 * @file A binary glTF 2.0 file (`.glb`): a header, a chunk of JSON, and the chunks after it, the
 *   first of which holds the buffer that the JSON describes, if there is one. The library is plain
 *   data, and its hooks and its own type, which JSON cannot hold, are beside it. It needs no
 *   imports. Bind it to an environment whose `types` include `glbTypes`, and whose `hooks` are
 *   `glbHooks`.
 */

/** The format, as data */
export const glb = {
  types: {
    u32le: { size: 4 },
    utf8: {},
    bytes: {},
    "glb.json": {},
    Glb: {
      type: "struct",
      size: "$length",
      vars: ["$length", "$json_length", "$chunks_at"],
      onLayout: "glb_chunks_at",
      onFinish: "glb_json_padding",
      fields: {
        magic: { at: 0, type: "utf8", size: 4, value: "glTF" },
        version: { at: 4, type: "u32le", value: 2 },
        length: { at: 8, type: "u32le", value: "$length" },
        json: {
          at: 12,
          type: "struct",
          fields: {
            length: { at: 0, type: "u32le", value: "$json_length" },
            type: { at: 4, type: "utf8", size: 4, value: "JSON" },
            data: { at: 8, type: "glb.json", size: "$json_length" },
          },
        },
        chunks: { at: "$chunks_at", type: "array", of: "Chunk" },
      },
    },
    /** The buffer's has the type `"BIN"`. A reader skips those whose type it does not know. */
    Chunk: {
      type: "struct",
      vars: ["$length"],
      onFinish: "glb_padding",
      fields: {
        length: { at: 0, type: "u32le", value: "$length" },
        type: { at: 4, type: "utf8", size: 4 },
        data: { at: 8, type: "bytes", size: "$length" },
      },
    },
  },
} as const

/** The type that is this format's own */
export const glbTypes = {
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

/**
 * The hooks that `glb` names. Every chunk is padded to a multiple of 4 bytes, and its length counts
 * the padding. For one that is not, there is no telling which is wrong.
 */
export const glbHooks = {
  /** The other chunks start after the file's header, the JSON chunk's, and the JSON */
  glb_chunks_at: (vars: { readonly $json_length: number }): { $chunks_at: number } => ({
    $chunks_at: 12 + 8 + vars.$json_length,
  }),
  glb_json_padding: ({
    json: { length },
  }: {
    readonly json: { readonly length: number }
  }): { json: { length: number | undefined } } => ({
    json: { length: length % 4 === 0 ? length : undefined },
  }),
  glb_padding: ({ length }: { readonly length: number }): { length: number | undefined } => ({
    length: length % 4 === 0 ? length : undefined,
  }),
}
