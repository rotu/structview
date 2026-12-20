// Struct classes for the documentation generator's tests (doc.test.ts), and for its command-line
// tool to read
import {
  array,
  defineArray,
  defineStruct,
  f32,
  fromDataView,
  string,
  substruct,
  u8,
} from "#src/mod.ts"

/** Not exported: documented because `Header` uses it */
class Version extends defineStruct({
  major: { ...u8(0), remarks: "Changes when old readers cannot read the file" },
  minor: u8(1),
}) {
  static BYTE_LENGTH = 2
}

export const u24be = fromDataView({
  BYTE_LENGTH: 3,
  decode: (dv, offset) => (dv.getUint16(offset) << 8) | dv.getUint8(offset + 2),
  encode: (dv, offset, value) => {
    dv.setUint16(offset, value >>> 8)
    dv.setUint8(offset + 2, value & 0xff)
  },
})

const count = { ...u8(5), remarks: "Number of `readings`" }

export class Header extends defineStruct({
  version: substruct(Version, 0),
  address: { ...u24be(2), remarks: "Device address" },
  count,
  readings: array(f32, 6, { length: count }),
}) {
  static REMARKS = "The start of every file"
}

export class Names extends defineArray({
  of: defineStruct({ name: string(0, 8) }),
  byteStride: 8,
}) {}
