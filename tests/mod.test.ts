import {
  bigendian,
  bool,
  defineArray,
  defineStruct,
  Struct,
  structDataView,
  bigintbe,
  bigintle,
  biguintbe,
  biguintle,
  bytes,
  f32,
  fromDataView,
  string,
  substruct,
  typedArray,
  u16be,
  u32,
  u8,
} from "#src/mod.ts"
import { expect, expectTypeOf, test } from "vitest"

/** Every string key on an object and its prototype chain, except each prototype's `constructor` */
function inheritedStringKeys(o: object): string[] {
  const keys: string[] = []
  for (let p: object | null = o; p !== null; p = Object.getPrototypeOf(p) as object | null) {
    keys.push(...Object.getOwnPropertyNames(p).filter((k) => k !== "constructor"))
  }
  return keys.toSorted()
}

test("structs have no properties but their fields", () => {
  // Nothing on a plain struct, and nothing enumerable
  const s = new Struct({ byteLength: 4 })
  expect(inheritedStringKeys(s)).toEqual([])
  expect(Object.keys(s)).toEqual([])
  expect(Object.prototype.toString.call(s)).toBe("[object Struct]")

  // Fields, enumerable, on the prototype: none on the instance itself
  const S = defineStruct({ x: f32(0), y: u8(4), name: string(5, 3) })
  const t = new S({ byteLength: 8 })
  expect(inheritedStringKeys(t)).toEqual(["name", "x", "y"])
  expect(Object.getOwnPropertyNames(t)).toEqual([])
  const enumerated: string[] = []
  for (const k in t) enumerated.push(k)
  expect(enumerated).toEqual(["x", "y", "name"])

  // No DataView or Object API: a struct is a DataView only internally
  for (const name of ["buffer", "byteLength", "byteOffset", "getUint8", "setFloat32", "toString"]) {
    expect(name in t).toBe(false)
  }
  expect(t instanceof DataView).toBe(false)
  expect(t instanceof Struct).toBe(true)
  expect(new DataView(new ArrayBuffer(4)) instanceof Struct).toBe(false)

  // Subclasses and struct arrays add only what the user wrote
  class T extends S {
    static BYTE_LENGTH = 8
    norm() {
      return Math.hypot(this.x, this.y)
    }
  }
  expect(inheritedStringKeys(T.alloc())).toEqual(["name", "norm", "x", "y"])
  const SArray = defineArray({ of: S, byteStride: 8 })
  expect(inheritedStringKeys(new SArray({ byteLength: 16 }).item(0))).toEqual(["name", "x", "y"])

  // So any name works for a field, including DataView's and `constructor`
  const U = defineStruct({ byteLength: u32(0), buffer: u8(4), constructor: u8(5) })
  const u = new U({ byteLength: 6 })
  u.byteLength = 7
  u.buffer = 9
  u.constructor = 5
  expect([u.byteLength, u.buffer, u.constructor]).toEqual([7, 9, 5])
  expect(structDataView(u).byteLength).toBe(6)
})

test("top-level bigendian namespace", () => {
  expect(Object.prototype.toString.call(bigendian)).toBe("[object Module]")
  expect(Object.getPrototypeOf(bigendian)).toBeNull()
  expect(bigendian.u16be).toBe(u16be)

  class S extends defineStruct({ value: bigendian.u16be(0) }) {}

  const sample = new S(new Uint8Array([0x01, 0x02]))
  expect(sample.value).toBe(0x0102)
})

test("constructor", () => {
  const buf = new ArrayBuffer(10)
  const s = new Struct({ buffer: buf })
  expect(structDataView(s).buffer).toBe(buf)
  expect(Object.isExtensible(s)).toBe(true)
  expect(Reflect.set(s, "extra", 123)).toBe(true)
  expect(Reflect.get(s, "extra")).toBe(123)
  const s2 = new Struct({ byteLength: 13 })
  expect(structDataView(s2).byteLength).toBe(13)
  const s3 = new Struct({ byteLength: 5, byteOffset: 2 })
  expect(structDataView(s3).byteLength).toBe(5)
  expect(structDataView(s3).byteOffset).toBe(2)
  expect(structDataView(s3).buffer).toBeInstanceOf(ArrayBuffer)

  expect(() => {
    // @ts-expect-error invalid arg
    new Struct()
  }).toThrow(TypeError)
  expect(() => {
    // @ts-expect-error invalid arg
    new Struct(null)
  }).toThrow(TypeError)
  expect(() => {
    // @ts-expect-error invalid arg
    new Struct({})
  }).toThrow(TypeError)
  expect(() => {
    // @ts-expect-error invalid arg
    new Struct({ byteOffset: 1 })
  }).toThrow(TypeError)
})

