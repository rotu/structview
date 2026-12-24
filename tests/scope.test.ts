/**
 * @file The rules for an obj's scope: `le.obj((d) => ({ params, fields, byteLength }))`. The scope
 *   makes members whose identity the rest of the definition can use: static fields that sizes and
 *   positions read, calcs, constraints, and spans; members say where they go with `rel` and `abs`,
 *   and `byteLength` sets the struct's size. A field that the layout reads is a param: `alloc`
 *   takes it, and writes it. A struct made inside the callback reads the fields of the scope around
 *   it. The example is a sprite sheet: its header gives the tiles' size, and every tile is a struct
 *   whose size comes from it.
 */
import {
  binary,
  check,
  layout,
  layoutOf,
  structByteLength,
  update,
  type ArrayInfo,
  type Scope,
  type Value,
  type View,
  alloc,
  view,
  viewPrefix,
} from "#src/mod.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

const le = binary({ endian: "little" })

const SpriteSheet = le.obj((d) => {
  const tile_width = d.static(d.u8)
  const tile_height = d.static(d.u8)
  const count = d.static(d.u16)
  const tile = d.struct({
    pixels: d.bytes({ length: d.calc([tile_width, tile_height], (w, h) => w * h) }), // 8-bit palette indices
  })
  return {
    params: { tile_width, tile_height, count },
    fields: { tile_width, tile_height, count, tiles: d.array(tile, { length: count }) },
  }
})

/** The palette index of a pixel: what would be a method of a class takes a view */
function pixel(sheet: View<typeof SpriteSheet>, tile: number, x: number, y: number): number {
  return sheet.tiles.item(tile).pixels[y * sheet.tile_width + x]!
}

function sheetBytes(width: number, height: number, tiles: number[][]): Uint8Array {
  return new Uint8Array([width, height, tiles.length, 0, ...tiles.flat()])
}

