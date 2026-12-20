/**
 * @file A canonical 16-bit PCM WAV file: the RIFF header, the `fmt ` chunk, then the `data` chunk,
 *   whose frames hold one sample per channel. A frame's number of samples comes from the `fmt `
 *   chunk, so a frame is a struct with an input. Files with other chunks need a sequence of chunks,
 *   which this layout does not read.
 */
import { binary, check, layout, structByteLength } from "#src/mod.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

const le = binary({ endian: "little" })

/** One sample for each channel */
class Frame extends le.struct(
  { samples: le.array(le.i16, { length: "channels" }) },
  { inputs: { channels: le.u16 } },
) {}

const Format = le.struct({
  id: le.constant(le.u32, 0x20746d66), // "fmt "
  size: le.constant(le.u32, 16), // the size of the rest of the chunk, for PCM
  audio_format: le.constant(le.u16, 1), // PCM
  channels: le.u16,
  sample_rate: le.u32,
  byte_rate: le.u32,
  block_align: le.u16, // bytes per frame
  bits_per_sample: le.u16,
})

class Wave extends le.struct({
  riff: le.constant(le.u32, 0x46464952), // "RIFF"
  riff_size: le.u32,
  wave: le.constant(le.u32, 0x45564157), // "WAVE"
  format: Format,
  data_id: le.constant(le.u32, 0x61746164), // "data"
  data_size: le.u32,
  frames: le.array(Frame.with({ channels: "format.channels" }), {
    length: ["/", "data_size", "format.block_align"],
    byteStride: "format.block_align",
  }),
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
    expect(wav.frames.item(1)).toBeInstanceOf(Frame)
    expect([...wav.frames].map((frame) => [...frame.samples])).toEqual(stereo)
    expect(structByteLength(wav)).toBe(44 + 12)
  })

  test("reads a mono file with the same type", () => {
    const wav = new Wave(waveBytes([[5], [6], [7], [8]]))
    expect(wav.frames.length).toBe(4)
    expect(wav.frames.item(3).samples.item(0)).toBe(8)
  })

  test("a frame reads its number of channels, read-only", () => {
    const frame = new Wave(waveBytes(stereo)).frames.item(0)
    expect(frame.channels).toBe(2)
    expectTypeOf(frame.channels).toBeNumber()
    // @ts-expect-error inputs are read-only
    expect(() => (frame.channels = 1)).toThrow(TypeError)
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

  test("a frame on its own needs its number of channels", () => {
    // @ts-expect-error channels is not bound
    expect(() => new Frame(new Uint8Array(4))).toThrow(TypeError)
    // @ts-expect-error channels is not bound
    expect(() => Frame.alloc()).toThrow(TypeError)
    const StereoFrame = Frame.with({ channels: 2 })
    const frame = new StereoFrame(new Int16Array([3, -3]))
    expect(frame).toBeInstanceOf(Frame)
    expect(frame.channels).toBe(2)
    expect([...frame.samples]).toEqual([3, -3])
    expect(structByteLength(StereoFrame.alloc())).toBe(4)
  })

  test("layout information lists a struct's inputs", () => {
    expect(Frame[layout].inputs).toEqual([{ name: "channels", type: le.u16 }])
    expect(Frame[layout].byteLength).toBeUndefined()
    expect(Frame.with({ channels: 2 })[layout].byteLength).toBe(4)
  })
})
