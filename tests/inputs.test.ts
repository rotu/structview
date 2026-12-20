/**
 * @file The rules for inputs and complete types. A struct declares inputs in its options; whoever
 *   places it binds them; only a struct with every input bound makes views. Realistic uses are in
 *   tests/formats/ (BMP rows, WAV frames). The example here is a sprite sheet: a header gives the
 *   tiles' size, and every tile is a struct whose size comes from it.
 */
import { binary, structByteLength } from "#src/mod.ts"
import { describe, expect, test } from "vitest"

const le = binary({ endian: "little" })

/** One tile of 8-bit palette indices */
class Tile extends le.struct(
  { pixels: le.bytes({ length: ["*", "width", "height"] }) },
  { inputs: { width: le.u8, height: le.u8 } },
) {}

class SpriteSheet extends le.struct({
  tile_width: le.u8,
  tile_height: le.u8,
  count: le.u16,
  tiles: le.array(Tile.with({ width: "tile_width", height: "tile_height" }), { length: "count" }),
}) {}

function sheetBytes(width: number, height: number, tiles: number[][]): Uint8Array {
  return new Uint8Array([width, height, tiles.length, 0, ...tiles.flat()])
}

describe("binding inputs", () => {
  test("the struct that places a struct binds its inputs", () => {
    const sheet = new SpriteSheet(
      sheetBytes(2, 2, [
        [1, 2, 3, 4],
        [5, 6, 7, 8],
      ]),
    )
    expect(sheet.tiles.length).toBe(2)
    expect([...sheet.tiles.item(1).pixels]).toEqual([5, 6, 7, 8])
    expect(sheet.tiles.item(0).width).toBe(2)
    expect(structByteLength(sheet)).toBe(4 + 8)
  })

  test("an input binds to an earlier member, a path, an expression, or a constant", () => {
    const S = le.struct({
      head: le.struct({ size: le.u8 }),
      n: le.u8,
      a: Tile.with({ width: "n", height: 1 }),
      b: Tile.with({ width: "head.size", height: 1 }),
      c: Tile.with({ width: ["+", "n", 1], height: 1 }),
    })
    const s = new S(new Uint8Array([3, 2, 10, 11, 20, 21, 22, 30, 31, 32]))
    expect([...s.a.pixels]).toEqual([10, 11])
    expect([...s.b.pixels]).toEqual([20, 21, 22])
    expect([...s.c.pixels]).toEqual([30, 31, 32])
  })

  test("a member an input is bound to is read-only", () => {
    const sheet = new SpriteSheet(sheetBytes(1, 1, [[1]]))
    // @ts-expect-error read-only: the tiles' size comes from it
    expect(() => (sheet.tile_width = 2)).toThrow(TypeError)
  })

  test("a struct can pass its own input on to a struct it holds", () => {
    const Strip = le.struct(
      { tiles: le.array(Tile.with({ width: "size", height: "size" }), { length: 2 }) },
      { inputs: { size: le.u8 } },
    )
    const strip = new (Strip.with({ size: 2 }))(new Uint8Array(8).map((_, i) => i))
    expect([...strip.tiles.item(1).pixels]).toEqual([4, 5, 6, 7])
  })

  test("binding some inputs leaves the rest open", () => {
    const Wide = Tile.with({ width: 8 })
    // @ts-expect-error height is not bound
    expect(() => new Wide(new Uint8Array(16))).toThrow(TypeError)
    const Tile8x2 = Wide.with({ height: 2 })
    expect(new Tile8x2(new Uint8Array(16)).pixels.length).toBe(16)
  })
})

describe("complete types", () => {
  test("a struct with an input not bound makes no views", () => {
    // @ts-expect-error width and height are not bound
    expect(() => new Tile(new Uint8Array(4))).toThrow(TypeError)
    // @ts-expect-error width and height are not bound
    expect(() => Tile.alloc()).toThrow(TypeError)
  })

  test("placing a struct without binding its inputs is an error", () => {
    expect(() =>
      // @ts-expect-error width and height are not bound
      le.struct({ tile: Tile }),
    ).toThrow(/width/)
  })

  test("binding to a name that is not an earlier member is an error", () => {
    expect(() =>
      // @ts-expect-error nope is not a member
      le.struct({ tile: Tile.with({ width: "nope", height: 1 }) }),
    ).toThrow(TypeError)
    expect(() => le.struct({ tile: Tile.with({ width: "n", height: 1 }), n: le.u8 })).toThrow(
      /earlier/,
    )
  })

  test("binding a name that is not an input is an error", () => {
    // @ts-expect-error depth is not an input
    expect(() => Tile.with({ width: 1, height: 1, depth: 1 })).toThrow(TypeError)
  })

  test("an input cannot have a member's name", () => {
    expect(() => le.struct({ n: le.u8 }, { inputs: { n: le.u8 } })).toThrow(TypeError)
  })

  test("a struct with every input bound is a subclass of the struct", () => {
    const Tile2x2 = Tile.with({ width: 2, height: 2 })
    const tile = Tile2x2.alloc()
    expect(tile).toBeInstanceOf(Tile)
    expect(tile.height).toBe(2)
    expect(structByteLength(tile)).toBe(4)
  })
})
