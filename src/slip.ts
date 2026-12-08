/**
 * @file SLIP (RFC 1055) framing: each frame ends with END (0xC0); END and ESC (0xDB) inside a frame
 *   are sent as ESC ESC_END (0xDB 0xDC) and ESC ESC_ESC (0xDB 0xDD). The decoder finds END and ESC
 *   with `indexOf` and copies the bytes between them in one call, so its speed depends on how many
 *   escapes the data has, not on its size. A frame without escapes, wholly inside one chunk, is
 *   returned as a view of the chunk, not copied. Other frames, and every encoded frame, are written
 *   into shared 64 KiB slabs rather than buffers of their own: making an ArrayBuffer costs far more
 *   than copying a frame into one.
 */

export const SLIP_END = 0xc0
export const SLIP_ESC = 0xdb
export const SLIP_ESC_END = 0xdc
export const SLIP_ESC_ESC = 0xdd

/** Options for decoding SLIP */
export type SlipDecodeOptions = {
  /** Longer frames are dropped. Default 1 MiB. */
  readonly maxFrameLength?: number
  /** Called with the length of each frame dropped for being too long */
  readonly onDrop?: (byteLength: number) => void
}

/** Options for encoding SLIP */
export type SlipEncodeOptions = {
  /**
   * Send END before each frame too, as RFC 1055 suggests: the receiver then drops any line noise
   * before the frame as an empty or bad frame. Default true.
   */
  readonly leadingEnd?: boolean
}

const SLAB_BYTE_LENGTH = 64 * 1024

/**
 * Hands out pieces of shared slabs: one ArrayBuffer for many small frames. A piece stays valid; a
 * full slab is left to the frames in it, and a new one started.
 */
class Slab {
  #buffer = new Uint8Array(0)
  #used = 0

  /** A new piece of `byteLength` bytes */
  take(byteLength: number): Uint8Array {
    if (byteLength > SLAB_BYTE_LENGTH / 4) return new Uint8Array(byteLength)
    if (this.#used + byteLength > this.#buffer.byteLength) {
      this.#buffer = new Uint8Array(SLAB_BYTE_LENGTH)
      this.#used = 0
    }
    const piece = this.#buffer.subarray(this.#used, this.#used + byteLength)
    this.#used += byteLength
    return piece
  }

  /** Give back the end of the piece taken last: it used only `used` of its bytes */
  shrinkLast(piece: Uint8Array, used: number): Uint8Array {
    if (
      piece.buffer === this.#buffer.buffer &&
      piece.byteOffset + piece.byteLength === this.#used
    ) {
      this.#used -= piece.byteLength - used
    }
    return piece.subarray(0, used)
  }
}

/**
 * Copy `src[from, to)`, unescaping, into `dest` from `at`. `escaped` says whether the byte before
 * `from` was an ESC. Returns where it stopped in `dest`, and whether the last byte was an ESC.
 */
function unescapeInto(
  src: Uint8Array,
  from: number,
  to: number,
  dest: Uint8Array,
  at: number,
  escaped: boolean,
): { at: number; escaped: boolean } {
  let i = from
  if (escaped && i < to) {
    dest[at++] = unescapeByte(src[i++])
    escaped = false
  }
  while (i < to) {
    let esc = src.indexOf(SLIP_ESC, i)
    if (esc === -1 || esc >= to) esc = to
    dest.set(src.subarray(i, esc), at)
    at += esc - i
    if (esc === to) break
    if (esc + 1 === to) {
      escaped = true
      break
    }
    dest[at++] = unescapeByte(src[esc + 1])
    i = esc + 2
  }
  return { at, escaped }
}

/** The byte an escape sequence stands for. Not one of the two: the byte itself, as RFC 1055 says */
function unescapeByte(byte: number): number {
  return byte === SLIP_ESC_END ? SLIP_END : byte === SLIP_ESC_ESC ? SLIP_ESC : byte
}

/**
 * Decodes SLIP from bytes that come in chunks. Frames are views: of the chunk, for a frame without
 * escapes inside one chunk (so do not reuse a chunk's buffer for later bytes), else of a shared
 * slab. Empty frames are skipped.
 */
export class SlipDecoder {
  readonly #maxFrameLength: number
  readonly #onDrop: ((byteLength: number) => void) | undefined
  readonly #slab = new Slab()
  /** The decoded start of a frame that began in an earlier chunk */
  #pending: Uint8Array | undefined = undefined
  #pendingLength = 0
  #escaped = false
  /** Bytes of a too-long frame seen so far, while skipping to its END; -1 when not skipping */
  #dropping = -1

