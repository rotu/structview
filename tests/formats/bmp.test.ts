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

const fixed = { magic: 0x4d42, planes: 1, bits_per_pixel: 24 }

describe("BMP", () => {
  test("reads the pixels row by row; each row of 9 bytes is padded to 12", () => {
    const bytes = bitmapBytes(pixels)
    const bmp = new Bitmap(bytes)
    expect(check(bmp)).toEqual([])
    expect([bmp.file_size, bmp.width, bmp.height]).toEqual([78, 3, 2])
    expect([...bmp.rows].map((row) => [...row].map((p) => p.r))).toEqual([
      [3, 6, 9],
      [12, 15, 18],
    ])
    bmp.rows.item(1).item(2).r = 255
    expect(bytes[54 + 12 + 8]).toBe(255)
  })

  test("a newer, longer info header reads as its first 40 bytes; the pixels start after it", () => {
    const bmp = new Bitmap(bitmapBytes(pixels, { headerSize: 124 })) // BITMAPV5HEADER
    expect(bmp.header_size).toBe(124)
    expect(bmp.rows.item(0).item(0).b).toBe(1)
    expect(structByteLength(bmp)).toBe(14 + 124 + 2 * 12)
  })

  test("an image of another depth is reported", () => {
    const bytes = bitmapBytes(pixels)
    bytes[28] = 32
    expect(check(new Bitmap(bytes))).toEqual(["bits_per_pixel"])
  })

  test("alloc makes an image of the size given", () => {
    const bmp = Bitmap.alloc({ ...fixed, pixel_offset: 54, width: 2, height: 2 })
    expect(structByteLength(bmp)).toBe(54 + 2 * 8)
    expect(check(bmp)).toEqual([])
    expect(bmp.rows.item(1).length).toBe(2)
  })

  test("encode works out the size of the image, and where it is unless that is given", () => {
    const rows = pixels.map((row) => row.map(([b, g, r]) => ({ b, g, r })))
    const made = Bitmap.encode({ ...fixed, file_size: 78, header_size: 40, rows })
    expect(made).toEqual(bitmapBytes(pixels))
    // What it is written from comes first, but the place that is given is used
    const further = Bitmap.read(Bitmap.encode({ width: 9, pixel_offset: 60, rows }))
    expect([further.width, further.height, further.pixel_offset]).toEqual([3, 2, 60])
    expect(further.rows).toEqual(rows)
    // It can be over a header that is not given, and not over one that is
    expect(() => Bitmap.encode({ pixel_offset: 50, colors_important: 3, rows })).toThrow(
      /^colors_important: It does not hold what it is given/,
    )
    expect(() => Bitmap.encode({ rows: [rows[0]!, []] })).toThrow(/^rows.1: It has 0 items/)
    // Without a row, there is only the number to say how large one is
    expect(Bitmap.read(Bitmap.encode({ width: 9, rows: [] })).width).toBe(9)
  })
})
