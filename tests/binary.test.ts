import {
  array,
  binary,
  bytes,
  fromStruct,
  string,
  substruct,
  u8,
  check,
  defineStruct,
  f32,
  layout,
  layoutOf,
  structByteLength,
  structBytes,
  structByteOffset,
  Struct,
  update,
  u16,
  type StructInfo,
  type View,
  alloc,
  view,
  viewPrefix,
} from "#src/mod.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

const le = binary({ endian: "little" })

class Vec2 extends defineStruct({ x: f32(0), y: f32(4) }) {
  static BYTE_LENGTH = 8
}
const be = binary({ endian: "big" })

/** Sum of the bytes, modulo 2^16 */
function sum16(bytes: Uint8Array): number {
  let sum = 0
  for (const b of bytes) sum = (sum + b) & 0xffff
  return sum
}

const Packet = le.obj((d) => {
  const start = d.const(d.u16, 0x5242)
  const payload_length = d.static(d.u16)
  const payload = d.bytes({ length: payload_length })
  return {
    params: { payload_length },
    fields: {
      start,
      payload_length,
      packet_id: d.u16(),
      src_device_id: d.u8(),
      dst_device_id: d.u8(),
      payload,
      checksum: d.checksum(d.u16, sum16, d.span(d.offset(start), d.end(payload))),
    },
  }
})

function packetBytes(payload: number[], extra: number[] = []): Uint8Array {
  const header = [0x42, 0x52, payload.length, 0, 0x14, 0x05, 1, 2]
  const sum = sum16(new Uint8Array([...header, ...payload]))
  return new Uint8Array([...header, ...payload, sum & 0xff, sum >> 8, ...extra])
}

describe("making a view", () => {
  test("resolves the layout from the bytes", () => {
    const p = view(Packet, packetBytes([9, 8, 7]))
    expect(p.start).toBe(0x5242)
    expect(p.payload_length).toBe(3)
    expect(p.packet_id).toBe(0x0514)
    expect(p.src_device_id).toBe(1)
    expect(p.dst_device_id).toBe(2)
    expect([...p.payload]).toEqual([9, 8, 7])
    expect(p.checksum).toBe(sum16(packetBytes([9, 8, 7]).subarray(0, 11)))
    expect(structByteLength(p)).toBe(13)
  })

  test("takes an ArrayBuffer, a typed array, or a region", () => {
    const bytes = packetBytes([1, 2])
    expect(view(Packet, bytes.buffer).payload_length).toBe(2)
    const padded = new Uint8Array(20)
    padded.set(bytes, 5)
    const p = view(Packet, padded.subarray(5, 5 + 12))
    expect(structByteOffset(p)).toBe(5)
    expect([...p.payload]).toEqual([1, 2])
    const region = { buffer: padded.buffer, byteOffset: 5, byteLength: 12 }
    expect(view(Packet, region).payload_length).toBe(2)
  })

  test("bytes past the struct are an error; viewPrefix views the start of them", () => {
    const bytes = packetBytes([1, 2], [0xff, 0xff, 0xff])
    expect(() => view(Packet, bytes)).toThrow(RangeError)
    const p = viewPrefix(Packet, bytes)
    expect(structByteLength(p)).toBe(12) // where the next record would start
    expect([...p.payload]).toEqual([1, 2])
  })

  test("throws a RangeError if the bytes are too short", () => {
    expect(() => view(Packet, new Uint8Array(4))).toThrow(RangeError)
    // The header says 200 bytes of payload
    const bytes = packetBytes([1, 2])
    bytes[2] = 200
    expect(() => view(Packet, bytes)).toThrow(/payload needs 200 bytes, but only 4 are left/)
  })

  test("throws a TypeError for something that is not a buffer", () => {
    // @ts-expect-error not a buffer
    expect(() => view(Packet, 3)).toThrow(TypeError)
    // @ts-expect-error not a buffer
    expect(() => view(Packet)).toThrow(TypeError)
  })

  test("fields that set the layout are read-only and keep their value", () => {
    const bytes = packetBytes([1, 2])
    const p = view(Packet, bytes)
    expectTypeOf(p.payload_length).toBeNumber()
    // @ts-expect-error read-only
    expect(() => (p.payload_length = 5)).toThrow(TypeError)
    bytes[2] = 9
    expect(p.payload_length).toBe(2)
    expect(p.payload.length).toBe(2)
  })

  test("other fields read and write in place", () => {
    const bytes = packetBytes([1, 2])
    const p = view(Packet, bytes)
    p.packet_id = 1300
    expect(bytes[4] | (bytes[5]! << 8)).toBe(1300)
    p.payload[1] = 99
    expect(bytes[9]).toBe(99)
    // @ts-expect-error constants are read-only; update writes them
    expect(() => (p.start = 1)).toThrow(TypeError)
    // @ts-expect-error checksums are read-only; update writes them
    expect(() => (p.checksum = 7)).toThrow(TypeError)
    // @ts-expect-error bytes members are read-only; change the bytes
    expect(() => (p.payload = new Uint8Array(2))).toThrow(TypeError)
  })

  test("a view is a Struct", () => {
    const p = view(Packet, packetBytes([]))
    expect(p).toBeInstanceOf(Struct)
    expectTypeOf(p).toExtend<Struct>()
  })
})