describe("an obj's scope", () => {
  test("gives a layout of the fields the callback returns, in their order", () => {
    const sheet = view(
      SpriteSheet,
      sheetBytes(2, 2, [
        [1, 2, 3, 4],
        [5, 6, 7, 8],
      ]),
    )
    expect(sheet.count).toBe(2)
    expect([...sheet.tiles.item(1).pixels]).toEqual([5, 6, 7, 8])
    expect(pixel(sheet, 1, 0, 1)).toBe(7)
    expect(structByteLength(sheet)).toBe(4 + 8)
    expect(SpriteSheet[layout].members.map((m) => m.name)).toEqual([
      "tile_width",
      "tile_height",
      "count",
      "tiles",
    ])
  })

  test("struct of members, and an obj of the same fields, are the same struct", () => {
    const A = le.struct({ x: le.f32, y: le.f32 })
    const B = le.obj((d) => ({ fields: { x: d.f32(), y: d.f32() } }))
    expect(A[layout]).toEqual(B[layout])
  })

  test("a static field that gives a length is read-only, and a param alloc takes", () => {
    const S = le.obj((d) => {
      const n = d.static(d.u8)
      return { params: { n }, fields: { n, flags: d.u8(), data: d.bytes({ length: n }) } }
    })
    const s = view(S, new Uint8Array([1, 0, 9]))
    expectTypeOf(s.n).toBeNumber()
    // @ts-expect-error read-only: the data's length reads it
    expect(() => (s.n = 2)).toThrow(TypeError)
    s.flags = 3
    expect(s.flags).toBe(3)
    const t = alloc(S, { n: 5 })
    expect([t.n, t.data.length]).toEqual([5, 5])
  })

  test("a field that the layout reads must be listed in params", () => {
    expect(() =>
      le.obj((d) => {
        const n = d.static(d.u8)
        return { fields: { n, data: d.bytes({ length: n }) } }
      }),
    ).toThrow(/params do not list/)
  })

  test("an array's size is a count of items, or a length in bytes", () => {
    const ByCount = le.obj((d) => {
      const count = d.static(d.u8)
      return { params: { count }, fields: { count, items: d.array(le.u16, { length: count }) } }
    })
    expect(structByteLength(alloc(ByCount, { count: 3 }))).toBe(1 + 6)
    const BySize = le.obj((d) => {
      const size = d.static(d.u8)
      return { params: { size }, fields: { size, items: d.array(le.u16, { byteLength: size }) } }
    })
    expect(alloc(BySize, { size: 6 }).items.length).toBe(3)
    // 5 bytes is not a whole number of items
    expect(() => view(BySize, new Uint8Array([5, 0, 0, 0, 0, 0]))).toThrow(RangeError)
  })

  test("a static field is read-only; sizes read only read-only fields", () => {
    const sheet = view(SpriteSheet, sheetBytes(1, 1, [[1]]))
    // @ts-expect-error read-only: the tiles' size reads it
    expect(() => (sheet.tile_width = 2)).toThrow(TypeError)
    expect(() =>
      le.obj((d) => {
        const n = d.u8()
        // @ts-expect-error a size cannot read a writable field
        return { fields: { n, data: d.bytes({ length: n }) } }
      }),
    ).toThrow(TypeError)
  })

  test("a field only a constraint reads stays writable, and is not a param", () => {
    const S = le.obj((d) => {
      const size = d.u8()
      return {
        fields: {
          size,
          total: d.expect(
            d.u8,
            d.calc([size], (n) => n + 2),
          ),
        },
      }
    })
    const s = alloc(S)
    s.size = 4
    expect(update(s, "total")).toBe(6)
  })

  test("alloc needs every param and takes nothing else", () => {
    const sheet = alloc(SpriteSheet, { tile_width: 8, tile_height: 8, count: 3 })
    expect(structByteLength(sheet)).toBe(4 + 3 * 64)
    expect([sheet.tile_width, sheet.tile_height, sheet.count]).toEqual([8, 8, 3])
    // @ts-expect-error count is a param
    expect(() => alloc(SpriteSheet, { tile_width: 8, tile_height: 8 })).toThrow(
      /alloc needs the param count/,
    )
    expect(() =>
      // @ts-expect-error values are set on the view, after alloc
      alloc(SpriteSheet, { tile_width: 2, tile_height: 2, count: 0, tiles: [] }),
    ).toThrow(/tiles is not a param alloc takes/)
  })

  test("a function of fields gives members reused with different fields", () => {
    function tile(d: Scope, width: Value, height: Value) {
      return { pixels: d.bytes({ length: d.calc([width, height], (w, h) => w * h) }) }
    }
    const Atlas = le.obj((d) => {
      const icon_size = d.static(d.u8)
      const sprite_width = d.static(d.u8)
      const sprite_height = d.static(d.u8)
      return {
        params: { icon_size, sprite_width, sprite_height },
        fields: {
          icon_size,
          sprite_width,
          sprite_height,
          icon: d.struct(tile(d, icon_size, icon_size)),
          sprite: d.struct(tile(d, sprite_width, sprite_height)),
        },
      }
    })
    const atlas = view(Atlas, new Uint8Array([1, 2, 3, 0xa, 1, 2, 3, 4, 5, 6]))
    expect([...atlas.icon.pixels]).toEqual([0xa])
    expect(atlas.sprite.pixels.length).toBe(6)
  })

  test("an obj in a scope reads the scope around it, and lists the fields in it as params", () => {
    const S = le.obj((d) => {
      const scale = d.static(d.u8)
      const entry = d.obj((e) => {
        const name_length = e.static(e.u8)
        return {
          params: { name_length },
          fields: {
            name_length,
            name: e.bytes({ length: name_length }),
            data: e.bytes({ length: scale }),
          },
        }
      })
      return { params: { scale }, fields: { scale, entry } }
    })
    const s = view(S, new Uint8Array([2, 1, 0x41, 7, 8]))
    expect([...s.entry.name]).toEqual([0x41])
    expect([...s.entry.data]).toEqual([7, 8])
    // alloc takes the inner obj's params under its name
    const t = alloc(S, { scale: 2, entry: { name_length: 3 } })
    expect([structByteLength(t), t.entry.name_length]).toEqual([1 + 1 + 3 + 2, 3])
    // @ts-expect-error entry's params
    expect(() => alloc(S, { scale: 2 })).toThrow(/entry/)
  })

  test("an obj in a scope lists only fields in it", () => {
    expect(() =>
      le.obj((d) => {
        const n = d.static(d.u8)
        const inner = d.obj(() => ({ params: { n }, fields: { data: d.bytes({ length: n }) } }))
        return { params: { n }, fields: { n, inner } }
      }),
    ).toThrow(TypeError)
    expect(() =>
      le.obj((d) =>
        // @ts-expect-error d.param() belongs to the outermost obj
        ({ fields: { inner: d.obj((e) => ({ params: { k: e.param() }, fields: {} })) } }),
      ),
    ).toThrow(/lists only fields in it/)
  })
})

