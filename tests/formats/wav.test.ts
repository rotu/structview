/**
 * @file A canonical 16-bit PCM WAV file, read and written through its schema file. A frame's number
 *   of samples comes from the `fmt ` chunk. The data chunk's size is the frames' size in bytes, and
 *   the RIFF size follows from it: `update` writes it once the rest is filled in.
 */
import { structByteLength, structBytes } from "#src/mod.ts"
import { bind, extend } from "#src/library-bind.ts"
import { standard } from "#src/library-standard.ts"
import { check, update } from "#src/library-write.ts"
import { describe, expect, test } from "vitest"
import { wav as library, wavEnvironment } from "./wav.schema.ts"

const { Wave, Frame } = bind(library, extend(standard, wavEnvironment))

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
    expect([wav.riff, wav.riff_size, wav.format.id]).toEqual(["RIFF", 48, "fmt "])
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

  test("a frame by itself is told how many channels there are", () => {
    const frame = new Frame(new Uint8Array([1, 0, 2, 0]), { $channels: 2 })
    expect([...frame.samples]).toEqual([1, 2])
    // @ts-expect-error nothing else says
    expect(() => new Frame(new Uint8Array(4))).toThrow(/Frame needs \$channels/)
  })

  test("edits samples in place", () => {
    const bytes = waveBytes(stereo)
    new Wave(bytes).frames.item(2).samples.setItem(1, 1000)
    expect(new DataView(bytes.buffer).getInt16(44 + 10, true)).toBe(1000)
  })

  test("alloc makes a file from the channels, the bytes per frame, and the data's size", () => {
    const wav = Wave.alloc({ format: { channels: 2, block_align: 4 }, data_size: 12 })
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
    const again = new Wave(structBytes(wav))
    expect([...again.frames.item(2).samples]).toEqual([5, 6])
  })

  test("a RIFF size that does not match is reported, and update writes it", () => {
    const bytes = waveBytes(stereo)
    bytes[4] = 0
    const wav = new Wave(bytes)
    expect(check(wav)).toEqual(["riff_size"])
    update(wav)
    expect(wav.riff_size).toBe(48)
  })
})
