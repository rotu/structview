/**
 * @file Framing: cut a stream of bytes into packets, each a header struct and a payload struct
 *   whose type the header names, and write packets back as bytes. Each frame is an optional
 *   delimiter (sync bytes), a header of fixed size, a payload whose length the header gives, and an
 *   optional checksum.
 */

import { structBytes, type Struct } from "./core.ts"
import type { ScalarType, StructConstructor } from "./types.ts"

/** A struct class of fixed size, for a frame's header */
export type HeaderClass<H extends object> = StructConstructor<H> & { readonly BYTE_LENGTH: number }

/** A struct class for a payload: of fixed size, or sized by the frame */
export type PayloadClass<P extends object = object> = StructConstructor<P> & {
  readonly prototype: Struct
  readonly BYTE_LENGTH?: number
}

/**
 * The checksum after each payload. `compute` gets the bytes it covers and returns the value, which
 * `type` reads and writes (`u16be`, `u32`, or a scalar type of your own).
 */
export type FrameChecksum<T> = {
  readonly type: ScalarType<T>
  readonly compute: (bytes: Uint8Array) => T
  /** What the checksum covers: the header and payload (the default), or the delimiter too */
  readonly covers?: "header-and-payload" | "frame"
}

/** How to read and write frames; see `defineFraming` */
export type FramingOptions<
  H extends object,
  Tag extends keyof H,
  Types extends Readonly<Record<PropertyKey, PayloadClass>>,
> = {
  /** Bytes that start every frame, for finding the next frame after an error */
  readonly delimiter?: ArrayLike<number>
  readonly header: HeaderClass<H>
  /**
   * The payload's length in bytes, from the header: one of its fields, such as `u16(2)` (the same
   * descriptor as the header's field), or `fromStruct` for a protocol whose length counts something
   * else. `frame` and `build` write it through the descriptor's setter.
   */
  readonly length: { readonly get?: () => number; readonly set?: (value: number) => void }
  /** The header field whose value names the payload's type */
  readonly tag: Tag
  /** The payload struct class for each value of the tag */
  readonly types: Types
  readonly checksum?: FrameChecksum<any>
  /** Frames with a longer payload are errors. Default 65536. */
  readonly maxPayloadLength?: number
  /**
   * On a bad frame: `"resync"` (the default) skips to the next delimiter and goes on; `"throw"`
   * throws a `FramingError`. Without a delimiter, resyncing tries each following byte in turn.
   */
  readonly onError?: "resync" | "throw"
  /** Called with the bytes resyncing skips, and why */
  readonly onSkip?: (skipped: SkippedBytes) => void
}

/** Why bytes were skipped, or a frame was rejected */
export type FramingErrorReason = "delimiter" | "length" | "type" | "checksum" | "truncated"

/** Bytes skipped while resyncing, and why */
export type SkippedBytes = { readonly reason: FramingErrorReason; readonly bytes: Uint8Array }

/** A bad frame, when `onError` is `"throw"` */
export class FramingError extends Error {
  readonly reason: FramingErrorReason
  constructor(reason: FramingErrorReason, message: string) {
    super(message)
    this.name = "FramingError"
    this.reason = reason
  }
}

/**
 * A packet: its type (the header's tag), header and payload, which are views of the frame's bytes,
 * and the bytes of the whole frame. Checking `type` narrows `payload`.
 */
export type Packet<H extends object, Types extends Readonly<Record<PropertyKey, PayloadClass>>> = {
  [K in keyof Types]: {
    readonly type: K extends `${infer N extends number}` ? N : K
    readonly header: H
    readonly payload: InstanceType<Types[K]>
    readonly bytes: Uint8Array
  }
}[keyof Types]

/** The part of a `TransformStreamDefaultController` a transformer uses */
export interface FramingStreamController<O> {
  enqueue(chunk: O): void
}

/** A transformer for `new TransformStream(...)` */
export interface FramingTransformer<I, O> {
  transform(chunk: I, controller: FramingStreamController<O>): void
  flush(controller: FramingStreamController<O>): void
}

/** A packet to write: its type, and its payload as a struct or as bytes */
export type PacketInput<Types extends Readonly<Record<PropertyKey, PayloadClass>>> = {
  [K in keyof Types]: {
    readonly type: K extends `${infer N extends number}` ? N : K
    readonly payload: InstanceType<Types[K]> | Uint8Array
  }
}[keyof Types]

