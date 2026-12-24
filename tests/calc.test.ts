/**
 * @file The rules for calcs: sizes worked out by a JavaScript function from fields and params of a
 *   struct's scope, `d.calc([inputs], (...values) => size)`. The scope sees what a calc reads, so
 *   the rules for any size hold: its fields are read-only, placed before what they size, and in
 *   params. Realistic uses are in tests/formats/.
 */
import { binary, layout, layoutOf, structByteLength, alloc, view } from "#src/mod.ts"
import { describe, expect, expectTypeOf, test } from "vitest"

const le = binary({ endian: "little" })

describe("calcs", () => {
  test("a calc's function gets the values of the fields it reads, in order", () => {
    const S = le.obj((d) => {
      const rows = d.static(d.u8)
      const columns = d.static(d.u8)
      return {
        params: { rows, columns },
        fields: {
          rows,
          columns,
          cells: d.bytes({ length: d.calc([rows, columns], (r, c) => r * c) }),
        },
      }
    })
    const s = view(S, new Uint8Array([2, 3, 1, 2, 3, 4, 5, 6]))
    expect([...s.cells]).toEqual([1, 2, 3, 4, 5, 6])
    expect(structByteLength(s)).toBe(2 + 6)
  })

  test("its parameters are typed from the fields: bigint for a 64-bit field", () => {
    le.obj((d) => {
      const n = d.static(d.u16)
      const big = d.static(d.u64)
      return {
        params: { n, big },
        fields: {
          n,
          big,
          data: d.bytes({
            length: d.calc([n, big], (a, b) => {
              expectTypeOf(a).toBeNumber()
              expectTypeOf(b).toEqualTypeOf<bigint>()
              return a + Number(b)
            }),
          }),
        },
      }
    })
  })

  test("constants from code are closed over", () => {
    const RECORD_SIZE = 12
    const Table = le.obj((d) => {
      const count = d.static(d.u16)
      return {
        params: { count },
        fields: { count, records: d.bytes({ length: d.calc([count], (n) => n * RECORD_SIZE) }) },
      }
    })
    expect(structByteLength(view(Table, new Uint8Array(2 + 36).fill(3, 0, 1)))).toBe(2 + 36)
  })

  test("a calc made once can be read by several members, and by other calcs", () => {
    const S = le.obj((d) => {
      const n = d.static(d.u8)
      const twice = d.calc([n], (x) => x * 2)
      return {
        params: { n },
        fields: {
          n,
          a: d.bytes({ length: twice }),
          b: d.bytes({ length: d.calc([twice], (x) => x + 1) }),
        },
      }
    })
    expect(structByteLength(view(S, new Uint8Array(6).fill(1, 0, 1)))).toBe(1 + 2 + 3)
  })

  test("a calc reads params too", () => {
    const S = le.obj((d) => {
      const n = d.param()
      return {
        params: { n },
        fields: { data: d.bytes({ length: d.calc([n], (x) => x * 2) }) },
      }
    })
    expect(view(S, new Uint8Array(4), { n: 2 }).data.length).toBe(4)
    expect(alloc(S, { n: 3 }).data.length).toBe(6)
  })
})

describe("when the view is made", () => {
  test("a size that is negative, or not an integer, is an error", () => {
    const S = le.obj((d) => {
      const n = d.static(d.u8)
      return { params: { n }, fields: { n, data: d.bytes({ length: d.calc([n], (x) => x - 4) }) } }
    })
    expect(() => view(S, new Uint8Array([2, 0, 0, 0]))).toThrow(RangeError)
    const F = le.obj((d) => {
      const x = d.static(d.f32)
      return { params: { x }, fields: { x, data: d.bytes({ length: d.calc([x], (v) => v * 2) }) } }
    })
    expect(() => view(F, new Float32Array([1.25, 0, 0]))).toThrow(RangeError)
  })
})

describe("alloc", () => {
  test("takes the fields a calc reads as params, and runs it forward", () => {
    const S = le.obj((d) => {
      const n = d.static(d.u8)
      return { params: { n }, fields: { n, data: d.bytes({ length: d.calc([n], (x) => x * 2) }) } }
    })
    const s = alloc(S, { n: 2 })
    expect(structByteLength(s)).toBe(1 + 4)
    expect(s.n).toBe(2)
  })

  test("a field that a calc reads must be in params", () => {
    expect(() =>
      le.obj((d) => {
        const n = d.static(d.u8)
        return { fields: { n, data: d.bytes({ length: d.calc([n], (x) => x * 2) }) } }
      }),
    ).toThrow(/reads n, which the outermost obj's params do not list/)
  })
})

describe("layout information", () => {
  test("gives a calc by the fields and params it reads in the end; its function is opaque", () => {
    const S = le.obj((d) => {
      const n = d.static(d.u8)
      const m = d.static(d.u8)
      const k = d.param()
      const twice = d.calc([n], (x) => x * 2)
      return {
        params: { n, m, k },
        fields: { n, m, data: d.bytes({ length: d.calc([twice, m, k], (a, b, c) => a + b + c) }) },
      }
    })
    const info = layoutOf(S[layout].members[2]!.type)
    expect(info).toMatchObject({
      kind: "bytes",
      length: { kind: "calc", reads: ["n", "m", { kind: "param", name: "k" }] },
    })
  })

  test("gives a field or a param that sets a size directly", () => {
    const S = le.obj((d) => {
      const n = d.static(d.u8)
      const k = d.param()
      return {
        params: { n, k },
        fields: { n, data: d.bytes({ length: n }), more: d.bytes({ length: k }) },
      }
    })
    expect(layoutOf(S[layout].members[1]!.type)).toMatchObject({ kind: "bytes", length: "n" })
    expect(layoutOf(S[layout].members[2]!.type)).toMatchObject({
      kind: "bytes",
      length: { kind: "param", name: "k" },
    })
    expect(S[layout].params).toEqual({ n: "n", k: { kind: "param", name: "k" } })
  })
})
