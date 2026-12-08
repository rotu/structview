import { describe, expect, expectTypeOf, test } from "vitest"
import {
  AsyncRecordReader,
  decodeRecord,
  decodeRecords,
  decodeRecordsAsync,
  defineRecord,
  defineStruct,
  encodeRecord,
  RecordError,
  RecordReader,
  RecordWriter,
  recordDecodeTransformer,
  recordEncodeTransformer,
  rest,
  sized,
  strz,
  structBytes,
  u16,
  u32,
  u8,
} from "#src/mod.ts"

class Header extends defineStruct({ version: u8(0), length: u16(1) }) {
  static BYTE_LENGTH = 3
}
class Trailer extends defineStruct({ check: u32(0) }) {
  static BYTE_LENGTH = 4
}

const Entry = defineRecord({
  head: Header,
  name: strz(),
  body: sized({ byteLength: ["head", "length"] }),
  tail: Trailer,
})

const body = new Uint8Array([1, 2, 3, 4, 5])
const encoded = encodeRecord(Entry, {
  head: { version: 2 },
  name: "héllo.txt",
  body,
  tail: { check: 0xdeadbeef },
})

function errorOf(f: () => unknown): RecordError {
  try {
    f()
  } catch (error) {
    if (error instanceof RecordError) return error
    throw error
  }
  throw new Error("Expected a RecordError")
}

