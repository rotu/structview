/**
 * @file A canonical 16-bit PCM WAV file: the RIFF header, the `fmt ` chunk, then the `data` chunk,
 *   whose frames hold one sample per channel. A frame's number of samples comes from the `fmt `
 *   chunk, so the frame's members are a function of that field, reused for a file and for a frame
 *   on its own. The data chunk's size is the frames' size in bytes, and the RIFF size follows from
 *   it: a derived field, which `update` writes once the rest is filled in. Files with other chunks
 *   need a sequence of chunks, which this layout does not read.
 */
import {
  binary,
  check,
  layout,
  update,
  layoutOf,
  structByteLength,
  type Scope,
  type Value,
} from "#src/mod.ts"
import { describe, expect, test } from "vitest"

const le = binary({ endian: "little" })

/** A frame's members: one sample for each channel */
function frame(d: Scope, channels: Value) {
  return { samples: d.array(le.i16, { length: channels }) }
}

class Wave extends le.struct((d) => {
  const channels = d.static(d.u16)
  const block_align = d.static(d.u16) // bytes per frame
  const data_size = d.static(d.u32) // the frames' size in bytes

  const format = d.struct({
    id: d.const(d.u32, 0x20746d66), // "fmt "
    size: d.const(d.u32, 16), // the size of the rest of the chunk, for PCM
    audio_format: d.const(d.u16, 1), // PCM
    channels,
    sample_rate: d.u32(),
    byte_rate: d.u32(),
    block_align,
    bits_per_sample: d.u16(),
  })

  const frames = d.array(d.struct(frame(d, channels)), {
    byteLength: data_size,
    byteStride: block_align,
  })

  return {
    riff: d.const(d.u32, 0x46464952), // "RIFF"
    riff_size: d.expect(
      d.u32,
      d.calc([data_size], (n) => n + 36),
    ), // the size of the rest of the file
    wave: d.const(d.u32, 0x45564157), // "WAVE"
    format,
    data_id: d.const(d.u32, 0x61746164), // "data"
    data_size,
    frames,
  }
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
    expect(check(wav)).toEqual([])
    expect(check(wav, "riff_size")).toEqual({ actual: 48, expected: 48, ok: true })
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
    new Wave(bytes).frames.item(2).samples.setItem(1, 1000)
    expect(new DataView(bytes.buffer).getInt16(44 + 10, true)).toBe(1000)
  })

  test("alloc works out the data's size and the bytes per frame from the frames given", () => {
    const wav = Wave.alloc({
      format: { channels: 2, sample_rate: 8000, byte_rate: 32000, bits_per_sample: 16 },
      frames: [{ samples: [1, 2] }, { samples: [3, 4] }, { samples: [5, 6] }],
    })
    expect([wav.data_size, wav.format.block_align]).toEqual([12, 4])
    expect([...wav.frames.item(2).samples]).toEqual([5, 6])
    expect(update(wav).riff_size).toBe(48)
  })

  test("alloc makes a file from the format and the data's size; update writes the RIFF size", () => {
    const wav = Wave.alloc({
      format: {
        channels: 2,
        sample_rate: 8000,
        byte_rate: 32000,
        block_align: 4,
        bits_per_sample: 16,
      },
      data_size: 8,
    })
    expect(structByteLength(wav)).toBe(44 + 8)
    expect(wav.frames.length).toBe(2)
    wav.frames.item(1).samples.setItem(0, -7)
    expect(wav.frames.item(1).samples.item(0)).toBe(-7)
    expect(check(wav)).toEqual(["riff_size"]) // the constants are written; riff_size is not yet
    update(wav)
    expect(wav.riff_size).toBe(44)
    expect(check(wav)).toEqual([])
  })

  test("the frame's function makes a type for a frame on its own", () => {
    const StereoFrame = le.struct((d) => frame(d, 2))
    const f = new StereoFrame(new Int16Array([3, -3]))
    expect([...f.samples]).toEqual([3, -3])
    expect(StereoFrame[layout].byteLength).toBe(4)
    expect(structByteLength(StereoFrame.alloc())).toBe(4)
  })

  test("a RIFF size that does not match is reported, and update writes it", () => {
    const bytes = waveBytes(stereo)
    bytes[4] = 0
    const wav = new Wave(bytes)
    expect(check(wav, "riff_size").ok).toBe(false)
    update(wav, "riff_size")
    expect(wav.riff_size).toBe(48)
  })

  test("layout information gives sizes by the fields they read", () => {
    const members = Wave[layout].members
    const frames = members.find((m) => m.name === "frames")!
    expect(layoutOf(frames.type)).toMatchObject({
      kind: "array",
      byteLength: "data_size",
      byteStride: "format.block_align",
    })
    expect(members.find((m) => m.name === "data_size")).toMatchObject({ setsLayout: true })
  })
})
