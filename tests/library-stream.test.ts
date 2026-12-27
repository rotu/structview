/** @file Reading structs from a stream of bytes, and making one of them */
import { toObject, structByteLength, structBytes, type Struct } from "#src/mod.ts"
import { be, le } from "#src/library-tools.ts"
import {
  namespace,
  type AnyType,
  type ValueReader,
  type ValueEncoder,
  type ValueWriter,
} from "#src/library.ts"
import { structChunks, StreamReader } from "#src/library-stream.ts"
import { describe, expect, expectTypeOf, test } from "vitest"
import { all } from "./formats/all.ts"
import { Bitmap } from "./formats/bmp.schema.ts"
import { Glb } from "./formats/glb.schema.ts"
import { Ipv4 } from "./formats/ipv4.schema.ts"
import { ClientHello } from "./formats/tls.schema.ts"
import { Wave } from "./formats/wav.schema.ts"

// ---- a file of records: a header, and then messages of any size to its end ----

const { Header, Message, Messages, Pair, Rest } = namespace(
  be,
  ({ struct, constant, array, sequence, u8, u16, utf8, bytes }) => {
    const Message = struct((e) => {
      const length = e.field(u16)
      return { fields: { length, text: e.field(utf8, { size: length }) } }
    })
    return {
      Header: struct({
        size: 3,
        fields: { magic: constant(u16, 0x4c47).at(0), version: u8.at(2) },
      }),
      Message,
      Messages: sequence(Message),
      Pair: array(u8, { length: 2 }),
      Rest: struct((e) => ({ fields: { all: e.rest(bytes) } })),
    }
  },
)

const messageOf = (text: string) => {
  const message = Message.alloc({ length: new TextEncoder().encode(text).length })
  message.text = text
  return message
}
const texts = ["one", "", "three", "a longer one"]
const messageBytes = join(texts.map((t) => structBytes(messageOf(t))))

function join(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  return new Uint8Array(parts.flatMap((part) => [...part]))
}
function split(bytes: Uint8Array, size: number): Uint8Array[] {
  const count = Math.ceil(bytes.length / size)
  return Array.from({ length: count }, (_, i) => bytes.subarray(i * size, (i + 1) * size))
}

// ---- one struct of each format ----

const allocated = (() => {
  const body = {
    legacy_version: 0x0303,
    legacy_session_id: new Uint8Array(1),
    cipher_suites: [0],
    legacy_compression_methods: new Uint8Array(1),
    extensions: [{ data: new Uint8Array(3) }, {}],
  }
  const hello = ClientHello.alloc({ type: 1, body })
  const wave = {
    riff: "RIFF",
    wave: "WAVE",
    format_id: "fmt ",
    format_size: 16,
    audio_format: 1,
    bits_per_sample: 16,
    data_id: "data",
  }
  return [
    ["IPv4", Ipv4, Ipv4.alloc({ version: 4, header_length: 24, total_length: 28 })],
    ["TLS", ClientHello, hello],
    [
      "BMP",
      Bitmap,
      Bitmap.alloc({
        magic: 0x4d42,
        planes: 1,
        bits_per_pixel: 24,
        pixel_offset: 56,
        width: 3,
        height: 2,
      }),
    ],
    ["WAV", Wave, Wave.alloc({ ...wave, channels: 2, data_size: 8 })],
    [
      "GLB",
      Glb,
      Glb.alloc({
        magic: "glTF",
        version: 2,
        length: 12 + 12 + 16,
        json: { length: 4, type: "JSON" },
        chunks: [{ length: 8 }],
      }),
    ],
  ] as const
})()

test.each(allocated)("%s: a value that is read writes the same bytes", (_name, type, struct) => {
  const bytes = structBytes(struct as Struct)
  const values = type as ValueReader<unknown> &
    ValueWriter<unknown> &
    Partial<ValueEncoder<unknown>>
  const value = values.read(bytes)
  expect(value).toEqual(toObject(struct as Struct))
  if (values.encode) expect(values.encode(value)).toEqual(bytes)
  const target = new Uint8Array(bytes.length).fill(255)
  values.write(target, value)
  expect(target).toEqual(bytes)
})

