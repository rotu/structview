/**
 * @file The rules for a struct's scope: `le.struct((d) => members)`. The scope makes members whose
 *   identity the rest of the definition can use: static fields that sizes and positions read,
 *   calcs, constraints, spans, unions that place members, and refs to members placed elsewhere. A
 *   struct made inside the callback reads the fields of the scope around it. `le.struct(members)`
 *   is the same as `le.struct(() => members)`. The example is a sprite sheet: its header gives the
 *   tiles' size, and every tile is a struct whose size comes from it.
 */
import {
  binary,
  check,
  layout,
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
    // @ts-expect-error count is needed
    expect(() => SpriteSheet.alloc({ tile_width: 8, tile_height: 8 })).toThrow(TypeError)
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

describe("unions and refs", () => {
  // A file whose header says where its table starts; whatever lies between is not read
  const File = le.struct((d) => {
    const table_offset = d.static(d.u16)
    const table = d.array(le.u16, { length: 2 })
    d.union((u) => {
      u.at(table_offset, table)
    })
    return { table_offset, name: d.bytes({ length: 4 }), table: d.ref(table) }
  })
  const fileBytes = new Uint8Array([8, 0, 0x61, 0x62, 0x63, 0x64, 0xff, 0xff, 1, 0, 2, 0])

  test("a union places members at offsets; the struct places the others in order", () => {
    const f = new File(fileBytes)
    expect([...f.name]).toEqual([0x61, 0x62, 0x63, 0x64])
    expect([...f.table]).toEqual([1, 2])
    expect(structByteLength(f)).toBe(12)
    expect(File.alloc({ table_offset: 6 }).table.length).toBe(2)
  })

  test("a member after one the union placed follows it", () => {
    const S = le.struct((d) => {
      const at = d.static(d.u8)
      const a = d.u8()
      d.union((u) => u.at(at, a))
      return { at, a: d.ref(a), b: d.u8() }
    })
    const s = new S(new Uint8Array([3, 0, 0, 7, 9]))
    expect([s.a, s.b]).toEqual([7, 9])
  })

  test("several members at one offset are placed in order from it; members may overlap", () => {
    const S = le.struct((d) => {
      const x = d.u16()
      const y = d.u16()
      const both = d.u32()
      d.union((u) => {
        u.at(0, x, y)
        u.at(0, both)
      })
      return { x: d.ref(x), y: d.ref(y), both: d.ref(both) }
    })
    const s = new S(new Uint8Array([1, 0, 2, 0]))
    expect([s.x, s.y, s.both]).toEqual([1, 2, 0x00020001])
    expect(S[layout].byteLength).toBe(4)
  })

  test("a ref exposes a field placed in a nested struct", () => {
    const S = le.struct((d) => {
      const version = d.u8()
      return { header: d.struct({ magic: d.u8(), version }), version: d.ref(version) }
    })
    const s = new S(new Uint8Array([0x7f, 3]))
    expect(s.version).toBe(3)
    s.version = 4
    expect(s.header.version).toBe(4)
  })

  test("a position reads only read-only fields", () => {
    expect(() =>
      le.struct((d) => {
        const at = d.u8()
        const a = d.u8()
        // @ts-expect-error a position cannot read a writable field
        d.union((u) => u.at(at, a))
        return { at, a: d.ref(a) }
      }),
    ).toThrow(TypeError)
  })

  test("layout information gives where a union placed a member", () => {
    const table = File[layout].members.find((m) => m.name === "table")
    expect(table).toMatchObject({ byteOffset: undefined, at: "table_offset", ref: true })
  })
})

describe("constraints", () => {
  const sum8 = (bytes: Uint8Array) => bytes.reduce((s, x) => (s + x) & 0xff, 0)

  const Message = le.struct((d) => {
    const start = d.const(d.u8, 0x7e)
    const length = d.static(d.u8)
    const body = d.bytes({ length })
    return { start, length, body, sum: d.checksum(d.u8, sum8, d.span(start, body)) }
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
      const header = d.struct((h) => ({ kind: h.u8(), header_sum: h.checksum(h.u8, sum8) }))
      const body = d.bytes({ length: 2 })
      return { header, body, frame_sum: d.checksum(d.u8, sum8, d.span(header, body)) }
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
      return { a, b, sum: d.checksum(d.u8, (x) => x[0]! + x[1]!, d.span(a, b)) }
    })
    const s = S.alloc({ a: 1, b: 2 })
    s.a = 3
    expect(update(s, "sum")).toBe(5)
  })

  test("a span's ends are members or byte offsets in the struct", () => {
    const S = le.struct((d) => {
      const a = d.u8()
      const b = d.u8()
      return {
        a,
        b,
        by_members: d.checksum(d.u8, (x) => x.length, d.span(a, b)),
        by_offsets: d.checksum(d.u8, (x) => x.length, d.span(0, 2)),
        mixed: d.checksum(d.u8, (x) => x.length, d.span(1, b)),
      }
    })
    const s = update(S.alloc())
    expect([s.by_members, s.by_offsets, s.mixed]).toEqual([2, 2, 1])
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
      return { a, sum: d.checksum(d.u8, sum8, d.span(a, a)) }
    })
    const B = le.struct((d) => {
      const a = d.u8()
      return { a, sum: d.expect(d.u8, d.calc([d.span(a, a)], sum8)) }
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
    expect(() =>
      le.struct((d) => {
        const a = d.u8()
        d.union((u) => u.at(1, a))
        return { a } // placed by the union: name it with d.ref(a)
      }),
    ).toThrow(TypeError)
  })

  test("a ref to a member placed nowhere is an error", () => {
    expect(() =>
      le.struct((d) => {
        const a = d.u8()
        return { a: d.ref(a) }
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
