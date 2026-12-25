/**
 * @file A canonical 16-bit PCM WAV file: the RIFF header, the `fmt ` chunk, then the `data` chunk,
 *   whose frames hold one sample per channel. The library is plain data, and its hooks, which JSON
 *   cannot hold, are beside it. Bind it to an environment whose `hooks` are `wavHooks`. Files with
 *   other chunks need a sequence of chunks, which this does not read.
 */
import type { LayoutContext } from "#src/library-standard.ts"

/** The format, as data */
export const wav = {
  types: {
    u16le: { size: 2 },
    i16le: { size: 2 },
    u32le: { size: 4 },
    utf8: {},
    Wave: {
      type: "struct",
      onLayout: "wav_frames",
      onFinish: "wav_sizes",
      fields: {
        riff: { at: 0, type: "utf8", size: 4, value: "RIFF" },
        riff_size: { at: 4, type: "u32le" },
        wave: { at: 8, type: "utf8", size: 4, value: "WAVE" },
        format: {
          at: 12,
          type: "struct",
          fields: {
            id: { at: 0, type: "utf8", size: 4, value: "fmt " },
            size: { at: 4, type: "u32le", value: 16 },
            audio_format: { at: 8, type: "u16le", value: 1 },
            channels: { at: 10, type: "u16le", readonly: true },
            sample_rate: { at: 12, type: "u32le" },
            byte_rate: { at: 16, type: "u32le" },
            block_align: { at: 20, type: "u16le", readonly: true },
            bits_per_sample: { at: 22, type: "u16le" },
          },
        },
        data_id: { at: 36, type: "utf8", size: 4, value: "data" },
        data_size: { at: 40, type: "u32le", readonly: true },
        frames: { at: "onLayout", type: "array", of: "Frame" },
      },
    },
    /** A sample for each channel. The file it is in says how many there are. */
    Frame: {
      type: "struct",
      vars: ["$channels"],
      fields: {
        samples: { at: 0, type: "array", of: "i16le", length: "$channels" },
      },
    },
  },
} as const

/** The hooks that `wav` names */
export const wavHooks = {
  /** As many frames as fill the data chunk, each with a sample for each channel */
  wav_frames(c: LayoutContext<typeof wav, "Wave">): { end: number } {
    const { format, data_size, frames } = c.fields
    const { channels, block_align } = format.fields
    const { end } = frames.place({
      at: data_size.end,
      size: data_size.value,
      stride: block_align.value,
      vars: { $channels: channels.value },
    })
    return { end }
  },
  /** The size of the rest of the file: 36 bytes of headers, and the data */
  wav_sizes: (view: { readonly data_size: number }): { riff_size: number } => ({
    riff_size: view.data_size + 36,
  }),
}
