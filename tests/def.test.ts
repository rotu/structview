/**
 * @file The rules for `def` and handles. A handle declares a field the layout reads; it is placed
 *   by its key in a struct of the same `def`, and read by members after it, in that struct or in a
 *   struct inside it. The example is a sprite sheet: its header gives the tiles' size, and every
 *   tile is a struct whose size comes from it.
 */
import { binary, layout, structByteLength, type Expr, type Scope } from "#src/mod.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

const le = binary({ endian: "little" })

class SpriteSheet extends le.def((d) => {
  const tile_width = d.u8()
  const tile_height = d.u8()
  const count = d.u16()

  const Tile = d.struct({
    pixels: le.bytes({ length: d.mul(tile_width, tile_height) }), // 8-bit palette indices
  })

  return d.struct({
    tile_width,
    tile_height,
    count,
    tiles: le.array(Tile, { length: count }),
  })
}) {
  /** The palette index of a pixel */
  pixel(tile: number, x: number, y: number): number {
    return this.tiles.item(tile).pixels[y * this.tile_width + x]!
  }
}

function sheetBytes(width: number, height: number, tiles: number[][]): Uint8Array {
  return new Uint8Array([width, height, tiles.length, 0, ...tiles.flat()])
}

describe("a def", () => {
  test("gives the class of the struct it returns", () => {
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

  test("a field declared with a handle is read-only; one declared with a type is writable", () => {
    const S = le.def((d) => {
      const n = d.u8()
      return d.struct({ n, flags: le.u8, data: le.bytes({ length: n }) })
    })
    const s = new S(new Uint8Array([1, 0, 9]))
    expectTypeOf(s.n).toBeNumber()
    // @ts-expect-error read-only: it is a handle
    expect(() => (s.n = 2)).toThrow(TypeError)
    s.flags = 3
    expect(s.flags).toBe(3)
  })

  test("alloc needs every handle's value, and makes a subclass's instance", () => {
    const sheet = SpriteSheet.alloc({ tile_width: 8, tile_height: 8, count: 3 })
    expect(sheet).toBeInstanceOf(SpriteSheet)
    expect(structByteLength(sheet)).toBe(4 + 3 * 64)
    // @ts-expect-error count is needed
    expect(() => SpriteSheet.alloc({ tile_width: 8, tile_height: 8 })).toThrow(TypeError)
  })

  test("a function of handles is a type reused with different ones", () => {
    function tile(d: Scope, width: Expr, height: Expr) {
      return d.struct({ pixels: le.bytes({ length: d.mul(width, height) }) })
    }
    const Atlas = le.def((d) => {
      const icon_size = d.u8()
      const sprite_width = d.u8()
      const sprite_height = d.u8()
      return d.struct({
        icon_size,
        sprite_width,
        sprite_height,
        icon: tile(d, icon_size, icon_size),
        sprite: tile(d, sprite_width, sprite_height),
      })
    })
    const atlas = new Atlas(new Uint8Array([1, 2, 3, 0xa, 1, 2, 3, 4, 5, 6]))
    expect([...atlas.icon.pixels]).toEqual([0xa])
    expect(atlas.sprite.pixels.length).toBe(6)
  })

  test("a struct with no handles needs no def", () => {
    const Point = le.struct({ x: le.f32, y: le.f32 })
    expect(Point[layout].byteLength).toBe(8)
  })
})

describe("definition errors", () => {
  test("a handle is read after it is placed", () => {
    expect(() =>
      le.def((d) => {
        const n = d.u8()
        return d.struct({ data: le.bytes({ length: n }), n })
      }),
    ).toThrow(/earlier/)
  })

  test("a handle read but never placed is an error", () => {
    expect(() =>
      le.def((d) => {
        const n = d.u8()
        return d.struct({ data: le.bytes({ length: n }) })
      }),
    ).toThrow(TypeError)
  })

  test("a handle is placed once", () => {
    expect(() =>
      le.def((d) => {
        const n = d.u8()
        return d.struct({ n, again: d.struct({ n }) })
      }),
    ).toThrow(TypeError)
  })

  test("a handle belongs to its def", () => {
    let leaked: Expr = 0
    le.def((d) => {
      const n = d.u8()
      leaked = n
      return d.struct({ n })
    })
    expect(() =>
      le.def((d) => {
        const n = d.u8()
        return d.struct({ n, data: le.bytes({ length: leaked }) })
      }),
    ).toThrow(TypeError)
  })

  test("a handle in an array's item is read only within that item", () => {
    expect(() =>
      le.def((d) => {
        const n = d.u8()
        const Item = d.struct({ n, data: le.bytes({ length: n }) })
        return d.struct({ items: le.array(Item, { length: 2 }), after: le.bytes({ length: n }) })
      }),
    ).toThrow(TypeError)
  })

  test("a struct that reads handles placed outside it makes no views", () => {
    le.def((d) => {
      const n = d.u8()
      const Inner = d.struct({ data: le.bytes({ length: n }) })
      // @ts-expect-error not a class: it has no layout of its own
      expect(() => new Inner(new Uint8Array(4))).toThrow(TypeError)
      return d.struct({ n, inner: Inner })
    })
  })
})