describe("positions, and the struct's size", () => {
  // A file whose header says where its table starts; whatever lies between is not read
  const File = le.obj((d) => {
    const table_offset = d.static(d.u16)
    return {
      params: { table_offset },
      fields: {
        table_offset,
        name: d.bytes({ length: 4 }),
        table: d.abs(table_offset, d.array(le.u16, { length: 2 })),
        flags: d.u8(),
      },
    }
  })
  const fileBytes = new Uint8Array([8, 0, 0x61, 0x62, 0x63, 0x64, 0xff, 0xff, 1, 0, 2, 0, 0x2a])

  test("abs places a member at an offset in the struct, and the next member follows it", () => {
    const f = view(File, fileBytes)
    expect([...f.name]).toEqual([0x61, 0x62, 0x63, 0x64])
    expect([...f.table]).toEqual([1, 2]) // the two bytes before it are not read
    expect(f.flags).toBe(0x2a)
    expect(structByteLength(f)).toBe(13)
    expect(structByteLength(alloc(File, { table_offset: 7 }))).toBe(12)
  })

  test("rel places a member after a gap, and the next member follows it", () => {
    // 2 reserved bytes
    const S = le.obj((d) => ({ fields: { kind: d.u8(), value: d.rel(2, d.u16), flags: d.u8() } }))
    expect(S[layout].members.map((m) => m.byteOffset)).toEqual([0, 3, 5])
    expect(S[layout].byteLength).toBe(6)
    const s = view(S, new Uint8Array([1, 0xff, 0xff, 7, 0, 9]))
    expect([s.value, s.flags]).toEqual([7, 9])
  })

  test("members at the same offset overlap", () => {
    const S = le.obj((d) => ({
      fields: { x: d.abs(0, d.u16), y: d.abs(2, d.u16), both: d.abs(0, d.u32) },
    }))
    const s = view(S, new Uint8Array([1, 0, 2, 0]))
    expect([s.x, s.y, s.both]).toEqual([1, 2, 0x00020001])
    expect(S[layout].byteLength).toBe(4)
  })

  test("byteLength sets the struct's size: bytes past the members are not read", () => {
    const Register = le.obj((d) => ({
      byteLength: 32,
      fields: { id: d.u32(), scale: d.abs(16, d.f32) },
    }))
    expect(Register[layout].byteLength).toBe(32)
    expect(structByteLength(view(Register, new Uint8Array(32)))).toBe(32)
    expect(() => view(Register, new Uint8Array(20))).toThrow(RangeError)
    expect(() => view(Register, new Uint8Array(40))).toThrow(RangeError)
  })

  test("a struct's size from a field: a member that takes the rest takes the rest of the struct", () => {
    const Chunk = le.obj((d) => {
      const size = d.static(d.u8) // of the whole chunk
      return { params: { size }, byteLength: size, fields: { size, kind: d.u8(), body: d.bytes() } }
    })
    // two chunks, one after the other: each read by prefix
    const bytes = new Uint8Array([4, 1, 9, 8, 3, 2, 7])
    const first = viewPrefix(Chunk, bytes)
    expect([...first.body]).toEqual([9, 8])
    expect(structByteLength(first)).toBe(4)
    const second = viewPrefix(Chunk, bytes.subarray(structByteLength(first)))
    expect([second.kind, ...second.body]).toEqual([2, 7])
    expect(alloc(Chunk, { size: 6 }).body.length).toBe(4)
  })

  test("an optional member is there if the struct's size covers it", () => {
    const Report = le.obj((d) => {
      const size = d.static(d.u8)
      return {
        params: { size },
        byteLength: size,
        fields: { size, pitch: d.i16(), heave: le.optional(le.i16) },
      }
    })
    expect(view(Report, new Uint8Array([3, 1, 0])).heave).toBeUndefined()
    expect(view(Report, new Uint8Array([5, 1, 0, 2, 0])).heave).toBe(2)
    expect(alloc(Report, { size: 5 }).heave).toBe(0)
  })

  test("d.space is the space the struct is given: a param, which the bytes give a view", () => {
    // the first half of the bytes, then the second
    const Halves = le.obj((d) => {
      const half = d.calc([d.space], (n) => n / 2)
      return {
        params: { size: d.space },
        fields: { front: d.bytes({ length: half }), back: d.bytes({ length: half }) },
      }
    })
    const h = view(Halves, new Uint8Array([1, 2, 3, 4]))
    expect([[...h.front], [...h.back]]).toEqual([
      [1, 2],
      [3, 4],
    ])
    expect(() => view(Halves, new Uint8Array(3))).toThrow(RangeError) // 1.5 bytes is not a size
    expect(Halves[layout].byteLength).toBeUndefined()
    expect(Halves[layout].params).toEqual({ size: { kind: "space", of: "" } })
    expect(structByteLength(alloc(Halves, { size: 6 }))).toBe(6)
    // @ts-expect-error the bytes give it
    expect(() => view(Halves, new Uint8Array(4), { size: 4 })).toThrow(/only alloc takes it/)
  })

  test("a struct whose layout depends on its space lists d.space in its params", () => {
    expect(() =>
      le.obj((d) => ({ fields: { front: d.bytes({ length: d.calc([d.space], (n) => n / 2) }) } })),
    ).toThrow(/list its space in its params/)
  })

  test("a region holding a struct is exact, unless it says prefix", () => {
    const Point = le.struct({ x: le.u8, y: le.u8 })
    const Exact = le.obj((d) => {
      const n = d.static(d.u8)
      return { params: { n }, fields: { n, point: d.as(d.bytes({ length: n }), Point) } }
    })
    const Prefix = le.obj((d) => {
      const n = d.static(d.u8)
      return {
        params: { n },
        fields: { n, point: d.as(d.bytes({ length: n }), Point, { prefix: true }) },
      }
    })
    const bytes = new Uint8Array([3, 5, 6, 0xff]) // a point, then a byte it does not know
    expect(() => view(Exact, bytes)).toThrow(RangeError)
    expect(view(Prefix, bytes).point.y).toBe(6)
    expect(structByteLength(view(Prefix, bytes))).toBe(4) // the region is the outer struct's
  })

  test("members must fit in the struct's size", () => {
    expect(() => le.obj((d) => ({ byteLength: 4, fields: { a: d.u32(), b: d.u8() } }))).toThrow(
      TypeError,
    )
    const Chunk = le.obj((d) => {
      const size = d.static(d.u8)
      return { params: { size }, byteLength: size, fields: { size, kind: d.u8(), body: d.bytes() } }
    })
    expect(() => view(Chunk, new Uint8Array([1, 0, 0]))).toThrow(RangeError)
    expect(() => alloc(Chunk, { size: 1 })).toThrow(RangeError)
  })

  test("a member that takes the rest must start in the struct", () => {
    const Chunk = le.obj((d) => {
      const size = d.static(d.u8)
      return { params: { size }, byteLength: size, fields: { size, body: d.abs(2, d.bytes()) } }
    })
    expect(view(Chunk, new Uint8Array([2, 0])).body.length).toBe(0)
    expect(() => view(Chunk, new Uint8Array([1]))).toThrow(/body starts 1 bytes past the end/)
    expect(() => alloc(Chunk, { size: 1 })).toThrow(RangeError)
  })

  test("an offset reads only read-only fields, and must not be negative", () => {
    expect(() =>
      le.obj((d) => {
        const at = d.u8()
        // @ts-expect-error an offset cannot read a writable field
        return { fields: { at, a: d.abs(at, d.u8) } }
      }),
    ).toThrow(TypeError)
    const S = le.obj((d) => {
      const n = d.static(d.u8)
      return {
        params: { n },
        fields: {
          n,
          a: d.rel(
            d.calc([n], (x) => x - 4),
            d.u8,
          ),
        },
      }
    })
    expect(() => view(S, new Uint8Array(8))).toThrow(RangeError)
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
    expect(File[layout].params).toEqual({ table_offset: "table_offset" })
  })

  test("d.offset and d.end are where a member starts and ends, for sizes, offsets, and constraints", () => {
    const Chunk = le.obj((d) => {
      const length = d.static(d.u8)
      const name = d.bytes({ length: 3 })
      const body = d.bytes({ length })
      return {
        params: { length },
        fields: {
          length,
          name,
          body,
          body_at: d.expect(d.u8, d.offset(body)),
          // to the next multiple of 4 bytes
          padding: d.bytes({ length: d.calc([d.end(body)], (end) => (4 - ((end + 1) % 4)) % 4) }),
        },
      }
    })
    const c = view(Chunk, new Uint8Array([2, 0x61, 0x62, 0x63, 7, 8, 4, 0]))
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
    const S = le.obj((d) => {
      const a = d.u8()
      return { fields: { a, b: d.abs(4, d.u8), c: d.abs(d.end(a), d.u8) } }
    })
    expect(S[layout].members.map((m) => m.byteOffset)).toEqual([0, 4, 1])
    expect(S[layout].byteLength).toBe(5)
  })

  test("a member can be placed by where it ends", () => {
    const sum8 = (bytes: Uint8Array) => bytes.reduce((s, x) => (s + x) & 0xff, 0)
    const Frame = le.obj((d) => {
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
      return { params: { size: d.space }, fields: { kind, sum, body } }
    })
    const f = view(Frame, new Uint8Array([1, 2, 3, 4, 10]))
    expect([f.kind, ...f.body, f.sum]).toEqual([1, 2, 3, 4, 10])
    expect(check(f)).toEqual([])
    expect(Frame[layout].members[1]).toMatchObject({ end: { kind: "space", of: "" } })
    const g = update(alloc(Frame, { size: 4 }))
    expect([g.body.length, g.sum]).toEqual([2, 0])
    const Register = le.obj((d) => ({ fields: { id: d.u8(), last: d.abs({ end: 16 }, d.u32) } }))
    expect(Register[layout].members[1]!.byteOffset).toBe(12)
    expect(Register[layout].byteLength).toBe(16)
  })

  test("a member placed by its end has a size that does not depend on its bytes, and fits", () => {
    expect(() =>
      le.obj((d) => ({
        params: { size: d.space },
        fields: { data: d.abs({ end: 8 }, d.bytes()) },
      })),
    ).toThrow(TypeError)
    expect(() => le.obj((d) => ({ fields: { x: d.abs({ end: 1 }, d.u16) } }))).toThrow(RangeError)
    const S = le.obj((d) => {
      const end = d.static(d.u8)
      return { params: { end }, fields: { end, x: d.abs({ end }, d.u16) } }
    })
    expect(view(S, new Uint8Array([3, 7, 0])).x).toBe(7)
    expect(() => viewPrefix(S, new Uint8Array([1, 0, 0]))).toThrow(RangeError)
  })

  test("a position is read in the member's own struct, after the member is placed", () => {
    expect(() =>
      le.obj((d) => {
        const b = d.u8()
        return { fields: { a: d.bytes({ length: d.end(b) }), b } }
      }),
    ).toThrow(/earlier/)
    expect(() =>
      le.obj((d) => {
        const a = d.u8()
        return { fields: { a, inner: d.struct({ b: d.bytes({ length: d.end(a) }) }) } }
      }),
    ).toThrow(TypeError)
  })
})

