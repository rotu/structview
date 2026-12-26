/**
 * @file A 24-bit, uncompressed BMP image, read and written through its schema file: a file header,
 *   an info header (`BITMAPINFOHEADER`), and the pixels, where each row is padded to a multiple of
 *   4 bytes. The rows' count, width, and stride come from fields of the info header. The pixels
 *   start where the file header says, whatever lies between the headers and the pixels.
 */
import { structByteLength } from "#src/mod.ts"
import { check } from "#src/library-views.ts"
import { describe, expect, test } from "vitest"
import { Bitmap } from "./bmp.schema.ts"

/** A bitmap of the given rows, each an array of [b, g, r] pixels, bottom row first */
function bitmapBytes(rows: number[][][], { headerSize = 40 } = {}): Uint8Array {
  const width = rows[0]!.length
  const stride = Math.ceil((width * 3) / 4) * 4
  const pixelOffset = 14 + headerSize
  const bytes = new Uint8Array(pixelOffset + stride * rows.length)
  const view = new DataView(bytes.buffer)
  view.setUint16(0, 0x4d42, true)
  view.setUint32(2, bytes.length, true)
  view.setUint32(10, pixelOffset, true)
  view.setUint32(14, headerSize, true)
  view.setInt32(18, width, true)
  view.setInt32(22, rows.length, true)
  view.setUint16(26, 1, true)
  view.setUint16(28, 24, true)
  rows.forEach((row, y) => bytes.set(row.flat(), pixelOffset + y * stride))
  return bytes
}

const pixels = [
  [
    [1, 2, 3],
    [4, 5, 6],
    [7, 8, 9],
  ],
  [
    [10, 11, 12],
    [13, 14, 15],
    [16, 17, 18],
  ],
]

describe("BMP", () => {
  test("reads the pixels row by row; each row of 9 bytes is padded to 12", () => {
    const bytes = bitmapBytes(pixels)
    const bmp = new Bitmap(bytes)
    expect(check(bmp)).toEqual([])
    expect([bmp.file.file_size, bmp.info.width, bmp.info.height]).toEqual([78, 3, 2])
    expect([...bmp.rows].map((row) => [...row].map((p) => p.r))).toEqual([
      [3, 6, 9],
      [12, 15, 18],
    ])
    bmp.rows.item(1).item(2).r = 255
    expect(bytes[54 + 12 + 8]).toBe(255)
  })

  test("a newer, longer info header reads as its first 40 bytes; the pixels start after it", () => {
    const bmp = new Bitmap(bitmapBytes(pixels, { headerSize: 124 })) // BITMAPV5HEADER
    expect(bmp.info.header_size).toBe(124)
    expect(bmp.rows.item(0).item(0).b).toBe(1)
    expect(structByteLength(bmp)).toBe(14 + 124 + 2 * 12)
  })

  test("an image of another depth is reported", () => {
    const bytes = bitmapBytes(pixels)
    bytes[28] = 32
    expect(check(new Bitmap(bytes))).toEqual(["info.bits_per_pixel"])
  })

  test("alloc makes an image of the size given, and writes the constants", () => {
    const bmp = Bitmap.alloc({ file: { pixel_offset: 54 }, info: { width: 2, height: 2 } })
    expect(structByteLength(bmp)).toBe(54 + 2 * 8)
    expect(check(bmp)).toEqual([])
    expect(bmp.rows.item(1).length).toBe(2)
  })
})