describe("check and update", () => {
  test("check compares a checksum with the bytes it covers", () => {
    const p = view(Packet, packetBytes([5, 6, 7]))
    expect(check(p, "checksum")).toEqual({ actual: p.checksum, expected: p.checksum, ok: true })
    p.packet_id = 1
    const result = check(p, "checksum")
    expect(result.ok).toBe(false)
    expectTypeOf(result.actual).toBeNumber()
    expect(update(p, "checksum")).toBe(result.expected)
    expect(check(p, "checksum").ok).toBe(true)
  })

  test("check compares a constant with its value, and update writes it", () => {
    const bytes = packetBytes([])
    bytes[0] = 0
    const p = view(Packet, bytes)
    expect(check(p, "start")).toEqual({ actual: 0x5200, expected: 0x5242, ok: false })
    update(p, "start")
    expect(p.start).toBe(0x5242)
  })

  test("check throws a TypeError for other members", () => {
    const p = view(Packet, packetBytes([]))
    expect(() => check(p, "packet_id")).toThrow(TypeError)
    // @ts-expect-error not a member
    expect(() => check(p, "nope")).toThrow(TypeError)
  })

  test("a checksum needs its span: there is no default", () => {
    expect(() =>
      le.obj((d) => ({
        fields: {
          a: d.u8(),
          // @ts-expect-error the span is required
          sum: d.checksum(d.u8, (b: Uint8Array) => b[0]!),
        },
      })),
    ).toThrow(TypeError)
  })
})

describe("alloc", () => {
  test("takes the params, and writes them and the constants", () => {
    const q = alloc(Packet, { payload_length: 12 })
    expect(structByteLength(q)).toBe(8 + 12 + 2)
    expect(q.start).toBe(0x5242)
    expect(q.payload_length).toBe(12)
    expect(check(q, "start").ok).toBe(true)
    expect(q.checksum).toBe(0) // a derived field: update writes it
    // the other members are zero, to be set on the view
    expect(q.packet_id).toBe(0)
    q.packet_id = 1300
    expect(q.packet_id).toBe(1300)
  })

  test("needs every param, and takes nothing else", () => {
    // @ts-expect-error payload_length is a param
    expect(() => alloc(Packet)).toThrow(/alloc needs the param payload_length/)
    // @ts-expect-error not a param: values are set on the view
    expect(() => alloc(Packet, { payload_length: 1, packet_id: 1 })).toThrow(
      /packet_id is not a param alloc takes/,
    )
    // a field's param must be a value the field holds
    expect(() => alloc(Packet, { payload_length: 70000 })).toThrow(RangeError)
    expect(() => alloc(Packet, { payload_length: -1 })).toThrow(RangeError)
  })

  test("writes no derived fields; update writes them once the rest is filled in", () => {
    const q = alloc(Packet, { payload_length: 2 })
    expect(check(q)).toEqual(["checksum"])
    q.payload.set([4, 5])
    expect(update(q)).toBe(q)
    expect(q.checksum).toBe(0x42 + 0x52 + 2 + 4 + 5) // start, payload_length, payload
    expect(check(q)).toEqual([])
  })

  test("a struct whose layout depends on its space takes it as a param", () => {
    const Frame = le.obj((d) => ({
      params: { size: d.space },
      fields: { kind: d.u8(), body: d.bytes() },
    }))
    expect(Frame[layout].params).toEqual({ size: { kind: "space", of: "" } })
    const f = alloc(Frame, { size: 4 })
    expect(structByteLength(f)).toBe(4)
    expect(f.body.length).toBe(3)
    // a view's space is the size of its bytes
    expect(view(Frame, new Uint8Array(6)).body.length).toBe(5)
    // @ts-expect-error only alloc takes it
    expect(() => view(Frame, new Uint8Array(2), { size: 2 })).toThrow(/only alloc takes it/)
    // a struct of members cannot list its space
    expect(() => le.struct({ kind: le.u8, body: le.bytes() })).toThrow(
      /list its space in its params/,
    )
  })

  test("needs no params for a fixed struct", () => {
    const Point = le.struct({ x: le.f32, y: le.f32 })
    const p = alloc(Point)
    expect(structByteLength(p)).toBe(8)
    p.x = 1.5
    expect(p.x).toBe(1.5)
    // @ts-expect-error it takes no params
    expect(() => alloc(Point, { x: 1 })).toThrow(TypeError)
  })
})

