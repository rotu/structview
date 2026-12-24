/**
 * @file A 24-bit, uncompressed BMP image as a library: plain data, with no imports. The environment
 *   gives `row_stride`, the size of a row padded to a multiple of 4 bytes, from its width and the
 *   bits in a pixel.
 */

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
      params: {
        pixel_offset: { ref: "file.pixel_offset" },
        width: { ref: "info.width" },
        height: { ref: "info.height" },
        bits_per_pixel: { ref: "info.bits_per_pixel" },
      },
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
