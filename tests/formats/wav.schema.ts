/**
 * @file A canonical 16-bit PCM WAV file: the RIFF header, the `fmt ` chunk, then the `data` chunk,
 *   whose frames hold one sample per channel. Files with other chunks need a sequence of chunks,
 *   which this does not read.
 */
import { le } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

/** Whether each is what it should be */
const holds = <V extends object>(view: V & { [K in keyof V]: unknown }, values: V) =>
  Object.fromEntries(Object.entries(values).map(([k, v]) => [k, view[k as keyof V] === v]))

export const { Wave } = namespace(le, ({ struct, array, u16, i16, u32, utf8 }) => {
  const fixed = {
    riff: "RIFF",
    wave: "WAVE",
    format_id: "fmt ",
    format_size: 16,
    audio_format: 1,
    bits_per_sample: 16,
    data_id: "data",
  }
  const Wave = struct(
    (e) => {
      const channels = e.field(u16)
      const data_size = e.field(u32)
      /** Each has a sample for each channel */
      return {
        fields: {
          riff: e.field(utf8, { size: 4 }),
          /** The size of what is after it: 36 bytes of headers, and the data */
          riff_size: u32,
          wave: e.field(utf8, { size: 4 }),

          format_id: e.field(utf8, { size: 4 }),
          format_size: u32,
          audio_format: u16,
          channels,
          sample_rate: u32,
          byte_rate: u32,
          /** The size of a frame */
          block_align: u16,
          bits_per_sample: u16,

          data_id: e.field(utf8, { size: 4 }),
          data_size,
          ...e.par({ size: data_size }, { frames: array(array(i16, { length: channels })) }),
        },
      }
    },
    {
      init: ({ frames = [] }) => {
        const [first = []] = frames
        return { ...fixed, data_size: 2 * first.length * frames.length }
      },
      check: (wave) => holds(wave, fixed),
    },
  )
  return { Wave }
})
