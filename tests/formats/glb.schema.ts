/**
 * @file A binary glTF 2.0 file (`.glb`): a header, a chunk of JSON, and the chunks after it, the
 *   first of which holds the buffer that the JSON describes, if there is one. The library is plain
 *   data, and its hooks and its own type, which JSON cannot hold, are beside it. Bind it to an
 *   environment whose `types` include `glbTypes`, and whose `hooks` are `glbHooks`.
 */
import type { LayoutContext } from "#src/library-standard.ts"

/** The format, as data */
export const glb = {
  types: {
    u32le: { size: 4 },
    utf8: {},
    bytes: {},
    "glb.json": {},
    Glb: {
      type: "struct",
      onLayout: "glb_chunks",
      fields: {
        magic: { at: 0, type: "utf8", size: 4, value: "glTF" },
        version: { at: 4, type: "u32le", value: 2 },
        length: { at: 8, type: "u32le", readonly: true },
        json: { at: 12, type: "JsonChunk" },
        chunks: { at: "onLayout", type: "array", of: "Chunk" },
      },
    },
    JsonChunk: {
      type: "struct",
      onLayout: "glb_chunk_data",
      onFinish: "glb_padding",
      fields: {
        length: { at: 0, type: "u32le", readonly: true },
        type: { at: 4, type: "utf8", size: 4, value: "JSON" },
        data: { at: "onLayout", type: "glb.json" },
      },
    },
    /** The buffer's has the type `"BIN"`. A reader skips those whose type it does not know. */
    Chunk: {
      type: "struct",
      onLayout: "glb_chunk_data",
      onFinish: "glb_padding",
      fields: {
        length: { at: 0, type: "u32le", readonly: true },
        type: { at: 4, type: "utf8", size: 4 },
        data: { at: "onLayout", type: "bytes" },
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

/** The hooks that `glb` names */
export const glbHooks = {
  /** The chunks after the JSON are as many as fill the file */
  glb_chunks(c: LayoutContext<typeof glb, "Glb">): { end: number } {
    const { length, json, chunks } = c.fields
    chunks.place({ at: json.end, to: length.value })
    return { end: length.value }
  },
  glb_chunk_data(c: LayoutContext<typeof glb, "JsonChunk" | "Chunk">): { end: number } {
    const { length, type, data } = c.fields
    return { end: data.place({ at: type.end, size: length.value }).end }
  },
  /**
   * Every chunk is padded to a multiple of 4 bytes, and its length counts the padding. For one that
   * is not, there is no telling which is wrong.
   */
  glb_padding: ({ length }: { readonly length: number }): { length: number | undefined } => ({
    length: length % 4 === 0 ? length : undefined,
  }),
}
