import { describe, expect, expectTypeOf, test } from "vitest"
import {
  type Codec,
  contents,
  cstring,
  decodeRecord,
  defineRecord,
  defineStruct,
  encodeRecord,
  paddedUtf8,
  rawBytes,
  RecordReader,
  rest,
  sized,
  structCodec,
  u8,
  u16,
  uleb128,
  utf8,
} from "#src/mod.ts"

const bytes = (...values: number[]) => Uint8Array.from(values)

/** A string after its size in one byte: a self-delimiting codec of one's own */
const pascal: Codec<string> = {
  measure: (dataView, byteOffset, end) =>
    byteOffset < end && byteOffset + 1 + dataView.getUint8(byteOffset) <= end
      ? 1 + dataView.getUint8(byteOffset)
      : -1,
  decode: (dataView, byteOffset, byteLength) =>
    new TextDecoder().decode(
      new Uint8Array(dataView.buffer, dataView.byteOffset + byteOffset + 1, byteLength - 1),
    ),
  byteLengthOf: (value) => 1 + new TextEncoder().encode(value).length,
  encode: (dataView, byteOffset, value, byteLength) => {
    dataView.setUint8(byteOffset, byteLength - 1)
    new TextEncoder().encodeInto(
      value,
      new Uint8Array(dataView.buffer, dataView.byteOffset + byteOffset + 1, byteLength - 1),
    )
  },
}

describe("codecs in records", () => {
  test("a codec of one's own is a step", () => {
    const Entry = defineRecord({ name: pascal, n: u8 })
    const encoded = encodeRecord(Entry, { name: "héllo", n: 7 })
    expectTypeOf(decodeRecord(Entry, encoded).name).toEqualTypeOf<string>()
    expect(Array.from(encoded)).toEqual([6, 0x68, 0xc3, 0xa9, 0x6c, 0x6c, 0x6f, 7])
    expect(decodeRecord(Entry, encoded)).toEqual({ name: "héllo", n: 7 })
  })

  test("a self-delimiting codec waits for its bytes", () => {
    const Entry = defineRecord({ name: pascal })
    const reader = new RecordReader()
    reader.push(bytes(3, 0x61))
    expect(reader.tryRead(Entry)).toBeUndefined()
    reader.push(bytes(0x62, 0x63))
    expect(reader.tryRead(Entry)).toEqual({ name: "abc" })
  })

  test("uleb128", () => {
    const Entry = defineRecord({ n: uleb128, tail: u8 })
    for (const [n, encoded] of [
      [0, [0]],
      [127, [0x7f]],
      [128, [0x80, 0x01]],
      [624485, [0xe5, 0x8e, 0x26]],
      [Number.MAX_SAFE_INTEGER, [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x0f]],
    ] as const) {
      const record = encodeRecord(Entry, { n, tail: 9 })
      expect(Array.from(record)).toEqual([...encoded, 9])
      expect(decodeRecord(Entry, record)).toEqual({ n, tail: 9 })
    }
    expect(() => encodeRecord(Entry, { n: -1, tail: 0 })).toThrow(
      expect.objectContaining({ reason: "value" }),
    )
    expect(() => encodeRecord(Entry, { n: 1.5, tail: 0 })).toThrow(
      expect.objectContaining({ reason: "value" }),
    )
    // Past MAX_SAFE_INTEGER
    expect(() =>
      decodeRecord(Entry, bytes(0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f, 0)),
    ).toThrow(expect.objectContaining({ reason: "value" }))
    // More than 8 bytes
    expect(() => decodeRecord(Entry, new Uint8Array(9).fill(0x80))).toThrow(
      expect.objectContaining({ reason: "value" }),
    )
  })

  test("cstring", () => {
    const Entry = defineRecord({ a: cstring, b: cstring })
    const encoded = encodeRecord(Entry, { a: "hi", b: "" })
    expect(Array.from(encoded)).toEqual([0x68, 0x69, 0, 0])
    expect(decodeRecord(Entry, encoded)).toEqual({ a: "hi", b: "" })
    expect(() => encodeRecord(Entry, { a: "a\0b", b: "" })).toThrow(
      expect.objectContaining({ reason: "value" }),
    )
  })

  test("bounded codecs take a size from sized() or rest()", () => {
    expect(() => defineRecord({ s: utf8 })).toThrow(/sized\(\) or rest\(\)/)
    expect(() => defineRecord({ s: rawBytes })).toThrow(/sized\(\) or rest\(\)/)

    const Str = defineRecord({ n: u8, s: sized(utf8, { byteLength: ["n"] }) })
    expect(Array.from(encodeRecord(Str, { s: "a\0b" }))).toEqual([3, 0x61, 0, 0x62])
    expect(decodeRecord(Str, bytes(2, 0x61, 0))).toEqual({ n: 2, s: "a\0" })

    const Fixed = defineRecord({ s: sized(utf8, { byteLength: 3 }) })
    expect(() => encodeRecord(Fixed, { s: "ab" })).toThrow(
      expect.objectContaining({ reason: "length" }),
    )

    const Padded = defineRecord({ s: sized(paddedUtf8, { byteLength: 4 }), t: rest(utf8) })
    expect(Array.from(encodeRecord(Padded, { s: "ab", t: "z" }))).toEqual([0x61, 0x62, 0, 0, 0x7a])
    // It fills its bytes without a zero if it must
    expect(Array.from(encodeRecord(Padded, { s: "abcd", t: "" }))).toEqual([0x61, 0x62, 0x63, 0x64])
    expect(decodeRecord(Padded, bytes(0x61, 0, 0x62, 0, 0x7a))).toEqual({ s: "a", t: "z" })
    expect(() => encodeRecord(Padded, { s: "abcde", t: "" })).toThrow(
      expect.objectContaining({ reason: "value" }),
    )

    const Bytes = defineRecord({ b: sized(rawBytes, { byteLength: 2 }) })
    expect(() => encodeRecord(Bytes, { b: bytes(1) })).toThrow(
      expect.objectContaining({ reason: "length" }),
    )
    expect(() => encodeRecord(Bytes, { b: "ab" as never })).toThrow(TypeError)
  })

  test("contents", () => {
    const magic = contents("PK")
    expect(magic.BYTE_LENGTH).toBe(2)
    const Entry = defineRecord({ magic, n: u8 })
    expect(Array.from(encodeRecord(Entry, { n: 1 }))).toEqual([0x50, 0x4b, 1])
    expect(() => decodeRecord(Entry, bytes(0x50, 0x4c, 1))).toThrow(
      expect.objectContaining({ reason: "contents" }),
    )
  })

  test("a read-only codec reads, and cannot write", () => {
    const readOnly = {
      BYTE_LENGTH: 1,
      decode: (dataView: DataView, byteOffset: number) => dataView.getUint8(byteOffset) * 2,
    } satisfies Codec<number>
    const Entry = defineRecord({ x: readOnly })
    expect(decodeRecord(Entry, bytes(21))).toEqual({ x: 42 })
    expect(() => encodeRecord(Entry, { x: 42 })).toThrow(/cannot write/)
    // Without a value, it stays zero
    expect(Array.from(encodeRecord(Entry, {}))).toEqual([0])
  })

  test("a codec without a size or a measure needs sized()", () => {
    const bounded: Codec<number> = { decode: (_dataView, _byteOffset, byteLength) => byteLength }
    expect(() => defineRecord({ x: bounded })).toThrow(TypeError)
    expect(
      decodeRecord(defineRecord({ x: sized(bounded, { byteLength: 3 }) }), bytes(0, 0, 0)),
    ).toEqual({
      x: 3,
    })
  })
})

