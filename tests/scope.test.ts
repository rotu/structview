/**
 * @file The rules for a struct's scope: `le.struct((d) => members)`. The scope makes members whose
 *   identity the rest of the definition can use: static fields that sizes and positions read,
 *   calcs, constraints, and spans; members say where they go with `rel` and `abs`, and `byteLength`
 *   sets the struct's size. A struct made inside the callback reads the fields of the scope around
 *   it. `le.struct(members)` is the same as `le.struct(() => members)`. The example is a sprite
 *   sheet: its header gives the tiles' size, and every tile is a struct whose size comes from it.
 */
import {
  binary,
  check,
  layout,
  layoutOf,
  structByteLength,
  update,
  type Scope,
  type Value,
} from "#src/mod.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

const le = binary({ endian: "little" })

class SpriteSheet extends le.struct((d) => {
  const tile_width = d.static(d.u8)
  const tile_height = d.static(d.u8)
  const count = d.static(d.u16)
  const tile = d.struct({
    pixels: d.bytes({ length: d.calc([tile_width, tile_height], (w, h) => w * h) }), // 8-bit palette indices
  })
  return { tile_width, tile_height, count, tiles: d.array(tile, { length: count }) }
}) {
  /** The palette index of a pixel */
  pixel(tile: number, x: number, y: number): number {
    return this.tiles.item(tile).pixels[y * this.tile_width + x]!
  }
}

function sheetBytes(width: number, height: number, tiles: number[][]): Uint8Array {
  return new Uint8Array([width, height, tiles.length, 0, ...tiles.flat()])
}