test("constructor checks the range like the DataView constructor", () => {
  const buffer = new ArrayBuffer(8)
  expect(() => new Struct({ buffer, byteOffset: 9 })).toThrow(RangeError)
  expect(() => new Struct({ buffer, byteOffset: -1 })).toThrow(RangeError)
  expect(() => new Struct({ buffer, byteOffset: 0.5 })).toThrow(RangeError)
  expect(() => new Struct({ buffer, byteOffset: 4, byteLength: 5 })).toThrow(RangeError)
  expect(() => new Struct({ buffer, byteLength: -1 })).toThrow(RangeError)
  // Not a number at all is a TypeError, and is checked before a buffer is allocated
  expect(() => new Struct({ buffer, byteOffset: "1" as never })).toThrow(TypeError)
  expect(() => new Struct({ byteLength: 4, byteOffset: "1" as never })).toThrow(TypeError)
  expect(() => new Struct({ byteLength: -1 })).toThrow(/byteLength must be a non-negative integer/)
  // @ts-expect-error not a buffer
  expect(() => new Struct({ buffer: "bytes" })).toThrow(TypeError)
  // Up to and including the end of the buffer is fine
  expect(structDataView(new Struct({ buffer, byteOffset: 8 })).byteLength).toBe(0)
  expect(structDataView(new Struct({ buffer, byteOffset: 4, byteLength: 4 })).byteLength).toBe(4)
})

test("field accessors reject objects that are not structs", () => {
  const S = defineStruct({ x: f32(0), name: string(4, 4) })
  // Run each field getter with a plain object as `this`
  expect(() => Reflect.get(S.prototype, "x", {})).toThrow(TypeError)
  expect(() => Reflect.get(S.prototype, "name", {})).toThrow(TypeError)
  expect(() => structDataView({} as Struct)).toThrow(TypeError)
})

test("structDataView is cached and shares the struct's memory", () => {
  const S = defineStruct({ x: u32(0) })
  const s = new S({ byteLength: 8, byteOffset: 4 })
  const dv = structDataView(s)
  expect(structDataView(s)).toBe(dv)
  expect(Struct.toDataView(s)).toBe(dv)
  expect([dv.byteOffset, dv.byteLength]).toEqual([4, 8])
  dv.setUint32(0, 0xdeadbeef, true)
  expect(s.x).toBe(0xdeadbeef)
})

test("a struct without byteLength tracks a resizable buffer", () => {
  const buffer = new ArrayBuffer(4, { maxByteLength: 16 })
  const S = defineStruct({ rest: bytes(0) })
  const s = new S({ buffer, byteOffset: 2 })
  const dv = structDataView(s)
  expect([s.rest.length, dv.byteLength]).toEqual([2, 2])
  buffer.resize(12)
  expect([s.rest.length, dv.byteLength]).toEqual([10, 10])

  // With a byteLength, it does not
  const fixed = new S({ buffer, byteOffset: 2, byteLength: 4 })
  buffer.resize(16)
  expect([fixed.rest.length, structDataView(fixed).byteLength]).toEqual([4, 4])
})

test("string", () => {
  const Cls = defineStruct({ hello: string(10, 40) })
  const c = new Cls(new Uint8Array(60))
  expect(c.hello).toBe("")
  c.hello = "world!"
  expect(c.hello).toBe("world!")
  c.hello = "abc\0def"
  expect(c.hello).toBe("abc\0def")
})

test("substruct", () => {
  const Point2D = defineStruct({ x: f32(0), y: f32(4) })
  const Square = defineStruct({ size: f32(0), center: substruct(Point2D, 4, 8) })
  const buf = new Float32Array([1, 3.5, 123])
  const square = new Square(buf)
  expect(square.size).toBe(1)
  expect(square.center.x).toBe(3.5)
  expect(square.center.y).toBe(123)
  square.center.x = 18
  expect(buf[1]).toBe(18)
})