describe("structCodec", () => {
  class Header extends defineStruct({ version: u8(0), length: u16(1) }) {
    static BYTE_LENGTH = 3
  }

  test("is fixed for a class with BYTE_LENGTH, and cached", () => {
    const codec = structCodec(Header)
    expect(codec.BYTE_LENGTH).toBe(3)
    expect(codec.ctor).toBe(Header)
    expect(structCodec(Header)).toBe(codec)
  })

  test("writes a struct, bytes, or field values", () => {
    const Entry = defineRecord({ head: structCodec(Header), tail: u8 })
    const head = new Header(new ArrayBuffer(3))
    head.version = 2
    head.length = 0x0102
    expect(Array.from(encodeRecord(Entry, { head, tail: 9 }))).toEqual([2, 2, 1, 9])
    expect(Array.from(encodeRecord(Entry, { head: bytes(1, 2, 3), tail: 9 }))).toEqual([1, 2, 3, 9])
    expect(Array.from(encodeRecord(Entry, { head: { length: 5 }, tail: 9 }))).toEqual([0, 5, 0, 9])
    expect(() => encodeRecord(Entry, { head: bytes(1, 2), tail: 9 })).toThrow(
      expect.objectContaining({ reason: "length" }),
    )
    const read = decodeRecord(Entry, bytes(1, 4, 0, 9))
    expect(read.head).toBeInstanceOf(Header)
    expect(read.head.length).toBe(4)
  })
})
