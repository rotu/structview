/**
 * @file A canonical 16-bit PCM WAV file: the RIFF header, the `fmt ` chunk, then the `data` chunk,
 *   whose frames hold one sample per channel. A frame's number of samples comes from the `fmt `
 *   chunk, so a frame is a layout with a param, the number of channels, which the file binds to its
 *   field (`d.bind`). The data chunk's size is the frames' size in bytes, and the RIFF size follows
 *   from it: a derived field, which `update` writes once the rest is filled in. Files with other
 *   chunks need a sequence of chunks, which this layout does not read.
 */
import {
  binary,
  check,
  layout,
  update,
  layoutOf,
  structByteLength,
  structBytes,
  alloc,
  view,
} from "#src/mod.ts"
import { describe, expect, test } from "vitest"

const le = binary({ endian: "little" })

/** A frame: one sample for each channel */
const Frame = le.obj((d) => {
  const channels = d.param()
  return { params: { channels }, fields: { samples: d.array(le.i16, { length: channels }) } }
})

const Wave = le.obj((d) => {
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

  const frames = d.array(d.bind(Frame, { channels }), {
    byteLength: data_size,
    byteStride: block_align,
  })

  return {
    params: { channels, block_align, data_size },
    fields: {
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
    },
  }
})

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
    const wav = view(Wave, waveBytes(stereo))
    expect(check(wav)).toEqual([])
    expect(check(wav, "riff_size")).toEqual({ actual: 48, expected: 48, ok: true })
    expect(wav.format.channels).toBe(2)
    expect(wav.format.sample_rate).toBe(44100)
    expect(wav.frames.length).toBe(3)
    expect([...wav.frames].map((frame) => [...frame.samples])).toEqual(stereo)
    expect(structByteLength(wav)).toBe(44 + 12)
  })

  test("reads a mono file with the same type", () => {
    const wav = view(Wave, waveBytes([[5], [6], [7], [8]]))
    expect(wav.frames.length).toBe(4)
    expect(wav.frames.item(3).samples.item(0)).toBe(8)
  })

  test("edits samples in place", () => {
    const bytes = waveBytes(stereo)
    view(Wave, bytes).frames.item(2).samples.setItem(1, 1000)
    expect(new DataView(bytes.buffer).getInt16(44 + 10, true)).toBe(1000)
  })

  test("alloc makes a file from the channels, the bytes per frame, and the data's size", () => {
    const wav = alloc(Wave, { channels: 2, block_align: 4, data_size: 12 })
    expect(structByteLength(wav)).toBe(44 + 12)
    expect([wav.format.channels, wav.format.block_align, wav.data_size]).toEqual([2, 4, 12])
    expect(wav.frames.length).toBe(3)
    wav.format.sample_rate = 8000
    wav.format.byte_rate = 32000
    wav.format.bits_per_sample = 16
    wav.frames.item(2).samples.set([5, 6])
    expect([...wav.frames.item(2).samples]).toEqual([5, 6])
    expect(check(wav)).toEqual(["riff_size"]) // the constants are written; riff_size is not yet
    expect(update(wav).riff_size).toBe(48)
    expect(check(wav)).toEqual([])
    const again = view(Wave, structBytes(wav))
    expect([...again.frames.item(2).samples]).toEqual([5, 6])
  })

  test("a frame is a layout of its own, given its number of channels", () => {
    const f = view(Frame, new Int16Array([3, -3]), { channels: 2 })
    expect([...f.samples]).toEqual([3, -3])
    expect(Frame[layout].byteLength).toBeUndefined()
    expect(Frame[layout].params).toEqual({ channels: { kind: "param", name: "channels" } })
    expect(structByteLength(alloc(Frame, { channels: 3 }))).toBe(6)
    // @ts-expect-error a view takes its params from where it is used
    expect(() => view(Frame, new Int16Array([3, -3]))).toThrow(/needs the param channels/)
  })

  test("a RIFF size that does not match is reported, and update writes it", () => {
    const bytes = waveBytes(stereo)
    bytes[4] = 0
    const wav = view(Wave, bytes)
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
