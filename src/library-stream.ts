/**
 * @file Structs that arrive one after another in a stream of bytes, and back: a layer on top of the
 *   types of a library. What arrives is a sequence whose bytes are not all there yet, so all of it
 *   is read by the steps of one. A piece is copied once, and is shared by the views of what is in
 *   it.
 */

import { structBytes, type Struct } from "./core.ts"
import { SequencePlan, START, step, type ListShape } from "./library-list.ts"
import { FIELD, nameOf, sizeOf } from "./library-plan.ts"
import type { ViewedPlan } from "./library-views.ts"
import type { AnyType, Measurer, SequenceView, StructSource, Viewer } from "./library.ts"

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

/** The class of a struct type, or one that extends it; or another type that makes views */
type Viewable = AnyType & { view(source: StructSource): unknown }
type Viewed<T> = T extends new (source: StructSource) => infer View
  ? View
  : T extends Viewer<infer View>
    ? View
    : never

/**
 * Reads structs from a stream of bytes, whatever pieces it comes in. They can be of different
 * types, such as a file's header and then its records. Wait for each read before the next.
 *
 * Structs that arrive in one piece are views of one buffer, which stays in memory as long as any of
 * them does. Copy one that is to be kept for long: `Record.view(structBytes(record).slice())`.
 *
 * @example
 *   const input = new StreamReader(response.body)
 *   const header = await input.read(Header)
 *   for await (const record of input.readAll(Record)) console.log(record.id)
 */
export class StreamReader {
  readonly #chunks: AsyncIterator<Uint8Array> | Iterator<Uint8Array>
  readonly #maxSize: number
  /** A buffer of what has arrived, not the source's own. What is before `#at` is read already. */
  #arrived: DataView = new DataView(new ArrayBuffer(0))
  #at = 0

  /**
   * @param options.maxSize The most bytes that one struct can take. The sizes in a stream can be
   *   anything, and all of a struct is kept in memory until its end arrives.
   */
  constructor(source: ByteSource, { maxSize = Infinity }: { readonly maxSize?: number } = {}) {
    this.#chunks = chunksOf(source)
    this.#maxSize = maxSize
  }

  /**
   * A view of the next struct, or `undefined` if the stream ends before it starts
   *
   * @throws {RangeError} If the stream ends in the middle of it, it is larger than `maxSize`, or it
   *   does not say where it ends: see `readRest`
   */
  async read<T extends Viewable & Measurer>(type: T): Promise<Viewed<T> | undefined> {
    for await (const item of this.readAll(type)) return item
    return undefined
  }

  /**
   * Every struct from here to the end of the stream, which must all be of one type. Leaving the
   * loop early leaves the stream open, for what is read next: see `cancel`.
   *
   * @throws {RangeError} As `read` does
   */
  readAll<T extends Viewable & Measurer>(type: T): AsyncGenerator<Viewed<T>, void, undefined> {
    const { plan } = type[FIELD]
    // A class that extends that of a type makes its own views
    const isExtended =
      "prototype" in type && type.prototype !== (plan as ViewedPlan).views.prototype
    const make = (view: unknown) => type.view(structBytes(view as Struct))
    const items = new SequencePlan(plan)
    return this.#steps<Viewed<T>>(items, items.shape(), isExtended ? make : undefined)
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
  readItems<Item>(
    type: AnyType & Viewer<SequenceView<Item>>,
    { size }: { readonly size?: number } = {},
  ): AsyncGenerator<Item, void, undefined> {
    const plan = type[FIELD].plan as SequencePlan
    return this.#steps(plan, plan.shape(size && sizeOf(size, "size", plan)))
  }

  /** The items of a sequence that starts here. It waits only for what is not there yet. */
  async *#steps<Item>(
    plan: SequencePlan,
    shape: ListShape,
    make?: (item: unknown) => unknown,
  ): AsyncGenerator<Item, void, undefined> {
    let cursor = START
    for (;;) {
      const list = { plan, shape, dataView: this.#arrived, byteOffset: this.#at - cursor.at }
      const taken = step(list, cursor)
      if (taken.kind === "done") return
      const { at } = cursor
      if (taken.kind === "item") {
        const { part, next } = taken
        this.#checkSize(next.at - at)
        const item = plan.item.get(list, part)
        this.#at += next.at - at
        cursor = next
        yield (make === undefined ? item : make(item)) as Item
        continue
      }
      const size = taken.end - at
      this.#checkSize(size)
      const available = await this.#fill(size)
      if (size <= available) continue
      if (available === 0 && taken.canEnd) return
      throw new RangeError(
        `The stream ends ${available} bytes into ${nameOf(plan.item)}, which takes ${size} or more`,
      )
    }
  }

  /**
   * The struct that the rest of the stream is, once that has ended: for one that does not say where
   * it ends, so that `read` cannot find it
   *
   * @throws {RangeError} If the rest is not exactly one, or is larger than `maxSize`
   */
  async readRest<T extends Viewable>(type: T): Promise<Viewed<T>> {
    if (this.#maxSize < (await this.#fill(this.#maxSize + 1))) {
      throw new RangeError(`The rest is more than the ${this.#maxSize} bytes that are read at most`)
    }
    const bytes = new Uint8Array(this.#arrived.buffer, this.#at)
    this.#at = this.#arrived.byteLength
    return type.view(bytes) as Viewed<T>
  }

  /** Tell the source that no more is wanted */
  async cancel(): Promise<void> {
    await this.#chunks.return?.()
  }

  #checkSize(size: number): void {
    if (size <= this.#maxSize) return
    throw new RangeError(`It takes ${size} bytes or more, but at most ${this.#maxSize} are read`)
  }

  /** Wait until there are `size` bytes to read, or the stream ends: gives how many there are */
  async #fill(size: number): Promise<number> {
    const left = new Uint8Array(this.#arrived.buffer, this.#at)
    const parts = [left]
    let { length } = left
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
    if (length === left.length) return length
    let bytes = parts[1]!
    if (bytes.length < length) {
      bytes = new Uint8Array(length)
      let at = 0
      for (const part of parts) {
        bytes.set(part, at)
        at += part.length
      }
    }
    this.#arrived = new DataView(bytes.buffer)
    this.#at = 0
    return length
  }
}

/** A web stream is read with its reader, since not every browser can iterate over one */
function chunksOf(source: ByteSource): AsyncIterator<Uint8Array> | Iterator<Uint8Array> {
  if ("getReader" in source) {
    const reader = source.getReader()
    return {
      next: () => reader.read() as Promise<IteratorResult<Uint8Array>>,
      return: async () => {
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