describe("members", () => {
  test("scalars take the namespace's byte order", () => {
    const S = be.struct({ a: be.u16, b: be.f32, c: be.i64 })
    const s = alloc(S)
    s.a = 0x0102
    s.b = 1
    s.c = -2n
    const bytes = structBytes(s)
    expect([...bytes.subarray(0, 2)]).toEqual([1, 2])
    expect([...bytes.subarray(6)]).toEqual([255, 255, 255, 255, 255, 255, 255, 254])
    expect(s.c).toBe(-2n)
    expect(le.u16).not.toBe(be.u16)
    expect(binary({ endian: "little" })).toBe(le)
  })

  test("a nested struct of fixed size", () => {
    const Point = le.struct({ x: le.f32, y: le.f32 })
    const Line = le.struct({ from: Point, to: Point })
    expect(Line[layout].byteLength).toBe(16)
    const line = alloc(Line)
    line.to.x = 3
    expectTypeOf(line.from.x).toBeNumber()
    expect(line.to.x).toBe(3)
    line.to.y = 4
    expect(line.to.y).toBe(4)
  })

  test("a nested struct that resolves its own layout", () => {
    const Name = le.obj((d) => {
      const n = d.static(d.u8)
      return { params: { n }, fields: { n, text: d.as(d.bytes({ length: n }), le.utf8) } }
    })
    const Person = le.struct({ name: Name, age: le.u8 })
    // alloc takes a member's params under its name
    const p = alloc(Person, { name: { n: 3 } })
    p.name.text = "Ann"
    p.age = 40
    expect(structByteLength(p)).toBe(5)
    expect(p.name.n).toBe(3)
    expect(p.name.text).toBe("Ann")
    expect(p.age).toBe(40)
    expect(p.name).toBe(p.name)
  })

  test("arrays of scalars and structs", () => {
    const Point = le.struct({ x: le.i16, y: le.i16 })
    const Shape = le.obj((d) => {
      const count = d.static(d.u8)
      return {
        params: { count, size: d.space },
        fields: {
          count,
          points: d.array(Point, { length: count }),
          tags: le.array(le.u16, { length: 2 }),
          rest: le.array(le.u8),
        },
      }
    })
    const s = alloc(Shape, { count: 2, size: 1 + 8 + 4 })
    expect(structByteLength(s)).toBe(1 + 8 + 4)
    s.points.item(1).y = -5
    expect([...s.points].map((p) => p.y)).toEqual([0, -5])
    s.tags.set([7, 8])
    expect([...s.tags]).toEqual([7, 8])
    expect(s.rest.length).toBe(0)
    const shape = view(Shape, new Uint8Array([1, 1, 0, 2, 0, 9, 0, 9, 0, 5, 6, 7]))
    expect(shape.points.item(0).y).toBe(2)
    expect([...shape.rest]).toEqual([5, 6, 7])
  })

  test("an array with a stride longer than its items", () => {
    const S = le.struct({ a: le.array(le.u8, { length: 3, byteStride: 2 }) })
    expect(S[layout].byteLength).toBe(6)
    const s = view(S, new Uint8Array([1, 0, 2, 0, 3, 0]))
    expect([...s.a]).toEqual([1, 2, 3])
  })

  test("a fence holds a string", () => {
    const Device = le.struct({
      name: le.as(le.bytes({ length: 8 }), le.cstring),
      label: le.as(le.bytes({ length: 4 }), binary.utf8),
    })
    const d = alloc(Device)
    d.name = "sonar"
    expect(d.name).toBe("sonar")
    expectTypeOf(d.name).toBeString()
    d.name = "abcdefgh"
    expect(d.name).toBe("abcdefgh")
    expect(() => (d.name = "abcdefghi")).toThrow(RangeError)
    d.label = "ab"
    expect(d.label).toBe("ab")
  })

  test("a fence holds a struct, sized by the outer struct", () => {
    const Inner = le.obj((d) => ({
      params: { size: d.space },
      fields: { a: d.u8(), more: le.optional(le.u8) },
    }))
    const Outer = le.obj((d) => {
      const n = d.static(d.u8)
      return {
        params: { n },
        fields: { n, inner: d.as(d.bytes({ length: n }), Inner), after: le.u8 },
      }
    })
    const short = view(Outer, new Uint8Array([1, 10, 99]))
    expect(short.inner.a).toBe(10)
    expect(short.inner.more).toBeUndefined()
    expect(short.after).toBe(99)
    const long = view(Outer, new Uint8Array([2, 10, 11, 99]))
    expect(long.inner.more).toBe(11)
    expect(long.after).toBe(99)
    // a fence longer than its struct is an error, unless it says prefix
    expect(() => view(Outer, new Uint8Array([3, 10, 11, 12, 99]))).toThrow(RangeError)
  })

  test("optional members are there if the space covers them", () => {
    const Report = le.obj((d) => ({
      params: { size: d.space },
      fields: { pitch: d.f32(), roll: d.f32(), heave_m: le.optional(le.f32) },
    }))
    expect(Report[layout].byteLength).toBeUndefined()
    expect(Report[layout].minByteLength).toBe(8)
    const v1 = view(Report, new Uint8Array(8))
    expectTypeOf(v1.heave_m).toEqualTypeOf<number | undefined>()
    expect(v1.heave_m).toBeUndefined()
    expect(structByteLength(v1)).toBe(8)
    expect(() => (v1.heave_m = 1)).toThrow(RangeError)
    // 10 bytes: heave_m is not there, and 2 are left over
    expect(() => view(Report, new Uint8Array(10))).toThrow(RangeError)
    expect(structByteLength(viewPrefix(Report, new Uint8Array(10)))).toBe(8)
    const v2 = view(Report, new Uint8Array(12))
    v2.heave_m = 2.5
    expect(v2.heave_m).toBe(2.5)
    expect(alloc(Report, { size: 12 }).heave_m).toBe(0)
    expect(alloc(Report, { size: 8 }).heave_m).toBeUndefined()
    expect(() => alloc(Report, { size: 10 })).toThrow(RangeError)
  })

  test("a class from defineStruct with a BYTE_LENGTH can be a member", () => {
    const S = le.struct({ id: le.u8, at: Vec2, n: u16 })
    expect(S[layout].byteLength).toBe(11)
    const s = alloc(S)
    s.n = 3
    s.at.y = 2
    expect(s.at.y).toBe(2)
    expect(s.at).toBeInstanceOf(Vec2)
    expect(s.n).toBe(3)
  })
})

