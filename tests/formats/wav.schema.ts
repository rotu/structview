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
      params: [
        { name: "channels", ref: "format.channels" },
        { name: "block_align", ref: "format.block_align" },
        "data_size",
      ],
      fields: {
        riff: { at: 0, type: { base: "utf8", value: "RIFF" }, size: 4 },
        riff_size: { at: 4, type: "RiffSize", args: [{ ref: "data_size" }] },
        wave: { at: 8, type: { base: "utf8", value: "WAVE" }, size: 4 },
        format: {
          at: 12,
          type: {
            fields: {
              id: { at: 0, type: { base: "utf8", value: "fmt " }, size: 4 },
              size: { at: 4, type: { base: "u32le", value: 16 } },
              audio_format: { at: 8, type: { base: "u16le", value: 1 } },
              channels: { at: 10, type: "u16le", role: "static" },
              sample_rate: { at: 12, type: "u32le" },
              byte_rate: { at: 16, type: "u32le" },
              block_align: { at: 20, type: "u16le", role: "static" },
              bits_per_sample: { at: 22, type: "u16le" },
            },
          },
        },
        data_id: { at: 36, type: { base: "utf8", value: "data" }, size: 4 },
        data_size: { at: 40, type: "u32le", role: "static" },
        frames: {
          at: 44,
          size: { ref: "data_size" },
          type: {
            array: {
              fields: {
                samples: { at: 0, type: { array: "i16le", length: { ref: "format.channels" } } },
              },
            },
            stride: { ref: "format.block_align" },
          },
        },
      },
    },
  },
} as const

/** What the types in `wav` should hold, where the library does not say */
export const wavTypes = {
  /** The size of the rest of the file: 36 bytes of headers, and the data */
  RiffSize: { value: (data_size: number): number => data_size + 36 },
}