test("bigints", () => {
  const buf = hexToUint8Array("d6ffffffffffffffffffffff0c0d0e0f10111213")
  class S extends defineStruct({
    unsigned: biguintle(2, 12),
    signed: bigintle(2, 12),
  }) {}

  const s = new S(buf)
  expect(s.unsigned).toBe(0xd0cffffffffffffffffffffn)
  expect(s.signed).toBe(0xd0cffffffffffffffffffffn)

  s.signed = -0x42n
  expect(s.unsigned).toBe(0xffffffffffffffffffffffben)
  expect(s.signed).toBe(-0x42n)
  expect(uint8ArrayToHex(buf)).toBe("d6ffbeffffffffffffffffffffff0e0f10111213")
})

test("little-endian bigints still take a deprecated { byteLength }", () => {
  const buf = hexToUint8Array("d6ffffffffffffffffffffff0c0d0e0f10111213")
  class S extends defineStruct({
    unsigned: biguintle(2, { byteLength: 12 }),
    signed: bigintle(2, { byteLength: 12 }),
  }) {}
  const s = new S(buf)
  expect(s.unsigned).toBe(0xd0cffffffffffffffffffffn)
  expect(s.signed).toBe(0xd0cffffffffffffffffffffn)
})

test("big-endian bigints", () => {
  const buf = hexToUint8Array("00fffffe0102030000")
  class S extends defineStruct({
    unsigned: biguintbe(1, 3),
    signed: bigintbe(1, 3),
    odd: biguintbe(4, 5),
  }) {}
  const s = new S(buf)
  expect(s.unsigned).toBe(0xfffffen)
  expect(s.signed).toBe(-2n)
  expect(s.odd).toBe(0x0102030000n)

  s.signed = -0x123456n
  expect(uint8ArrayToHex(buf)).toBe("00edcbaa0102030000")
  expect(s.unsigned).toBe(0xedcbaan)
  s.odd = 0xaabbccddeen
  expect(uint8ArrayToHex(buf)).toBe("00edcbaaaabbccddee")
})

test("bigint fields check fieldOffset and byteLength", () => {
  for (const make of [biguintle, bigintle, biguintbe, bigintbe]) {
    expect(() => make(0, 0)).toThrow(RangeError)
    expect(() => make(0, 1.5)).toThrow(RangeError)
    expect(() => make(-1, 1)).toThrow(RangeError)
    expect(() => make(0, "2" as never)).toThrow(TypeError)
    // @ts-expect-error byteLength is required
    expect(() => make(0)).toThrow(TypeError)
  }
  expect(() => biguintle(0, { byteLength: -1 })).toThrow(RangeError)
  expect(() => bigintle(0, { byteLength: 1.5 })).toThrow(RangeError)
  // Only the little-endian fields, which 0.17 had, take { byteLength }
  expect(() => biguintbe(0, { byteLength: 3 } as never)).toThrow(TypeError)
})

test("fields check their offset and length when defined", () => {
  for (const make of [u8, f32, u16be, bool]) {
    expect(() => make(-1)).toThrow(RangeError)
    expect(() => make(1.5)).toThrow(RangeError)
    expect(() => make("2" as never)).toThrow(TypeError)
  }
  for (const make of [string, bytes]) {
    expect(() => make(-1, 4)).toThrow(RangeError)
    expect(() => make(0, -1)).toThrow(RangeError)
    expect(() => make(0, "4" as never)).toThrow(TypeError)
    expect(() => make(0, 0)).not.toThrow()
  }
  const Point = defineStruct({ x: u8(0) })
  expect(() => substruct(Point, -1)).toThrow(RangeError)
  expect(() => substruct(Point, 0, 1.5)).toThrow(RangeError)
  expect(() => substruct(Point, "1" as never)).toThrow(TypeError)
  const u24 = fromDataView({ BYTE_LENGTH: 3, decode: () => 0, encode: () => {} })
  expect(() => u24(-1)).toThrow(RangeError)
  expect(() =>
    fromDataView({ BYTE_LENGTH: "3" as never, decode: () => 0, encode: () => {} }),
  ).toThrow(TypeError)
})