describe("a struct's scope", () => {
  test("gives a class of the members the callback returns, in their order", () => {
    const sheet = new SpriteSheet(
      sheetBytes(2, 2, [
        [1, 2, 3, 4],
        [5, 6, 7, 8],
      ]),
    )
    expect(sheet.count).toBe(2)
    expect([...sheet.tiles.item(1).pixels]).toEqual([5, 6, 7, 8])
    expect(sheet.pixel(1, 0, 1)).toBe(7)
    expect(structByteLength(sheet)).toBe(4 + 8)
    expect(SpriteSheet[layout].members.map((m) => m.name)).toEqual([
      "tile_width",
      "tile_height",
      "count",
      "tiles",
    ])
  })

  test("members, struct, or a callback that returns them, are the same struct", () => {
    const A = le.struct({ x: le.f32, y: le.f32 })
    const B = le.struct((d) => ({ x: d.f32(), y: d.f32() }))
    expect(A[layout]).toEqual(B[layout])
  })

  test("a static field that gives a length is read-only; alloc fills it in from the member", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      return { n, flags: d.u8(), data: d.bytes({ length: n }) }
    })
    const s = new S(new Uint8Array([1, 0, 9]))
    expectTypeOf(s.n).toBeNumber()
    // @ts-expect-error read-only: the data's length reads it
    expect(() => (s.n = 2)).toThrow(TypeError)
    s.flags = 3
    expect(s.flags).toBe(3)
    expect(S.alloc({ data: new Uint8Array(5) }).n).toBe(5)
  })

  test("an array's size is a count of items, or a length in bytes", () => {
    const ByCount = le.struct((d) => {
      const count = d.static(d.u8)
      return { count, items: d.array(le.u16, { length: count }) }
    })
    expect(structByteLength(ByCount.alloc({ count: 3 }))).toBe(1 + 6)
    const BySize = le.struct((d) => {
      const size = d.static(d.u8)
      return { size, items: d.array(le.u16, { byteLength: size }) }
    })
    expect(BySize.alloc({ size: 6 }).items.length).toBe(3)
    // 5 bytes is not a whole number of items
    expect(() => new BySize(new Uint8Array([5, 0, 0, 0, 0, 0]))).toThrow(RangeError)
  })

  test("a static field is read-only; sizes read only read-only fields", () => {
    const sheet = new SpriteSheet(sheetBytes(1, 1, [[1]]))
    // @ts-expect-error read-only: the tiles' size reads it
    expect(() => (sheet.tile_width = 2)).toThrow(TypeError)
    expect(() =>
      le.struct((d) => {
        const n = d.u8()
        // @ts-expect-error a size cannot read a writable field
        return { n, data: d.bytes({ length: n }) }
      }),
    ).toThrow(TypeError)
  })

  test("a field only a constraint reads stays writable", () => {
    const S = le.struct((d) => {
      const size = d.u8()
      return {
        size,
        total: d.expect(
          d.u8,
          d.calc([size], (n) => n + 2),
        ),
      }
    })
    const s = S.alloc({ size: 1 })
    s.size = 4
    expect(update(s, "total")).toBe(6)
  })

  test("alloc needs the fields the layout reads, and makes a subclass's instance", () => {
    const sheet = SpriteSheet.alloc({ tile_width: 8, tile_height: 8, count: 3 })
    expect(sheet).toBeInstanceOf(SpriteSheet)
    expect(structByteLength(sheet)).toBe(4 + 3 * 64)
    // count, from the tiles given
    const tiles = [{ pixels: new Uint8Array(4) }, { pixels: new Uint8Array(4) }]
    expect(SpriteSheet.alloc({ tile_width: 2, tile_height: 2, tiles }).count).toBe(2)
    // count is needed without them; tile_width is needed, since a calc reads it
    expect(() => SpriteSheet.alloc({ tile_width: 8, tile_height: 8 })).toThrow(
      /alloc needs a value for count/,
    )
    expect(() => SpriteSheet.alloc({ tile_height: 2, count: 1 })).toThrow(/through a calc/)
  })

  test("a function of fields gives members reused with different fields", () => {
    function tile(d: Scope, width: Value, height: Value) {
      return { pixels: d.bytes({ length: d.calc([width, height], (w, h) => w * h) }) }
    }
    const Atlas = le.struct((d) => {
      const icon_size = d.static(d.u8)
      const sprite_width = d.static(d.u8)
      const sprite_height = d.static(d.u8)
      return {
        icon_size,
        sprite_width,
        sprite_height,
        icon: d.struct(tile(d, icon_size, icon_size)),
        sprite: d.struct(tile(d, sprite_width, sprite_height)),
      }
    })
    const atlas = new Atlas(new Uint8Array([1, 2, 3, 0xa, 1, 2, 3, 4, 5, 6]))
    expect([...atlas.icon.pixels]).toEqual([0xa])
    expect(atlas.sprite.pixels.length).toBe(6)
  })

  test("a nested struct can have a scope of its own, and still read the one around it", () => {
    const S = le.struct((d) => {
      const scale = d.static(d.u8)
      const entry = d.struct((e) => {
        const name_length = e.static(e.u8)
        return {
          name_length,
          name: e.bytes({ length: name_length }),
          data: e.bytes({ length: scale }),
        }
      })
      return { scale, entry }
    })
    const s = new S(new Uint8Array([2, 1, 0x41, 7, 8]))
    expect([...s.entry.name]).toEqual([0x41])
    expect([...s.entry.data]).toEqual([7, 8])
  })
})

