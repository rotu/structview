/**
 * @file The rules for sizes from expressions. Realistic uses are in tests/formats/. Expressions are
 *   tuples, `[operator, ...operands]`, for now; the form may change, so tests that depend on it are
 *   kept to this file and to the definitions in tests/formats/.
 */
import { binary, layout, layoutOf, structByteLength, type BytesInfo } from "#src/mod.ts"
import { describe, expect, test } from "vitest"

const le = binary({ endian: "little" })

describe("operators", () => {
  // Kaitai's semantics: `/` and `%` on integers round toward negative infinity
  test.each([
    [["+", "a", ["*", "b", 2]], 11],
    [["*", ["+", "a", "b"], 2], 18],
    [["-", 16, "a"], 9],
    [["-", ["-", "b", "a"]], 5],
    [["/", "a", "b"], 3],
    [["%", "a", "b"], 1],
    [["+", ["/", ["-", "b", "a"], 2], 10], 7], // -5 / 2 is -3
    [["%", ["-", "b", "a"], 4], 3], // -5 % 4 is 3
    [["<<", "a", 1], 14],
    [[">>", "a", 1], 3],
    [["&", "a", 3], 3],
    [["|", "a", 8], 15],
    [["^", "a", 1], 6],
    [["?", [">", "a", "b"], "a", "b"], 7],
    [["?", ["==", "a", 7], 1, 0], 1],
  ] as const)("%j, with a = 7 and b = 2, is %i", (expression, expected) => {
    const S = le.struct({ a: le.u8, b: le.u8, data: le.bytes({ length: expression }) })
    const s = new S(new Uint8Array(2 + 32).fill(7, 0, 1).fill(2, 1, 2))
    expect(s.data.length).toBe(expected)
  })
})

describe("names", () => {
  test("a path reads a field of a nested struct", () => {
    const Head = le.struct({ kind: le.u8, n: le.u8 })
    const S = le.struct({ head: Head, data: le.bytes({ length: "head.n" }) })
    expect([...new S(new Uint8Array([1, 2, 7, 8, 9])).data]).toEqual([7, 8])
  })

  test("constants from code are numbers in the expression", () => {
    const RECORD_SIZE = 12
    const Table = le.struct({
      count: le.u16,
      records: le.bytes({ length: ["*", "count", RECORD_SIZE] }),
    })
    expect(structByteLength(new Table(new Uint8Array(40).fill(3, 0, 1)))).toBe(2 + 36)
  })

  test("a field an expression reads is read-only", () => {
    const S = le.struct({ n: le.u8, data: le.bytes({ length: ["*", "n", 2] }) })
    const s = new S(new Uint8Array([1, 0, 0]))
    // @ts-expect-error read-only: the data's length comes from it
    expect(() => (s.n = 2)).toThrow(TypeError)
  })

  test("a name that is not an earlier member is an error", () => {
    expect(() =>
      // @ts-expect-error n is not a member
      le.struct({ data: le.bytes({ length: ["*", "n", 2] }) }),
    ).toThrow(TypeError)
    expect(() => le.struct({ data: le.bytes({ length: ["*", "n", 2] }), n: le.u8 })).toThrow(
      /earlier/,
    )
  })

  test("a member's name cannot contain a dot, which would read as a path", () => {
    expect(() => le.struct({ "a.b": le.u8 })).toThrow(TypeError)
  })
})

describe("definition errors", () => {
  test("an unknown operator, or the wrong number of operands, is an error", () => {
    // @ts-expect-error not an operator
    expect(() => le.struct({ n: le.u8, data: le.bytes({ length: ["**", "n", 2] }) })).toThrow(
      TypeError,
    )
    // @ts-expect-error * takes two operands
    expect(() => le.struct({ n: le.u8, data: le.bytes({ length: ["*", "n"] }) })).toThrow(TypeError)
  })
})

describe("when the view is made", () => {
  test("a size that is negative, or not an integer, is an error", () => {
    const S = le.struct({ n: le.u8, data: le.bytes({ length: ["-", "n", 4] }) })
    expect(() => new S(new Uint8Array([2, 0, 0, 0]))).toThrow(RangeError)
    const F = le.struct({ x: le.f32, data: le.bytes({ length: ["*", "x", 2] }) })
    expect(() => new F(new Float32Array([1.25, 0, 0]))).toThrow(RangeError)
  })
})

describe("alloc", () => {
  const Table = le.struct({ count: le.u16, records: le.bytes({ length: ["*", "count", 8] }) })

  test("takes the names an expression reads", () => {
    expect(structByteLength(Table.alloc({ count: 3 }))).toBe(2 + 24)
  })

  test("works out a name from a member's bytes, where the expression is a name times a constant", () => {
    const t = Table.alloc({ records: new Uint8Array(24) })
    expect(t.count).toBe(3)
    expect(() => Table.alloc({ records: new Uint8Array(20) })).toThrow(RangeError)
  })
})

describe("layout information", () => {
  test("gives an expression as written, frozen", () => {
    const S = le.struct({ n: le.u8, data: le.bytes({ length: ["*", "n", 2] }) })
    const info = layoutOf(S[layout].members[1]!.type)
    expect(info).toMatchObject({ kind: "bytes", length: ["*", "n", 2] })
    expect(Object.isFrozen((info as BytesInfo).length)).toBe(true)
  })
})