describe("constraints", () => {
  const sum8 = (bytes: Uint8Array) => bytes.reduce((s, x) => (s + x) & 0xff, 0)

  const Message = le.obj((d) => {
    const start = d.const(d.u8, 0x7e)
    const length = d.static(d.u8)
    const body = d.bytes({ length })
    return {
      params: { length },
      fields: {
        start,
        length,
        body,
        sum: d.checksum(d.u8, sum8, d.span(d.offset(start), d.end(body))),
      },
    }
  })

  /** A message holding `body`, its constraints not yet written */
  function message(body: number[]) {
    const m = alloc(Message, { length: body.length })
    m.body.set(body)
    return m
  }

  test("alloc writes the layout and the constants; update writes the derived fields", () => {
    const m = message([1, 2])
    expect(m.start).toBe(0x7e)
    expect(m.length).toBe(2)
    expect(m.sum).toBe(0)
    expect(check(m)).toEqual(["sum"])
    expect(update(m)).toBe(m)
    expect(m.sum).toBe(0x7e + 2 + 1 + 2)
    expect(check(m)).toEqual([])
  })

  test("check and update take a constraint by name", () => {
    const m = update(message([1, 2]))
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
    const Frame = le.obj((d) => {
      const header = d.obj((h) => {
        const kind = h.u8()
        return {
          fields: { kind, header_sum: h.checksum(h.u8, sum8, h.span(h.offset(kind), h.end(kind))) },
        }
      })
      const body = d.bytes({ length: 2 })
      return {
        fields: {
          header,
          body,
          frame_sum: d.checksum(d.u8, sum8, d.span(d.offset(header), d.end(body))),
        },
      }
    })
    const f = alloc(Frame)
    f.header.kind = 3
    f.body.set([1, 2])
    update(f)
    expect(f.header.header_sum).toBe(3)
    expect(f.frame_sum).toBe(3 + 3 + 1 + 2)
    expect(check(f)).toEqual([])
    f.header.kind = 4
    expect(check(f)).toEqual(["header.header_sum", "frame_sum"])
  })

  test("a span's ends stay writable: a span reads only where they are", () => {
    const S = le.obj((d) => {
      const a = d.u8()
      const b = d.u8()
      return {
        fields: {
          a,
          b,
          sum: d.checksum(d.u8, (x) => x[0]! + x[1]!, d.span(d.offset(a), d.end(b))),
        },
      }
    })
    const s = alloc(S)
    s.a = 3
    s.b = 2
    expect(update(s, "sum")).toBe(5)
  })

  test("a span's ends are positions: values the layout gives", () => {
    const S = le.obj((d) => {
      const n = d.static(d.u8)
      const a = d.u8()
      const b = d.bytes({ length: n })
      const length = (x: Uint8Array) => x.length
      return {
        params: { n },
        fields: {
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
        },
      }
    })
    const s = update(alloc(S, { n: 3 }))
    expect([s.by_positions, s.by_offsets, s.by_a_field, s.by_calcs]).toEqual([4, 3, 2, 3])
  })

  test("a span's ends are values, not members: d.offset and d.end say where a member is", () => {
    expect(() =>
      le.obj((d) => {
        const body = d.bytes({ length: 2 })
        // @ts-expect-error a member is not a position
        return { fields: { body, sum: d.checksum(d.u8, sum8, d.span(0, body)) } }
      }),
    ).toThrow(TypeError)
  })

  test("a span's ends read no writable field, and the span lies in the struct", () => {
    expect(() =>
      le.obj((d) => {
        const at = d.u8()
        const where = d.calc([at], (x) => x)
        // @ts-expect-error a span's end reads only what the layout reads
        return { fields: { at, sum: d.checksum(d.u8, sum8, d.span(where, 1)) } }
      }),
    ).toThrow(TypeError)
    const S = le.obj((d) => ({
      fields: { a: d.u8(), sum: d.checksum(d.u8, sum8, d.span(0, 3)) },
    }))
    expect(() => check(view(S, new Uint8Array(2)))).toThrow(RangeError)
    const T = le.obj((d) => ({
      fields: { a: d.u8(), sum: d.checksum(d.u8, sum8, d.span(2, 1)) },
    }))
    expect(() => check(view(T, new Uint8Array(2)))).toThrow(RangeError)
  })

  test("expect makes a field whose value follows from others", () => {
    const S = le.obj((d) => {
      const size = d.static(d.u8)
      return {
        params: { size },
        fields: {
          total: d.expect(
            d.u8,
            d.calc([size], (n) => n + 2),
          ),
          size,
          body: d.bytes({ length: size }),
        },
      }
    })
    const s = update(alloc(S, { size: 3 }))
    expect(s.total).toBe(5)
    expect(check(s, "total").ok).toBe(true)
  })

  test("a checksum is a spelling of expect, with a span read as bytes", () => {
    const A = le.obj((d) => {
      const a = d.u8()
      return { fields: { a, sum: d.checksum(d.u8, sum8, d.span(d.offset(a), d.end(a))) } }
    })
    const B = le.obj((d) => {
      const a = d.u8()
      return { fields: { a, sum: d.expect(d.u8, d.calc([d.span(d.offset(a), d.end(a))], sum8)) } }
    })
    const a = alloc(A)
    const b = alloc(B)
    a.a = b.a = 9
    expect(update(a).sum).toBe(update(b).sum)
  })

  test("a span is bytes: it may cover the checksum's own, which the function gets as they are", () => {
    let seen: number[] = []
    const S = le.obj((d) => ({
      fields: {
        a: d.u8(),
        sum: d.checksum(
          d.u8,
          (bytes) => {
            seen = [...bytes]
            return 0
          },
          d.span(0, 2),
        ),
      },
    }))
    check(view(S, new Uint8Array([5, 9])), "sum")
    expect(seen).toEqual([5, 9])
  })
})

