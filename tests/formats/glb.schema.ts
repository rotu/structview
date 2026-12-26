/**
 * @file A binary glTF 2.0 file (`.glb`): a header, a chunk of JSON, and the chunks after it, the
 *   first of which holds the buffer that the JSON describes, if there is one
 */
import { le } from "#src/library-tools.ts"
import { library } from "#src/library-types.ts"

export const { Glb, JsonChunk, Chunk } = library(
  le,
  ({ struct, sequence, basic, u32, utf8, bytes }) => {
    /** JSON as text. It is padded with spaces, where other text is padded with zeros. */
    const json = basic({
      get: (dataView: DataView, at: number, size: number): string =>
        new TextDecoder().decode(bytes.get(dataView, at, size)).trimEnd(),
      set(dataView: DataView, at: number, value: string, size: number): void {
        const text = new TextEncoder().encode(value)
        if (size < text.length) {
          throw new RangeError(`The JSON is ${text.length} bytes, too long for ${size}`)
        }
        const place = bytes.get(dataView, at, size)
        place.set(text)
        place.fill(0x20, text.length)
      },
    })
    /**
     * Every chunk is padded to a multiple of 4 bytes, and its length counts the padding. For one
     * that is not, there is no telling which is wrong.
     */
    const padded = ({ length }: { readonly length: number }) => ({
      length: length % 4 === 0 ? length : undefined,
    })
    const JsonChunk = struct({
      fields: { length: u32({ at: 0 }), type: utf8({ at: 4, value: "JSON" }), data: json },
      layout: ({ fields: { length, data } }) => data.place({ at: 8, size: length.value }),
      finish: padded,
    })
    /** The buffer's has the type `"BIN"`. A reader skips those whose type it does not know. */
    const Chunk = struct({
      fields: { length: u32({ at: 0 }), type: utf8({ at: 4, size: 4 }), data: bytes },
      layout: ({ fields: { length, data } }) => data.place({ at: 8, size: length.value }),
      finish: padded,
    })
    const Glb = struct({
      fields: {
        magic: utf8({ at: 0, value: "glTF" }),
        version: u32({ at: 4, value: 2 }),
        length: u32({ at: 8 }),
        json: JsonChunk({ at: 12 }),
        chunks: sequence(Chunk),
      },
      /** The chunks after the JSON are as many as fill the file */
      layout: ({ fields: { length, json, chunks } }) =>
        chunks.place({ at: json.end, to: length.value }),
    })
    return { Glb, JsonChunk, Chunk }
  },
)
