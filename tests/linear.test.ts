/**
 * @file The rules for `d.linear(modulus, coefficients, values)`: the sum of each coefficient times
 *   its value, and with a modulus, its remainder from 0 up to the modulus. It is the one way a size
 *   or a position works something out, so the rules for any size hold: it reads read-only fields,
 *   placed before what it sizes. A coefficient is known when it is worked out, so the value is
 *   linear in its values, and `alloc` solves it for a field it was not given. Realistic uses are in
 *   tests/formats/.
 */
import { binary, layout, layoutOf, structByteLength, structBytes, type Input } from "#src/mod.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

const le = binary({ endian: "little" })

describe("d.linear in a view", () => {
  test("sums each coefficient times its value: a coefficient may be a field read before", () => {
    const S = le.struct((d) => {
      const rows = d.static(d.u8)
      const columns = d.static(d.u8)
      return { rows, columns, cells: d.bytes({ length: d.linear(undefined, [rows], [columns]) }) }
    })
    const s = new S(new Uint8Array([2, 3, 1, 2, 3, 4, 5, 6]))
    expect([...s.cells]).toEqual([1, 2, 3, 4, 5, 6])
    expect(structByteLength(s)).toBe(2 + 6)
  })

  test("a number among the values adds its coefficient", () => {
    const S = le.struct((d) => {
      const words = d.static(d.u8)
      // 4·words − 4: the bytes after a header of `words` 32-bit words, this one included
      return { words, rest: d.bytes({ length: d.linear(undefined, [4, -4], [words, 1]) }) }
    })
    expect(structByteLength(new S(new Uint8Array(1 + 8).fill(3, 0, 1)))).toBe(1 + 8)
  })

  test("with a modulus, it is the remainder: padding to a multiple of 4", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      const body = d.bytes({ length: n })
      return { n, body, padding: d.bytes({ length: d.linear(4, [-1], [d.end(body)]) }) }
    })
    for (const n of [0, 1, 2, 3, 7]) {
      const bytes = new Uint8Array(32).fill(n, 0, 1)
      const s = S.prefix(bytes)
      expect(structByteLength(s) % 4).toBe(0)
      expect(s.padding.length).toBeLessThan(4)
    }
  })

  test("values may be d.linear too, and one may be read by several members", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      const twice = d.linear(undefined, [2], [n])
      return {
        n,
        a: d.bytes({ length: twice }),
        b: d.bytes({ length: d.linear(undefined, [1, 1], [twice, 1]) }),
      }
    })
    expect(structByteLength(new S(new Uint8Array(6).fill(1, 0, 1)))).toBe(1 + 2 + 3)
  })

  test("a size that is negative, or not an integer, is an error", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      return { n, data: d.bytes({ length: d.linear(undefined, [1, -4], [n, 1]) }) }
    })
    expect(() => new S(new Uint8Array([2, 0, 0, 0]))).toThrow(RangeError)
    const F = le.struct((d) => {
      const x = d.static(d.f32)
      return { x, data: d.bytes({ length: d.linear(undefined, [2], [x]) }) }
    })
    expect(() => new F(new Float32Array([1.25, 0, 0]))).toThrow(RangeError)
  })

  test("it is a bigint if it reads one, and a constraint on a 64-bit field works in bigints", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u64)
      const sum = d.linear(undefined, [1, 1], [n, 1])
      expectTypeOf(sum).toEqualTypeOf<Input<bigint, true>>()
      return { n, next: d.expect(d.u64, sum) }
    })
    const s = S.alloc({ n: 41n })
    expect(s.next).toBe(0n)
  })

  test("takes a coefficient for each value, and a positive modulus", () => {
    expect(() =>
      le.struct((d) => ({ a: d.bytes({ length: d.linear(undefined, [1, 2], [3]) }) })),
    ).toThrow(TypeError)
    expect(() => le.struct((d) => ({ a: d.bytes({ length: d.linear(0, [1], [3]) }) }))).toThrow(
      RangeError,
    )
  })

  test("of numbers alone, it is fixed", () => {
    const S = le.struct((d) => ({ a: d.bytes({ length: d.linear(8, [3], [7]) }), b: d.u8() }))
    expect(S[layout].byteLength).toBe(5 + 1)
    expect(S[layout].members[1]!.byteOffset).toBe(5)
  })
})

