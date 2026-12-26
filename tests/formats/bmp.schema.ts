/** @file A 24-bit, uncompressed BMP image */
import { le } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

export const { Bitmap, Bgr } = namespace(le, ({ struct, packed, array, u8, u16, u32, i32 }) => {
  const Bgr = struct(packed({ b: u8, g: u8, r: u8 }))
  const Bitmap = struct((e) => {
    const pixel_offset = e.field(u32)
    const width = e.field(i32)
    const height = e.field(i32)
    /** Each row is 3 bytes a pixel, padded to a multiple of 4 */
    const rows = e.field(array(array(Bgr)), {
      at: pixel_offset,
      length: height,
      of: { length: width, align: 4 },
    })
    return {
      fields: {
        magic: e.field(u16, { value: 0x4d42 }),
        file_size: u32,
        reserved: u32,
        pixel_offset,
        // The info header, of which there are newer ones that have more
        header_size: u32,
        width,
        height,
        planes: e.field(u16, { value: 1 }),
        bits_per_pixel: e.field(u16, { value: 24 }),
        compression: u32,
        image_size: u32,
        x_pixels_per_meter: i32,
        y_pixels_per_meter: i32,
        colors_used: u32,
        colors_important: u32,
        rows,
      },
    }
  })
  return { Bitmap, Bgr }
})
