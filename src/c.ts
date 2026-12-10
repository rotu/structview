/**
 * @file `cLayout`: C's fixed-width types, and struct classes laid out as a C compiler lays out a
 *   struct. Each type is aligned to its size, as on every common 64-bit platform (x86-64, AArch64,
 *   and RISC-V, under both the System V and Windows ABIs). 32-bit x86 under System V aligns 64-bit
 *   fields to 4 bytes instead, which this does not do.
 */

import {
  bool,
  f32,
  f32be,
  f64,
  f64be,
  i16,
  i16be,
  i32,
  i32be,
  i64,
  i64be,
  i8,
  u16,
  u16be,
  u32,
  u32be,
  u64,
  u64be,
  u8,
} from "./fields.ts"
import {
  alignedScalar,
  arrayOf,
  layoutStruct,
  type AlignedScalar,
  type LayoutArrayClass,
  type LayoutFields,
  type LayoutStructClass,
  type LayoutStructOptions,
  type LayoutType,
} from "./layout.ts"

/** Options for `cLayout` */
export type CLayoutOptions = {
  /** Byte order of multi-byte types. Defaults to `"little"`. */
  readonly endian?: "little" | "big"
}

/** Options for a C `struct` */
export type CStructOptions<Fields> = LayoutStructOptions<Fields> & {
  /** Put no padding between fields, and align the struct to 1 byte, like `__attribute__((packed))` */
  readonly packed?: boolean
  /** Align the struct to at least this many bytes, like `__attribute__((aligned(n)))` */
  readonly align?: number
}

/** C's types, `arrayOf`, and `struct`, from `cLayout` */
export type CLayout = {
  readonly int8_t: AlignedScalar<number>
  readonly uint8_t: AlignedScalar<number>
  readonly int16_t: AlignedScalar<number>
  readonly uint16_t: AlignedScalar<number>
  readonly int32_t: AlignedScalar<number>
  readonly uint32_t: AlignedScalar<number>
  readonly int64_t: AlignedScalar<bigint>
  readonly uint64_t: AlignedScalar<bigint>
  readonly float: AlignedScalar<number>
  readonly double: AlignedScalar<number>
  /** C's `bool` (`_Bool`): one byte */
  readonly bool: AlignedScalar<boolean>
  /** C's `T[n]`: an array type, for a field or for an item of another array */
  readonly arrayOf: <const Of extends LayoutType>(of: Of, n: number) => LayoutArrayClass<Of>
  /**
   * Define a struct class with these fields, in order, laid out as C lays out a struct: each field
   * at the next multiple of its alignment, and the size rounded up to the largest alignment.
   *
   * @example
   *   const { uint8_t, uint32_t, double, arrayOf, struct } = cLayout({ endian: "little" })
   *   class Sample extends struct({ tag: uint8_t, value: double, counts: arrayOf(uint32_t, 3) }) {}
   *   Sample.FIELD_OFFSETS // { tag: 0, value: 8, counts: 16 }
   *   Sample.BYTE_LENGTH // 32
   */
  readonly struct: <const Fields extends LayoutFields>(
    fields: Fields,
    options?: CStructOptions<Fields>,
  ) => LayoutStructClass<Fields>
}

const cache = new Map<string, CLayout>()

/**
 * C's fixed-width types, each aligned to its size, and `struct`, which lays out a struct class as C
 * does. Each call with the same options gives the same object, and the same types.
 *
 * @example
 *   const { uint16_t, uint32_t, struct } = cLayout({ endian: "little" })
 *   class Header extends struct({ kind: uint16_t, length: uint32_t }) {}
 *   Header.FIELD_OFFSETS // { kind: 0, length: 4 }
 *   Header.BYTE_LENGTH // 8
 */
export function cLayout(options: CLayoutOptions = {}): CLayout {
  const endian = options.endian ?? "little"
  if (endian !== "little" && endian !== "big") {
    throw new TypeError('endian must be "little" or "big"')
  }
  let layout = cache.get(endian)
  if (layout === undefined) {
    const big = endian === "big"
    layout = Object.freeze({
      int8_t: alignedScalar("int8_t", i8, 1),
      uint8_t: alignedScalar("uint8_t", u8, 1),
      int16_t: alignedScalar("int16_t", big ? i16be : i16, 2),
      uint16_t: alignedScalar("uint16_t", big ? u16be : u16, 2),
      int32_t: alignedScalar("int32_t", big ? i32be : i32, 4),
      uint32_t: alignedScalar("uint32_t", big ? u32be : u32, 4),
      int64_t: alignedScalar("int64_t", big ? i64be : i64, 8),
      uint64_t: alignedScalar("uint64_t", big ? u64be : u64, 8),
      float: alignedScalar("float", big ? f32be : f32, 4),
      double: alignedScalar("double", big ? f64be : f64, 8),
      bool: alignedScalar("bool", bool, 1),
      arrayOf: <const Of extends LayoutType>(of: Of, n: number): LayoutArrayClass<Of> =>
        arrayOf(of, n),
      struct: <const Fields extends LayoutFields>(
        fields: Fields,
        structOptions: CStructOptions<Fields> = {},
      ): LayoutStructClass<Fields> => {
        const { packed, align } = structOptions
        return layoutStruct(
          fields,
          {
            ...(packed === undefined ? {} : { packed }),
            ...(align === undefined ? {} : { align }),
          },
          structOptions,
        )
      },
    })
    cache.set(endian, layout)
  }
  return layout
}
