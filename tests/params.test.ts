/**
 * @file A definition's params: what a struct needs to be read or made. An obj lists them, by name,
 *   among what its callback returns, so their names come from the definition. A param is one of:
 *
 *   - `d.param()`: a value from where the struct is used, which both reading and `alloc` need
 *   - a read-only field that the layout reads: read from the bytes, and given to `alloc`, which
 *     writes it
 *   - `d.space`: the space the struct is given, which the bytes give a view and `alloc` needs `alloc`
 *     takes params only; fields' values are set on the view it gives.
 */
import { binary, check, layout, structByteLength, alloc, view } from "#src/mod.ts"
import { describe, expect, test } from "vitest"

const be = binary({ endian: "big" })
const le = binary({ endian: "little" })

/** One sample per channel; how many channels comes from where it is used */
const Frame = le.obj((d) => {
  const channels = d.param()
  return { params: { channels }, fields: { samples: d.array(le.i16, { length: channels }) } }
})

const Ipv4 = be.obj((d) => {
  const version_ihl = d.static(d.u8)
  const total_length = d.static(d.u16)
  return {
    params: { version_ihl, total_length },
    byteLength: total_length,
    fields: {
      version_ihl,
      ttl: d.u8(),
      total_length,
      options: d.bytes({ length: d.calc([version_ihl], (v) => (v & 0xf) * 4 - 4) }),
      payload: d.bytes(),
    },
  }
})

describe("d.param(): a value from where the struct is used", () => {
  test("a view and alloc both need it", () => {
    expect(view(Frame, new Uint8Array(4), { channels: 2 }).samples.length).toBe(2)
    expect(alloc(Frame, { channels: 3 }).samples.length).toBe(3)
    // @ts-expect-error needs channels
    expect(() => view(Frame, new Uint8Array(4))).toThrow(/needs the param channels/)
    expect(Frame[layout].params).toEqual({ channels: { kind: "param", name: "channels" } })
  })

  test("as a member, d.bind gives it from the outer struct's fields", () => {
    const Wave = le.obj((d) => {
      const channels = d.static(d.u16)
      const n = d.static(d.u16)
      return {
        params: { channels, n },
        fields: { channels, n, frames: d.array(d.bind(Frame, { channels }), { length: n }) },
      }
    })
    const w = alloc(Wave, { channels: 2, n: 3 })
    expect(structByteLength(w)).toBe(4 + 12)
    w.frames.item(2).samples.setItem(1, 7)
    const bytes = new Uint8Array([2, 0, 3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 7, 0])
    expect(view(Wave, bytes).frames.item(2).samples.item(1)).toBe(7)
  })

  test("a layout that takes one is placed with d.bind", () => {
    expect(() => le.struct({ frame: Frame })).toThrow(/place it with d.bind/)
    expect(() =>
      le.obj((d) => ({
        // @ts-expect-error channels is a param of Frame
        fields: { frame: d.bind(Frame, { rate: 2 }) },
      })),
    ).toThrow(TypeError)
  })

  test("a d.param() is listed to be read", () => {
    expect(() => le.obj((d) => ({ fields: { data: d.bytes({ length: d.param() }) } }))).toThrow(
      /params do not list/,
    )
  })
})

describe("read-only fields: read from the bytes, given to alloc", () => {
  test("alloc writes them, and a view rejects them", () => {
    const ip = alloc(Ipv4, { version_ihl: 0x45, total_length: 30 })
    expect([ip.version_ihl, ip.total_length, ip.options.length, ip.payload.length]).toEqual([
      0x45, 30, 16, 10,
    ])
    expect(Ipv4[layout].params).toEqual({
      version_ihl: "version_ihl",
      total_length: "total_length",
    })
    // @ts-expect-error read from the bytes
    expect(() => view(Ipv4, new Uint8Array(20), { total_length: 20 })).toThrow(
      /only alloc takes it/,
    )
  })

  test("a value the field cannot hold is a RangeError", () => {
    expect(() => alloc(Ipv4, { version_ihl: 0x45, total_length: 70000 })).toThrow(RangeError)
  })

  test("a writable field or a constant is no param", () => {
    // @ts-expect-error a writable field
    expect(() => le.obj((d) => ({ params: { n: d.u8() }, fields: {} }))).toThrow(TypeError)
    const k = () =>
      le.obj((d) => {
        const kind = d.const(d.u8, 1)
        return { params: { kind }, fields: { kind } }
      })
    expect(k).toThrow(/a constant/)
  })

  test("a layout member's field params: alloc takes them under the member's name", () => {
    const Outer = be.obj((d) => {
      const kind = d.const(d.u8, 9)
      return { fields: { kind, packet: Ipv4 } }
    })
    const o = alloc(Outer, { packet: { version_ihl: 0x45, total_length: 20 } })
    expect([o.kind, o.packet.total_length, structByteLength(o)]).toEqual([9, 20, 21])
    expect(check(o)).toEqual([])
    // @ts-expect-error packet's params
    expect(() => alloc(Outer)).toThrow(/packet/)
  })
})

describe("d.space: the space the struct is given", () => {
  const Rest = le.obj((d) => ({
    params: { size: d.space },
    fields: { tag: d.u8(), rest: d.bytes() },
  }))

  test("the bytes give a view its space, and alloc takes it", () => {
    expect(view(Rest, new Uint8Array(3)).rest.length).toBe(2)
    expect(alloc(Rest, { size: 5 }).rest.length).toBe(4)
  })

  test("a struct that fits its space must list it", () => {
    expect(() => le.struct({ tag: le.u8, rest: le.bytes() })).toThrow(/list its space/)
    expect(() => le.struct({ tag: le.u8, more: le.optional(le.u8) })).toThrow(/list its space/)
  })

  test("only the outermost struct's space is a param", () => {
    expect(() =>
      le.obj((d) => ({
        // @ts-expect-error an obj in a scope lists only fields
        fields: { inner: d.obj((e) => ({ params: { size: e.space }, fields: {} })) },
      })),
    ).toThrow(TypeError)
  })
})

describe("names", () => {
  test("a param is listed once", () => {
    expect(() =>
      le.obj((d) => {
        const n = d.static(d.u8)
        return { params: { n, m: n }, fields: { n } }
      }),
    ).toThrow(/listed twice/)
  })

  test("a param is not named as a member whose params alloc takes", () => {
    expect(() =>
      be.obj((d) => {
        const packet = d.static(d.u8)
        return { params: { packet }, fields: { packet, ip: Ipv4 } }
      }),
    ).not.toThrow()
    expect(() =>
      be.obj((d) => {
        const n = d.static(d.u8)
        return { params: { packet: n }, fields: { n, packet: Ipv4 } }
      }),
    ).toThrow(/has the name of a member/)
  })
})
