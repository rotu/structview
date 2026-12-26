/** @file A 24-bit, uncompressed BMP image */
import { le } from "#src/library-tools.ts"
import { library } from "#src/library-types.ts"

export const { Bitmap, Bgr } = library(le, ({ struct, array, u8, u16, u32, i32 }) => {
  const Bgr = struct({ size: 3, fields: { b: u8({ at: 0 }), g: u8({ at: 1 }), r: u8({ at: 2 }) } })
  const FileHeader = struct({
    size: 14,
    fields: {
      magic: u16({ at: 0, value: 0x4d42 }),
      file_size: u32({ at: 2 }),
      reserved: u32({ at: 6 }),
      pixel_offset: u32({ at: 10 }),
    },
  })
  const InfoHeader = struct({
    size: 40,
    fields: {
      header_size: u32({ at: 0 }),
      width: i32({ at: 4 }),
      height: i32({ at: 8 }),
      planes: u16({ at: 12, value: 1 }),
      bits_per_pixel: u16({ at: 14, value: 24 }),
      compression: u32({ at: 16 }),
      image_size: u32({ at: 20 }),
      x_pixels_per_meter: i32({ at: 24 }),
      y_pixels_per_meter: i32({ at: 28 }),
      colors_used: u32({ at: 32 }),
      colors_important: u32({ at: 36 }),
    },
  })
  const Bitmap = struct({
    fields: {
      file: FileHeader({ at: 0 }),
      info: InfoHeader({ at: 14 }),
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
