/**
 * @file A canonical 16-bit PCM WAV file, read and written through its schema file. A frame's number
 *   of samples comes from the `fmt ` chunk. The data chunk's size is the frames' size in bytes, and
 *   is written from them. What follows from it, such as the RIFF size, is for the program to give.
 */
import { structByteLength, structBytes } from "#src/mod.ts"
import { check } from "#src/library-views.ts"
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

/** What every file has */
const fixed = {
  riff: "RIFF",
  wave: "WAVE",
  format_id: "fmt ",
  format_size: 16,
  audio_format: 1,
  bits_per_sample: 16,
  data_id: "data",
}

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
    const wav = Wave.alloc({ ...fixed, channels: 2, data_size: 12 })
    expect(structByteLength(wav)).toBe(44 + 12)
    expect(wav.frames.length).toBe(3)
    wav.frames.item(2).set([5, 6])
    expect(check(wav)).toEqual([])
    const again = new Wave(structBytes(wav))
    expect([...again.frames.item(2)]).toEqual([5, 6])
  })

  test("encode works out the channels and the data's size from the frames", () => {
    const rates = { sample_rate: 44100, byte_rate: 44100 * 4, block_align: 4 }
    const wave = { ...fixed, riff_size: 36 + 12, ...rates, frames: stereo }
    expect(Wave.encode(wave)).toEqual(waveBytes(stereo))
    // One without any still has its channels
    const none = Wave.read(Wave.encode({ channels: 2, frames: [] }))
    expect([none.channels, none.data_size, none.frames]).toEqual([2, 0, []])
  })
})
