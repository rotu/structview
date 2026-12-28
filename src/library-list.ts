/**
 * @file Lists: items one after another. Those of a sequence are each of its own size. Those of an
 *   array are at equal distances, so that where each one is follows from its index.
 */

import { Struct, structBytes } from "./core.ts"
import { IS_SEQUENCE, registerArrayView } from "./internals.ts"
import type { SequenceView } from "./library.ts"
import {
  fillingFor,
  FITTING,
  nameOf,
  NeedsBytes,
  Plan,
  sizeOf,
  tell,
  throwNoEnd,
  throwTooShort,
  whatIs,
  type Count,
  type FieldInfo,
  type Filling,
  type Part,
  type Region,
  type Scope,
  type Shape,
} from "./library-plan.ts"
import {
  FRAME,
  framedMaker,
  frameOfView,
  ViewedPlan,
  type Framed,
  type ViewType,
} from "./library-views.ts"

/** The numbers of a list: `undefined` for each that is not known */
export interface ListShape extends Shape {
  readonly length: number | undefined
  readonly stride: number | undefined
  readonly item: Shape
}
/** Where a list is, before it is known where it ends */
interface ListStart extends Region {
  readonly plan: SequencePlan
  readonly shape: ListShape
}
interface ListFrame extends ListStart {
  readonly byteLength: number
}
/** Given where the list is, and the item in it */
type Until = (list: Region, item: Part) => boolean

/** What is said of a list beside its items. Its size is for the field that it is to say. */
export interface ListOptions {
  readonly length?: Count | undefined
  /** For an array */
  readonly stride?: Count | undefined
  /** What the stride is a multiple of, if that is not said */
  readonly align?: number | undefined
}

export class SequencePlan extends ViewedPlan {
  readonly item: Plan
  /** Whether an item is the last */
  readonly until: Until | undefined
  readonly stride: Count | undefined
  readonly align: number | undefined
  readonly length: Count | undefined
  override readonly numbers: readonly FieldInfo[]
  /** Its shape, if it takes no number from a field */
  protected readonly own: ListShape | undefined

  get kind(): string {
    return "sequence"
  }

  constructor(item: Plan, { length, stride, align }: ListOptions = {}, until?: Until) {
    super()
    this.item = item
    this.until = until
    this.length = length
    this.stride = stride
    this.align = align
    if (align !== undefined && sizeOf(align, "align", this) === 0) {
      throw new RangeError("Nothing is a multiple of 0")
    }
    if (align !== undefined && stride !== undefined) {
      throw new TypeError(`${nameOf(this)} takes a stride or an align, and not both`)
    }
    for (const [says, value] of Object.entries({ length, stride })) {
      if (typeof value === "number") sizeOf(value, says, this)
    }
    this.numbers = [
      ...item.numbers,
      ...[length, stride].filter((number) => typeof number === "object"),
    ]
    this.own = this.numbers.length === 0 ? this.shape() : undefined
  }

  get fixedSize(): number | undefined {
    return this.own?.size
  }
  get takesRest(): boolean {
    return (this.length ?? this.until) === undefined
  }
  // That its items fill its place is something to expect too, if both say how long it is
  get expects(): boolean {
    return true
  }

  shape(size?: number, filling?: Filling, scope?: Scope): ListShape {
    if (size === undefined && this.own !== undefined) return this.own
    const items = filling && itemsIn(filling)
    return this.shapeOf(size, items, firstOf(filling, items), scope)
  }
  protected shapeOf(
    given: number | undefined,
    items: readonly unknown[] | undefined,
    first: Filling | undefined,
    scope: Scope | undefined,
  ): ListShape {
    let length = this.number("length", scope, items?.length)
    if (given === FITTING && (length ?? this.until) === undefined) length = items?.length ?? 0
    const size = given === FITTING ? undefined : given
    const takesRest = (length ?? size ?? this.until) === undefined
    const item = this.item.shape(undefined, first, scope)
    return { size, takesRest, length, stride: undefined, item }
  }
  /** @param made What it is, going by what the list is made from */
  protected number(
    says: "length" | "stride",
    scope: Scope | undefined,
    made: number | null | undefined,
  ): number | undefined {
    const from = this[says]
    if (typeof from !== "object") return from
    if (scope !== undefined) return scope.number(says, from, this, made)
    throw new TypeError(
      `${nameOf(this)} depends on a field of a struct, so it is only for that struct`,
    )
  }