describe("records", () => {
  test("write and read back, filling in the length field", () => {
    expect(encoded.length).toBe(3 + 11 + 5 + 4)
    const entry = decodeRecord(Entry, encoded)
    expect(entry.head).toBeInstanceOf(Header)
    expect([entry.head.version, entry.head.length]).toEqual([2, 5])
    expect(entry.name).toBe("héllo.txt")
    expect(entry.body).toEqual(body)
    expect(entry.tail.check).toBe(0xdeadbeef)
    // @ts-expect-error A record read is read-only
    entry.name = "other"
  })

  test("reads a copy of the input", () => {
    const input = encoded.slice()
    const entry = decodeRecord(Entry, input)
    input.fill(0)
    expect(entry.head.version).toBe(2)
    expect(entry.body).toEqual(body)
  })

  test("is typed from its steps", () => {
    const entry = decodeRecord(Entry, encoded)
    expectTypeOf(entry.head).toEqualTypeOf<Header>()
    expectTypeOf(entry.name).toEqualTypeOf<string>()
    expectTypeOf(entry.body).toEqualTypeOf<Uint8Array>()
    expectTypeOf(entry.tail).toEqualTypeOf<Trailer>()
    // Struct steps may be left out when writing; the others may not
    encodeRecord(Entry, { name: "", body: new Uint8Array() })
    // @ts-expect-error name is missing
    expect(() => encodeRecord(Entry, { body: new Uint8Array() })).toThrow(TypeError)
  })

  test("throws writing a strz with a zero in it", () => {
    const error = errorOf(() => encodeRecord(Entry, { name: "a\0b", body }))
    expect(error.reason).toBe("value")
    expect(error.message).toMatch(/^name: /)
  })

  test("throws writing a length field that does not match", () => {
    expect(errorOf(() => encodeRecord(Entry, { head: { length: 4 }, name: "", body })).reason).toBe(
      "length",
    )
    // The right length is fine
    encodeRecord(Entry, { head: { length: 5 }, name: "", body })
  })

  test("rejects a length that is not a settable field of an earlier struct step", () => {
    expect(() =>
      defineRecord({ body: sized({ byteLength: ["head", "length"] }), head: Header }),
    ).toThrow(/not an earlier struct step/)
    expect(() =>
      defineRecord({ head: Header, body: sized({ byteLength: ["head", "nope"] }) }),
    ).toThrow(/no field nope/)
  })

  test("reads from chunks of any size", () => {
    const writer = new RecordWriter()
    const names = ["a", "", "longer name", "ü"]
    for (const [i, name] of names.entries()) {
      writer.write(Entry, { head: { version: i }, name, body: body.subarray(0, i) })
    }
    const all = writer.take()
    for (let size = 1; size <= all.length; size++) {
      const reader = new RecordReader()
      const entries = []
      for (let at = 0; at < all.length; at += size) {
        reader.push(all.slice(at, at + size))
        entries.push(...reader.readAll(Entry))
      }
      reader.end()
      expect(reader.done).toBe(true)
      expect(entries.map((e) => [e.head.version, e.name, [...e.body]])).toEqual(
        names.map((name, i) => [i, name, [...body.subarray(0, i)]]),
      )
    }
  })

  test("reads whatever type the caller asks for next", () => {
    const Ping = defineRecord({ kind: u8, seq: u32 })
    const Hello = defineRecord({ kind: u8, name: strz() })
    const writer = new RecordWriter()
    writer.write(Ping, { kind: 1, seq: 7 })
    writer.write(Hello, { kind: 2, name: "hi" })
    const reader = new RecordReader()
    reader.push(writer.take())
    const kinds = []
    for (;;) {
      const kind = reader.tryRead(u8)
      if (kind === undefined) break
      kinds.push(kind)
      if (kind === 1) expect(reader.tryRead(u32)).toBe(7)
      else expect(reader.tryRead(strz())).toBe("hi")
    }
    expect(kinds).toEqual([1, 2])
  })

  test("nests records, and takes a computed length", () => {
    const Pair = defineRecord({
      count: u8,
      items: sized({ byteLength: (r: { count: number }) => r.count * 2 }),
    })
    const Outer = defineRecord({ first: Pair, label: strz(), second: Pair })
    const bytes = encodeRecord(Outer, {
      first: { count: 1, items: new Uint8Array([1, 2]) },
      label: "x",
      second: { count: 0, items: new Uint8Array() },
    })
    const outer = decodeRecord(Outer, bytes)
    expect([...outer.first.items]).toEqual([1, 2])
    expect(outer.label).toBe("x")
    expect(outer.second.count).toBe(0)
    // A computed length is checked, not filled in
    expect(errorOf(() => encodeRecord(Pair, { count: 2, items: new Uint8Array(3) })).reason).toBe(
      "length",
    )
  })

  test("reads a struct view of a sized step", () => {
    const Boxed = defineRecord({
      head: Header,
      inner: sized(Trailer, { byteLength: ["head", "length"] }),
    })
    const t = Trailer.alloc()
    t.check = 42
    const boxed = decodeRecord(Boxed, encodeRecord(Boxed, { inner: t }))
    expect(boxed.inner).toBeInstanceOf(Trailer)
    expect(boxed.inner.check).toBe(42)
    expect(boxed.head.length).toBe(4)
    expect(structBytes(boxed.inner)).toEqual(structBytes(t))
  })

  test("throws for a record cut short, too long, or with bytes after it", () => {
    expect(errorOf(() => decodeRecord(Entry, encoded.subarray(0, 10))).reason).toBe("truncated")
    expect(errorOf(() => decodeRecords(Entry, encoded.subarray(0, 10))).reason).toBe("truncated")
    const longer = new Uint8Array(encoded.length + 1)
    longer.set(encoded)
    expect(errorOf(() => decodeRecord(Entry, longer)).reason).toBe("trailing")

    const reader = new RecordReader({ maxRecordLength: 100 })
    reader.push(new Uint8Array(60).fill(0x41))
    expect(reader.tryRead(strz())).toBeUndefined()
    reader.push(new Uint8Array(60).fill(0x41))
    expect(errorOf(() => reader.tryRead(strz())).reason).toBe("too-long")
    // Nothing was read; skip can move on
    reader.skip(120)
    expect(reader.bufferedByteLength).toBe(0)
  })

  test("does not scan a long strz again as each chunk arrives", () => {
    const reader = new RecordReader()
    const calls = { count: 0 }
    const indexOf = Reflect.get(Uint8Array.prototype, "indexOf") as (
      this: Uint8Array,
      ...args: Parameters<Uint8Array["indexOf"]>
    ) => number
    const counted = function (this: Uint8Array, ...args: Parameters<Uint8Array["indexOf"]>) {
      calls.count += this.length - (args[1] ?? 0)
      return indexOf.apply(this, args)
    }
    Uint8Array.prototype.indexOf = counted
    try {
      for (let i = 0; i < 100; i++) {
        reader.push(new Uint8Array(1000).fill(0x41))
        expect(reader.tryRead(strz())).toBeUndefined()
      }
      reader.push(new Uint8Array([0]))
      expect(reader.tryRead(strz())).toHaveLength(100_000)
    } finally {
      Uint8Array.prototype.indexOf = indexOf
    }
    // Each byte looked at about once, not once per chunk
    expect(calls.count).toBeLessThan(2 * 100_001)
  })
})