test.each(allocated)(
  "%s: cut off anywhere, it is an error, and measured",
  (_name, type, struct) => {
    const bytes = structBytes(struct)
    for (let i = 0; i < bytes.length; i++) {
      const cut = bytes.subarray(0, i)
      expect(() => type.read(cut)).toThrow(RangeError)
      const needed = type.measure(cut)
      expect(i < needed && needed <= bytes.length).toBe(true)
    }
    expect(type.measure(join([bytes, new Uint8Array([255, 255, 255])]))).toBe(bytes.length)
  },
)

describe("a StreamReader", () => {
  test.each(allocated)("%s: reads the same whatever the pieces", async (_name, type, struct) => {
    const bytes = structBytes(struct)
    const twice = join([bytes, bytes])
    for (const size of [1, 2, 3, 7, bytes.length, bytes.length + 1, twice.length]) {
      const reader = new StreamReader(split(twice, size))
      const read = [await reader.read(type as any), await reader.read(type as any)]
      expect(read.map((s: any) => structBytes(s))).toEqual([bytes, bytes])
      expect(await reader.read(type as any)).toBeUndefined()
    }
  })

  test("gives the items of the sequence that all the bytes would be", async () => {
    const items = await all(new StreamReader([messageBytes]).readAll(Message))
    expectTypeOf(items).toEqualTypeOf<InstanceType<typeof Message>[]>()
    expect(items.map((m) => toObject(m))).toEqual(toObject(Messages.view(messageBytes)))
    // Those of one piece share a buffer, and each is only its own part of that
    expect(new Set(items.map((m) => structBytes(m).buffer)).size).toBe(1)
    expect(items.map((m) => structByteLength(m))).toEqual([5, 2, 7, 14])
    items[0]!.text = "two"
    expect(items.map((m) => m.text)).toEqual(["two", ...texts.slice(1)])
    expect(new TextDecoder().decode(messageBytes.subarray(2, 5))).toBe("one")
  })

  test("reads parts of different types, and stops when told", async () => {
    let cancelled = false
    const bytes = join([structBytes(Header.alloc({ magic: 0x4c47 })), messageBytes])
    const stream = new ReadableStream<Uint8Array>({
      start: (controller) => {
        for (const chunk of split(bytes, 4)) controller.enqueue(chunk)
      },
      cancel: () => {
        cancelled = true
      },
    })
    const input = new StreamReader(stream)
    const header = await input.read(Header)
    expectTypeOf(header).toEqualTypeOf<InstanceType<typeof Header> | undefined>()
    expect(header?.magic).toBe(0x4c47)
    for await (const { text } of input.readAll(Message)) {
      expect(text).toBe("one")
      break
    }
    // Leaving the loop leaves what comes next
    expect((await input.read(Message))?.text).toBe("")
    expect((await input.read(Message))?.text).toBe("three")
    expect([stream.locked, cancelled]).toEqual([true, false])
    await input.cancel()
    expect([stream.locked, cancelled]).toEqual([false, true])
  })

  test("asks for no more pieces than it needs, and gives what is there before it does", async () => {
    let pieces = 0
    function* counted() {
      for (const chunk of split(messageBytes, 8)) {
        pieces++
        yield chunk
      }
    }
    const seen: [string, number][] = []
    for await (const { text } of new StreamReader(counted()).readAll(Message)) {
      seen.push([text, pieces])
    }
    expect(seen).toEqual([
      ["one", 1],
      ["", 1],
      ["three", 2],
      ["a longer one", 4],
    ])
  })

  test("takes web streams, generators, and lists", async () => {
    let closed = false
    async function* later() {
      try {
        for (const chunk of split(messageBytes, 5)) {
          await Promise.resolve()
          yield chunk
        }
      } finally {
        closed = true
      }
    }
    const chunks = split(messageBytes, 5)
    const sources = [chunks, new Set(chunks), later(), new Blob([messageBytes]).stream()]
    for (const source of sources) {
      const read = await all(new StreamReader(source).readAll(Message))
      expect(read.map((m) => m.text)).toEqual(texts)
    }
    closed = false
    const input = new StreamReader(later())
    await input.read(Message)
    await input.cancel()
    expect(closed).toBe(true)
    // @ts-expect-error bytes are not pieces of bytes
    await expect(new StreamReader(messageBytes).read(Message)).rejects.toThrow(/every piece is a/)
  })

  test("reads what takes the rest of the stream, once that has ended", async () => {
    const chunks = split(join([structBytes(Header.alloc({ magic: 0x4c47 })), messageBytes]), 4)
    const rest = async (options?: { maxSize: number }) => {
      const input = new StreamReader(chunks, options)
      await input.read(Header)
      const read = await input.readRest(Rest)
      expectTypeOf(read).toEqualTypeOf<InstanceType<typeof Rest>>()
      expect(await input.read(Message)).toBeUndefined()
      return read.all
    }
    expect(await rest()).toEqual(messageBytes)
    expect(await rest({ maxSize: messageBytes.length })).toEqual(messageBytes)
    await expect(rest({ maxSize: messageBytes.length - 1 })).rejects.toThrow(
      /The rest is more than the \d+ bytes that are read at most/,
    )
    const messages = await new StreamReader([messageBytes]).readRest(Messages)
    expect([...messages].map((m) => m.text)).toEqual(texts)
    // and it must be all of that
    await expect(new StreamReader([messageBytes]).readRest(Message)).rejects.toThrow(
      /Message is 5 bytes, but it is given/,
    )
  })

  test("keeps nothing of the source's, which can use its buffer again", async () => {
    function* reused() {
      const buffer = Buffer.alloc(4)
      for (const chunk of split(messageBytes, 4)) {
        buffer.set(chunk)
        yield buffer.subarray(0, chunk.length)
        buffer.fill(0xff)
      }
    }
    const read = await all(new StreamReader(reused()).readAll(Message))
    expect(read.map((m) => m.text)).toEqual(texts)
  })

  test("makes what the types it is given do", async () => {
    class Shout extends Message {
      get loud(): string {
        return this.text.toUpperCase()
      }
    }
    const shout = await new StreamReader([messageBytes]).read(Shout)
    expectTypeOf(shout).toEqualTypeOf<Shout | undefined>()
    expect(shout?.loud).toBe("ONE")
    const shouts = await all(new StreamReader(split(messageBytes, 4)).readAll(Shout))
    expect(shouts.map((s) => s.loud)).toEqual(texts.map((t) => t.toUpperCase()))
    const pair = await new StreamReader([messageBytes]).read(Pair)
    expectTypeOf(pair).toEqualTypeOf<ReturnType<(typeof Pair)["view"]> | undefined>()
    expect([...pair!]).toEqual([0, 3])
  })

  test("a stream that ends early, or says too much, is an error", async () => {
    const read = (chunks: Uint8Array[], options?: { maxSize: number }) =>
      new StreamReader(chunks, options).read(Message)
    expect(await read([])).toBeUndefined()
    expect(await read([new Uint8Array(0)])).toBeUndefined()
    await expect(read([messageBytes.subarray(0, 1)])).rejects.toThrow(
      /ends 1 bytes into Message.* 2 or/,
    )
    await expect(read([messageBytes.subarray(0, 4)])).rejects.toThrow(/ends 4 bytes into .* 5 or/)
    await expect(read([messageBytes], { maxSize: 4 })).rejects.toThrow(
      /takes 5 bytes or more, but at most 4 are read/,
    )
    expect((await read([messageBytes], { maxSize: 5 }))?.text).toBe("one")
    // @ts-expect-error it does not say where it ends
    await expect(new StreamReader([messageBytes]).read(Rest)).rejects.toThrow(
      /Rest does not say where it ends/,
    )
    const Nothing = be.struct({ size: 0, fields: {} })
    await expect(new StreamReader([messageBytes]).read(Nothing)).rejects.toThrow(/takes no bytes/)
  })
})