describe("alloc solves d.linear for a field it was not given", () => {
  test("a length field from the bytes it measures", () => {
    const S = le.struct((d) => {
      const words = d.static(d.u8)
      return { words, rest: d.bytes({ length: d.linear(undefined, [4, -4], [words, 1]) }) }
    })
    const s = S.alloc({ rest: new Uint8Array(8) })
    expect(s.words).toBe(3)
    expect(() => S.alloc({ rest: new Uint8Array(7) })).toThrow(RangeError)
  })

  test("a field read modulo a number, if the field holds no more values than the modulus", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      return { n, data: d.bytes({ length: d.linear(256, [1], [n]) }) }
    })
    expect(S.alloc({ data: new Uint8Array(5) }).n).toBe(5)
    const T = le.struct((d) => {
      const nibbles = d.static(d.u8)
      return { nibbles, data: d.bytes({ length: d.linear(16, [1], [nibbles]) }) }
    })
    // Only its low nibble follows from the size: the other must be given
    expect(() => T.alloc({ data: new Uint8Array(5) })).toThrow(/only modulo 16/)
    expect(T.alloc({ nibbles: 0x45, data: new Uint8Array(5) }).nibbles).toBe(0x45)
  })

  test("the struct's size, from the space its members take", () => {
    const S = le.struct((d) => {
      const total = d.static(d.u16)
      d.byteLength(total)
      return { total, kind: d.u8(), body: d.bytes() }
    })
    const s = S.alloc({ body: new Uint8Array([1, 2, 3]) })
    expect(s.total).toBe(2 + 1 + 3)
    expect([...structBytes(s)]).toEqual([6, 0, 0, 1, 2, 3])
  })

  test("a position, from where the member would go after the one before it", () => {
    const S = le.struct((d) => {
      const at = d.static(d.u8)
      return { at, reserved: d.u8(), body: d.abs(at, d.u16()) }
    })
    expect(S.alloc({}).at).toBe(2)
    expect(structByteLength(S.alloc({ at: 4 }))).toBe(6)
  })

  test("a stride, from the items' size", () => {
    const S = le.struct((d) => {
      const stride = d.static(d.u8)
      const count = d.static(d.u8)
      return { stride, count, items: d.array(d.u16, { length: count, byteStride: stride }) }
    })
    const s = S.alloc({ items: [1, 2, 3] })
    expect([s.stride, s.count, [...s.items]]).toEqual([2, 3, [1, 2, 3]])
  })

  test("one field at most, and not one a coefficient reads", () => {
    const S = le.struct((d) => {
      const rows = d.static(d.u8)
      const columns = d.static(d.u8)
      return { rows, columns, cells: d.bytes({ length: d.linear(undefined, [rows], [columns]) }) }
    })
    expect(S.alloc({ rows: 2, cells: new Uint8Array(6) }).columns).toBe(3)
    expect(() => S.alloc({ columns: 2, cells: new Uint8Array(6) })).toThrow(/coefficient/)
    expect(() => S.alloc({ cells: new Uint8Array(6) })).toThrow(TypeError)
    expect(() => S.alloc({ rows: 4, cells: new Uint8Array(6) })).toThrow(RangeError)
  })

  test("a field without a value to solve from is needed", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      return { n, data: d.bytes({ length: n }) }
    })
    expect(() => S.alloc({})).toThrow(/alloc needs a value for n/)
  })

  test("the value worked out must fit the field", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      return { n, data: d.bytes({ length: n }) }
    })
    expect(() => S.alloc({ data: new Uint8Array(300) })).toThrow(RangeError)
  })
})

describe("layout information", () => {
  test("gives d.linear by its modulus, coefficients, and values", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      const m = d.static(d.u8)
      const twice = d.linear(undefined, [2], [n])
      return { n, m, data: d.bytes({ length: d.linear(4, [1, m], [twice, d.space]) }) }
    })
    expect(layoutOf(S[layout].members[2]!.type)).toMatchObject({
      kind: "bytes",
      length: {
        kind: "linear",
        modulus: 4,
        coefficients: [1, "m"],
        values: [
          { kind: "linear", modulus: undefined, coefficients: [2], values: ["n"] },
          { kind: "space", of: "" },
        ],
      },
    })
  })

  test("gives a field that sets a size directly by name", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      return { n, data: d.bytes({ length: n }) }
    })
    expect(layoutOf(S[layout].members[1]!.type)).toMatchObject({ kind: "bytes", length: "n" })
  })
})