  constructor(options: SlipDecodeOptions = {}) {
    this.#maxFrameLength = options.maxFrameLength ?? 1 << 20
    this.#onDrop = options.onDrop
  }

  /** Decode a chunk: the frames that end in it */
  push(chunk: Uint8Array): Uint8Array[] {
    const frames: Uint8Array[] = []
    const length = chunk.byteLength
    let pos = 0
    // Where the next ESC is, so a chunk of many frames is searched once, not once per frame
    let nextEsc = -1
    while (pos < length) {
      let end = chunk.indexOf(SLIP_END, pos)
      const frameEnd = end === -1 ? length : end
      if (this.#dropping >= 0) {
        this.#dropping += frameEnd - pos
        if (end === -1) break
        this.#onDrop?.(this.#dropping)
        this.#dropping = -1
        pos = end + 1
        continue
      }
      if (this.#pending === undefined && !this.#escaped && end !== -1) {
        // The common case: a whole frame in this chunk
        const byteLength = frameEnd - pos
        if (byteLength > this.#maxFrameLength) {
          this.#onDrop?.(byteLength)
        } else if (byteLength > 0) {
          if (nextEsc < pos) {
            nextEsc = chunk.indexOf(SLIP_ESC, pos)
            if (nextEsc === -1) nextEsc = length
          }
          if (nextEsc >= frameEnd) {
            frames.push(chunk.subarray(pos, frameEnd))
          } else {
            const piece = this.#slab.take(byteLength)
            const { at } = unescapeInto(chunk, pos, frameEnd, piece, 0, false)
            frames.push(this.#slab.shrinkLast(piece, at))
          }
        }
        pos = end + 1
        continue
      }
      // A frame that goes on past this chunk, or began in an earlier one: decode onto the pending copy
      this.#appendDecoded(chunk, pos, frameEnd)
      if (this.#pendingLength > this.#maxFrameLength) {
        this.#dropping = this.#pendingLength
        this.#pending = undefined
        this.#pendingLength = 0
        this.#escaped = false
        if (end === -1) break
        this.#onDrop?.(this.#dropping)
        this.#dropping = -1
        pos = end + 1
        continue
      }
      if (end === -1) break
      if (this.#pendingLength > 0) {
        frames.push(this.#pending!.subarray(0, this.#pendingLength))
      }
      this.#pending = undefined
      this.#pendingLength = 0
      this.#escaped = false
      pos = end + 1
    }
    return frames
  }

  /** The end of the bytes: a last frame without its END is dropped, as a receiver would */
  end(): Uint8Array[] {
    if (this.#pendingLength > 0 || this.#dropping >= 0) {
      this.#onDrop?.(Math.max(this.#pendingLength, this.#dropping))
    }
    this.#pending = undefined
    this.#pendingLength = 0
    this.#escaped = false
    this.#dropping = -1
    return []
  }

  #appendDecoded(chunk: Uint8Array, from: number, to: number): void {
    // Decoding never makes bytes longer
    const needed = this.#pendingLength + (to - from)
    if (this.#pending === undefined || this.#pending.byteLength < needed) {
      const grown = new Uint8Array(Math.max(needed, 2 * (this.#pending?.byteLength ?? 0), 256))
      if (this.#pending !== undefined) grown.set(this.#pending.subarray(0, this.#pendingLength))
      this.#pending = grown
    }
    const { at, escaped } = unescapeInto(
      chunk,
      from,
      to,
      this.#pending,
      this.#pendingLength,
      this.#escaped,
    )
    this.#pendingLength = at
    this.#escaped = escaped
  }
}

/** Encodes frames as SLIP into shared slabs */
export class SlipEncoder {
  readonly #leadingEnd: boolean
  readonly #slab = new Slab()

  constructor(options: SlipEncodeOptions = {}) {
    this.#leadingEnd = options.leadingEnd ?? true
  }

  /** One frame's SLIP bytes */
  encode(frame: Uint8Array): Uint8Array {
    // At worst every byte is escaped, and there are two ENDs
    const out = this.#slab.take(2 * frame.byteLength + 2)
    const used = encodeInto(frame, out, this.#leadingEnd)
    return this.#slab.shrinkLast(out, used)
  }

  /** Several frames' SLIP bytes, as one chunk */
  encodeAll(frames: readonly Uint8Array[]): Uint8Array {
    let worst = 0
    for (const frame of frames) worst += 2 * frame.byteLength + 2
    const out = new Uint8Array(worst)
    let at = 0
    for (const frame of frames) at += encodeInto(frame, out.subarray(at), this.#leadingEnd)
    return out.subarray(0, at)
  }
}

/** Write `frame` as SLIP into `out`, which has room for the worst case. Returns the bytes used. */
function encodeInto(frame: Uint8Array, out: Uint8Array, leadingEnd: boolean): number {
  const length = frame.byteLength
  let at = 0
  if (leadingEnd) out[at++] = SLIP_END
  let i = 0
  let nextEnd = frame.indexOf(SLIP_END)
  let nextEsc = frame.indexOf(SLIP_ESC)
  if (nextEnd === -1) nextEnd = length
  if (nextEsc === -1) nextEsc = length
  while (true) {
    const special = nextEnd < nextEsc ? nextEnd : nextEsc
    out.set(frame.subarray(i, special), at)
    at += special - i
    if (special === length) break
    out[at++] = SLIP_ESC
    if (special === nextEnd) {
      out[at++] = SLIP_ESC_END
      nextEnd = frame.indexOf(SLIP_END, special + 1)
      if (nextEnd === -1) nextEnd = length
    } else {
      out[at++] = SLIP_ESC_ESC
      nextEsc = frame.indexOf(SLIP_ESC, special + 1)
      if (nextEsc === -1) nextEsc = length
    }
    i = special + 1
  }
  out[at++] = SLIP_END
  return at
}

// ---- buffers ------------------------------------------------------------------------------------

/** The frames in `bytes`. A last frame without its END is dropped. */
export function decodeSlip(bytes: Uint8Array, options?: SlipDecodeOptions): Uint8Array[] {
  const decoder = new SlipDecoder(options)
  const frames = decoder.push(bytes)
  decoder.end()
  return frames
}

/** `frames` as SLIP, in one buffer */
export function encodeSlip(frames: readonly Uint8Array[], options?: SlipEncodeOptions): Uint8Array {
  return new SlipEncoder(options).encodeAll(frames)
}

// ---- iterables ----------------------------------------------------------------------------------

/** The frames in chunks of SLIP bytes */
export function* decodeSlipChunks(
  chunks: Iterable<Uint8Array>,
  options?: SlipDecodeOptions,
): Generator<Uint8Array, void, undefined> {
  const decoder = new SlipDecoder(options)
  for (const chunk of chunks) yield* decoder.push(chunk)
  decoder.end()
}

/** Frames as chunks of SLIP bytes, one per frame */
export function* encodeSlipChunks(
  frames: Iterable<Uint8Array>,
  options?: SlipEncodeOptions,
): Generator<Uint8Array, void, undefined> {
  const encoder = new SlipEncoder(options)
  for (const frame of frames) yield encoder.encode(frame)
}

/** The frames in chunks of SLIP bytes that come asynchronously */
export async function* decodeSlipAsync(
  chunks: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  options?: SlipDecodeOptions,
): AsyncGenerator<Uint8Array, void, undefined> {
  const decoder = new SlipDecoder(options)
  for await (const chunk of chunks) yield* decoder.push(chunk)
  decoder.end()
}

/** Frames that come asynchronously, as chunks of SLIP bytes, one per frame */
export async function* encodeSlipAsync(
  frames: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  options?: SlipEncodeOptions,
): AsyncGenerator<Uint8Array, void, undefined> {
  const encoder = new SlipEncoder(options)
  for await (const frame of frames) yield encoder.encode(frame)
}

// ---- web streams --------------------------------------------------------------------------------

/** The part of a `TransformStreamDefaultController` a transformer uses */
export interface SlipStreamController {
  enqueue(chunk: Uint8Array): void
}

/** A transformer for `new TransformStream(...)` */
export interface SlipTransformer {
  transform(chunk: Uint8Array, controller: SlipStreamController): void
  flush(controller: SlipStreamController): void
}

/** A transformer from chunks of SLIP bytes to frames: `new TransformStream(slipDecodeTransformer())` */
export function slipDecodeTransformer(options?: SlipDecodeOptions): SlipTransformer {
  const decoder = new SlipDecoder(options)
  return {
    transform(chunk, controller) {
      for (const frame of decoder.push(chunk)) controller.enqueue(frame)
    },
    flush() {
      decoder.end()
    },
  }
}

/** A transformer from frames to SLIP bytes: `new TransformStream(slipEncodeTransformer())` */
export function slipEncodeTransformer(options?: SlipEncodeOptions): SlipTransformer {
  const encoder = new SlipEncoder(options)
  return {
    transform(frame, controller) {
      controller.enqueue(encoder.encode(frame))
    },
    flush() {},
  }
}
