/**
 * @file A canonical 16-bit PCM WAV file: the RIFF header, the `fmt ` chunk, then the `data` chunk,
 *   whose frames hold one sample per channel. Files with other chunks need a sequence of chunks,
 *   which this does not read.
 */
import { le } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

export const { Wave } = namespace(le, ({ struct, array, u16, i16, u32, utf8 }) => {
  const Wave = struct(
    (e) => {
      const channels = e.field(u16)
      const data_size = e.field(u32)
      /** Each has a sample for each channel */
      const frames = e.field(array(array(i16)), { size: data_size, of: { length: channels } })
      return {
        fields: {
          riff: e.field(utf8, { value: "RIFF" }),
          riff_size: u32,
          wave: e.field(utf8, { value: "WAVE" }),

          format_id: e.field(utf8, { value: "fmt " }),
          format_size: e.field(u32, { value: 16 }),
          audio_format: e.field(u16, { value: 1 }),
          channels,
          sample_rate: u32,
          byte_rate: u32,
          block_align: u16,
          bits_per_sample: e.field(u16, { value: 16 }),

          data_id: e.field(utf8, { value: "data" }),
          data_size,
          frames,
        },
      }
    },
    {
      finish: ({ channels, sample_rate, data_size }) => ({
        /** The size of the rest of the file: 36 bytes of headers, and the data */
        riff_size: data_size + 36,
        block_align: channels * 2,
        byte_rate: sample_rate * channels * 2,
      }),
    },
  )
  return { Wave }
})
