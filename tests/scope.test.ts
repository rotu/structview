/**
 * @file The rules for a struct's scope: `le.struct((d) => members)`. The scope makes members whose
 *   identity the rest of the definition can use: a length field declared from what it measures,
 *   expressions over fields, constraints, and spans. A struct made inside the callback reads the
 *   fields of the scope around it. `le.struct(members)` is the same as `le.struct(() => members)`.
 *   The example is a sprite sheet: its header gives the tiles' size, and every tile is a struct
 *   whose size comes from it.
 */
import { binary, check, layout, structByteLength, update, type Expr, type Scope } from "#src/mod.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

const le = binary({ endian: "little" })

class SpriteSheet extends le.struct((d) => {
  const tile_width = d.u8()
  const tile_height = d.u8()
  const tile = d.struct({
    pixels: d.bytes({ length: d.mul(tile_width, tile_height) }), // 8-bit palette indices
  })
  const tiles = d.array(tile)
  return {
    tile_width,
    tile_height,
    count: tiles.length.u16(),
    tiles,
  }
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

  test("a length field is read-only; it is filled in from the member it measures", () => {
    const S = le.struct((d) => {
      const data = d.bytes()
      return { n: data.length.u8(), flags: d.u8(), data }
    })
    const s = new S(new Uint8Array([1, 0, 9]))
    expectTypeOf(s.n).toBeNumber()
    // @ts-expect-error read-only: it is a length field
    expect(() => (s.n = 2)).toThrow(TypeError)
    s.flags = 3
    expect(s.flags).toBe(3)
    expect(S.alloc({ data: new Uint8Array(5) }).n).toBe(5)
  })

  test("an array's length field counts its items; its byte length field counts bytes", () => {
    const S = le.struct((d) => {
      const items = d.array(le.u16)
      return { count: items.length.u8(), size: items.byteLength.u8(), items }
    })
    const s = S.alloc({ count: 3 })
    expect(s.size).toBe(6)
    expect(structByteLength(s)).toBe(2 + 6)
  })

  test("a field an expression reads is read-only", () => {
    const sheet = new SpriteSheet(sheetBytes(1, 1, [[1]]))
    // read-only because the tiles' size is read from it (not in the types yet)
    expect(() => ((sheet as { tile_width: number }).tile_width = 2)).toThrow(TypeError)
  })

  test("alloc needs the fields the layout reads, and makes a subclass's instance", () => {
    const sheet = SpriteSheet.alloc({ tile_width: 8, tile_height: 8, count: 3 })
    expect(sheet).toBeInstanceOf(SpriteSheet)
    expect(structByteLength(sheet)).toBe(4 + 3 * 64)
    // @ts-expect-error count is needed
    expect(() => SpriteSheet.alloc({ tile_width: 8, tile_height: 8 })).toThrow(TypeError)
  })

  test("a function of fields gives members reused with different fields", () => {
    function tile(d: Scope, width: Expr, height: Expr) {
      return { pixels: d.bytes({ length: d.mul(width, height) }) }
    }
    const Atlas = le.struct((d) => {
      const icon_size = d.u8()
      const sprite_width = d.u8()
      const sprite_height = d.u8()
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
      const scale = d.u8()
      const entry = d.struct((e) => {
        const name = e.bytes()
        return { name_length: name.length.u8(), name, data: e.bytes({ length: scale }) }
      })
      return { scale, entry }
    })
    const s = new S(new Uint8Array([2, 1, 0x41, 7, 8]))
    expect([...s.entry.name]).toEqual([0x41])
    expect([...s.entry.data]).toEqual([7, 8])
  })
})

describe("constraints", () => {
  const Message = le.struct((d) => {
    const start = d.const(d.u8, 0x7e)
    const body = d.bytes()
    return {
      start,
      length: body.length.u8(),
      body,
      sum: d.checksum(d.u8, (b) => b.reduce((s, x) => (s + x) & 0xff, 0), d.span(start, body)),
    }
  })

  test("alloc writes every constraint; check reports them and update writes them", () => {
    const m = Message.alloc({ body: new Uint8Array([1, 2]) })
    expect(m.start).toBe(0x7e)
    expect(m.sum).toBe(0x7e + 2 + 1 + 2)
    m.body[0] = 5
    expect(check(m, "sum")).toEqual({ actual: 0x83, expected: 0x87, ok: false })
    expect(update(m, "sum")).toBe(0x87)
    expect(check(m, "sum").ok).toBe(true)
    // @ts-expect-error read-only: update writes it
    expect(() => (m.sum = 0)).toThrow(TypeError)
    // @ts-expect-error read-only: update writes it
    expect(() => (m.start = 0)).toThrow(TypeError)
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

  test("a span is a range of members, or of byte offsets in the struct", () => {
    const S = le.struct((d) => {
      const a = d.u8()
      const b = d.u8()
      return {
        a,
        b,
        by_members: d.checksum(d.u8, (x) => x.length, d.span(a, b)),
        by_offsets: d.checksum(d.u8, (x) => x.length, d.span(0, 2)),
        by_ends: d.checksum(d.u8, (x) => x.length, d.span(a.start, b.end)),
      }
    })
    const s = S.alloc({})
    expect([update(s, "by_members"), update(s, "by_offsets"), update(s, "by_ends")]).toEqual([
      2, 2, 2,
    ])
  })

  test("expect makes a field whose value follows from others", () => {
    const S = le.struct((d) => {
      const body = d.bytes()
      const size = body.length.u8()
      return { total: d.expect(d.u8, d.add(size, 2)), size, body }
    })
    const s = S.alloc({ body: new Uint8Array(3) })
    expect(s.total).toBe(5)
    expect(check(s, "total").ok).toBe(true)
  })

  test("a span cannot include the field it constrains (for now)", () => {
    expect(() =>
      le.struct((d) => {
        const a = d.u8()
        const sum = d.checksum(d.u8, () => 0, d.span(0, 2))
        return { a, sum }
      }),
    ).toThrow(TypeError)
  })
})

describe("definition errors", () => {
  test("a field is read after it is placed", () => {
    expect(() =>
      le.struct((d) => {
        const n = d.u8()
        return { data: d.bytes({ length: n }), n }
      }),
    ).toThrow(/earlier/)
    expect(() =>
      le.struct((d) => {
        const data = d.bytes()
        return { data, n: data.length.u8() }
      }),
    ).toThrow(/earlier/)
  })

  test("a field read but never placed is an error", () => {
    expect(() => le.struct((d) => ({ data: d.bytes({ length: d.u8() }) }))).toThrow(TypeError)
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
    let leaked: Expr = 0
    le.struct((d) => {
      const n = d.u8()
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
        const n = d.u8()
        const item = d.struct({ n, data: d.bytes({ length: n }) })
        return { items: d.array(item, { length: 2 }), after: d.bytes({ length: n }) }
      }),
    ).toThrow(TypeError)
  })

  test("a struct that reads fields placed outside it makes no views", () => {
    le.struct((d) => {
      const n = d.u8()
      const inner = d.struct({ data: d.bytes({ length: n }) })
      // @ts-expect-error not a class: it has no layout of its own
      expect(() => new inner(new Uint8Array(4))).toThrow(TypeError)
      return { n, inner }
    })
  })
})