describe("definition errors", () => {
  test("a member that takes the rest must be last", () => {
    expect(() => le.struct({ data: le.bytes(), n: le.u8 })).toThrow(/last/)
  })

  test("members after an optional one must be optional", () => {
    expect(() => le.struct({ a: le.optional(le.u8), b: le.u8 })).toThrow(/optional/)
  })

  test("member names must not look like array indices, which JavaScript reorders", () => {
    expect(() => le.struct({ a: le.u8, 1: le.u8 })).toThrow(/array index/)
  })

  test("array items must have a fixed size", () => {
    const Var = le.obj((d) => {
      const n = d.static(d.u8)
      return { params: { n }, fields: { n, data: d.bytes({ length: n }) } }
    })
    expect(() => le.array(Var, { length: 2 })).toThrow(TypeError)
  })
})

describe("layout information", () => {
  test("lists members, with their offsets while those are fixed", () => {
    const info: StructInfo = Packet[layout]
    expect(Object.isFrozen(info)).toBe(true)
    expect(info.byteLength).toBeUndefined()
    expect(info.minByteLength).toBe(10)
    expect(info.members.map((m) => [m.name, m.byteOffset, m.readOnly, m.setsLayout])).toEqual([
      ["start", 0, true, false],
      ["payload_length", 2, true, true],
      ["packet_id", 4, false, false],
      ["src_device_id", 6, false, false],
      ["dst_device_id", 7, false, false],
      ["payload", 8, true, false],
      ["checksum", undefined, true, false],
    ])
    expect(info.members[1]!.type).toBe(le.u16)
    expect(info.params).toEqual({ payload_length: "payload_length" })
    expect(le.u16[layout]).toMatchObject({ kind: "scalar", name: "u16", endian: "little" })
  })
})

