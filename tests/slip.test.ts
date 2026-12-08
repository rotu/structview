import {
  decodeSlip,
  decodeSlipAsync,
  decodeSlipChunks,
  encodeSlip,
  encodeSlipAsync,
  encodeSlipChunks,
  SlipDecoder,
  SlipEncoder,
  slipDecodeTransformer,
  slipEncodeTransformer,
} from "#src/mod.ts"
import { expect, test } from "vitest"

/** Frames with every kind of byte, special bytes at the start, end, and next to each other */
function sampleFrames(): Uint8Array[] {
  let seed = 1
  const random = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff
  const frames = [
    Uint8Array.of(1, 2, 3),
    Uint8Array.of(0xc0),
    Uint8Array.of(0xdb),
    Uint8Array.of(0xdb, 0xc0, 0xdb, 0xdb, 0xc0, 0xc0),
    Uint8Array.of(0xdc, 0xdd, 0xdb, 0xdc),
  ]
  for (let n = 0; n < 40; n++) {
    const frame = new Uint8Array(1 + Math.floor(random() * 300))
    for (let k = 0; k < frame.length; k++) {
      // Plenty of special bytes
      const r = random()
      frame[k] = r < 0.05 ? 0xc0 : r < 0.1 ? 0xdb : Math.floor(random() * 256)
    }
    frames.push(frame)
  }
  return frames
}

const list = (frames: Iterable<Uint8Array>) => [...frames].map((f) => [...f])

function chunked(bytes: Uint8Array, size: number): Uint8Array[] {
  const chunks = []
  for (let at = 0; at < bytes.byteLength; at += size) chunks.push(bytes.slice(at, at + size))
  return chunks
}

test("encodes as RFC 1055 says", () => {
  expect([...encodeSlip([Uint8Array.of(1, 0xc0, 2, 0xdb, 3)])]).toEqual([
    0xc0, 1, 0xdb, 0xdc, 2, 0xdb, 0xdd, 3, 0xc0,
  ])
  expect([...encodeSlip([Uint8Array.of(1)], { leadingEnd: false })]).toEqual([1, 0xc0])
  expect([...new SlipEncoder().encode(Uint8Array.of())]).toEqual([0xc0, 0xc0])
})

test("decoding gives back the frames, however the bytes are split into chunks", () => {
  const frames = sampleFrames()
  const bytes = encodeSlip(frames)
  expect(list(decodeSlip(bytes))).toEqual(list(frames))
  for (const size of [1, 2, 3, 7, 64, 1000]) {
    expect(list(decodeSlipChunks(chunked(bytes, size)))).toEqual(list(frames))
  }
})

test("a frame without escapes in one chunk is a view of it, not a copy", () => {
  const bytes = encodeSlip([Uint8Array.of(1, 2, 3), Uint8Array.of(0xc0)])
  const [plain, escaped] = decodeSlip(bytes)
  expect(plain.buffer).toBe(bytes.buffer)
  expect(escaped.buffer).not.toBe(bytes.buffer)
})

test("an escape cut off at the end of a chunk is finished by the next", () => {
  const decoder = new SlipDecoder()
  expect(decoder.push(Uint8Array.of(0xc0, 5, 0xdb))).toEqual([])
  expect(list(decoder.push(Uint8Array.of(0xdc, 6, 0xc0)))).toEqual([[5, 0xc0, 6]])
})

test("empty frames are skipped, a bad escape keeps its byte, and a last frame without END is dropped", () => {
  expect(list(decodeSlip(Uint8Array.of(0xc0, 0xc0, 1, 0xdb, 7, 0xc0, 0xc0, 2)))).toEqual([[1, 7]])
})

test("frames over maxFrameLength are dropped, in one chunk or many", () => {
  const frames = [new Uint8Array(10), new Uint8Array(100), Uint8Array.of(1, 2)]
  const bytes = encodeSlip(frames)
  for (const size of [bytes.byteLength, 3]) {
    const dropped: number[] = []
    const read = decodeSlipChunks(chunked(bytes, size), {
      maxFrameLength: 50,
      onDrop: (n) => dropped.push(n),
    })
    expect(list(read)).toEqual([[...frames[0]], [1, 2]])
    expect(dropped.length).toBe(1)
    expect(dropped[0]).toBeGreaterThan(50)
  }
})

test("sync and async iterables, both ways", async () => {
  const frames = sampleFrames()
  const chunks = [...encodeSlipChunks(frames)]
  expect(list(decodeSlipChunks(chunks))).toEqual(list(frames))
  async function* slowly<T>(items: Iterable<T>) {
    for (const item of items) {
      await Promise.resolve()
      yield item
    }
  }
  const encoded = []
  for await (const chunk of encodeSlipAsync(slowly(frames))) encoded.push(chunk)
  const decoded = []
  for await (const frame of decodeSlipAsync(slowly(chunked(encodeSlip(frames), 5)))) {
    decoded.push(frame)
  }
  expect(list(decoded)).toEqual(list(frames))
  expect(list(decodeSlipChunks(encoded))).toEqual(list(frames))
})

test("web streams, both ways", async () => {
  const frames = sampleFrames()
  const bytes = ReadableStream.from(frames)
    .pipeThrough(new TransformStream(slipEncodeTransformer()))
    .pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          for (const piece of chunked(chunk, 4)) controller.enqueue(piece)
        },
      }),
    )
  const read = []
  for await (const frame of bytes.pipeThrough(new TransformStream(slipDecodeTransformer()))) {
    read.push(frame)
  }
  expect(list(read)).toEqual(list(frames))
})