describe("positions, and the struct's size", () => {
  // A file whose header says where its table starts; whatever lies between is not read
  const File = le.struct((d) => {
    const table_offset = d.static(d.u16)
    return {
      table_offset,
      name: d.bytes({ length: 4 }),
      table: d.abs(table_offset, d.array(le.u16, { length: 2 })),
      flags: d.u8(),
    }
  })
  const fileBytes = new Uint8Array([8, 0, 0x61, 0x62, 0x63, 0x64, 0xff, 0xff, 1, 0, 2, 0, 0x2a])

  test("abs places a member at an offset in the struct, and the next member follows it", () => {
    const f = new File(fileBytes)
    expect([...f.name]).toEqual([0x61, 0x62, 0x63, 0x64])
    expect([...f.table]).toEqual([1, 2]) // the two bytes before it are not read
    expect(f.flags).toBe(0x2a)
    expect(structByteLength(f)).toBe(13)
    expect(structByteLength(File.alloc({ table_offset: 7 }))).toBe(12)
  })

  test("rel places a member after a gap, and the next member follows it", () => {
    const S = le.struct((d) => ({ kind: d.u8(), value: d.rel(2, d.u16), flags: d.u8() })) // 2 reserved bytes
    expect(S[layout].members.map((m) => m.byteOffset)).toEqual([0, 3, 5])
    expect(S[layout].byteLength).toBe(6)
    const s = new S(new Uint8Array([1, 0xff, 0xff, 7, 0, 9]))
    expect([s.value, s.flags]).toEqual([7, 9])
  })

  test("members at the same offset overlap", () => {
    const S = le.struct((d) => ({
      x: d.abs(0, d.u16),
      y: d.abs(2, d.u16),
      both: d.abs(0, d.u32),
    }))
    const s = new S(new Uint8Array([1, 0, 2, 0]))
    expect([s.x, s.y, s.both]).toEqual([1, 2, 0x00020001])
    expect(S[layout].byteLength).toBe(4)
  })

  test("byteLength sets the struct's size: bytes past the members are not read", () => {
    const Register = le.struct((d) => {
      d.byteLength(32)
      return { id: d.u32(), scale: d.abs(16, d.f32) }
    })
    expect(Register[layout].byteLength).toBe(32)
    expect(structByteLength(new Register(new Uint8Array(32)))).toBe(32)
    expect(() => new Register(new Uint8Array(20))).toThrow(RangeError)
    expect(() => new Register(new Uint8Array(40))).toThrow(RangeError)
  })

  test("a struct's size from a field: a member that takes the rest takes the rest of the struct", () => {
    const Chunk = le.struct((d) => {
      const size = d.static(d.u8) // of the whole chunk
      d.byteLength(size)
      return { size, kind: d.u8(), body: d.bytes() }
    })
    // two chunks, one after the other: each read by prefix
    const bytes = new Uint8Array([4, 1, 9, 8, 3, 2, 7])
    const first = Chunk.prefix(bytes)
    expect([...first.body]).toEqual([9, 8])
    expect(structByteLength(first)).toBe(4)
    const second = Chunk.prefix(bytes.subarray(structByteLength(first)))
    expect([second.kind, ...second.body]).toEqual([2, 7])
    expect(Chunk.alloc({ size: 6 }).body.length).toBe(4)
  })

  test("an optional member is there if the struct's size covers it", () => {
    const Report = le.struct((d) => {
      const size = d.static(d.u8)
      d.byteLength(size)
      return { size, pitch: d.i16(), heave: le.optional(le.i16) }
    })
    expect(new Report(new Uint8Array([3, 1, 0])).heave).toBeUndefined()
    expect(new Report(new Uint8Array([5, 1, 0, 2, 0])).heave).toBe(2)
  })

  test("d.space is the space the struct is given, for a struct that depends on it", () => {
    // the first half of the bytes, then the second
    const Halves = le.struct((d) => {
      const half = d.calc([d.space], (n) => n / 2)
      return { front: d.bytes({ length: half }), back: d.bytes({ length: half }) }
    })
    const h = new Halves(new Uint8Array([1, 2, 3, 4]))
    expect([[...h.front], [...h.back]]).toEqual([
      [1, 2],
      [3, 4],
    ])
    expect(() => new Halves(new Uint8Array(3))).toThrow(RangeError) // 1.5 bytes is not a size
    expect(Halves[layout].byteLength).toBeUndefined()
  })

  test("a region holding a struct is exact, unless it says prefix", () => {
    const Point = le.struct({ x: le.u8, y: le.u8 })
    const Exact = le.struct((d) => {
      const n = d.static(d.u8)
      return { n, point: d.as(d.bytes({ length: n }), Point) }
    })
    const Prefix = le.struct((d) => {
      const n = d.static(d.u8)
      return { n, point: d.as(d.bytes({ length: n }), Point, { prefix: true }) }
    })
    const bytes = new Uint8Array([3, 5, 6, 0xff]) // a point, then a byte it does not know
    expect(() => new Exact(bytes)).toThrow(RangeError)
    expect(new Prefix(bytes).point.y).toBe(6)
    expect(structByteLength(new Prefix(bytes))).toBe(4) // the region is the outer struct's
  })

  test("members must fit in the struct's size", () => {
    expect(() =>
      le.struct((d) => {
        d.byteLength(4)
        return { a: d.u32(), b: d.u8() }
      }),
    ).toThrow(TypeError)
    const Chunk = le.struct((d) => {
      const size = d.static(d.u8)
      d.byteLength(size)
      return { size, kind: d.u8(), body: d.bytes() }
    })
    expect(() => new Chunk(new Uint8Array([1, 0, 0]))).toThrow(RangeError)
  })

  test("an offset reads only read-only fields, and must not be negative", () => {
    expect(() =>
      le.struct((d) => {
        const at = d.u8()
        // @ts-expect-error an offset cannot read a writable field
        return { at, a: d.abs(at, d.u8) }
      }),
    ).toThrow(TypeError)
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      return {
        n,
        a: d.rel(
          d.calc([n], (x) => x - 4),
          d.u8,
        ),
      }
    })
    expect(() => new S(new Uint8Array(8))).toThrow(RangeError)
  })

  test("layout information gives the offsets as written", () => {
    expect(File[layout].members.find((m) => m.name === "table")).toMatchObject({
      byteOffset: undefined,
      abs: "table_offset",
    })
    expect(File[layout].members.find((m) => m.name === "name")).toMatchObject({ byteOffset: 2 })
    expect(File[layout].members.find((m) => m.name === "flags")).toMatchObject({
      byteOffset: undefined, // follows table, which a field places
    })
  })

  test("d.offset and d.end are where a member starts and ends, for sizes, offsets, and constraints", () => {
    const Chunk = le.struct((d) => {
      const length = d.static(d.u8)
      const name = d.bytes({ length: 3 })
      const body = d.bytes({ length })
      return {
        length,
        name,
        body,
        body_at: d.expect(d.u8, d.offset(body)),
        // to the next multiple of 4 bytes
        padding: d.bytes({ length: d.calc([d.end(body)], (end) => (4 - ((end + 1) % 4)) % 4) }),
      }
    })
    const c = new Chunk(new Uint8Array([2, 0x61, 0x62, 0x63, 7, 8, 4, 0]))
    expect([...c.body]).toEqual([7, 8])
    expect(c.padding.length).toBe(1)
    expect(check(c, "body_at")).toEqual({ actual: 4, expected: 4, ok: true })
    const [, , , body_at, padding] = Chunk[layout].members
    expect(layoutOf(padding!.type)).toMatchObject({
      length: { kind: "calc", reads: [{ kind: "end", of: "body" }] },
    })
    expect(body_at!.byteOffset).toBeUndefined()
  })

  test("abs can place a member after one that is not the last", () => {
    const S = le.struct((d) => {
      const a = d.u8()
      return { a, b: d.abs(4, d.u8), c: d.abs(d.end(a), d.u8) }
    })
    expect(S[layout].members.map((m) => m.byteOffset)).toEqual([0, 4, 1])
    expect(S[layout].byteLength).toBe(5)
  })

  test("a member can be placed by where it ends", () => {
    const sum8 = (bytes: Uint8Array) => bytes.reduce((s, x) => (s + x) & 0xff, 0)
    const Frame = le.struct((d) => {
      const kind = d.u8()
      // the last byte, over the bytes before it
      const before = d.span(
        0,
        d.calc([d.space], (s) => s - 1),
      )
      const sum = d.abs({ end: d.space }, d.checksum(d.u8, sum8, before))
      const body = d.abs(
        d.end(kind),
        d.bytes({ length: d.calc([d.offset(sum), d.end(kind)], (s, k) => s - k) }),
      )
      return { kind, sum, body }
    })
    const f = new Frame(new Uint8Array([1, 2, 3, 4, 10]))
    expect([f.kind, ...f.body, f.sum]).toEqual([1, 2, 3, 4, 10])
    expect(check(f)).toEqual([])
    expect(Frame[layout].members[1]).toMatchObject({ end: { kind: "space", of: "" } })
    const Register = le.struct((d) => ({ id: d.u8(), last: d.abs({ end: 16 }, d.u32) }))
    expect(Register[layout].members[1]!.byteOffset).toBe(12)
    expect(Register[layout].byteLength).toBe(16)
  })

  test("a member placed by its end has a size that does not depend on its bytes, and fits", () => {
    expect(() => le.struct((d) => ({ data: d.abs({ end: 8 }, d.bytes()) }))).toThrow(TypeError)
    expect(() => le.struct((d) => ({ x: d.abs({ end: 1 }, d.u16) }))).toThrow(RangeError)
    const S = le.struct((d) => {
      const end = d.static(d.u8)
      return { end, x: d.abs({ end }, d.u16) }
    })
    expect(new S(new Uint8Array([3, 7, 0])).x).toBe(7)
    expect(() => S.prefix(new Uint8Array([1, 0, 0]))).toThrow(RangeError)
  })

  test("a position is read in the member's own struct, after the member is placed", () => {
    expect(() =>
      le.struct((d) => {
        const b = d.u8()
        return { a: d.bytes({ length: d.end(b) }), b }
      }),
    ).toThrow(/earlier/)
    expect(() =>
      le.struct((d) => {
        const a = d.u8()
        return { a, inner: d.struct({ b: d.bytes({ length: d.end(a) }) }) }
      }),
    ).toThrow(TypeError)
  })
})

