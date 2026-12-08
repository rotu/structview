import {
  array,
  defineFraming,
  defineStruct,
  f32,
  FramingError,
  fromStruct,
  string,
  u16,
  u16be,
  u8,
  type PacketInput,
  type SkippedBytes,
} from "#src/mod.ts"
import { expect, expectTypeOf, test } from "vitest"

/** CRC-16/CCITT-FALSE */
function crc16(bytes: Uint8Array): number {
  let crc = 0xffff
  for (const byte of bytes) {
    crc ^= byte << 8
    for (let k = 0; k < 8; k++)
      crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff
  }
  return crc
}

class Header extends defineStruct({ type: u8(0), length: u16(1) }) {
  static BYTE_LENGTH = 3
}
class Telemetry extends defineStruct({ temperature: f32(0), pressure: f32(4) }) {
  static BYTE_LENGTH = 8
}
/** A payload sized by its frame: a count of samples, then that many */
class Samples extends defineStruct({ values: array(u16, 0) }) {}
class Log extends defineStruct({ text: string(0) }) {}

const skipped: SkippedBytes[] = []
const packetTypes = { 1: Telemetry, 2: Samples, 3: Log } as const
const packets = defineFraming({
  delimiter: [0xaa, 0x55],
  header: Header,
  length: u16(1),
  tag: "type",
  types: packetTypes,
  checksum: { type: u16be, compute: crc16 },
  // Without a limit, a corrupt length makes the reader wait for that many bytes
  maxPayloadLength: 1024,
  onSkip: (s) => skipped.push(s),
})

function sampleStream(): Uint8Array[] {
  return [
    packets.build(1, (t) => {
      t.temperature = 21.5
      t.pressure = 1013
    }),
    packets.build(
      2,
      (s) => {
        s.values.set([1, 2, 3])
      },
      6,
    ),
    packets.frame(3, new TextEncoder().encode("hello")),
  ]
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(chunks.reduce((n, c) => n + c.byteLength, 0))
  let at = 0
  for (const c of chunks) {
    out.set(c, at)
    at += c.byteLength
  }
  return out
}

test("frames are a delimiter, header, payload, and checksum", () => {
  const [telemetry] = sampleStream()
  // 2 delimiter + 3 header + 8 payload + 2 checksum
  expect(telemetry.byteLength).toBe(15)
  expect([...telemetry.subarray(0, 5)]).toEqual([0xaa, 0x55, 1, 8, 0])
  const crc = crc16(telemetry.subarray(2, 13))
  expect([...telemetry.subarray(13)]).toEqual([crc >> 8, crc & 0xff])
})

test("unframe reads packets typed by their tag, as views of the bytes", () => {
  const bytes = concat(sampleStream())
  const read = packets.unframe(bytes)
  expect(read.map((p) => p.type)).toEqual([1, 2, 3])
  const [telemetry, samples, log] = read
  if (telemetry.type !== 1 || samples.type !== 2 || log.type !== 3) throw new Error("order")
  expectTypeOf(telemetry.payload).toEqualTypeOf<Telemetry>()
  expect(telemetry.payload.temperature).toBe(21.5)
  expect([...samples.payload.values]).toEqual([1, 2, 3])
  expect(log.payload.text).toBe("hello")
  expect(telemetry.header.length).toBe(8)
  // Views of the bytes read, not copies
  expect(telemetry.bytes.buffer).toBe(bytes.buffer)
  telemetry.payload.pressure = 1000
  expect(new DataView(bytes.buffer).getFloat32(2 + 3 + 4, true)).toBe(1000)
})

test("checking a packet's type narrows its payload", () => {
  for (const p of packets.unframe(concat(sampleStream()))) {
    if (p.type === 1) expectTypeOf(p.payload).toEqualTypeOf<Telemetry>()
    else if (p.type === 2) expectTypeOf(p.payload).toEqualTypeOf<Samples>()
    else expectTypeOf(p.payload).toEqualTypeOf<Log>()
  }
})

test("an unframer reads the same packets however the bytes are split into chunks", () => {
  const bytes = concat(sampleStream())
  const expected = packets.unframe(bytes).map((p) => [...p.bytes])
  for (const size of [1, 2, 3, 5, 7, 16, 100]) {
    const reader = packets.unframer()
    const read = []
    for (let at = 0; at < bytes.byteLength; at += size) {
      read.push(...reader.push(bytes.slice(at, at + size)))
    }
    read.push(...reader.end())
    expect(read.map((p) => [...p.bytes])).toEqual(expected)
  }
})

