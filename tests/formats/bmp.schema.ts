/**
 * @file A 24-bit, uncompressed BMP image: the library, which is plain data, and the calcs it
 *   declares, which JSON cannot hold. It needs no imports. Bind it to an environment whose `calcs`
 *   are `bmpCalcs`.
 */

/** The format, as data */
export const bmp = {
  types: {
    u8: { size: 1 },
    u16le: { size: 2 },
    u32le: { size: 4 },
    i32le: { size: 4 },
    Bgr: {
      fields: {
        b: { at: 0, type: "u8" },
        g: { at: 1, type: "u8" },
        r: { at: 2, type: "u8" },
      },
    },
    Bitmap: {
      params: [
        { name: "pixel_offset", ref: "file.pixel_offset" },
        { name: "width", ref: "info.width" },
        { name: "height", ref: "info.height" },
        { name: "bits_per_pixel", ref: "info.bits_per_pixel" },
      ],
      fields: {
        file: {
          at: 0,
          type: {
            fields: {
              magic: { at: 0, type: { base: "u16le", value: 0x4d42 } },
              file_size: { at: 2, type: "u32le" },
              reserved: { at: 6, type: "u32le" },
              pixel_offset: { at: 10, type: "u32le", role: "static" },
            },
          },
        },
        info: {
          at: 14,
          type: {
            fields: {
              header_size: { at: 0, type: "u32le" },
              width: { at: 4, type: "i32le", role: "static" },
              height: { at: 8, type: "i32le", role: "static" },
              planes: { at: 12, type: { base: "u16le", value: 1 } },
              bits_per_pixel: { at: 14, type: "u16le", role: "static" },
              compression: { at: 16, type: "u32le" },
              image_size: { at: 20, type: "u32le" },
              x_pixels_per_meter: { at: 24, type: "i32le" },
              y_pixels_per_meter: { at: 28, type: "i32le" },
              colors_used: { at: 32, type: "u32le" },
              colors_important: { at: 36, type: "u32le" },
            },
          },
        },
        rows: {
          at: { ref: "file.pixel_offset" },
          type: {
            array: {
              fields: { pixels: { at: 0, type: { array: "Bgr", length: { ref: "info.width" } } } },
            },
            length: { ref: "info.height" },
            stride: {
              calc: "row_stride",
              args: [{ ref: "info.width" }, { ref: "info.bits_per_pixel" }],
            },
          },
        },
      },
    },
  },
  calcs: { row_stride: { args: ["number", "number"] } },
} as const

/** What the calcs in `bmp` work out */
export const bmpCalcs = {
  /** The size of a row, which is padded to a multiple of 4 bytes */
  row_stride: (width: number, bits_per_pixel: number): number =>
    Math.floor((width * bits_per_pixel + 31) / 32) * 4,
}