describe("constraints", () => {
  const sum8 = (bytes: Uint8Array) => bytes.reduce((s, x) => (s + x) & 0xff, 0)

  const Message = le.struct((d) => {
    const start = d.const(d.u8, 0x7e)
    const length = d.static(d.u8)
    const body = d.bytes({ length })
    return {
      start,
      length,
      body,
      sum: d.checksum(d.u8, sum8, d.span(d.offset(start), d.end(body))),
    }
  })

  test("alloc writes the layout and the constants; update writes the derived fields", () => {
    const m = Message.alloc({ body: new Uint8Array([1, 2]) })
    expect(m.start).toBe(0x7e)
    expect(m.length).toBe(2)
    expect(m.sum).toBe(0)
    expect(check(m)).toEqual(["sum"])
    expect(update(m)).toBe(m)
    expect(m.sum).toBe(0x7e + 2 + 1 + 2)
    expect(check(m)).toEqual([])
  })

  test("check and update take a constraint by name", () => {
    const m = update(Message.alloc({ body: new Uint8Array([1, 2]) }))
    m.body[0] = 5
    expect(check(m, "sum")).toEqual({ actual: 0x83, expected: 0x87, ok: false })
    expect(update(m, "sum")).toBe(0x87)
    expect(check(m, "sum").ok).toBe(true)
    // @ts-expect-error read-only: update writes it
    expect(() => (m.sum = 0)).toThrow(TypeError)
    // @ts-expect-error read-only: update writes it
    expect(() => (m.start = 0)).toThrow(TypeError)
  })

  test("update writes nested structs' constraints before the ones whose span covers them", () => {
    const Frame = le.struct((d) => {
      const header = d.struct((h) => {
        const kind = h.u8()
        return { kind, header_sum: h.checksum(h.u8, sum8, h.span(h.offset(kind), h.end(kind))) }
      })
      const body = d.bytes({ length: 2 })
      return {
        header,
        body,
        frame_sum: d.checksum(d.u8, sum8, d.span(d.offset(header), d.end(body))),
      }
    })
    const f = update(Frame.alloc({ header: { kind: 3 }, body: new Uint8Array([1, 2]) }))
    expect(f.header.header_sum).toBe(3)
    expect(f.frame_sum).toBe(3 + 3 + 1 + 2)
    expect(check(f)).toEqual([])
    f.header.kind = 4
    expect(check(f)).toEqual(["header.header_sum", "frame_sum"])
  })

  test("a span's ends stay writable: a span reads only where they are", () => {
    const S = le.struct((d) => {
      const a = d.u8()
      const b = d.u8()
      return { a, b, sum: d.checksum(d.u8, (x) => x[0]! + x[1]!, d.span(d.offset(a), d.end(b))) }
    })
    const s = S.alloc({ a: 1, b: 2 })
    s.a = 3
    expect(update(s, "sum")).toBe(5)
  })

  test("a span's ends are positions: values the layout gives", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      const a = d.u8()
      const b = d.bytes({ length: n })
      const length = (x: Uint8Array) => x.length
      return {
        n,
        a,
        b,
        by_positions: d.checksum(d.u8, length, d.span(d.offset(a), d.end(b))),
        by_offsets: d.checksum(d.u8, length, d.span(1, 4)),
        by_a_field: d.checksum(d.u8, length, d.span(n, d.end(b))), // from n's value, 3
        by_calcs: d.checksum(
          d.u8,
          length,
          d.span(
            d.calc([n], (x) => x - 1),
            d.calc([d.space], (s) => s - 4), // 9 bytes in all
          ),
        ),
      }
    })
    const s = update(S.alloc({ n: 3 }))
    expect([s.by_positions, s.by_offsets, s.by_a_field, s.by_calcs]).toEqual([4, 3, 2, 3])
  })

  test("a span's ends are values, not members: d.offset and d.end say where a member is", () => {
    expect(() =>
      le.struct((d) => {
        const body = d.bytes({ length: 2 })
        // @ts-expect-error a member is not a position
        return { body, sum: d.checksum(d.u8, sum8, d.span(0, body)) }
      }),
    ).toThrow(TypeError)
  })

  test("a span's ends read no writable field, and the span lies in the struct", () => {
    expect(() =>
      le.struct((d) => {
        const at = d.u8()
        const where = d.calc([at], (x) => x)
        // @ts-expect-error a span's end reads only what the layout reads
        return { at, sum: d.checksum(d.u8, sum8, d.span(where, 1)) }
      }),
    ).toThrow(TypeError)
    const S = le.struct((d) => ({ a: d.u8(), sum: d.checksum(d.u8, sum8, d.span(0, 3)) }))
    expect(() => check(new S(new Uint8Array(2)))).toThrow(RangeError)
    const T = le.struct((d) => ({ a: d.u8(), sum: d.checksum(d.u8, sum8, d.span(2, 1)) }))
    expect(() => check(new T(new Uint8Array(2)))).toThrow(RangeError)
  })

  test("expect makes a field whose value follows from others", () => {
    const S = le.struct((d) => {
      const size = d.static(d.u8)
      return {
        total: d.expect(
          d.u8,
          d.calc([size], (n) => n + 2),
        ),
        size,
        body: d.bytes({ length: size }),
      }
    })
    const s = update(S.alloc({ body: new Uint8Array(3) }))
    expect(s.total).toBe(5)
    expect(check(s, "total").ok).toBe(true)
  })

  test("a checksum is a spelling of expect, with a span read as bytes", () => {
    const A = le.struct((d) => {
      const a = d.u8()
      return { a, sum: d.checksum(d.u8, sum8, d.span(d.offset(a), d.end(a))) }
    })
    const B = le.struct((d) => {
      const a = d.u8()
      return { a, sum: d.expect(d.u8, d.calc([d.span(d.offset(a), d.end(a))], sum8)) }
    })
    expect(update(A.alloc({ a: 9 })).sum).toBe(update(B.alloc({ a: 9 })).sum)
  })

  test("a span is bytes: it may cover the checksum's own, which the function gets as they are", () => {
    let seen: number[] = []
    const S = le.struct((d) => ({
      a: d.u8(),
      sum: d.checksum(
        d.u8,
        (bytes) => {
          seen = [...bytes]
          return 0
        },
        d.span(0, 2),
      ),
    }))
    check(new S(new Uint8Array([5, 9])), "sum")
    expect(seen).toEqual([5, 9])
  })
})

