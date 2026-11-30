import { inspect } from "node:util"

import {
  defineArray,
  defineStruct,
  f32,
  string,
  Struct,
  substruct,
  u16,
  u32,
  u8,
} from "#src/mod.ts"
import { expect, test } from "vitest"

const S = defineStruct({ x: f32(0), y: u8(4), name: string(5, 3) })
class Point extends S {
  static BYTE_LENGTH = 8
  get norm() {
    return Math.hypot(this.x, this.y)
  }
}
function point(): Point {
  const p = Point.alloc()
  p.x = 1.5
  p.y = 2
  p.name = "ab"
  return p
}

test("inspect shows a struct's fields", () => {
  expect(inspect(new Struct({ byteLength: 4 }))).toBe("Struct {}")
  // Classes from defineStruct are anonymous, so the nearest named class is Struct
  expect(inspect(new S({ byteLength: 8 }))).toBe("Struct { x: 0, y: 0, name: '' }")
  // A named subclass, with a getter of its own
  expect(inspect(point())).toBe("Point [Struct] { x: 1.5, y: 2, name: 'ab', norm: 2.5 }")
})

test("inspect shows fields named like DataView members", () => {
  const T = defineStruct({ byteLength: u32(0), constructor: u8(4) })
  const t = new T({ byteLength: 5 })
  t.byteLength = 7
  t.constructor = 9
  expect(inspect(t)).toBe("Struct { constructor: 9, byteLength: 7 }")
})

test("inspect nests structs and respects depth", () => {
  class Outer extends defineStruct({ tag: u32(0), p: substruct(Point, 4) }) {}
  const o = new Outer({ byteLength: 12 })
  o.tag = 3
  expect(inspect(o)).toBe(
    "Outer [Struct] { tag: 3, p: Point [Struct] { x: 0, y: 0, name: '', norm: 0 } }",
  )
  expect(inspect(o, { depth: 0 })).toBe("Outer [Struct] { tag: 3, p: [Point [Struct]] }")
  expect(inspect({ o }, { depth: 0 })).toBe("{ o: [Outer [Struct]] }")
})

test("inspect shows arrays of structs and of scalars as lists", () => {
  const Points = defineArray({ of: Point, byteStride: 8 })
  const points = new Points({ buffer: new ArrayBuffer(16), byteOffset: 0, byteLength: 16 })
  points.item(1).x = 4
  expect(inspect(points, { breakLength: Infinity })).toBe(
    "StructArray(2) [Struct] [ Point [Struct] { x: 0, y: 0, name: '', norm: 0 }, " +
      "Point [Struct] { x: 4, y: 0, name: '', norm: 4 } ]",
  )

  class Words extends defineArray({ of: u16 }) {}
  const words = new Words({ byteLength: 6 })
  words.set([1, 2, 3])
  expect(inspect(words)).toBe("Words(3) [Struct] [ 1, 2, 3 ]")
  expect(inspect(words, { maxArrayLength: 1 })).toBe("Words(3) [Struct] [ 1, ... 2 more items ]")
  expect(inspect(new (defineArray({ of: u8 }))({ byteLength: 0 }))).toBe(
    "ScalarArray(0) [Struct] []",
  )
})

test("inspect reads only the list items it shows", () => {
  const view = new (defineArray({ of: u8 }))({ byteLength: 1000 })
  let reads = 0
  const item = view.item.bind(view)
  view.item = (i: number) => (reads++, item(i))
  inspect(view, { maxArrayLength: 3 })
  expect(reads).toBe(3)
})

test("inspect shows a getter that throws instead of throwing", () => {
  const buffer = new ArrayBuffer(8)
  const p = new Point({ buffer })
  structuredClone(buffer, { transfer: [buffer] }) // detach the struct's buffer
  expect(inspect(p)).toMatch(/^Point \[Struct\] \{\n {2}x: \[Getter threw TypeError: .*\],/)
})
