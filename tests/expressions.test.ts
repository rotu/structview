/**
 * @file The rules for expressions: functions of a struct's scope over its fields and numbers.
 *   Realistic uses are in tests/formats/.
 */
import { binary, layout, layoutOf, structByteLength, type Expr, type Scope } from "#src/mod.ts"
import { describe, expect, test } from "vitest"

const le = binary({ endian: "little" })

describe("operators", () => {
  // Kaitai's semantics: `/` and `%` on integers round toward negative infinity
  test.each<[string, (d: Scope, a: Expr, b: Expr) => Expr, number]>([
    ["a + b * 2", (d, a, b) => d.add(a, d.mul(b, 2)), 11],
    ["(a + b) * 2", (d, a, b) => d.mul(d.add(a, b), 2), 18],
    ["16 - a", (d, a) => d.sub(16, a), 9],
    ["-(b - a)", (d, a, b) => d.neg(d.sub(b, a)), 5],
    ["a / b", (d, a, b) => d.div(a, b), 3],
    ["a % b", (d, a, b) => d.mod(a, b), 1],
    ["(b - a) / 2 + 10, where -5 / 2 is -3", (d, a, b) => d.add(d.div(d.sub(b, a), 2), 10), 7],
    ["(b - a) % 4, where -5 % 4 is 3", (d, a, b) => d.mod(d.sub(b, a), 4), 3],
    ["a << 1", (d, a) => d.shl(a, 1), 14],
    ["a >> 1", (d, a) => d.shr(a, 1), 3],
    ["a & 3", (d, a) => d.bitAnd(a, 3), 3],
    ["a | 8", (d, a) => d.bitOr(a, 8), 15],
    ["a ^ 1", (d, a) => d.bitXor(a, 1), 6],
    ["a > b ? a : b", (d, a, b) => d.cond(d.gt(a, b), a, b), 7],
    ["a == 7 ? 1 : 0", (d, a) => d.cond(d.eq(a, 7), 1, 0), 1],
  ])("%s, with a = 7 and b = 2", (_, expression, expected) => {
    const S = le.struct((d) => {
      const a = d.static(d.u8)
      const b = d.static(d.u8)
      return { a, b, data: d.bytes({ length: expression(d, a, b) }) }
    })
    const s = new S(new Uint8Array(2 + 32).fill(7, 0, 1).fill(2, 1, 2))
    expect(s.data.length).toBe(expected)
  })
})

describe("values", () => {
  test("constants from code are numbers in an expression", () => {
    const RECORD_SIZE = 12
    const Table = le.struct((d) => {
      const count = d.static(d.u16)
      return { count, records: d.bytes({ length: d.mul(count, RECORD_SIZE) }) }
    })
    expect(structByteLength(new Table(new Uint8Array(40).fill(3, 0, 1)))).toBe(2 + 36)
  })

  test("an expression made once can be read by several members", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      const twice = d.mul(n, 2)
      return { n, a: d.bytes({ length: twice }), b: d.bytes({ length: twice }) }
    })
    expect(structByteLength(new S(new Uint8Array([1, 0, 0, 0, 0])))).toBe(5)
  })
})

describe("when the view is made", () => {
  test("a size that is negative, or not an integer, is an error", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      return { n, data: d.bytes({ length: d.sub(n, 4) }) }
    })
    expect(() => new S(new Uint8Array([2, 0, 0, 0]))).toThrow(RangeError)
    const F = le.struct((d) => {
      const x = d.static(d.f32)
      return { x, data: d.bytes({ length: d.mul(x, 2) }) }
    })
    expect(() => new F(new Float32Array([1.25, 0, 0]))).toThrow(RangeError)
  })
})

describe("layout information", () => {
  test("gives an expression as data: the operator, then the operands, members by name", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      return { n, data: d.bytes({ length: d.mul(d.add(n, 1), 2) }) }
    })
    const info = layoutOf(S[layout].members[1]!.type)
    expect(info).toMatchObject({ kind: "bytes", length: ["*", ["+", "n", 1], 2] })
  })
})
