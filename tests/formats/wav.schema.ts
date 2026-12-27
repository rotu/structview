/**
 * @file A canonical 16-bit PCM WAV file: the RIFF header, the `fmt ` chunk, then the `data` chunk,
 *   whose frames hold one sample per channel. Files with other chunks need a sequence of chunks,
 *   which this does not read.
 */
import { le } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

export const { Wave } = namespace(le, ({ struct, constant, array, u16, i16, u32, utf8 }) => {
  const Wave = struct(
    (e) => {
      const channels = e.field(u16)
      const data_size = e.field(u32)
      /** Each has a sample for each channel */
      const frames = e.field(array(array(i16, { length: channels })), { size: data_size })
      return {
        fields: {
          riff: constant(utf8, "RIFF"),
          riff_size: u32,
          wave: constant(utf8, "WAVE"),

          format_id: constant(utf8, "fmt "),
          format_size: constant(u32, 16),
          audio_format: constant(u16, 1),
          channels,
          sample_rate: u32,
          byte_rate: u32,
          block_align: u16,
          bits_per_sample: constant(u16, 16),

          data_id: constant(utf8, "data"),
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