test("resync skips garbage and bad frames, reporting why", () => {
  const [a, b, c] = sampleStream()
  const badChecksum = a.slice()
  badChecksum[6] ^= 0xff
  const unknownType = packets.frame(1, new Uint8Array(8))
  unknownType[2] = 9
  const tooLong = a.slice()
  tooLong[4] = 0xff // length 0xff08, over maxPayloadLength
  // A false start: a delimiter, then a header whose length runs past the end of the bytes
  const falseStart = new Uint8Array([0xaa, 0x55, 1, 0xff, 0x03])
  skipped.length = 0
  const bytes = concat([
    new Uint8Array([1, 2, 3]),
    a,
    badChecksum,
    b,
    unknownType,
    tooLong,
    new Uint8Array([0xaa]),
    falseStart,
    c,
  ])
  for (const size of [bytes.byteLength, 1, 4]) {
    skipped.length = 0
    const reader = packets.unframer()
    const read = []
    for (let at = 0; at < bytes.byteLength; at += size) {
      read.push(...reader.push(bytes.slice(at, at + size)))
    }
    read.push(...reader.end())
    expect(read.map((p) => p.type)).toEqual([1, 2, 3])
    expect(new Set(skipped.map((s) => s.reason))).toEqual(
      new Set(["delimiter", "checksum", "type", "length", "truncated"]),
    )
  }
})

test('onError: "throw" throws a FramingError instead', () => {
  const strict = defineFraming({
    delimiter: [0xaa, 0x55],
    header: Header,
    length: u16(1),
    tag: "type",
    types: { 1: Telemetry },
    onError: "throw",
  })
  const frame = strict.frame(1, new Uint8Array(8))
  expect(strict.unframe(frame)).toHaveLength(1)
  expect(() => strict.unframe(concat([new Uint8Array([0]), frame]))).toThrow(FramingError)
  try {
    strict.unframe(frame.subarray(0, 10))
  } catch (e) {
    expect(e).toBeInstanceOf(FramingError)
    expect((e as FramingError).reason).toBe("truncated")
  }
})

test("a protocol's length field can count something else, through fromStruct", () => {
  // Here the length counts the header too
  class TotalHeader extends defineStruct({ total: u8(0), type: u8(1) }) {
    static BYTE_LENGTH = 2
  }
  type Fields = { total: number }
  const framing = defineFraming({
    header: TotalHeader,
    length: fromStruct(
      (h: Fields) => h.total - 2,
      (h: Fields, n) => {
        h.total = n + 2
      },
    ),
    tag: "type",
    types: { 7: Log },
  })
  const frame = framing.frame(7, new TextEncoder().encode("abc"))
  expect([...frame]).toEqual([5, 7, 97, 98, 99])
  const [p] = framing.unframe(concat([frame, frame]))
  expect(p.payload.text).toBe("abc")
})

test("without a delimiter, resync tries each following byte", () => {
  const framing = defineFraming({
    header: Header,
    length: u16(1),
    tag: "type",
    types: { 1: Telemetry },
    checksum: { type: u16be, compute: crc16 },
  })
  const frame = framing.frame(1, new Uint8Array(8))
  expect(framing.unframe(concat([new Uint8Array([5, 6]), frame, frame]))).toHaveLength(2)
})

test("frames go through web streams both ways", async () => {
  const chunks = sampleStream()
  const bytes = new ReadableStream<PacketInput<typeof packetTypes>>({
    start(controller) {
      // Payloads as structs: frameTransformer copies their bytes
      for (const p of packets.unframe(concat(chunks))) controller.enqueue(p)
      controller.close()
    },
  })
    .pipeThrough(new TransformStream(packets.frameTransformer()))
    // Split into 4-byte chunks, as a socket might
    .pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          for (let at = 0; at < chunk.byteLength; at += 4)
            controller.enqueue(chunk.slice(at, at + 4))
        },
      }),
    )
  const read = []
  for await (const p of bytes.pipeThrough(new TransformStream(packets.unframeTransformer()))) {
    read.push(p)
  }
  expect(read.map((p) => [...p.bytes])).toEqual(chunks.map((c) => [...c]))
})

test("writing checks the packet type and the payload size", () => {
  // @ts-expect-error -- not a packet type
  expect(() => packets.frame(4, new Uint8Array(1))).toThrow(TypeError)
  // Samples has no BYTE_LENGTH, so build needs one
  expect(() => packets.build(2, () => {})).toThrow(TypeError)
  expect(() => packets.frame(3, new Uint8Array(70000))).toThrow(RangeError)
})