test("the items of an array can be read as they arrive, as those of a sequence can", async () => {
  const { struct, array, u8, u16, bytes: chunk } = be
  const two = { length: 2, stride: 3 } as const
  const Points = array(struct({ size: 2, fields: { x: u8.at(0) } }), two)
  const Numbers = array(u16, two)
  const Chunks = array(chunk, two)
  const bytes = new Uint8Array([1, 2, 0, 3, 4, 0, 99])
  for (const size of [1, 4, 7]) {
    const input = () => new StreamReader(split(bytes, size))
    const points = input()
    expect((await all(points.readItems(Points))).map((p) => p.x)).toEqual([1, 3])
    // What follows it is still there, after what pads the last item
    const last = await points.readRest(Rest)
    expect([...last.all]).toEqual([99])
    const numbers = await all(input().readItems(Numbers))
    expectTypeOf(numbers).toEqualTypeOf<number[]>()
    expect(numbers).toEqual([0x0102, 0x0304])
    expect(await all(input().readItems(Chunks))).toEqual([bytes.slice(0, 3), bytes.slice(3, 6)])
  }
  // One without a length ends where the stream does, as a sequence can
  const read = await all(new StreamReader(split(bytes, 4)).readItems(array(u8)))
  expect(read).toEqual([...bytes])
  // One with a length is not whole where the stream happens to end
  const cut = new StreamReader([bytes.subarray(0, 3)])
  await expect(all(cut.readItems(Points))).rejects.toThrow(
    /ends 0 bytes into a struct, which takes 3/,
  )
  // Its items differ in size, so where each one is does not follow
  const loose = new StreamReader([messageBytes])
  await expect(all(loose.readItems(le.array(Message)))).rejects.toThrow(/must say its stride/)
})

