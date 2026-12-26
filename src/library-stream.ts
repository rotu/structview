/**
 * @file Structs that arrive one after another in a stream of bytes, and back: a layer on top of the
 *   types of a library. `read` uses only the `measure` and `view` of a type, and `readItems` takes
 *   the steps of a sequence. Every item is copied, and every read is asynchronous.
 */

import { structBytes, type Struct } from "./core.ts"
import { ITEMS, type Viewer, type ItemSource } from "./library-types.ts"
import { nameOf } from "./library-plan.ts"
import { START, step } from "./library-step.ts"
import type { StructSource } from "./library.ts"

/** The part of a web stream's reader that is used here: this project's `lib` has no streams */
interface ChunkReader {
  read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array | undefined }>
  cancel(): Promise<void>
  releaseLock(): void
}

/** Bytes in pieces of any size: a web `ReadableStream`, or something to iterate over */
export type ByteSource =
  | { getReader(): ChunkReader }
  | AsyncIterable<Uint8Array>
  | Iterable<Uint8Array>

/** The class of a struct type, or one that extends it */
interface ViewableClass<T> {
  new (source: StructSource): T
  measure(source: StructSource): number
  view(source: StructSource): unknown
}

/**
 * Reads structs from a stream of bytes, whatever pieces it comes in. They can be of different
 * types, such as a file's header and then its records. Wait for each read before the next.
 *
 * @example
 *   const input = new StreamReader(response.body)
 *   const header = await input.read(Header)
 *   for await (const record of input.readAll(Record)) console.log(record.id)
 */
export class StreamReader {
  readonly #chunks: AsyncIterator<Uint8Array> | Iterator<Uint8Array>
  readonly #maxSize: number
  /** What has arrived and is not read yet: never changed, and not shared with the source */
  #bytes: Uint8Array = new Uint8Array(0)

  /**
   * @param options.maxSize The most bytes that one struct can take. The sizes in a stream can be
   *   anything, and all of a struct is kept in memory until its end arrives.
   */
  constructor(source: ByteSource, { maxSize = Infinity }: { readonly maxSize?: number } = {}) {
    this.#chunks = chunksOf(source)
    this.#maxSize = maxSize
  }