describe("array items", () => {
  const sum8 = (bytes: Uint8Array) => bytes.reduce((s, x) => (s + x) & 0xff, 0)

  const Record = le.struct((d) => {
    const tag = d.const(d.u8, 0xaa)
    const value = d.u8()
    return { tag, value, sum: d.checksum(d.u8, sum8, d.span(d.offset(tag), d.end(value))) }
  })

  const Log = le.struct((d) => {
    const count = d.static(d.u8)
    const records = d.array(Record, { length: count })
    return {
      count,
      records,
      total: d.checksum(d.u8, sum8, d.span(d.offset(records), d.end(records))),
    }
  })

  test("alloc writes the constants of every item", () => {
    const log = Log.alloc({ count: 3 })
    expect([...log.records].map((r) => r.tag)).toEqual([0xaa, 0xaa, 0xaa])
    expect(check(log)).toEqual(["records.0.sum", "records.1.sum", "records.2.sum", "total"])
  })

  test("alloc takes the items' values, and fills in a count field from them", () => {
    const log = Log.alloc({ records: [{ value: 1 }, { value: 2 }] })
    expect(log.count).toBe(2)
    expect([...log.records].map((r) => [r.tag, r.value])).toEqual([
      [0xaa, 1],
      [0xaa, 2],
    ])
    const wrong: Parameters<typeof Log.alloc>[0] = {
      // @ts-expect-error an item's value is a number
      records: [{ value: "1" }],
    }
    expect(wrong).toBeDefined()
    // @ts-expect-error a constraint takes no value
    expect(() => Log.alloc({ records: [{ value: 1, tag: 0 }] })).toThrow(TypeError)
  })

  test("update writes every item's constraints before a checksum over the array", () => {
    const log = update(Log.alloc({ records: [{ value: 1 }, { value: 2 }] }))
    expect([...log.records].map((r) => r.sum)).toEqual([0xab, 0xac])
    expect(log.total).toBe((0xaa + 1 + 0xab + 0xaa + 2 + 0xac) & 0xff)
    expect(check(log)).toEqual([])
    log.records.item(1).value = 5
    expect(check(log)).toEqual(["records.1.sum", "total"])
  })

  test("items a scope made, whose layout reads a field outside them", () => {
    const Sheet = le.struct((d) => {
      const size = d.static(d.u8)
      const tile = d.struct((t) => {
        const id = t.const(t.u8, 7)
        const pixels = t.bytes({ length: size })
        return { id, pixels, sum: t.checksum(t.u8, sum8, t.span(t.offset(id), t.end(pixels))) }
      })
      return { size, tiles: d.array(tile, { length: 2 }) }
    })
    const sheet = Sheet.alloc({ size: 2, tiles: [{ pixels: new Uint8Array([1, 2]) }, {}] })
    expect([...sheet.tiles].map((t) => [t.id, ...t.pixels])).toEqual([
      [7, 1, 2],
      [7, 0, 0],
    ])
    expect(check(sheet)).toEqual(["tiles.0.sum", "tiles.1.sum"])
    update(sheet)
    expect([...sheet.tiles].map((t) => t.sum)).toEqual([10, 7])
    expect(check(sheet)).toEqual([])
  })

  test("a constraint in an item can read a read-only field outside it", () => {
    const S = le.struct((d) => {
      const version = d.static(d.u8)
      const entry = d.struct((e) => ({ version: e.expect(e.u8, version), data: e.u8() }))
      return { version, entries: d.array(entry, { length: 2 }) }
    })
    const s = S.alloc({ version: 3 })
    expect(check(s)).toEqual(["entries.0.version", "entries.1.version"])
    update(s)
    expect([...s.entries].map((e) => e.version)).toEqual([3, 3])
  })

  test("arrays of scalars take an array or typed array, as many items as they hold", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u16)
      return { n, samples: d.array(d.f32, { length: n }), tail: d.array(le.u8) }
    })
    const s = S.alloc({ samples: new Float32Array([0.5, 1.5]), tail: [1, 2, 3] })
    expect(s.n).toBe(2)
    expect([...s.samples]).toEqual([0.5, 1.5])
    expect([...s.tail]).toEqual([1, 2, 3])
    expect(structByteLength(s)).toBe(2 + 8 + 3)
    const Fixed = le.struct({ xy: le.array(le.u8, { length: 2 }) })
    expect([...Fixed.alloc({ xy: [4, 5] }).xy]).toEqual([4, 5])
    expect(() => Fixed.alloc({ xy: [4] })).toThrow(RangeError)
  })

  test("alloc writes the static fields of items, which are read-only", () => {
    const Tagged = le.struct((d) => ({ kind: d.static(d.u8), value: d.u16() }))
    const S = le.struct((d) => {
      const item = d.struct((i) => ({ kind: i.static(i.u8), value: i.u8() }))
      return { items: d.array(item, { length: 2 }), tagged: le.array(Tagged, { length: 1 }) }
    })
    const s = S.alloc({
      items: [{ kind: 1, value: 2 }, { kind: 3 }],
      tagged: [{ kind: 4, value: 500 }],
    })
    expect([...s.items].map((x) => [x.kind, x.value])).toEqual([
      [1, 2],
      [3, 0],
    ])
    expect([s.tagged.item(0).kind, s.tagged.item(0).value]).toEqual([4, 500])
  })

  test("items in items, and structs in items, with their indices in the names", () => {
    const Page = le.struct({ head: Record, lines: le.array(Record, { length: 2 }) })
    const Book = le.struct({ pages: le.array(Page, { length: 2 }) })
    const book = Book.alloc()
    expect(book.pages.item(1).head.tag).toBe(0xaa)
    expect(book.pages.item(1).lines.item(1).tag).toBe(0xaa)
    const failing = check(book)
    expect(failing).toHaveLength(6)
    expect(failing[4]).toBe("pages.1.lines.0.sum")
    update(book)
    expect(check(book)).toEqual([])
  })
})

