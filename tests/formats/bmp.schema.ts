/** @file A 24-bit, uncompressed BMP image */
import { le } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

export const { Bitmap, Bgr } = namespace(le, ({ struct, bytes, array, u8, u16, u32, i32 }) => {
  const Bgr = struct({ fields: { b: u8, g: u8, r: u8 } })
  const Bitmap = struct(
    (e) => {
      const pixel_offset = e.field(u32)
      const width = e.field(i32)
      const height = e.field(i32)
      /** Each row is 3 bytes a pixel, padded to a multiple of 4 */
      const rows = e.field(array(array(Bgr, { length: width }), { length: height, align: 4 }))
      return {
        fields: {
          magic: u16,
          file_size: u32,
          reserved: u32,
          pixel_offset,
          // The info header, of which there are newer ones that have more
          header_size: u32,
          width,
          height,
          planes: u16,
          bits_per_pixel: u16,
          compression: u32,
          image_size: u32,
          x_pixels_per_meter: i32,
          y_pixels_per_meter: i32,
          colors_used: u32,
          colors_important: u32,
          /** More of the header, or a color table */
          ...e.par({ end: pixel_offset }, { extra: bytes }),
          rows,
        },
      }
    },
    {
      init: ({ extra = new Uint8Array() }) => ({
        pixel_offset: 54 + extra.length,
        magic: 0x4d42,
        planes: 1,
        bits_per_pixel: 24,
      }),
      check: (bmp) => ({
        magic: bmp.magic === 0x4d42, // "BM"
        planes: bmp.planes === 1,
        bits_per_pixel: bmp.bits_per_pixel === 24,
      }),
    },
  )
  return { Bitmap, Bgr }
})