test("a sequence whose items say which is the last ends there, whatever they are", async () => {
  const bytes = new Uint8Array([5, 0, 9, 0, 0, 0, 7])
  for (let size = 1; size <= bytes.length; size++) {
    const input = new StreamReader(split(bytes, size))
    const Ended = le.sequence(le.u16, { until: (n) => n === 0 })
    expect(await all(input.readItems(Ended))).toEqual([5, 9, 0])
    expect(await all(input.readItems(le.array(le.u8)))).toEqual([7])
  }
})

test("a count in the bytes can be anything: only the items that are there are gone through", async () => {
  const { FixedList, VariedList, Filled } = namespace(
    le,
    ({ struct, constant, sequence, u8, u16, u32, bytes }) => {
      const Fixed = struct({ size: 2, fields: { x: u16.at(0) } })
      const Varied = struct((e) => {
        const n = e.field(constant(u8, 1))
        return { fields: { n, data: e.field(bytes, { size: n }) } }
      })
      const Counted = <T extends AnyType>(Item: T) =>
        struct((e) => {
          const count = e.field(u32)
          return { fields: { count, items: e.field(sequence(Item, { length: count })) } }
        })
      return {
        FixedList: Counted(Fixed),
        VariedList: Counted(Varied),
        Filled: struct((e) => {
          const size = e.field(u32)
          return { fields: { size, items: e.field(sequence(Fixed), { size }) } }
        }),
      }
    },
  )
  const most = 2 ** 32 - 1
  const bytes = new Uint8Array([255, 255, 255, 255, 1])
  // Items of one size: all that it takes. Others: a byte for each that is not there.
  expect(FixedList.measure(bytes)).toBe(4 + 2 * most)
  expect(VariedList.measure(bytes)).toBe(4 + 2 + (most - 1))
  expect(Filled.measure(bytes)).toBe(4 + most)
  for (const type of [FixedList, VariedList, Filled]) {
    const reader = new StreamReader([bytes], { maxSize: 1024 })
    await expect(reader.read(type)).rejects.toThrow(/at most 1024 are read/)
  }
  expect(FixedList.measure(new Uint8Array([3, 0, 0, 0, 1]))).toBe(10)
})

describe("structChunks", () => {
  test("gives the bytes of each struct, from a list, a generator, or a sequence", async () => {
    async function* generated() {
      for (const text of texts) yield Promise.resolve(messageOf(text))
    }
    for (const messages of [texts.map(messageOf), generated(), Messages.view(messageBytes)]) {
      expect(join(await all(structChunks(messages)))).toEqual(messageBytes)
    }
  })

  test("goes through web streams, and back", async () => {
    const stream = ReadableStream.from(structChunks(texts.map(messageOf)))
    const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>()
    const done = stream.pipeTo(writable)
    const read = await all(new StreamReader(readable).readAll(Message))
    await done
    expect(read.map((m) => m.text)).toEqual(texts)
  })
})