/** Reads and writes the frames `defineFraming` describes */
export interface Framing<
  H extends object,
  Types extends Readonly<Record<PropertyKey, PayloadClass>>,
> {
  /** The packets in `bytes`, whose views share its memory. A frame cut off at the end is an error. */
  unframe(bytes: Uint8Array): Packet<H, Types>[]
  /** A new incremental reader, for bytes that come in chunks */
  unframer(): Unframer<H, Types>
  /**
   * A transformer from chunks of bytes to packets: `readable.pipeThrough(new
   * TransformStream(framing.unframeTransformer()))`
   */
  unframeTransformer(): FramingTransformer<Uint8Array, Packet<H, Types>>
  /** The frame of a packet, with its payload copied from a struct or bytes */
  frame<K extends keyof Types>(
    type: K extends `${infer N extends number}` ? N : K,
    payload: InstanceType<Types[K]> | Uint8Array,
    fillHeader?: (header: H) => void,
  ): Uint8Array
  /**
   * The frame of a packet built in place: `fill` writes the payload (and any other header fields),
   * then the checksum is computed. `byteLength` defaults to the payload class's `BYTE_LENGTH`.
   */
  build<K extends keyof Types>(
    type: K extends `${infer N extends number}` ? N : K,
    fill: (payload: InstanceType<Types[K]>, header: H) => void,
    byteLength?: number,
  ): Uint8Array
  /**
   * A transformer from packets to frames: `new TransformStream(framing.frameTransformer())`, piped
   * to a byte stream
   */
  frameTransformer(): FramingTransformer<PacketInput<Types>, Uint8Array>
}

/**
 * Describe a framing: how packets are laid out in a stream of bytes.
 *
 * @example
 *   class Header extends defineStruct({ sync: u16be(0), type: u8(2), length: u16(3) }) {
 *     static BYTE_LENGTH = 5
 *   }
 *   const packets = defineFraming({
 *     delimiter: [0xaa, 0x55],
 *     header: Header,
 *     length: u16(3),
 *     tag: "type",
 *     types: { 1: Telemetry, 2: Command },
 *     checksum: { type: u16be, compute: crc16 },
 *   })
 *   for await (const packet of readable.pipeThrough(
 *     new TransformStream(packets.unframeTransformer()),
 *   )) {
 *     if (packet.type === 1) console.log(packet.payload.temperature)
 *   }
 */
export function defineFraming<
  H extends object,
  Tag extends keyof H,
  const Types extends Readonly<Record<PropertyKey, PayloadClass>>,
>(options: FramingOptions<H, Tag, Types>): Framing<H, Types> {
  const layout = frameLayout(options)
  const framing: Framing<H, Types> = {
    unframe(bytes) {
      const reader = new Unframer<H, Types>(layout)
      const packets = reader.push(bytes)
      packets.push(...reader.end())
      return packets
    },
    unframer: () => new Unframer<H, Types>(layout),
    unframeTransformer() {
      const reader = new Unframer<H, Types>(layout)
      return {
        transform(chunk, controller) {
          for (const packet of reader.push(chunk)) controller.enqueue(packet)
        },
        flush(controller) {
          for (const packet of reader.end()) controller.enqueue(packet)
        },
      }
    },
    frame(type, payload, fillHeader) {
      const bytes =
        payload instanceof Uint8Array ? payload : structBytes(payload as unknown as Struct)
      return writeFrame(layout, type, bytes.byteLength, (payloadView, header) => {
        payloadView.set(bytes)
        fillHeader?.(header as H)
      })
    },
    build(type, fill, byteLength) {
      const Payload = payloadClass(layout, type)
      const length = byteLength ?? Payload.BYTE_LENGTH
      if (length === undefined) {
        throw new TypeError("byteLength is required, because the payload class has no BYTE_LENGTH")
      }
      return writeFrame(layout, type, length, (payloadView, header) => {
        const payload = new Payload({
          buffer: payloadView.buffer,
          byteOffset: payloadView.byteOffset,
          byteLength: length,
        })
        fill(payload as InstanceType<Types[keyof Types]>, header as H)
      })
    },
    frameTransformer() {
      return {
        transform: (packet, controller) => {
          controller.enqueue(framing.frame(packet.type as never, packet.payload as never))
        },
        flush() {},
      }
    },
  }
  return framing
}

