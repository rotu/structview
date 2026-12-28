/**
 * @file A binary glTF 2.0 file (`.glb`): a header, a chunk of JSON, and the chunks after it, the
 *   first of which holds the buffer that the JSON describes, if there is one
 */
import { le } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

export const { Glb, JsonChunk, Chunk } = namespace(
  le,
  ({ struct, sequence, basic, u32, utf8, bytes }) => {
    /** JSON as text. It is padded with spaces, where other text is padded with zeros. */
    const json = basic({
      get: (dataView: DataView, at: number, size: number): string =>
        new TextDecoder().decode(bytes.get(dataView, at, size)).trimEnd(),
      set: (dataView: DataView, at: number, value: string, size: number): void => {
        const text = new TextEncoder().encode(value)
        if (size < text.length) {
          throw new RangeError(`The JSON is ${text.length} bytes, too long for ${size}`)
        }
        const place = bytes.get(dataView, at, size)
        place.set(text)
        place.fill(0x20, text.length)
      },
      /** With what pads it */
      sizeOf: (value: string) => Math.ceil(new TextEncoder().encode(value).length / 4) * 4,
    })
    // Every chunk is padded to a multiple of 4 bytes, and its length counts the padding
    const JsonChunk = struct(
      (e) => {
        const length = e.field(u32)
        return {
          fields: {
            length,
            type: e.field(utf8, { size: 4 }),
            ...e.par({ size: length }, { data: json }),
          },
        }
      },
      {
        init: ({ data = "" }) => ({ type: "JSON", length: json.sizeOf(data) }),
        check: ({ type }) => ({ type: type === "JSON" }),
      },
    )
    /** The buffer's has the type `"BIN"`. A reader skips those whose type it does not know. */
    const Chunk = struct(
      (e) => {
        const length = e.field(u32)
        return {
          fields: {
            length,
            type: e.field(utf8, { size: 4 }),
            ...e.par({ size: length }, { data: bytes }),
          },
        }
      },
      { init: ({ data = new Uint8Array() }) => ({ length: data.length }) },
    )
    const Glb = struct(
      (e) => {
        /** That of the file. The chunks after the JSON are as many as fill it. */
        const length = e.field(u32)
        return {
          fields: {
            magic: e.field(utf8, { size: 4 }),
            version: u32,
            length,
            json: JsonChunk,
            ...e.par({ end: length }, { chunks: sequence(Chunk) }),
          },
        }
      },
      {
        init: ({ json = {}, chunks = [] }) => ({
          magic: "glTF",
          version: 2,
          length:
            12 +
            JsonChunk.encode(json).length +
            [...chunks].reduce((sum, chunk) => sum + Chunk.encode(chunk).length, 0),
        }),
        check: ({ magic, version }) => ({ magic: magic === "glTF", version: version === 2 }),
      },
    )
    return { Glb, JsonChunk, Chunk }
  },
)