describe("rest and sized strz", () => {
  test("rest() takes the rest of the input", () => {
    const Payload = defineRecord({ head: Header, data: rest() })
    const bytes = encodeRecord(Payload, { data: new Uint8Array([7, 8, 9]) })
    expect(bytes.length).toBe(6)
    const payload = decodeRecord(Payload, bytes)
    expect([...payload.data]).toEqual([7, 8, 9])
    expect([...decodeRecord(Payload, bytes.subarray(0, 3)).data]).toEqual([])
    expectTypeOf(payload.data).toEqualTypeOf<Uint8Array>()
  })

  test("rest(Class) gives a view, and a stream reader has it only at the end", () => {
    const Payload = defineRecord({ kind: u8, trailer: rest(Trailer) })
    const reader = new RecordReader()
    reader.push(new Uint8Array([1, 0xef, 0xbe]))
    expect(reader.tryRead(Payload)).toBeUndefined()
    reader.push(new Uint8Array([0xad, 0xde]))
    expect(reader.tryRead(Payload)).toBeUndefined()
    reader.end()
    const payload = reader.tryRead(Payload)!
    expect(payload.trailer).toBeInstanceOf(Trailer)
    expect(payload.trailer.check).toBe(0xdeadbeef)
    expect(reader.done).toBe(true)
    expect(reader.tryRead(Payload)).toBeUndefined()
  })

  test("strz with a byteLength is a field of that size, padded with zeros", () => {
    const Named = defineRecord({ name: strz({ byteLength: 8 }), after: u8 })
    const bytes = encodeRecord(Named, { name: "abc", after: 9 })
    expect([...bytes]).toEqual([0x61, 0x62, 0x63, 0, 0, 0, 0, 0, 9])
    expect(decodeRecord(Named, bytes)).toEqual({ name: "abc", after: 9 })
    // It may fill the field, without a zero
    const full = encodeRecord(Named, { name: "abcdefgh", after: 1 })
    expect(decodeRecord(Named, full).name).toBe("abcdefgh")
    expect(errorOf(() => encodeRecord(Named, { name: "abcdefghi", after: 1 })).reason).toBe("value")
    // A zero ends it, whatever follows in the field
    expect(decodeRecord(Named, new Uint8Array([0x61, 0, 0x62, 0, 0, 0, 0, 0, 1])).name).toBe("a")
  })

  test("strz with a byteLength from a field, and to the end of the input", () => {
    const Named = defineRecord({
      head: Header,
      name: strz({ byteLength: ["head", "length"] }),
      tail: strz({ byteLength: "rest" }),
    })
    const bytes = encodeRecord(Named, { name: "héllo", tail: "end" })
    const named = decodeRecord(Named, bytes)
    // The length counts the zero after the string
    expect(named.head.length).toBe(7)
    expect([named.name, named.tail]).toEqual(["héllo", "end"])
    expect(decodeRecord(Named, bytes.subarray(0, bytes.length - 1)).tail).toBe("end")
  })

  test("a long ASCII string, and one that is not ASCII, both decode", () => {
    const long = "x".repeat(100)
    expect(decodeRecord(strz(), encodeRecord(strz(), long))).toBe(long)
    expect(decodeRecord(strz(), encodeRecord(strz(), "日本"))).toBe("日本")
  })
})

describe("async and stream records", () => {
  const writer = new RecordWriter()
  for (let i = 0; i < 20; i++) writer.write(Entry, { head: { version: i }, name: `n${i}`, body })
  const all = writer.take()

  function chunked(size: number): ReadableStream<Uint8Array> {
    return new ReadableStream({
      start(controller) {
        for (let at = 0; at < all.length; at += size) controller.enqueue(all.slice(at, at + size))
        controller.close()
      },
    })
  }

  test("AsyncRecordReader reads one at a time and many at a time", async () => {
    const reader = new AsyncRecordReader(chunked(7))
    const first = await reader.read(Entry)
    expect(first?.name).toBe("n0")
    const rest = []
    for (;;) {
      const batch = await reader.readMany(Entry)
      if (batch.length === 0) break
      rest.push(...batch)
    }
    expect(rest.map((e) => e.head.version)).toEqual(Array.from({ length: 19 }, (_, i) => i + 1))
    expect(await reader.read(Entry)).toBeUndefined()
  })

  test("decodeRecordsAsync reads to the end", async () => {
    const names = []
    for await (const entry of decodeRecordsAsync(Entry, chunked(13))) names.push(entry.name)
    expect(names).toEqual(Array.from({ length: 20 }, (_, i) => `n${i}`))
  })

  test("the transformers round-trip through web streams", async () => {
    const values = Array.from({ length: 5 }, (_, i) => ({ name: `v${i}`, body: body.subarray(i) }))
    const decoded = []
    const stream = ReadableStream.from(values)
      .pipeThrough(new TransformStream(recordEncodeTransformer(Entry)))
      .pipeThrough(new TransformStream(recordDecodeTransformer(Entry)))
    for await (const entry of stream) decoded.push([entry.name, entry.body.length])
    expect(decoded).toEqual(values.map((v) => [v.name, v.body.length]))
  })

  test("the decode transformer errors the stream for a record cut short", async () => {
    const stream = ReadableStream.from([encoded.subarray(0, 5)]).pipeThrough(
      new TransformStream(recordDecodeTransformer(Entry)),
    )
    const read = async () => {
      const entries = []
      for await (const entry of stream) entries.push(entry)
      return entries
    }
    await expect(read()).rejects.toThrow(RecordError)
  })
})