test("typedArray", () => {
  const buf = new Uint8Array(40)
  class S extends defineStruct({
    count: u8(0),
    fixed: typedArray(4, { species: Float32Array, length: 2 }),
    // Its length read from another field, each time the field is read
    counted: typedArray(4, { species: Float32Array, length: "count" }),
  }) {}
  const s = new S(buf)
  expect(s.fixed).toBeInstanceOf(Float32Array)
  expect([s.fixed.length, s.fixed.byteOffset, s.fixed.buffer]).toEqual([2, 4, buf.buffer])
  expect(s.counted.length).toBe(0)

  s.count = 3
  expect(s.counted.length).toBe(3)
  s.counted.set([1 / 3, 1 / 6, 1 / 9])
  expect(new Float32Array(buf.buffer.slice(4, 16))).toStrictEqual(
    new Float32Array([1 / 3, 1 / 6, 1 / 9]),
  )
})

test("getter-only properties inferred as readonly", () => {
  class S extends defineStruct({
    y: {
      get: () => {
        return 42
      },
    },
    z: typedArray(9, { species: Uint8Array, length: 3 }),
    s: substruct(Struct, 0),
  }) {}
  const obj = new S(new Uint8Array(10))

  // note: this test is about the type assertions
  expect(() => {
    // @ts-expect-error assigning to readonly property
    obj.y = 1
  }).toThrow(TypeError)
  expect(() => {
    // @ts-expect-error assigning to readonly property
    obj.z = new Uint8Array()
  }).toThrow(TypeError)
  expect(() => {
    // @ts-expect-error assigning to readonly property
    obj.s = {}
  }).toThrow(TypeError)
})

test("a property's type follows its descriptor", () => {
  let last: unknown
  class S extends defineStruct({
    both: {
      get: () => 1,
      set: (value: number) => {
        last = value
      },
    },
    wider: {
      get: () => "a",
      set: (value: string | number) => {
        last = value
      },
    },
    other: {
      get: () => new Date(0),
      set: (value: number) => {
        last = value
      },
    },
    setOnly: {
      set: (value: number) => {
        last = value
      },
    },
    constant: { value: 1 },
    variable: { value: 1 as number, writable: true },
    method: {
      value: (): number => {
        return 2
      },
    },
  }) {}
  const s = new S(new Uint8Array(1))
  expectTypeOf(s.both).toEqualTypeOf<number>()
  s.both = 3
  expect(last).toBe(3)

  // It reads as what `get` gives, and can be set only to that
  expectTypeOf(s.wider).toEqualTypeOf<string>()
  s.wider = "b"
  expect(last).toBe("b")
  expectTypeOf(s.other).toEqualTypeOf<Date>()
  // @ts-expect-error `set` does not take a Date
  s.other = new Date(1)
  expectTypeOf(s.setOnly).toEqualTypeOf<undefined>()
  expect(s.setOnly).toBeUndefined()

  // A value cannot be set unless it says so
  expectTypeOf(s.constant).toEqualTypeOf<1>()
  expect(() => {
    // @ts-expect-error assigning to readonly property
    s.constant = 1
  }).toThrow(TypeError)
  expectTypeOf(s.variable).toEqualTypeOf<number>()
  // On the prototype, so an instance gets its own
  s.variable = 4
  expect(s.variable).toBe(4)
  expect(s.method()).toBe(2)
  expect(() => {
    // @ts-expect-error assigning to readonly property
    s.method = () => 3
  }).toThrow(TypeError)
})

test("the package does not export what is internal", async () => {
  const names = Object.keys(await import("#src/mod.ts"))
  const internals = Object.keys(await import("#src/internals.ts"))
  expect(names.filter((name) => internals.includes(name))).toEqual([])
  expect(names).not.toContain("isArrayView")
})

test("alloc", () => {
  class Unsized extends defineStruct({}) {}
  class Sized extends defineStruct({ x: u8(0) }) {
    static BYTE_LENGTH = 7
  }
  // must provide byte length for unsized structs
  expect(() => {
    Unsized.alloc()
  }).toThrow(TypeError)
  const x3: any = new Unsized({ buffer: undefined, byteLength: 3 })
  expect(structDataView(x3).byteLength).toBe(3)
  const x4 = Unsized.alloc({ byteLength: 4 })
  expect(structDataView(x4).byteLength).toBe(4)

  // can elide the byte length for sized structs
  const y = Sized.alloc()
  expect(structDataView(y).byteLength).toBe(7)
  // can override the byte length in the constructor
  const z = Sized.alloc({ byteLength: 20 })
  expect(structDataView(z).byteLength).toBe(20)

  // ensure correct typing (that alloc doesn't return a bare Struct)
  const _zz: Sized = z
})

