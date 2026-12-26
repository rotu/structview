/**
 * @file A canonical 16-bit PCM WAV file, read and written through its schema file. A frame's number
 *   of samples comes from the `fmt ` chunk. The data chunk's size is the frames' size in bytes, and
 *   the RIFF size follows from it: `update` writes it once the rest is filled in.
 */
import { structByteLength, structBytes } from "#src/mod.ts"
import { check, update } from "#src/library-views.ts"
import { describe, expect, test } from "vitest"
import { Wave } from "./wav.schema.ts"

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
    expect([wav.riff, wav.riff_size, wav.format_id]).toEqual(["RIFF", 48, "fmt "])
    expect(wav.channels).toBe(2)
    expect(wav.sample_rate).toBe(44100)
    expect(wav.frames.length).toBe(3)
    expect([...wav.frames].map((frame) => [...frame])).toEqual(stereo)
    expect(structByteLength(wav)).toBe(44 + 12)
  })

  test("alloc makes a file from the channels and the data's size", () => {
    const wav = Wave.alloc({ channels: 2, data_size: 12 })
    expect(structByteLength(wav)).toBe(44 + 12)
    expect(wav.frames.length).toBe(3)
    wav.frames.item(2).set([5, 6])
    expect(check(wav)).toEqual(["riff_size", "block_align"]) // the constants are written
    expect(update(wav).riff_size).toBe(48)
    const again = new Wave(structBytes(wav))
    expect([...again.frames.item(2)]).toEqual([5, 6])
  })

  test("encode works out every size from the frames", () => {
    expect(Wave.encode({ sample_rate: 44100, frames: stereo })).toEqual(waveBytes(stereo))
    // One without any still has its channels
    const none = Wave.read(Wave.encode({ channels: 2, frames: [] }))
    expect([none.channels, none.data_size, none.frames]).toEqual([2, 0, []])
  })
})