  protected frame(
    dataView: DataView,
    byteOffset: number,
    most: number,
    shape: ListShape,
    filling?: Filling,
  ): ListFrame {
    const { length, size } = shape
    if (isRest(this, shape)) throwNoEnd(this)
    if (size !== undefined && most < size) throwTooShort(this, size, most)
    const list = { plan: this, shape, dataView, byteOffset }
    const items = filling && itemsIn(filling)
    const throwCount = (count: string | number) => {
      throwAt(filling!, `It has ${items!.length} items, but there are ${count} in its place`)
    }
    if (items !== undefined && items.length !== (length ?? items.length)) throwCount(length!)
    // Its items are found when they are asked for
    if (size !== undefined && items === undefined) {
      return { plan: this, shape, dataView, byteOffset, byteLength: size }
    }
    let cursor = START
    for (;;) {
      const { index } = cursor
      const own = items && fillingFor({ values: items, path: filling!.path }, index)
      const taken = step(list, cursor, most, own)
      if (taken.kind === "more") {
        // Each item that is left takes at least a byte
        const left = length === undefined ? 0 : length - index - 1
        throw new NeedsBytes(byteOffset + taken.end + left * (shape.item.size ?? 1))
      }
      if (taken.kind === "done") {
        if (index < (items?.length ?? 0)) throwCount(index)
        // One that `until` ends can be made with bytes to spare
        if (size !== undefined && taken.end !== size && this.until === undefined) {
          throwAt(filling!, `It is ${taken.end} bytes, but its place is ${size}`)
        }
        return { plan: this, shape, dataView, byteOffset, byteLength: size ?? taken.end }
      }
      if (items?.length === index) throwCount("more")
      cursor = taken.next
    }
  }
  /** Where a list's items end, from its start. It goes through them. */
  endOf(list: ListFrame): number {
    const items = itemsOf(list)
    for (;;) {
      const { done, value } = items.next()
      if (done === true) return value
    }
  }

  /** Whether something can be wrong in an item that a view of the list does not find */
  protected get itemExpects(): boolean {
    return this.item.expects || this.item.fixedSize === undefined
  }
  protected *failingIn(list: ListFrame, prefix: string): Generator<string> {
    // The size of an array follows from its length. One that `until` ends says itself what is not
    // part of it.
    const { length, stride } = list.shape
    const isWhole = length !== undefined && stride === undefined && this.until === undefined
    if (!isWhole && !this.itemExpects) return
    const items = itemsOf(list)
    for (let i = 0; ; i++) {
      let item
      try {
        item = items.next()
      } catch (error) {
        // Where those after it are is not known
        if (!(error instanceof RangeError)) throw error
        yield `${prefix}${i}`
        return
      }
      if (item.done === true) {
        if (isWhole && item.value !== list.byteLength) yield prefix.slice(0, -1)
        return
      }
      yield* this.item.failing(list, item.value, `${prefix}${i}`)
    }
  }

  protected makeViews(): ViewType {
    const { prototype } = this.viewClass()
    registerArrayView(prototype)
    const Maker = framedMaker(prototype)
    return { prototype, make: (frame) => new Maker(frame) }
  }
  protected viewClass(): typeof Struct {
    const { item } = this
    class SequenceView extends Struct {
      *[Symbol.iterator](): Generator<unknown, void, undefined> {
        const list = (this as unknown as Framed<ListFrame>)[FRAME]
        for (const part of itemsOf(list)) yield item.get(list, part)
      }
    }
    Object.defineProperty(SequenceView.prototype, IS_SEQUENCE, { value: true })
    return SequenceView
  }
}

export class ArrayPlan extends SequencePlan {
  override get kind(): string {
    return "array"
  }

