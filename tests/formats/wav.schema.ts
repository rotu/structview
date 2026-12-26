/**
 * @file A canonical 16-bit PCM WAV file: the RIFF header, the `fmt ` chunk, then the `data` chunk,
 *   whose frames hold one sample per channel. Files with other chunks need a sequence of chunks,
 *   which this does not read.
 */
import { le } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

export const { Wave } = namespace(le, ({ struct, packed, array, u16, i16, u32, utf8 }) => {
  const Format = struct(
    packed({
      id: utf8.field({ value: "fmt " }),
      size: u32.field({ value: 16 }),
      audio_format: u16.field({ value: 1 }),
      channels: u16,
      sample_rate: u32,
      byte_rate: u32,
      block_align: u16,
      bits_per_sample: u16,
    }),
  )
  const header = packed({
    riff: utf8.field({ value: "RIFF" }),
    riff_size: u32,
    wave: utf8.field({ value: "WAVE" }),
    format: Format,
    data_id: utf8.field({ value: "data" }),
    data_size: u32,
  })
  const Wave = struct({
    fields: {
      ...header.fields,
      /** Each is an array with a sample for each channel */
      frames: array(array(i16)),
    },
    /** As many frames as fill the data chunk */
    layout({ fields: { format, data_size, frames } }) {
      const { channels, block_align } = format.fields
      return frames.place({
        at: header.size,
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
