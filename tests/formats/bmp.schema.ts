/**
 * @file A 24-bit, uncompressed BMP image: the library, which is plain data, and its hook, which
 *   JSON cannot hold. Bind it to an environment whose `hooks` are `bmpHooks`.
 */
import type { LayoutContext } from "#src/library-standard.ts"

/** The format, as data */
export const bmp = {
  types: {
    u8: { size: 1 },
    u16le: { size: 2 },
    u32le: { size: 4 },
    i32le: { size: 4 },
    Bgr: {
      type: "struct",
      fields: {
        b: { at: 0, type: "u8" },
        g: { at: 1, type: "u8" },
        r: { at: 2, type: "u8" },
      },
    },
    /** The image says how many pixels are in a row */
    Row: {
      type: "struct",
      vars: ["$width"],
      fields: {
        pixels: { at: 0, type: "array", of: "Bgr", length: "$width" },
      },
    },
    Bitmap: {
      type: "struct",
      onLayout: "bmp_rows",
      fields: {
        file: {
          at: 0,
          type: "struct",
          fields: {
            magic: { at: 0, type: "u16le", value: 0x4d42 },
            file_size: { at: 2, type: "u32le" },
            reserved: { at: 6, type: "u32le" },
            pixel_offset: { at: 10, type: "u32le", readonly: true },
          },
        },
        info: {
          at: 14,
          type: "struct",
          fields: {
            header_size: { at: 0, type: "u32le" },
            width: { at: 4, type: "i32le", readonly: true },
            height: { at: 8, type: "i32le", readonly: true },
            planes: { at: 12, type: "u16le", value: 1 },
            bits_per_pixel: { at: 14, type: "u16le", value: 24 },
            compression: { at: 16, type: "u32le" },
            image_size: { at: 20, type: "u32le" },
            x_pixels_per_meter: { at: 24, type: "i32le" },
            y_pixels_per_meter: { at: 28, type: "i32le" },
            colors_used: { at: 32, type: "u32le" },
            colors_important: { at: 36, type: "u32le" },
          },
        },
        rows: { at: "onLayout", type: "array", of: "Row" },
      },
    },
  },
} as const

/** The hook that `bmp` names */
export const bmpHooks = {
  /** The rows start where the file says. Each is 3 bytes a pixel, padded to a multiple of 4. */
  bmp_rows(c: LayoutContext<typeof bmp, "Bitmap">): { end: number } {
    const { file, info, rows } = c.fields
    const { width, height } = info.fields
    const { end } = rows.place({
      at: file.fields.pixel_offset.value,
      length: height.value,
      stride: Math.ceil((width.value * 3) / 4) * 4,
      vars: { $width: width.value },
    })
    return { end }
  },
}