  override get takesRest(): boolean {
    // Its place does not say how far apart they are
    return (this.stride === undefined && this.item.takesRest) || super.takesRest
  }
  override get expects(): boolean {
    return this.itemExpects
  }

  protected override shapeOf(
    given: number | undefined,
    items: readonly unknown[] | undefined,
    first: Filling | undefined,
    scope: Scope | undefined,
  ): ListShape {
    let count = this.number("length", scope, items?.length)
    if (given === FITTING) count ??= items?.length ?? 0
    const size = given === FITTING ? undefined : given
    const item = this.item.shape(undefined, first, scope)
    const least = item.size && Math.ceil(item.size / (this.align ?? 1)) * (this.align ?? 1)
    const stride = this.strideOf(first, item, scope) ?? least
    // One with nothing in it needs no stride, such as rows whose length is 0 too
    if (!stride && (count ?? size) === 0 && !size) {
      return { size: 0, takesRest: false, length: 0, stride: 1, item }
    }
    if (stride === undefined) {
      return { size: undefined, takesRest: false, length: undefined, stride, item }
    }
    if (sizeOf(stride, "stride", this) < (item.size || 1)) {
      throw new RangeError(
        `The stride of ${nameOf(this)} must be at least ${item.size || 1}, not ${stride}`,
      )
    }
    const each = item.takesRest ? this.item.shape(stride, first, scope) : item
    // As many as fill its place, if nothing says how many
    const total = count ?? (size === undefined ? undefined : size / stride)
    if (total === undefined) return { size, takesRest: true, length: undefined, stride, item: each }
    const length = sizeOf(total, "length", this)
    if (size !== undefined && size !== length * stride) {
      throw new RangeError(`${nameOf(this)} is ${length * stride} bytes, but its place is ${size}`)
    }
    return { size: length * stride, takesRest: false, length, stride, item: each }
  }
  private strideOf(
    first: Filling | undefined,
    item: Shape,
    scope: Scope | undefined,
  ): number | undefined {
    if (typeof this.stride !== "object") return this.stride
    // That of the first will do, since one that does not fit is an error
    const made =
      first === undefined ? item.size : (this.item.shape(FITTING, first, scope).size ?? null)
    return this.number("stride", scope, made)
  }

  override endOf({ byteLength }: ListFrame): number {
    return byteLength
  }
  protected override viewClass(): typeof Struct {
    const { item } = this
    /** The frame of an array, if it has an item `index`, and where that is */
    const find = (view: object, index: number): readonly [ListFrame, Part] => {
      const list = (view as Framed<ListFrame>)[FRAME]
      const { stride, length, item: shape } = list.shape
      if (!(Number.isInteger(index) && 0 <= index && index < length!)) {
        throw new RangeError(`Index ${index} is out of range`)
      }
      return [list, item.place(list, index * stride!, stride!, shape)]
    }
    class ArrayView extends super.viewClass() {
      get length(): number {
        return (this as unknown as Framed<ListFrame>)[FRAME].shape.length!
      }
      item(index: number): unknown {
        const [list, part] = find(this, index)
        return item.get(list, part)
      }
    }
    if (!item.isSettable) return ArrayView
    return class extends ArrayView {
      setItem(index: number, value: unknown): void {
        const [list, part] = find(this, index)
        item.set(list, part, value, `${index}`)
      }
      set(values: Iterable<unknown> & { readonly length: number }): void {
        if (values.length !== this.length) {
          throw new RangeError(`The array has ${this.length} items, but is given ${values.length}`)
        }
        let i = 0
        for (const value of values) this.setItem(i++, value)
      }
    }
  }
}

/**
 * The bytes that a sequence was given and that are not part of it: those after its last item, if
 * its length or its `until` ends it before its place does. It goes through the items to find out.
 *
 * @throws {RangeError} If the items are not what they should be
 */
export function remainder(sequence: SequenceView<unknown>): Uint8Array {
  const frame = frameOfView(sequence) as ListFrame
  if (!(frame.plan instanceof SequencePlan)) throw new TypeError("Expected a sequence")
  return structBytes(sequence, frame.plan.endOf(frame))
}

