/**
 * @file The rules for calcs: sizes worked out by a JavaScript function from fields of a struct's
 *   scope, `d.calc([fields], (...values) => size)`. The scope sees which fields a calc reads, so
 *   the rules for any size hold: they are read-only, and placed before what they size. Realistic
 *   uses are in tests/formats/.
 */
import { binary, layout, layoutOf, structByteLength } from "#src/mod.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

const le = binary({ endian: "little" })

describe("calcs", () => {
  test("a calc's function gets the values of the fields it reads, in order", () => {
    const S = le.struct((d) => {
      const rows = d.static(d.u8)
      const columns = d.static(d.u8)
      return { rows, columns, cells: d.bytes({ length: d.calc([rows, columns], (r, c) => r * c) }) }
    })
    const s = new S(new Uint8Array([2, 3, 1, 2, 3, 4, 5, 6]))
    expect([...s.cells]).toEqual([1, 2, 3, 4, 5, 6])
    expect(structByteLength(s)).toBe(2 + 6)
  })

  test("its parameters are typed from the fields: bigint for a 64-bit field", () => {
    le.struct((d) => {
      const n = d.static(d.u16)
      const big = d.static(d.u64)
      return {
        n,
        big,
        data: d.bytes({
          length: d.calc([n, big], (a, b) => {
            expectTypeOf(a).toBeNumber()
            expectTypeOf(b).toEqualTypeOf<bigint>()
            return a + Number(b)
          }),
        }),
      }
    })
  })

  test("constants from code are closed over", () => {
    const RECORD_SIZE = 12
    const Table = le.struct((d) => {
      const count = d.static(d.u16)
      return { count, records: d.bytes({ length: d.calc([count], (n) => n * RECORD_SIZE) }) }
    })
    expect(structByteLength(new Table(new Uint8Array(2 + 36).fill(3, 0, 1)))).toBe(2 + 36)
  })

  test("a calc made once can be read by several members, and by other calcs", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      const twice = d.calc([n], (x) => x * 2)
      return {
        n,
        a: d.bytes({ length: twice }),
        b: d.bytes({ length: d.calc([twice], (x) => x + 1) }),
      }
    })
    expect(structByteLength(new S(new Uint8Array(6).fill(1, 0, 1)))).toBe(1 + 2 + 3)
  })
})

describe("when the view is made", () => {
  test("a size that is negative, or not an integer, is an error", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      return { n, data: d.bytes({ length: d.calc([n], (x) => x - 4) }) }
    })
    expect(() => new S(new Uint8Array([2, 0, 0, 0]))).toThrow(RangeError)
    const F = le.struct((d) => {
      const x = d.static(d.f32)
      return { x, data: d.bytes({ length: d.calc([x], (v) => v * 2) }) }
    })
    expect(() => new F(new Float32Array([1.25, 0, 0]))).toThrow(RangeError)
  })
})

describe("alloc", () => {
  test("works out a static field a size, a position, a stride, or the struct's size is", () => {
    const S = le.struct((d) => {
      const total = d.static(d.u16)
      const at = d.static(d.u8)
      const stride = d.static(d.u8)
      const count = d.static(d.u8)
      d.byteLength(total)
      return {
        total,
        at,
        stride,
        count,
        items: d.abs(at, d.array(d.u16, { length: count, byteStride: stride })),
        tail: d.bytes(),
      }
    })
    const s = S.alloc({ items: [1, 2, 3], tail: new Uint8Array([9]) })
    expect([s.total, s.at, s.stride, s.count]).toEqual([12, 5, 2, 3])
    expect([...s.items, ...s.tail]).toEqual([1, 2, 3, 9])
  })

  test("needs a field a calc reads: a calc only works forward", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      return { n, data: d.bytes({ length: d.calc([n], (x) => x * 2) }) }
    })
    expect(() => S.alloc({ data: new Uint8Array(4) })).toThrow(/alloc needs a value for n/)
    expect(structByteLength(S.alloc({ n: 2 }))).toBe(1 + 4)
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
  test("gives a calc by the fields it reads in the end; its function is opaque", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      const m = d.static(d.u8)
      const twice = d.calc([n], (x) => x * 2)
      return { n, m, data: d.bytes({ length: d.calc([twice, m], (a, b) => a + b) }) }
    })
    const info = layoutOf(S[layout].members[2]!.type)
    expect(info).toMatchObject({ kind: "bytes", length: { kind: "calc", reads: ["n", "m"] } })
  })

  test("gives a field that sets a size directly by name", () => {
    const S = le.struct((d) => {
      const n = d.static(d.u8)
      return { n, data: d.bytes({ length: n }) }
    })
    expect(layoutOf(S[layout].members[1]!.type)).toMatchObject({ kind: "bytes", length: "n" })
  })
})
