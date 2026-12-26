/** @file A 24-bit, uncompressed BMP image */
import { le } from "#src/library-tools.ts"
import { namespace } from "#src/library.ts"

export const { Bitmap, Bgr } = namespace(le, ({ struct, packed, array, u8, u16, u32, i32 }) => {
  const Bgr = struct(packed({ b: u8, g: u8, r: u8 }))
  const FileHeader = struct(
    packed({
      magic: u16.field({ value: 0x4d42 }),
      file_size: u32,
      reserved: u32,
      pixel_offset: u32,
    }),
  )
  const InfoHeader = struct(
    packed({
      header_size: u32,
      width: i32,
      height: i32,
      planes: u16.field({ value: 1 }),
      bits_per_pixel: u16.field({ value: 24 }),
      compression: u32,
      image_size: u32,
      x_pixels_per_meter: i32,
      y_pixels_per_meter: i32,
      colors_used: u32,
      colors_important: u32,
    }),
  )
  const Bitmap = struct({
    fields: {
      ...packed({ file: FileHeader, info: InfoHeader }).fields,
      /** Each is an array of pixels */
      rows: array(array(Bgr)),
    },
    /** The rows start where the file says. Each is 3 bytes a pixel, padded to a multiple of 4. */
    layout({ fields: { file, info, rows } }) {
      const { width, height } = info.fields
      return rows.place({
        at: file.fields.pixel_offset.value,
        length: height.value,
        stride: Math.ceil((width.value * 3) / 4) * 4,
        of: { length: width.value },
      })
    },
  })
  return { Bitmap, Bgr, FileHeader, InfoHeader }
})