describe("definition errors", () => {
  test("a field is read after it is placed", () => {
    expect(() =>
      le.struct((d) => {
        const n = d.static(d.u8)
        return { data: d.bytes({ length: n }), n }
      }),
    ).toThrow(/earlier/)
  })

  test("a field read but never placed is an error", () => {
    expect(() => le.struct((d) => ({ data: d.bytes({ length: d.static(d.u8) }) }))).toThrow(
      TypeError,
    )
  })

  test("a member is placed once", () => {
    expect(() =>
      le.struct((d) => {
        const n = d.u8()
        return { n, again: d.struct({ n }) }
      }),
    ).toThrow(TypeError)
  })

  test("a field from another struct's scope is an error", () => {
    let leaked: Value = 0
    le.struct((d) => {
      const n = d.static(d.u8)
      leaked = n
      return { n }
    })
    expect(() => le.struct((d) => ({ n: d.u8(), data: d.bytes({ length: leaked }) }))).toThrow(
      TypeError,
    )
  })

  test("a field in an array's item is read only within that item", () => {
    expect(() =>
      le.struct((d) => {
        const n = d.static(d.u8)
        const item = d.struct({ n, data: d.bytes({ length: n }) })
        return { items: d.array(item, { length: 2 }), after: d.bytes({ length: n }) }
      }),
    ).toThrow(TypeError)
  })

  test("a struct that reads fields placed outside it makes no views", () => {
    le.struct((d) => {
      const n = d.static(d.u8)
      const inner = d.struct({ data: d.bytes({ length: n }) })
      // @ts-expect-error not a class: it has no layout of its own
      expect(() => new inner(new Uint8Array(4))).toThrow(TypeError)
      return { n, inner }
    })
  })
})