describe("a layout is a value, apart from how its bytes are accessed", () => {
  const Point = le.struct({ x: le.f32, y: le.f32 })
  type Point = View<typeof Point>

  test("it is a frozen object that holds its layout information, not a class", () => {
    expectTypeOf(Point).not.toBeFunction()
    expect(typeof Point).toBe("object")
    expect(Object.isFrozen(Point)).toBe(true)
    expect(Reflect.ownKeys(Point)).toEqual([layout])
  })

  test("what would be a method of a class is a function that takes a view", () => {
    const norm = (p: Point) => Math.hypot(p.x, p.y)
    const line = alloc(le.struct({ from: Point, to: Point }))
    line.to.x = 3
    line.to.y = 4
    expect(norm(line.to)).toBe(5)
    const p = alloc(Point)
    p.x = 1
    expect(norm(p)).toBe(1)
    expectTypeOf(p).toEqualTypeOf<Point>()
  })

  test("an array's layout views bytes that are all items", () => {
    const points = view(le.array(Point), new Float32Array([1, 2, 3, 4]))
    expectTypeOf(points.item(0)).toEqualTypeOf<Point>()
    expect([...points].map((p) => [p.x, p.y])).toEqual([
      [1, 2],
      [3, 4],
    ])
    const two = view(le.array(le.u16, { length: 2 }), new Uint16Array([5, 6]))
    two.setItem(0, 7)
    expect([...two]).toEqual([7, 6])
    // it must fill the bytes, as a struct must
    expect(() => view(le.array(Point), new Uint8Array(9))).toThrow(/1 are left over/)
    expect(() => view(le.array(le.u16, { length: 2 }), new Uint8Array(6))).toThrow(RangeError)
    expect(viewPrefix(le.array(Point), new Uint8Array(9)).length).toBe(1)
  })

  test("view and alloc take a layout, not a class or another type", () => {
    // @ts-expect-error a class makes its own views
    expect(() => view(Vec2, new Uint8Array(8))).toThrow(/with new/)
    // @ts-expect-error a scalar has no view
    expect(() => view(le.u16, new Uint8Array(2))).toThrow(TypeError)
    // @ts-expect-error alloc takes a struct
    expect(() => alloc(le.array(Point, { length: 2 }))).toThrow(TypeError)
  })
})

