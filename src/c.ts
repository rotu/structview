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
  endianScalar,
  inMeta,
  layoutStruct,
  type AlignedScalar,
  type LayoutMeta,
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
  /**
   * Byte order of this struct's fields, and of the fields of the structs in it that do not set
   * their own. Without it, the struct takes the byte order of the struct it is a field of, or else
   * `cLayout`'s.
   */
  readonly endian?: "little" | "big"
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

/** The namespace for `meta`: the little-endian one is made first, and the others from it */
function makeLayout(meta: LayoutMeta): CLayout {
  const little = meta.endian === "little" ? undefined : cLayout({ endian: "little" })
  const typed = <T>(name: keyof CLayout, make: () => AlignedScalar<T>): AlignedScalar<T> =>
    little === undefined ? make() : inMeta(little[name] as unknown as AlignedScalar<T>, meta)
  return Object.freeze({
    int8_t: typed("int8_t", () => alignedScalar("int8_t", i8, 1)),
    uint8_t: typed("uint8_t", () => alignedScalar("uint8_t", u8, 1)),
    int16_t: typed("int16_t", () => endianScalar("int16_t", i16, i16be, 2, meta)),
    uint16_t: typed("uint16_t", () => endianScalar("uint16_t", u16, u16be, 2, meta)),
    int32_t: typed("int32_t", () => endianScalar("int32_t", i32, i32be, 4, meta)),
    uint32_t: typed("uint32_t", () => endianScalar("uint32_t", u32, u32be, 4, meta)),
    int64_t: typed("int64_t", () => endianScalar("int64_t", i64, i64be, 8, meta)),
    uint64_t: typed("uint64_t", () => endianScalar("uint64_t", u64, u64be, 8, meta)),
    float: typed("float", () => endianScalar("float", f32, f32be, 4, meta)),
    double: typed("double", () => endianScalar("double", f64, f64be, 8, meta)),
    bool: typed("bool", () => alignedScalar("bool", bool, 1)),
    arrayOf: <const Of extends LayoutType>(of: Of, n: number): LayoutArrayClass<Of> =>
      arrayOf(of, n),
    struct: <const Fields extends LayoutFields>(
      fields: Fields,
      structOptions: CStructOptions<Fields> = {},
    ): LayoutStructClass<Fields> => {
      const { packed, align, endian } = structOptions
      if (endian !== undefined && endian !== "little" && endian !== "big") {
        throw new TypeError('endian must be "little" or "big"')
      }
      return layoutStruct(
        fields,
        { ...(packed === undefined ? {} : { packed }), ...(align === undefined ? {} : { align }) },
        meta,
        endian === undefined ? {} : { endian },
        structOptions,
      )
    },
  })
}

/**
 * C's fixed-width types, each aligned to its size, and `struct`, which lays out a struct class as C
 * does. Each call with the same options gives the same object, and the same types. The types of the
 * big-endian namespace are the little-endian ones, remade: a struct's byte order (its `endian`
 * option, else that of the struct it is in, else the namespace's) decides how its fields read.
 *
 * @example
 *   const { uint16_t, uint32_t, struct } = cLayout({ endian: "little" })
 *   class Header extends struct({ kind: uint16_t, length: uint32_t }) {}
 *   Header.FIELD_OFFSETS // { kind: 0, length: 4 }
 *   Header.BYTE_LENGTH // 8
 *   class Packet extends struct({ head: Header }, { endian: "big" }) {} // head reads big-endian
 */
export function cLayout(options: CLayoutOptions = {}): CLayout {
  const endian = options.endian ?? "little"
  if (endian !== "little" && endian !== "big") {
    throw new TypeError('endian must be "little" or "big"')
  }
  let layout = cache.get(endian)
  if (layout === undefined) {
    layout = makeLayout({ endian, encoding: "UTF-8" })
    cache.set(endian, layout)
  }
  return layout
}