// ---- layout -------------------------------------------------------------------------------------

/** @internal What reading and writing frames needs, checked once */
export interface FrameLayout {
  readonly delimiter: Uint8Array
  readonly Header: HeaderClass<object>
  readonly headerByteLength: number
  readonly getLength: (header: object) => number
  readonly setLength: ((header: object, value: number) => void) | undefined
  readonly tag: PropertyKey
  readonly types: Readonly<Record<PropertyKey, PayloadClass>>
  readonly checksum: FrameChecksum<unknown> | undefined
  readonly checksumByteLength: number
  readonly maxPayloadLength: number
  readonly resync: boolean
  readonly onSkip: ((skipped: SkippedBytes) => void) | undefined
}

function frameLayout(options: FramingOptions<any, any, any>): FrameLayout {
  const delimiter = Uint8Array.from(options.delimiter ?? [])
  const headerByteLength = options.header.BYTE_LENGTH
  if (!(Number.isInteger(headerByteLength) && headerByteLength >= 0)) {
    throw new RangeError("header.BYTE_LENGTH must be a non-negative integer")
  }
  const { get, set } = options.length
  if (typeof get !== "function") {
    throw new TypeError("length must be a numeric field of the header, such as u16(2)")
  }
  const checksum = options.checksum
  const checksumByteLength = checksum?.type.BYTE_LENGTH ?? 0
  if (checksum !== undefined && typeof checksum.compute !== "function") {
    throw new TypeError("checksum.compute must be a function")
  }
  const maxPayloadLength = options.maxPayloadLength ?? 65536
  if (!(Number.isSafeInteger(maxPayloadLength) && maxPayloadLength >= 0)) {
    throw new RangeError("maxPayloadLength must be a non-negative integer")
  }
  return {
    delimiter,
    Header: options.header,
    headerByteLength,
    getLength: (header) => get.call(header),
    setLength: set && ((header, value) => set.call(header, value)),
    tag: options.tag,
    types: options.types,
    checksum,
    checksumByteLength,
    maxPayloadLength,
    resync: (options.onError ?? "resync") === "resync",
    onSkip: options.onSkip,
  }
}

function payloadClass(layout: FrameLayout, type: PropertyKey): PayloadClass {
  const Payload = Object.hasOwn(layout.types, type) ? layout.types[type] : undefined
  if (Payload === undefined) throw new TypeError(`No payload type for tag ${String(type)}`)
  return Payload
}

// ---- reading ------------------------------------------------------------------------------------

type ParseResult =
  | { readonly kind: "packet"; readonly packet: unknown; readonly end: number }
  | { readonly kind: "need"; readonly byteLength: number }
  | { readonly kind: "error"; readonly reason: FramingErrorReason; readonly message: string }

/**
 * Parse the frame at `start` in `data`: a packet and where it ends, how many bytes from `start` it
 * needs if they are not all there yet, or why it is not a frame
 */
