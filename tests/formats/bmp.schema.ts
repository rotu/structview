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
      fields: [
        { name: "b", type: "u8" },
        { name: "g", type: "u8" },
        { name: "r", type: "u8" },
      ],
    },
    Bitmap: {
      params: [
        { name: "pixel_offset", ref: "file.pixel_offset" },
        { name: "width", ref: "info.width" },
        { name: "height", ref: "info.height" },
        { name: "bits_per_pixel", ref: "info.bits_per_pixel" },
      ],
      fields: [
        {
          name: "file",
          type: {
            fields: [
              { name: "magic", type: { base: "u16le", value: 0x4d42 } },
              { name: "file_size", type: "u32le" },
              { name: "reserved", type: "u32le" },
              { name: "pixel_offset", type: "u32le", role: "static" },
            ],
          },
        },
        {
          name: "info",
          type: {
            fields: [
              { name: "header_size", type: "u32le" },
              { name: "width", type: "i32le", role: "static" },
              { name: "height", type: "i32le", role: "static" },
              { name: "planes", type: { base: "u16le", value: 1 } },
              { name: "bits_per_pixel", type: "u16le", role: "static" },
              { name: "compression", type: "u32le" },
              { name: "image_size", type: "u32le" },
              { name: "x_pixels_per_meter", type: "i32le" },
              { name: "y_pixels_per_meter", type: "i32le" },
              { name: "colors_used", type: "u32le" },
              { name: "colors_important", type: "u32le" },
            ],
          },
        },
        {
          name: "rows",
          at: { ref: "file.pixel_offset" },
          type: {
            array: {
              fields: [{ name: "pixels", type: { array: "Bgr", length: { ref: "info.width" } } }],
            },
            length: { ref: "info.height" },
            stride: {
              calc: "row_stride",
              args: [{ ref: "info.width" }, { ref: "info.bits_per_pixel" }],
            },
          },
        },
      ],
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
