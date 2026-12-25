/**
 * @file A 24-bit, uncompressed BMP image: the library, which is plain data, and its hook, which
 *   JSON cannot hold. It needs no imports. Bind it to an environment whose `hooks` are `bmpHooks`.
 */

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
    Bitmap: {
      type: "struct",
      vars: ["$pixel_offset", "$width", "$height", "$row_size"],
      onLayout: "bmp_row_size",
      fields: {
        file: {
          at: 0,
          type: "struct",
          fields: {
            magic: { at: 0, type: "u16le", value: 0x4d42 },
            file_size: { at: 2, type: "u32le" },
            reserved: { at: 6, type: "u32le" },
            pixel_offset: { at: 10, type: "u32le", value: "$pixel_offset" },
          },
        },
        info: {
          at: 14,
          type: "struct",
          fields: {
            header_size: { at: 0, type: "u32le" },
            width: { at: 4, type: "i32le", value: "$width" },
            height: { at: 8, type: "i32le", value: "$height" },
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
        rows: {
          at: "$pixel_offset",
          type: "array",
          of: {
            type: "struct",
            fields: { pixels: { at: 0, type: "array", of: "Bgr", length: "$width" } },
          },
          length: "$height",
          stride: "$row_size",
        },
      },
    },
  },
} as const

/** The hook that `bmp` names */
export const bmpHooks = {
  /** The size of a row: 3 bytes for each pixel, padded to a multiple of 4 */
  bmp_row_size: (vars: { readonly $width: number }): { $row_size: number } => ({
    $row_size: Math.ceil((vars.$width * 3) / 4) * 4,
  }),
}