function parseFrame(layout: FrameLayout, data: Uint8Array, start: number): ParseResult {
  const { delimiter, headerByteLength } = layout
  const available = data.byteLength - start
  const delimiterLength = delimiter.byteLength
  for (let k = 0; k < delimiterLength && k < available; k++) {
    if (data[start + k] !== delimiter[k]) {
      return { kind: "error", reason: "delimiter", message: "Expected a delimiter" }
    }
  }
  const headerEnd = delimiterLength + headerByteLength
  if (available < headerEnd) return { kind: "need", byteLength: headerEnd }

  const header = new layout.Header({
    buffer: data.buffer,
    byteOffset: data.byteOffset + start + delimiterLength,
    byteLength: headerByteLength,
  })
  const payloadLength = layout.getLength(header)
  if (!(Number.isSafeInteger(payloadLength) && payloadLength >= 0)) {
    return { kind: "error", reason: "length", message: `Invalid payload length ${payloadLength}` }
  }
  if (payloadLength > layout.maxPayloadLength) {
    return {
      kind: "error",
      reason: "length",
      message: `Payload length ${payloadLength} is over maxPayloadLength ${layout.maxPayloadLength}`,
    }
  }
  const type = (header as Record<PropertyKey, unknown>)[layout.tag] as PropertyKey
  const Payload = Object.hasOwn(layout.types, type) ? layout.types[type] : undefined
  if (Payload === undefined) {
    return { kind: "error", reason: "type", message: `Unknown packet type ${String(type)}` }
  }
  if (Payload.BYTE_LENGTH !== undefined && payloadLength < Payload.BYTE_LENGTH) {
    return {
      kind: "error",
      reason: "length",
      message: `Payload length ${payloadLength} is less than the BYTE_LENGTH of type ${String(type)}`,
    }
  }
  const payloadEnd = headerEnd + payloadLength
  const frameLength = payloadEnd + layout.checksumByteLength
  if (available < frameLength) return { kind: "need", byteLength: frameLength }

  const checksum = layout.checksum
  if (checksum !== undefined) {
    const coveredStart = checksum.covers === "frame" ? start : start + delimiterLength
    const expected = checksum.compute(data.subarray(coveredStart, start + payloadEnd))
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
    if (checksum.type.decode(view, start + payloadEnd) !== expected) {
      return { kind: "error", reason: "checksum", message: "Checksum mismatch" }
    }
  }
  const payload = new Payload({
    buffer: data.buffer,
    byteOffset: data.byteOffset + start + headerEnd,
    byteLength: payloadLength,
  })
  const packet = {
    type,
    header,
    payload,
    bytes: data.subarray(start, start + frameLength),
  }
  return { kind: "packet", packet, end: start + frameLength }
}

/**
 * Reads packets from bytes that come in chunks. A frame inside one chunk is read in place: its
 * packet's views share the chunk's memory, so do not reuse a chunk's buffer for later bytes. A
 * frame split across chunks is copied into a buffer of its own.
 */
export class Unframer<H extends object, Types extends Readonly<Record<PropertyKey, PayloadClass>>> {
  readonly #layout: FrameLayout
  /** The start of a frame cut off at the end of the last chunk, and how much of it there is */
  #pending: Uint8Array | undefined = undefined
  #pendingLength = 0

  /** @internal Use `framing.unframer()` */
  constructor(layout: FrameLayout) {
    this.#layout = layout
  }

