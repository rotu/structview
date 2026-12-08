#!/usr/bin/env node
/**
 * @file Throughput of SLIP decoding and encoding (src/slip.ts) through each API: one buffer, chunks
 *   pushed to a decoder, sync generators, async generators, and web streams, for small and large
 *   frames with and without bytes to escape. Prints, for each, MB of SLIP per second of wall time
 *   and of CPU time, and the longest the event loop went without a turn. Run: node
 *   scripts/slip-throughput.ts
 */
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
import { setImmediate as nextMacrotask } from "node:timers/promises"

const TOTAL = 32 << 20
const CHUNK = 64 << 10

function makeFrames(size: number, kind: "clean" | "random"): Uint8Array[] {
  let seed = 7
  const frames: Uint8Array[] = []
  for (let n = 0; n < TOTAL / size; n++) {
    const f = new Uint8Array(size)
    for (let k = 0; k < size; k++) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      const b = (seed >>> 16) & 0xff
      f[k] = kind === "clean" ? b & 0x7f : b
    }
    frames.push(f)
  }
  return frames
}
function chunk(bytes: Uint8Array): Uint8Array[] {
  const out = []
  for (let at = 0; at < bytes.byteLength; at += CHUNK) out.push(bytes.subarray(at, at + CHUNK))
  return out
}
async function* macrotaskEach<T>(items: T[]) {
  for (const x of items) {
    await nextMacrotask()
    yield x
  }
}

let sink = 0
type Run = () => unknown
async function measure(run: Run, bytes: number) {
  let best = { wall: Infinity, cpu: 0, maxBlock: 0 }
  for (let r = 0; r < 5; r++) {
    // A ticker that runs whenever the event loop gets a turn: the longest gap between its runs is
    // the longest time other tasks (timers, I/O callbacks) had to wait
    let running = true,
      prev = performance.now(),
      maxGap = 0
    const tick = () => {
      const now = performance.now()
      maxGap = Math.max(maxGap, now - prev)
      prev = now
      if (running) setImmediate(tick)
    }
    setImmediate(tick)
    await nextMacrotask()
    prev = performance.now()
    maxGap = 0
    const c0 = process.cpuUsage()
    const t0 = performance.now()
    await run()
    const wall = performance.now() - t0
    const c = process.cpuUsage(c0)
    await nextMacrotask()
    running = false
    if (wall < best.wall) best = { wall, cpu: (c.user + c.system) / 1000, maxBlock: maxGap }
  }
  const mb = bytes / (1 << 20)
  return `${(mb / (best.wall / 1000)).toFixed(0).padStart(5)} MB/s wall, ${(mb / (best.cpu / 1000)).toFixed(0).padStart(5)} MB/s CPU, max loop block ${best.maxBlock.toFixed(0).padStart(4)} ms`
}

for (const [size, kind] of [
  [64, "clean"],
  [64, "random"],
  [1500, "clean"],
  [1500, "random"],
] as const) {
  const frames = makeFrames(size, kind)
  const encoded = encodeSlip(frames)
  const chunks = chunk(encoded)
  const n = encoded.byteLength
  console.log(
    `\n== ${size} B frames, ${kind} payload: ${(n / (1 << 20)).toFixed(1)} MB SLIP, ${frames.length} frames, ${chunks.length} chunks`,
  )
  const consume = (f: Uint8Array) => {
    sink += f.byteLength
  }
  const decode: Record<string, Run> = {
    "buffer: decodeSlip(all)": () => decodeSlip(encoded).forEach(consume),
    "chunks: decoder.push per chunk": () => {
      const d = new SlipDecoder()
      for (const c of chunks) for (const f of d.push(c)) consume(f)
    },
    "sync generator: decodeSlipChunks": () => {
      for (const f of decodeSlipChunks(chunks)) consume(f)
    },
    "async generator, frame per await": async () => {
      for await (const f of decodeSlipAsync(chunks)) consume(f)
    },
    "async generator, array per chunk": async () => {
      async function* batches() {
        const d = new SlipDecoder()
        for (const c of chunks) yield d.push(c)
      }
      for await (const fs of batches()) for (const f of fs) consume(f)
    },
    "async, macrotask per chunk (I/O-like)": async () => {
      for await (const f of decodeSlipAsync(macrotaskEach(chunks))) consume(f)
    },
    "TransformStream, frame per enqueue": async () => {
      for await (const f of ReadableStream.from(chunks).pipeThrough(
        new TransformStream(slipDecodeTransformer()),
      ))
        consume(f)
    },
    "TransformStream, array per chunk": async () => {
      const d = new SlipDecoder()
      const s = ReadableStream.from(chunks).pipeThrough(
        new TransformStream<Uint8Array, Uint8Array[]>({
          transform(c, ctl) {
            ctl.enqueue(d.push(c))
          },
        }),
      )
      for await (const fs of s) for (const f of fs) consume(f)
    },
  }
  for (const [name, run] of Object.entries(decode))
    console.log(`decode ${name.padEnd(40)} ${await measure(run, n)}`)
  const encode: Record<string, Run> = {
    "buffer: encodeSlip(all)": () => consume(encodeSlip(frames)),
    "encoder.encode per frame": () => {
      const e = new SlipEncoder()
      for (const f of frames) consume(e.encode(f))
    },
    "sync generator: encodeSlipChunks": () => {
      for (const c of encodeSlipChunks(frames)) consume(c)
    },
    "async generator, chunk per frame": async () => {
      for await (const c of encodeSlipAsync(frames)) consume(c)
    },
    "TransformStream, chunk per frame": async () => {
      for await (const c of ReadableStream.from(frames).pipeThrough(
        new TransformStream(slipEncodeTransformer()),
      ))
        consume(c)
    },
  }
  for (const [name, run] of Object.entries(encode))
    console.log(`encode ${name.padEnd(40)} ${await measure(run, n)}`)
}
console.log("\n", sink > 0)
