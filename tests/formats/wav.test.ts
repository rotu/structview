/**
 * @file A canonical 16-bit PCM WAV file: the RIFF header, the `fmt ` chunk, then the `data` chunk,
 *   whose frames hold one sample per channel. A frame's number of samples comes from the `fmt `
 *   chunk, so the frame is a function of that handle, reused for a file and for a frame on its own.
 *   Files with other chunks need a sequence of chunks, which this layout does not read.
 */
import {
  binary,
  check,
  layout,
  layoutOf,
  structByteLength,
  type Expr,
  type Scope,
} from "#src/mod.ts"
import { describe, expect, test } from "vitest"

const le = binary({ endian: "little" })

/** A frame: one sample for each channel */
function frame(d: Scope, channels: Expr) {
  return d.struct({ samples: le.array(le.i16, { length: channels }) })
}

class Wave extends le.def((d) => {
  const channels = d.u16()
  const block_align = d.u16() // bytes per frame
  const data_size = d.u32()

  const Format = d.struct({
    id: le.constant(le.u32, 0x20746d66), // "fmt "
    size: le.constant(le.u32, 16), // the size of the rest of the chunk, for PCM
    audio_format: le.constant(le.u16, 1), // PCM
    channels,
    sample_rate: le.u32,
    byte_rate: le.u32,
    block_align,
    bits_per_sample: le.u16,
  })

  return d.struct({
    riff: le.constant(le.u32, 0x46464952), // "RIFF"
    riff_size: le.u32,
    wave: le.constant(le.u32, 0x45564157), // "WAVE"
    format: Format,
    data_id: le.constant(le.u32, 0x61746164), // "data"
    data_size,
    frames: le.array(frame(d, channels), {
      length: d.div(data_size, block_align),
      byteStride: block_align,
    }),
  })
}) {}

/** A WAV file of the given frames, each an array of one sample per channel */
function waveBytes(frames: number[][]): Uint8Array {
  const channels = frames[0]!.length
  const dataSize = frames.length * channels * 2
  const bytes = new Uint8Array(44 + dataSize)
  const view = new DataView(bytes.buffer)
  view.setUint32(0, 0x46464952, true)
  view.setUint32(4, 36 + dataSize, true)
  view.setUint32(8, 0x45564157, true)
  view.setUint32(12, 0x20746d66, true)
  view.setUint32(16, 16, true)
  view.setUint16(20, 1, true)
  view.setUint16(22, channels, true)
  view.setUint32(24, 44100, true)
  view.setUint32(28, 44100 * channels * 2, true)
  view.setUint16(32, channels * 2, true)
  view.setUint16(34, 16, true)
  view.setUint32(36, 0x61746164, true)
  view.setUint32(40, dataSize, true)
  frames.flat().forEach((sample, i) => view.setInt16(44 + 2 * i, sample, true))
  return bytes
}

const stereo = [
  [1, -1],
  [2, -2],
  [3, -3],
]

describe("WAV", () => {
  test("reads the format and the frames, each with a sample for each channel", () => {
    const wav = new Wave(waveBytes(stereo))
    expect(check(wav, "riff").ok && check(wav, "wave").ok && check(wav, "data_id").ok).toBe(true)
    expect(wav.format.channels).toBe(2)
    expect(wav.format.sample_rate).toBe(44100)
    expect(wav.frames.length).toBe(3)
    expect([...wav.frames].map((frame) => [...frame.samples])).toEqual(stereo)
    expect(structByteLength(wav)).toBe(44 + 12)
  })

  test("reads a mono file with the same type", () => {
    const wav = new Wave(waveBytes([[5], [6], [7], [8]]))
    expect(wav.frames.length).toBe(4)
    expect(wav.frames.item(3).samples.item(0)).toBe(8)
  })

  test("edits samples in place", () => {
    const bytes = waveBytes(stereo)
    new Wave(bytes).frames.item(2).samples.set(1, 1000)
    expect(new DataView(bytes.buffer).getInt16(44 + 10, true)).toBe(1000)
  })

  test("alloc makes a file from the format and the data's size", () => {
    const wav = Wave.alloc({
      format: {
        channels: 2,
        sample_rate: 8000,
        byte_rate: 32000,
        block_align: 4,
        bits_per_sample: 16,
      },
      riff_size: 36 + 8,
      data_size: 8,
    })
    expect(structByteLength(wav)).toBe(44 + 8)
    expect(check(wav, "riff").ok && check(wav.format, "id").ok).toBe(true)
    expect(wav.frames.length).toBe(2)
    wav.frames.item(1).samples.set(0, -7)
    expect(wav.frames.item(1).samples.item(0)).toBe(-7)
  })

  test("the frame's function makes a type for a frame on its own", () => {
    const StereoFrame = le.def((d) => frame(d, 2))
    const f = new StereoFrame(new Int16Array([3, -3]))
    expect([...f.samples]).toEqual([3, -3])
    expect(StereoFrame[layout].byteLength).toBe(4)
    expect(structByteLength(StereoFrame.alloc())).toBe(4)
  })

  test("layout information gives sizes as expressions over the members they read", () => {
    const frames = Wave[layout].members.find((m) => m.name === "frames")!
    expect(layoutOf(frames.type)).toMatchObject({
      kind: "array",
      length: ["/", "data_size", "format.block_align"],
    })
  })
})
