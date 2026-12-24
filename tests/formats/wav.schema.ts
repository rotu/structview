/**
 * @file A canonical 16-bit PCM WAV file: the RIFF header, the `fmt ` chunk, then the `data` chunk,
 *   whose frames hold one sample per channel. The library is plain data, and what works out the
 *   value of its type `RiffSize`, which JSON cannot hold, is beside it. It needs no imports. Bind
 *   it to an environment whose `types` include `wavTypes`. Files with other chunks need a sequence
 *   of chunks, which this does not read.
 */

/** The format, as data */
export const wav = {
  types: {
    u16le: { size: 2 },
    i16le: { size: 2 },
    u32le: { size: 4 },
    utf8: {},
    RiffSize: { base: "u32le", args: ["number"] },
    Wave: {
      params: {
        channels: { ref: "format.channels" },
        block_align: { ref: "format.block_align" },
        data_size: { ref: "data_size" },
      },
      fields: [
        { name: "riff", type: { base: "utf8", value: "RIFF" }, size: 4 },
        { name: "riff_size", type: "RiffSize", args: [{ ref: "data_size" }] },
        { name: "wave", type: { base: "utf8", value: "WAVE" }, size: 4 },
        {
          name: "format",
          type: {
            fields: [
              { name: "id", type: { base: "utf8", value: "fmt " }, size: 4 },
              { name: "size", type: { base: "u32le", value: 16 } },
              { name: "audio_format", type: { base: "u16le", value: 1 } },
              { name: "channels", type: "u16le", role: "static" },
              { name: "sample_rate", type: "u32le" },
              { name: "byte_rate", type: "u32le" },
              { name: "block_align", type: "u16le", role: "static" },
              { name: "bits_per_sample", type: "u16le" },
            ],
          },
        },
        { name: "data_id", type: { base: "utf8", value: "data" }, size: 4 },
        { name: "data_size", type: "u32le", role: "static" },
        {
          name: "frames",
          size: { ref: "data_size" },
          type: {
            array: {
              fields: [
                { name: "samples", type: { array: "i16le", length: { ref: "format.channels" } } },
              ],
            },
            stride: { ref: "format.block_align" },
          },
        },
      ],
    },
  },
} as const

/** What the types in `wav` should hold, where the library does not say */
export const wavTypes = {
  /** The size of the rest of the file: 36 bytes of headers, and the data */
  RiffSize: { value: (data_size: number): number => data_size + 36 },
}
