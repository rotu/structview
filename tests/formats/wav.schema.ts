/**
 * @file A canonical 16-bit PCM WAV file: the RIFF header, the `fmt ` chunk, then the `data` chunk,
 *   whose frames hold one sample per channel. Files with other chunks need a sequence of chunks,
 *   which this does not read.
 */
import { le } from "#src/library-tools.ts"
import { library } from "#src/library-types.ts"

export const { Wave } = library(le, ({ struct, array, u16, i16, u32, utf8 }) => {
  const Format = struct({
    size: 24,
    fields: {
      id: utf8({ at: 0, value: "fmt " }),
      size: u32({ at: 4, value: 16 }),
      audio_format: u16({ at: 8, value: 1 }),
      channels: u16({ at: 10 }),
      sample_rate: u32({ at: 12 }),
      byte_rate: u32({ at: 16 }),
      block_align: u16({ at: 20 }),
      bits_per_sample: u16({ at: 22 }),
    },
  })
  const Wave = struct({
    fields: {
      riff: utf8({ at: 0, value: "RIFF" }),
      riff_size: u32({ at: 4 }),
      wave: utf8({ at: 8, value: "WAVE" }),
      format: Format({ at: 12 }),
      data_id: utf8({ at: 36, value: "data" }),
      data_size: u32({ at: 40 }),
      /** Each is an array with a sample for each channel */
      frames: array(array(i16)),
    },
    /** As many frames as fill the data chunk */
    layout({ fields: { format, data_size, frames } }) {
      const { channels, block_align } = format.fields
      return frames.place({
        at: data_size.end,
        size: data_size.value,
        stride: block_align.value,
        of: { length: channels.value },
      })
    },
    /** The size of the rest of the file: 36 bytes of headers, and the data */
    finish: ({ data_size }) => ({ riff_size: data_size + 36 }),
  })
  return { Wave, Format }
})
