/**
 * @file A 24-bit, uncompressed BMP image, read and written through its schema file: a file header,
 *   an info header (`BITMAPINFOHEADER`), and the pixels, where each row is padded to a multiple of
 *   4 bytes. The rows' count, width, and stride come from fields of the info header, a struct
 *   written in place. The pixels start where the file header says, whatever lies between the
 *   headers and the pixels.
 */
import { structByteLength } from "#src/mod.ts"
import { bind, extend } from "#src/library-bind.ts"
import { standard } from "#src/library-standard.ts"
import { check } from "#src/library-write.ts"
import { describe, expect, test } from "vitest"
import { bmp as library, bmpEnvironment } from "./bmp.schema.ts"

const { Bitmap } = bind(library, extend(standard, bmpEnvironment))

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
  test("reads the headers", () => {
    const bmp = new Bitmap(bitmapBytes(pixels))
    expect(check(bmp)).toEqual([])
    expect(bmp.file.file_size).toBe(78)
    expect(bmp.info.width).toBe(3)
    expect(bmp.info.height).toBe(2)
    expect(bmp.info.bits_per_pixel).toBe(24)
    expect(structByteLength(bmp)).toBe(78)
  })

  test("reads the pixels row by row; each row of 9 bytes is padded to 12", () => {
    const bmp = new Bitmap(bitmapBytes(pixels))
    expect(bmp.rows.length).toBe(2)
    const top = bmp.rows.item(1)
    expect(top.pixels.length).toBe(3)
    const pixel = top.pixels.item(2)
    expect([pixel.b, pixel.g, pixel.r]).toEqual([16, 17, 18])
    expect([...bmp.rows].map((row) => [...row.pixels].map((p) => p.r))).toEqual([
      [3, 6, 9],
      [12, 15, 18],
    ])
  })

  test("edits pixels in place", () => {
    const bytes = bitmapBytes(pixels)
    const bmp = new Bitmap(bytes)
    bmp.rows.item(1).pixels.item(2).r = 255
    expect(bytes[54 + 12 + 8]).toBe(255)
  })

  test("a width of 2 pixels, 6 bytes, is padded to 8", () => {
    const bmp = new Bitmap(
      bitmapBytes([
        [
          [1, 2, 3],
          [4, 5, 6],
        ],
        [
          [7, 8, 9],
          [10, 11, 12],
        ],
      ]),
    )
    expect(structByteLength(bmp)).toBe(54 + 2 * 8)
    expect(bmp.rows.item(1).pixels.item(0).b).toBe(7)
  })

  test("a newer, longer info header reads as its first 40 bytes; the pixels start after it", () => {
    const bmp = new Bitmap(bitmapBytes(pixels, { headerSize: 124 })) // BITMAPV5HEADER
    expect(bmp.info.header_size).toBe(124)
    expect(bmp.rows.item(0).pixels.item(0).b).toBe(1)
    expect(structByteLength(bmp)).toBe(14 + 124 + 2 * 12)
  })

  test("pixels that start in the headers are an error", () => {
    const bytes = bitmapBytes(pixels)
    bytes[10] = 50
    expect(() => Bitmap.readPrefix(bytes)).toThrow(
      /Bitmap\.rows is at 50, which is in info, which ends at 54/,
    )
  })

  test("an image of another depth is reported", () => {
    const bytes = bitmapBytes(pixels)
    bytes[28] = 32
    expect(check(new Bitmap(bytes))).toEqual(["info.bits_per_pixel"])
  })

  test("alloc makes an image of the size given, and writes the constants", () => {
    const bmp = Bitmap.alloc({ file: { pixel_offset: 54 }, info: { width: 2, height: 2 } })
    expect(structByteLength(bmp)).toBe(54 + 2 * 8)
    expect([bmp.file.pixel_offset, bmp.info.width, bmp.info.height]).toEqual([54, 2, 2])
    expect(bmp.file.magic).toBe(0x4d42)
    expect([bmp.info.planes, bmp.info.bits_per_pixel]).toEqual([1, 24])
    expect(bmp.rows.item(1).pixels.length).toBe(2)
  })

  test("fields the layout reads are read-only, in the nested struct too", () => {
    const bmp = new Bitmap(bitmapBytes(pixels))
    // @ts-expect-error read-only: the rows' width and stride read it
    expect(() => (bmp.info.width = 5)).toThrow(TypeError)
    bmp.info.x_pixels_per_meter = 2835
    expect(bmp.info.x_pixels_per_meter).toBe(2835)
  })
})