  /** Read a chunk: the packets that end in it */
  push(chunk: Uint8Array): Packet<H, Types>[] {
    const packets: Packet<H, Types>[] = []
    let data = chunk
    let start = 0
    // First, finish a frame begun in an earlier chunk, a copy
    while (this.#pending !== undefined) {
      const pending = this.#pending.subarray(0, this.#pendingLength)
      const result = parseFrame(this.#layout, pending, 0)
      if (result.kind === "need") {
        if (start === data.byteLength) return packets
        const take = Math.min(result.byteLength - this.#pendingLength, data.byteLength - start)
        this.#append(data.subarray(start, start + take), result.byteLength)
        start += take
      } else if (result.kind === "packet") {
        packets.push(result.packet as Packet<H, Types>)
        this.#pending = undefined
      } else {
        // Go on from the byte after this one's start: the rest of it, then the rest of the chunk
        this.#fail(result, pending, 0)
        const rest = new Uint8Array(pending.byteLength - 1 + data.byteLength - start)
        rest.set(pending.subarray(1))
        rest.set(data.subarray(start), pending.byteLength - 1)
        this.#pending = undefined
        data = rest
        start = 0
      }
    }
    // Then read frames in place
    this.#scan(data, start, packets, false)
    return packets
  }

  /**
   * The end of the bytes. A frame cut off at the end is an error; when resyncing, it is skipped up
   * to the next delimiter in it, and frames after that are read.
   */
  end(): Packet<H, Types>[] {
    const packets: Packet<H, Types>[] = []
    if (this.#pending !== undefined && this.#pendingLength > 0) {
      const data = this.#pending.subarray(0, this.#pendingLength)
      this.#pending = undefined
      this.#scan(data, 0, packets, true)
    }
    this.#pending = undefined
    return packets
  }

  /**
   * Read frames in `data` from `start` into `packets`. A frame cut off at the end becomes the
   * pending frame, or at the end of the bytes (`atEnd`), an error.
   */
  #scan(data: Uint8Array, start: number, packets: Packet<H, Types>[], atEnd: boolean): void {
    while (start < data.byteLength) {
      const result = parseFrame(this.#layout, data, start)
      if (result.kind === "packet") {
        packets.push(result.packet as Packet<H, Types>)
        start = result.end
      } else if (result.kind === "need" && !atEnd) {
        this.#pending = undefined
        this.#pendingLength = 0
        this.#append(data.subarray(start), result.byteLength)
        return
      } else if (result.kind === "need") {
        start = this.#fail(
          { reason: "truncated", message: "The bytes end in the middle of a frame" },
          data,
          start,
        )
      } else {
        start = this.#fail(result, data, start)
      }
    }
  }

  /** Copy `bytes` onto the pending frame, making room for `byteLength` in all */
  #append(bytes: Uint8Array, byteLength: number): void {
    const capacity = Math.max(byteLength, this.#pendingLength + bytes.byteLength)
    if (this.#pending === undefined || this.#pending.byteLength < capacity) {
      const grown = new Uint8Array(capacity)
      if (this.#pending !== undefined) grown.set(this.#pending.subarray(0, this.#pendingLength))
      this.#pending = grown
    }
    this.#pending.set(bytes, this.#pendingLength)
    this.#pendingLength += bytes.byteLength
  }

  /** Throw, or skip to where the next frame may start in `data`, and return that */
  #fail(
    result: { reason: FramingErrorReason; message: string },
    data: Uint8Array,
    start: number,
  ): number {
    const next = this.#nextCandidate(data, start + 1)
    this.#skip(result.reason, result.message, data.subarray(start, next))
    return next
  }

  #skip(reason: FramingErrorReason, message: string, bytes: Uint8Array): void {
    if (!this.#layout.resync) throw new FramingError(reason, message)
    this.#layout.onSkip?.({ reason, bytes })
  }

  /**
   * Where the next frame may start, from `from`: the next delimiter, or the start of a delimiter
   * cut off at the end; without a delimiter, `from`
   */
  #nextCandidate(data: Uint8Array, from: number): number {
    const delimiter = this.#layout.delimiter
    if (delimiter.byteLength === 0) return Math.min(from, data.byteLength)
    for (let at = from; at < data.byteLength; at++) {
      let k = 0
      while (
        k < delimiter.byteLength &&
        at + k < data.byteLength &&
        data[at + k] === delimiter[k]
      ) {
        k++
      }
      if (k === delimiter.byteLength || at + k === data.byteLength) return at
    }
    return data.byteLength
  }
}

// ---- writing ------------------------------------------------------------------------------------

function writeFrame(
  layout: FrameLayout,
  type: PropertyKey,
  payloadLength: number,
  fill: (payload: Uint8Array, header: object) => void,
): Uint8Array {
  payloadClass(layout, type)
  if (layout.setLength === undefined) {
    throw new TypeError("Cannot write frames: the length field has no setter")
  }
  if (payloadLength > layout.maxPayloadLength) {
    throw new RangeError(`Payload length ${payloadLength} is over maxPayloadLength`)
  }
  const { delimiter, headerByteLength, checksumByteLength } = layout
  const headerStart = delimiter.byteLength
  const payloadStart = headerStart + headerByteLength
  const payloadEnd = payloadStart + payloadLength
  const bytes = new Uint8Array(payloadEnd + checksumByteLength)
  bytes.set(delimiter)
  const header = new layout.Header({
    buffer: bytes.buffer,
    byteOffset: headerStart,
    byteLength: headerByteLength,
  })
  // The tag field holds a number for numeric tags, which are string keys of `types`
  const tagValue = typeof type === "string" && /^-?\d+$/.test(type) ? Number(type) : type
  ;(header as Record<PropertyKey, unknown>)[layout.tag] = tagValue
  layout.setLength(header, payloadLength)
  fill(bytes.subarray(payloadStart, payloadEnd), header)
  if (layout.getLength(header) !== payloadLength) {
    throw new RangeError("The length field cannot hold the payload's length")
  }
  const checksum = layout.checksum
  if (checksum !== undefined) {
    const coveredStart = checksum.covers === "frame" ? 0 : headerStart
    const value = checksum.compute(bytes.subarray(coveredStart, payloadEnd))
    checksum.type.encode(new DataView(bytes.buffer), payloadEnd, value)
  }
  return bytes
}