  /**
   * A view of the next struct, in a buffer of its own; or `undefined`, if the stream ends before it
   * starts
   *
   * @throws {RangeError} If the stream ends in the middle of it, it is larger than `maxSize`, or it
   *   does not say where it ends: see `readRest`
   */
  read<T>(type: ViewableClass<T>): Promise<T | undefined>
  read<T>(type: Viewer<T>): Promise<T | undefined>
  async read(type: ViewableClass<unknown> | Viewer<unknown>): Promise<unknown> {
    let size = 1
    for (;;) {
      await this.#fill(size)
      const available = this.#bytes.length
      if (available === 0) return undefined
      if (available < size) {
        throw new RangeError(
          `The stream ends ${available} bytes into something that takes ${size} or more`,
        )
      }
      size = type.measure(this.#bytes)
      this.#checkSize(size)
      if (size === 0) throw new RangeError("It takes no bytes, so a stream cannot hold it")
      if (size <= available) {
        const bytes = this.#bytes.slice(0, size)
        this.#bytes = this.#bytes.subarray(size)
        return type.view(bytes)
      }
    }
  }

  /**
   * Every struct from here to the end of the stream, which must all be of one type. Leaving the
   * loop early leaves the stream open, for what is read next: see `cancel`.
   *
   * @throws {RangeError} As `read` does
   */
  readAll<T>(type: ViewableClass<T>): AsyncGenerator<T, void, undefined>
  readAll<T>(type: Viewer<T>): AsyncGenerator<T, void, undefined>
  async *readAll(
    type: ViewableClass<unknown> | Viewer<unknown>,
  ): AsyncGenerator<unknown, void, undefined> {
    for (;;) {
      const item = await this.read(type as Viewer<unknown>)
      if (item === undefined) return
      yield item
    }
  }

  /**
   * The items of the sequence or array that starts here, each as soon as it is there: it is never
   * in memory as a whole. What follows it stays, to be read next. If nothing in its type says where
   * the sequence ends, it does where the stream does.
   *
   * @param options.size Its size, if something outside it says that. If it ends before that, the
   *   rest of those bytes stays too.
   * @throws {RangeError} If the stream ends before the sequence does, an item is larger than
   *   `maxSize`, or the items are not what they should be
   */
  async *readItems<Item>(
    type: { readonly [ITEMS]: ItemSource<Item> },
    { size }: { readonly size?: number } = {},
  ): AsyncGenerator<Item, void, undefined> {
    const { plan, read } = type[ITEMS]
    let cursor = START
    for (;;) {
      const { buffer, byteOffset, byteLength } = this.#bytes
      const dataView = new DataView(buffer, byteOffset, byteLength)
      const taken = step(plan, { dataView, origin: -cursor.at, size }, cursor)
      if (taken.kind === "done") {
        // Its `next` can end it after some padding
        this.#bytes = this.#bytes.subarray(taken.end - cursor.at)
        return
      }
      if (taken.kind === "item") {
        const { next } = taken
        const { at } = taken.part
        this.#checkSize(next.at - at)
        const bytes = this.#bytes.slice(at - cursor.at, next.at - cursor.at)
        this.#bytes = this.#bytes.subarray(next.at - cursor.at)
        cursor = next
        yield read(bytes)
        continue
      }
      this.#checkSize(taken.end - cursor.at)
      await this.#fill(taken.end - cursor.at)
      if (byteLength < this.#bytes.length) continue
      if (taken.canEnd) return
      throw new RangeError(`The stream ends ${byteLength} bytes into an item of ${nameOf(plan)}`)
    }
  }

  /**
   * The struct that the rest of the stream is, once that has ended: for one that does not say where
   * it ends, so that `read` cannot find it
   *
   * @throws {RangeError} If the rest is not exactly one, or is larger than `maxSize`
   */
  readRest<T>(type: ViewableClass<T>): Promise<T>
  readRest<T>(type: Viewer<T>): Promise<T>
  async readRest(type: ViewableClass<unknown> | Viewer<unknown>): Promise<unknown> {
    await this.#fill(this.#maxSize + 1)
    if (this.#maxSize < this.#bytes.length) {
      throw new RangeError(`The rest is more than the ${this.#maxSize} bytes that are read at most`)
    }
    const bytes = this.#bytes.slice()
    this.#bytes = new Uint8Array(0)
    return type.view(bytes)
  }

  /** Tell the source that no more is wanted */
  async cancel(): Promise<void> {
    await this.#chunks.return?.()
  }

  #checkSize(size: number): void {
    if (size <= this.#maxSize) return
    throw new RangeError(`It takes ${size} bytes or more, but at most ${this.#maxSize} are read`)
  }

  /** Wait until there are `size` bytes, or the stream ends */
  async #fill(size: number): Promise<void> {
    if (size <= this.#bytes.length) return
    const parts = [this.#bytes]
    let length = this.#bytes.length
    while (length < size) {
      const { done, value } = await this.#chunks.next()
      if (done === true) break
      if (!(value instanceof Uint8Array)) {
        throw new TypeError("Expected a stream of bytes, whose every piece is a Uint8Array")
      }
      // A copy, since the source can use its buffer again
      parts.push(new Uint8Array(value))
      length += value.length
    }
    this.#bytes = new Uint8Array(length)
    let at = 0
    for (const part of parts) {
      ;(this.#bytes as Uint8Array).set(part, at)
      at += part.length
    }
  }
}

/** A web stream is read with its reader, since not every browser can iterate over one */
function chunksOf(source: ByteSource): AsyncIterator<Uint8Array> | Iterator<Uint8Array> {
  if ("getReader" in source) {
    const reader = source.getReader()
    return {
      next: () => reader.read() as Promise<IteratorResult<Uint8Array>>,
      async return() {
        await reader.cancel()
        reader.releaseLock()
        return { done: true, value: undefined }
      },
    }
  }
  if (Symbol.asyncIterator in source) return source[Symbol.asyncIterator]()
  return source[Symbol.iterator]()
}

/**
 * The bytes of structs, one after another: the pieces of a stream that `StreamReader` can read.
 * Each is copied, so a program can use one struct again for the next.
 *
 * @example
 *   await ReadableStream.from(structChunks(packets)).pipeTo(writable)
 */
export async function* structChunks(
  structs: AsyncIterable<Struct> | Iterable<Struct>,
): AsyncGenerator<Uint8Array<ArrayBuffer>, void, undefined> {
  for await (const struct of structs) yield new Uint8Array(structBytes(struct))
}