describe("array items", () => {
  const sum8 = (bytes: Uint8Array) => bytes.reduce((s, x) => (s + x) & 0xff, 0)

  const Record = le.obj((d) => {
    const tag = d.const(d.u8, 0xaa)
    const value = d.u8()
    return {
      fields: { tag, value, sum: d.checksum(d.u8, sum8, d.span(d.offset(tag), d.end(value))) },
    }
  })

  const Log = le.obj((d) => {
    const count = d.static(d.u8)
    const records = d.array(Record, { length: count })
    return {
      params: { count },
      fields: {
        count,
        records,
        total: d.checksum(d.u8, sum8, d.span(d.offset(records), d.end(records))),
      },
    }
  })

  /** A log of records holding `values`, its constraints not yet written */
  function log(values: number[]) {
    const l = alloc(Log, { count: values.length })
    values.forEach((value, i) => (l.records.item(i).value = value))
    return l
  }

  test("alloc writes the constants of every item", () => {
    const l = alloc(Log, { count: 3 })
    expect([...l.records].map((r) => r.tag)).toEqual([0xaa, 0xaa, 0xaa])
    expect(check(l)).toEqual(["records.0.sum", "records.1.sum", "records.2.sum", "total"])
  })

  test("alloc takes params, not the items' values: they are set on the view", () => {
    const l = log([1, 2])
    expect(l.count).toBe(2)
    expect([...l.records].map((r) => [r.tag, r.value])).toEqual([
      [0xaa, 1],
      [0xaa, 2],
    ])
    // @ts-expect-error alloc takes no values
    expect(() => alloc(Log, { count: 1, records: [{ value: 1 }] })).toThrow(TypeError)
  })

  test("update writes every item's constraints before a checksum over the array", () => {
    const l = update(log([1, 2]))
    expect([...l.records].map((r) => r.sum)).toEqual([0xab, 0xac])
    expect(l.total).toBe((0xaa + 1 + 0xab + 0xaa + 2 + 0xac) & 0xff)
    expect(check(l)).toEqual([])
    l.records.item(1).value = 5
    expect(check(l)).toEqual(["records.1.sum", "total"])
  })

  test("items a scope made, whose layout reads a field outside them", () => {
    const Sheet = le.obj((d) => {
      const size = d.static(d.u8)
      const tile = d.obj((t) => {
        const id = t.const(t.u8, 7)
        const pixels = t.bytes({ length: size })
        return {
          fields: { id, pixels, sum: t.checksum(t.u8, sum8, t.span(t.offset(id), t.end(pixels))) },
        }
      })
      return { params: { size }, fields: { size, tiles: d.array(tile, { length: 2 }) } }
    })
    const sheet = alloc(Sheet, { size: 2 })
    sheet.tiles.item(0).pixels.set([1, 2])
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
    const S = le.obj((d) => {
      const version = d.static(d.u8)
      const entry = d.obj((e) => ({
        fields: { version: e.expect(e.u8, version), data: e.u8() },
      }))
      return { params: { version }, fields: { version, entries: d.array(entry, { length: 2 }) } }
    })
    const s = alloc(S, { version: 3 })
    expect(check(s)).toEqual(["entries.0.version", "entries.1.version"])
    update(s)
    expect([...s.entries].map((e) => e.version)).toEqual([3, 3])
  })

  test("arrays of scalars are sized by params, and their items set on the view", () => {
    const S = le.obj((d) => {
      const n = d.static(d.u16)
      return {
        params: { n, size: d.space },
        fields: { n, samples: d.array(d.f32, { length: n }), tail: d.array(le.u8) },
      }
    })
    const s = alloc(S, { n: 2, size: 2 + 8 + 3 })
    s.samples.set([0.5, 1.5])
    s.tail.set([1, 2, 3])
    expect([...s.samples]).toEqual([0.5, 1.5])
    expect([...s.tail]).toEqual([1, 2, 3])
    expect(structByteLength(s)).toBe(2 + 8 + 3)
    expect(() => alloc(S, { n: 2, size: 9 })).toThrow(RangeError)
    const Fixed = le.struct({ xy: le.array(le.u8, { length: 2 }) })
    expect(alloc(Fixed).xy.length).toBe(2)
  })

  test("layout information gives the items' type, for a scope's scalar type too", () => {
    const S = le.obj((d) => ({
      fields: { a: d.array(d.u16, { length: 2 }), b: d.array(le.u16, { length: 2 }) },
    }))
    for (const member of S[layout].members) {
      const info = layoutOf(member.type) as ArrayInfo
      expect(info.of).toBe(le.u16)
      expect(layoutOf(info.of)).toMatchObject({ kind: "scalar", name: "u16", endian: "little" })
    }
  })

  test("a field in an array's item is not a param, and a layout with field params is no item", () => {
    expect(() =>
      le.obj((d) => {
        const kind = d.static(d.u8)
        const item = d.struct({ kind, value: d.u8() })
        return { params: { kind }, fields: { items: d.array(item, { length: 2 }) } }
      }),
    ).toThrow(/a field in an array's item/)
    const Tagged = le.obj((d) => {
      const kind = d.static(d.u8)
      return { params: { kind }, fields: { kind, value: d.u16() } }
    })
    expect(() => le.struct({ tagged: le.array(Tagged, { length: 1 }) })).toThrow(
      /must have a fixed size/,
    )
    // without params, its static field is read-only, and alloc leaves it 0
    const Plain = le.obj((d) => ({ fields: { kind: d.static(d.u8), value: d.u16() } }))
    const s = alloc(le.struct({ items: le.array(Plain, { length: 2 }) }))
    expect([...s.items].map((x) => x.kind)).toEqual([0, 0])
  })

  test("items in items, and structs in items, with their indices in the names", () => {
    const Page = le.struct({ head: Record, lines: le.array(Record, { length: 2 }) })
    const Book = le.struct({ pages: le.array(Page, { length: 2 }) })
    const book = alloc(Book)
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
      le.obj((d) => {
        const n = d.static(d.u8)
        return { params: { n }, fields: { data: d.bytes({ length: n }), n } }
      }),
    ).toThrow(/earlier/)
  })

  test("a field read but never placed is an error", () => {
    expect(() =>
      le.obj((d) => {
        const n = d.static(d.u8)
        return { params: { n }, fields: { data: d.bytes({ length: n }) } }
      }),
    ).toThrow(TypeError)
  })

  test("a member is placed once", () => {
    expect(() =>
      le.obj((d) => {
        const n = d.u8()
        return { fields: { n, again: d.struct({ n }) } }
      }),
    ).toThrow(TypeError)
  })

  test("a field from another struct's scope is an error", () => {
    let leaked: Value = 0
    le.obj((d) => {
      const n = d.static(d.u8)
      leaked = n
      return { fields: { n } }
    })
    expect(() =>
      le.obj((d) => ({ fields: { n: d.u8(), data: d.bytes({ length: leaked }) } })),
    ).toThrow(TypeError)
  })

  test("a field in an array's item is read only within that item", () => {
    expect(() =>
      le.obj((d) => {
        const n = d.static(d.u8)
        const item = d.struct({ n, data: d.bytes({ length: n }) })
        return { fields: { items: d.array(item, { length: 2 }), after: d.bytes({ length: n }) } }
      }),
    ).toThrow(TypeError)
  })

  test("a struct that reads fields placed outside it makes no views", () => {
    le.obj((d) => {
      const n = d.static(d.u8)
      const inner = d.struct({ data: d.bytes({ length: n }) })
      // @ts-expect-error not a class: it has no layout of its own
      expect(() => new inner(new Uint8Array(4))).toThrow(TypeError)
      return { params: { n }, fields: { n, inner } }
    })
  })

  test("struct and union take members, not a callback", () => {
    // @ts-expect-error a callback is obj's
    expect(() => le.struct((d) => ({ x: d.u8() }))).toThrow(/use obj/)
  })
})