// ---------------------------------------------------------------------------------------------
// One item at a time

/** A place between two items */
export interface Cursor {
  /** Where the item before it ends, from the start of the list */
  readonly at: number
  /** How many items are before it */
  readonly index: number
  /** Whether that is the last */
  readonly isLast: boolean
}
export const START: Cursor = Object.freeze({ at: 0, index: 0, isLast: false })

export type Step =
  | { readonly kind: "item"; readonly part: Part; readonly next: Cursor }
  /** There are no more. What the list was given past `end` is not part of it. */
  | { readonly kind: "done"; readonly end: number }
  /** To tell takes the bytes before `end`, or more */
  | {
      readonly kind: "more"
      readonly end: number
      /** Whether it is whole if there are none: nothing says where it ends, and no item is begun */
      readonly canEnd: boolean
    }

/**
 * The next item of a list. It changes nothing and keeps nothing, so a step can be taken again from
 * the same cursor, with more bytes. What `more` means is for its caller to say.
 *
 * @throws {RangeError} If what is there cannot be the list, whatever follows
 */
export function step(
  list: ListStart,
  { at, index, isLast }: Cursor,
  most: number = Infinity,
  filling?: Filling,
): Step {
  const { plan, shape, dataView, byteOffset } = list
  const { length, size, stride } = shape
  /** Whether the list ends with its place, and that ends there */
  const isEnd = at === size && length === undefined
  if (isLast || index === length || isEnd) return { kind: "done", end: at }
  if (stride === undefined && plan instanceof ArrayPlan) {
    throw new TypeError(
      `The items of ${nameOf(plan)} have no size, so something must say its stride`,
    )
  }
  const left = (size ?? most) - at
  if (left < (stride ?? 1)) {
    throw new RangeError(`${nameOf(plan)} has ${size ?? most} bytes, too few for item ${index}`)
  }
  const more = (end: number): Step => ({
    kind: "more",
    end,
    canEnd: isRest(plan, shape) && dataView.byteLength <= byteOffset + at,
  })
  let part: Part
  try {
    part = plan.item.place(list, at, stride ?? left, shape.item, filling)
  } catch (error) {
    if (error instanceof NeedsBytes) return more(error.count - byteOffset)
    throw error
  }
  // An item of an array has a stride to itself, whatever it takes of that
  const end = stride === undefined ? part.end : at + stride
  if (end === at) throw new RangeError(`An item of ${nameOf(plan)} takes no bytes`)
  if (dataView.byteLength < byteOffset + end) return more(end)
  const isEnded = plan.until?.(list, part) === true
  return { kind: "item", part, next: { at: end, index: index + 1, isLast: isEnded } }
}

/** Whether nothing says where a list ends */
const isRest = ({ until }: SequencePlan, { size, length }: ListShape) =>
  size === undefined && length === undefined && until === undefined

/** Go through a list whose bytes are all there: gives the items, and then where they end */
function* itemsOf(list: ListFrame): Generator<Part, number, undefined> {
  let cursor = START
  for (;;) {
    const taken = step(list, cursor, list.byteLength)
    if (taken.kind === "done") return taken.end
    if (taken.kind === "more") throwTooShort(list.plan, taken.end, list.byteLength)
    yield taken.part
    cursor = taken.next
  }
}

function throwAt({ path }: Filling, message: string): never {
  throw tell(new RangeError(message), () => whatIs(path))
}

/** What the items of a list are made from, if something says */
function itemsIn({ values, path }: Filling): readonly unknown[] {
  if (Array.isArray(values)) return values
  // One without a length can perhaps be gone through only once, and it can be made again, with more bytes
  if (typeof values === "object" && values !== null && "length" in values) {
    return Array.from(values as ArrayLike<unknown>)
  }
  throw tell(new TypeError("It must be an array"), () => whatIs(path))
}

/** What the first item is made from, if there is one */
function firstOf(
  filling: Filling | undefined,
  items: readonly unknown[] | undefined,
): Filling | undefined {
  return items?.length ? fillingFor({ ...filling!, values: items }, 0) : undefined
}
