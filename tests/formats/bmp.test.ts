/**
 * @file A 24-bit, uncompressed BMP image: a file header, an info header (`BITMAPINFOHEADER`), and
 *   the pixels, where each row is padded to a multiple of 4 bytes. The rows' count, width, and
 *   stride come from fields of the info header, a nested struct: they are declared in the outer
 *   struct's scope, placed in the nested one, and read after it. The pixels start where the file
 *   header says: an absolute position, whatever lies between the headers and the pixels.
 */
import { binary, check, layout, structByteLength } from "#src/mod.ts"
import { describe, expect, test } from "vitest"

const le = binary({ endian: "little" })

const Bgr = le.struct({ b: le.u8, g: le.u8, r: le.u8 })

class Bitmap extends le.struct((d) => {
  const pixel_offset = d.static(d.u32) // where the pixels start, from the start of the file
  const width = d.static(d.i32)
  const height = d.static(d.i32) // positive: the rows run from the bottom up
  const bits_per_pixel = d.static(d.u16)

  const file = d.struct({
    magic: d.const(d.u16, 0x4d42), // "BM"
    file_size: d.u32(),
    reserved: d.u32(),
    pixel_offset,
  })

  const info = d.struct({
    header_size: d.u32(), // 40, or more for a newer header
    width,
    height,
    planes: d.const(d.u16, 1),
    bits_per_pixel,
    compression: d.u32(),
    image_size: d.u32(),
    x_pixels_per_meter: d.i32(),
    y_pixels_per_meter: d.i32(),
    colors_used: d.u32(),
    colors_important: d.u32(),
  })

  const row = d.struct({ pixels: d.array(Bgr, { length: width }) })
  // the bits of a row's pixels, which a row pads to a multiple of 32
  const bits = d.linear(undefined, [width], [bits_per_pixel])

  return {
    file,
    info,
    rows: d.abs(
      pixel_offset, // after the rest of a header longer than BITMAPINFOHEADER, if any
      d.array(row, {
        length: height,
        // each row is padded to a multiple of 4 bytes
        byteStride: d.linear(undefined, [1 / 8, 1 / 8], [bits, d.linear(32, [-1], [bits])]),
      }),
    ),
  }
}) {}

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
    expect(check(bmp.file, "magic").ok).toBe(true)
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

  test("alloc makes an image of the size given, and writes the constants", () => {
    const bmp = Bitmap.alloc({
      file: { pixel_offset: 54 },
      info: { width: 2, height: 2, bits_per_pixel: 24 },
    })
    expect(structByteLength(bmp)).toBe(54 + 2 * 8)
    expect(bmp.file.magic).toBe(0x4d42)
    expect(bmp.info.planes).toBe(1)
    expect(bmp.rows.item(1).pixels.length).toBe(2)
    // info.height is needed: the number of rows reads it, and no rows are given
    expect(() =>
      Bitmap.alloc({ file: { pixel_offset: 54 }, info: { width: 2, bits_per_pixel: 24 } }),
    ).toThrow(/alloc needs a value for info.height/)
    // pixel_offset is where the rows would go: after the headers
    const small = Bitmap.alloc({ info: { width: 1, height: 1, bits_per_pixel: 24 } })
    expect(small.file.pixel_offset).toBe(54)
  })

  test("layout information gives where the pixels start", () => {
    const rows = Bitmap[layout].members.find((m) => m.name === "rows")
    expect(rows).toMatchObject({ byteOffset: undefined, abs: "file.pixel_offset" })
  })

  test("fields the layout reads are read-only, in the nested struct too", () => {
    const bmp = new Bitmap(bitmapBytes(pixels))
    // @ts-expect-error read-only: the rows' width and stride read it
    expect(() => (bmp.info.width = 5)).toThrow(TypeError)
    bmp.info.x_pixels_per_meter = 2835
    expect(bmp.info.x_pixels_per_meter).toBe(2835)
  })
})