test("fromDataView getter-only is readonly and enumerable", () => {
  class S extends defineStruct({ val: fromDataView((dv) => dv.getUint8(0)) }) {}
  const buf = new Uint8Array([42])
  const obj = new S(buf)
  expect(obj.val).toBe(42)

  // type test: val is readonly
  expect(() => {
    // @ts-expect-error assigning to readonly property
    obj.val = 1
  }).toThrow(TypeError)

  // the descriptor should be enumerable
  const keys: string[] = []
  for (const k in S.prototype) {
    keys.push(k)
  }
  expect(keys).toContain("val")
})

test("fromDataView with setter is writable and enumerable", () => {
  class S extends defineStruct({
    val: fromDataView(
      (dv) => dv.getUint8(0),
      (dv, v) => dv.setUint8(0, v),
    ),
  }) {}
  const buf = new Uint8Array([0])
  const obj = new S(buf)
  obj.val = 99
  expect(obj.val).toBe(99)
  expect(buf[0]).toBe(99)

  // type test: val is writable (no @ts-expect-error needed)
  const _: number = obj.val

  // the descriptor should be enumerable
  const keys: string[] = []
  for (const k in S.prototype) {
    keys.push(k)
  }
  expect(keys).toContain("val")
})

test("string variable-length (no byteLength)", () => {
  // 4 bytes prefix + 6 bytes for variable-length string
  const Cls = defineStruct({ prefix: u32(0), name: string(4) })
  const c = new Cls(new Uint8Array(10))
  expect(c.name).toBe("")
  c.name = "hello!"
  expect(c.name).toBe("hello!")
  // trailing nulls are trimmed
  c.name = "hi"
  expect(c.name).toBe("hi")
  // prefix field is unaffected
  c.prefix = 0xdeadbeef
  expect(c.prefix).toBe(0xdeadbeef)
  expect(c.name).toBe("hi")
})

test("bytes fixed-length", () => {
  const buf = new Uint8Array([0, 1, 2, 3, 4, 5, 6, 7])
  const Cls = defineStruct({ data: bytes(2, 4) })
  const c = new Cls(buf)
  expect(c.data).toBeInstanceOf(Uint8Array)
  expect(c.data.length).toBe(4)
  // is a live view of the same underlying buffer
  expect(c.data.buffer).toBe(buf.buffer)
  expect(c.data.byteOffset).toBe(2)
  // mutations through the Uint8Array are reflected in buf
  c.data[0] = 0xff
  expect(buf[2]).toBe(0xff)
  // is read-only (no setter)
  expect(() => {
    // @ts-expect-error assigning to readonly property
    c.data = new Uint8Array(4)
  }).toThrow(TypeError)
})

test("bytes variable-length (no byteLength)", () => {
  const buf = new Uint8Array([10, 20, 30, 40, 50])
  const Cls = defineStruct({ data: bytes(2) })
  const c = new Cls(buf)
  expect(c.data).toBeInstanceOf(Uint8Array)
  // extends from offset 2 to end of struct
  expect(c.data.length).toBe(3)
  expect(c.data.buffer).toBe(buf.buffer)
  expect(c.data.byteOffset).toBe(2)
  // mutations through the Uint8Array are reflected in buf
  c.data[1] = 0xab
  expect(buf[3]).toBe(0xab)
  // is read-only (no setter)
  expect(() => {
    // @ts-expect-error assigning to readonly property
    c.data = new Uint8Array(3)
  }).toThrow(TypeError)
})

function hexToUint8Array(hex: string): Uint8Array {
  if (hex.length % 2 !== 0) {
    throw new TypeError("Hex input must have an even length")
  }

  const bytes = new Uint8Array(hex.length / 2)
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = Number.parseInt(hex.slice(i, i + 2), 16)
  }
  return bytes
}

function uint8ArrayToHex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
}