describe("unions", () => {
  test("every member starts at 0, and the union is as long as its longest", () => {
    const Word = le.union({ value: le.u32, half: le.u16, bytes: le.array(le.u8, { length: 4 }) })
    expect(Word[layout]).toMatchObject({ kind: "union", byteLength: 4, minByteLength: 4 })
    expect(Word[layout].members.map((m) => m.byteOffset)).toEqual([0, 0, 0])
    const w = alloc(Word)
    w.value = 0x01020304
    expect(w.half).toBe(0x0304)
    expect([...w.bytes]).toEqual([4, 3, 2, 1])
    w.half = 0
    expect(w.value).toBe(0x01020000)
  })

  test("its members may have any size: every one starts at 0", () => {
    // a size from another member, a member that takes the rest, and an optional member
    const Counted = le.obj((d) => {
      const n = d.static(d.u8)
      return { params: { n }, fields: { u: d.union({ n, data: d.bytes({ length: n }) }) } }
    })
    expect([...view(Counted, new Uint8Array([2, 5])).u.data]).toEqual([2, 5])
    const Rest = le.obj((d) => ({
      params: { size: d.space },
      fields: { u: d.union({ tag: le.u8, rest: le.bytes() }) },
    }))
    expect(view(Rest, new Uint8Array([1, 2, 3])).u.rest.length).toBe(3)
    const Grown = le.obj((d) => ({
      params: { size: d.space },
      fields: { u: d.union({ short: le.u8, long: le.optional(le.u32) }) },
    }))
    expect(view(Grown, new Uint8Array([1])).u.long).toBeUndefined()
    expect(view(Grown, new Uint8Array([1, 0, 0, 0])).u.long).toBe(1)
  })

  test("a union can be a member of a struct", () => {
    const Value = le.union({ i: le.i32, f: le.f32 })
    const Tagged = le.struct({ tag: le.u8, value: Value })
    const t = alloc(Tagged)
    t.value.f = 1
    expect(Tagged[layout].byteLength).toBe(5)
    expect(t.value.i).toBe(0x3f800000)
  })
})

describe("defineStruct's layout information", () => {
  const count = u8(0)
  class Mesh extends defineStruct({
    count,
    flags: u16(2),
    name: string(4, 8),
    origin: substruct(Vec2, 12),
    points: array(Vec2, 20, { length: count }),
    total: fromStruct((m: { count: number }) => m.count * 2),
  }) {
    static BYTE_LENGTH = 64
  }

  test("lists the fields its field factories made, with their offsets", () => {
    const info = Mesh[layout]
    expect(info).toMatchObject({ kind: "struct", rules: "defineStruct", byteLength: 64 })
    expect(info.members.map((m) => [m.name, m.byteOffset, m.readOnly, m.setsLayout])).toEqual([
      ["count", 0, false, true],
      ["flags", 2, false, false],
      ["name", 4, false, false],
      ["origin", 12, true, false],
      ["points", 20, true, false],
    ])
    expect(info.members[0]!.type).toBe(u8)
    expect(layoutOf(u8)).toMatchObject({ kind: "scalar", name: "u8", byteLength: 1 })
    expect(info.members[3]!.type).toBe(Vec2)
    expect(layoutOf(info.members[4]!.type)).toMatchObject({ kind: "array", length: "count" })
  })

  test("its size is where its fields end, without a BYTE_LENGTH", () => {
    const Pair = defineStruct({ a: u16(0), b: f32(4) })
    expect(Pair[layout]).toMatchObject({ byteLength: 8, minByteLength: 8 })
    const Tail = defineStruct({ a: u16(0), rest: bytes(2) })
    expect(Tail[layout]).toMatchObject({ byteLength: undefined, minByteLength: 2 })
  })

  test("its fields keep their behavior: a length field stays writable", () => {
    const mesh = Mesh.alloc()
    mesh.count = 2
    expect(mesh.points.length).toBe(2)
    mesh.count = 3
    expect(mesh.points.length).toBe(3)
    expect(mesh.total).toBe(6)
  })

  test("it can be a member of a struct from a combinator, without a BYTE_LENGTH", () => {
    const Pair = defineStruct({ a: u16(0), b: f32(4) })
    const S = le.struct({ id: le.u8, pair: Pair, after: le.u8 })
    expect(S[layout].byteLength).toBe(10)
    const s = alloc(S)
    s.pair.a = 7
    s.after = 1
    expect(s.pair.a).toBe(7)
    expect(s.after).toBe(1)
    expect(s.pair).toBeInstanceOf(Pair)
  })
})
