/**
 * @file Lists: items one after another. Those of a sequence are each of its own size. Those of an
 *   array are at equal distances, so that where each one is follows from its index.
 */

import { Struct, structBytes } from "./core.ts"
import { IS_SEQUENCE, registerArrayView } from "./internals.ts"
import type { SequenceView } from "./library.ts"
import {
  checkAlign,
  fillingFor,
  FITTING,
  nameOf,
  NeedsBytes,
  Plan,
  roundUp,
  sizeOf,
  throwNoEnd,
  throwTooShort,
  whatIs,
  type Expected,
  type Filling,
  type Link,
  type Params,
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
  /** Its items, if it was made: reading them does not tell what they were made from */
  readonly made?: readonly Part[] | undefined
}
/** Given where the list is, and the item in it */
type Until = (list: Region, item: Part) => boolean

export class SequencePlan extends ViewedPlan {
  readonly item: Plan
  /** Whether an item is the last */
  readonly until: Until | undefined
  links: readonly Link[] = []
  /** Its numbers, if they are in its type */
  protected own: ListShape | undefined

  get kind(): string {
    return "sequence"
  }
  protected get takes(): readonly (keyof Params)[] {
    return ["size", "length"]
  }

  constructor(item: Plan, until?: Until) {
    super()
    this.item = item
    this.until = until
    this.settle()
  }

  protected settle(): void {
    const { length, stride } = this.said
    if (typeof length === "number") sizeOf(length, "length", this)
    this.links = [
      ...this.item.links,
      ...(typeof length === "object" ? [{ says: "length", number: length } as const] : []),
      ...(typeof stride === "object" ? [{ says: "stride", number: stride } as const] : []),
    ]
    this.own = undefined
    if (this.links.length === 0) this.own = this.shape()
  }

  get fixedSize(): number | undefined {
    return this.own?.size
  }
  get takesRest(): boolean {
    const { size, length } = this.said
    return (length ?? size ?? this.until) === undefined
  }
  // That its items fill its place is something to expect too, if both say how long it is
  get expects(): boolean {
    return true
  }

  shape(size?: number, filling?: Filling, scope?: Scope): ListShape {
    if (size === undefined && this.own !== undefined) return this.own
    const items = filling && itemsIn(filling)
    return this.shapeOf(this.said.size ?? size, items, firstOf(filling, items), scope)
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
    const number = this.said[says]
    if (typeof number !== "object") return number
    if (scope !== undefined) return scope.number({ says, number }, this, made)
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
      throw new RangeError(
        `${whatIs(filling!.path)} has ${items!.length} items, but there are ${count} in its place`,
      )
    }
    if (items !== undefined && items.length !== (length ?? items.length)) throwCount(length!)
    // Its items are found when they are asked for. One that is made has its constants written too.
    const isToFill = filling !== undefined && (items !== undefined || this.expects)
    if (size !== undefined && !isToFill) {
      return { plan: this, shape, dataView, byteOffset, byteLength: size }
    }
    const made: Part[] | undefined = filling && []
    let cursor = START
    for (;;) {
      const { index } = cursor
      const own = filling && fillingFor({ ...filling, values: items }, index)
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
          const path = whatIs(filling!.path)
          throw new RangeError(`${path} is ${taken.end} bytes, but its place is ${size}`)
        }
        return { plan: this, shape, dataView, byteOffset, byteLength: size ?? taken.end, made }
      }
      if (items?.length === index) throwCount("more")
      made?.push(taken.part)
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

  protected *expectedIn(list: ListFrame, prefix: string): Generator<Expected> {
    // The size of an array follows from its length. One that `until` ends says itself what is not
    // part of it.
    const { length, stride } = list.shape
    if (length !== undefined && stride === undefined && this.until === undefined) {
      const isMet = () => this.endOf(list) === list.byteLength
      yield { path: prefix.slice(0, -1), isMet, write: () => {} }
    }
    if (!this.item.expects) return
    let i = 0
    for (const part of list.made ?? itemsOf(list)) {
      yield* this.item.expected(list, part, `${prefix}${i++}`)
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
  protected override get takes(): readonly (keyof Params)[] {
    return ["size", "length", "stride", "align"]
  }
  protected override settle(): void {
    const { stride, align } = this.said
    if (align !== undefined) checkAlign(align, this)
    if (align !== undefined && stride !== undefined) {
      throw new TypeError(`${nameOf(this)} takes a stride or an align, and not both`)
    }
    super.settle()
  }

  override get takesRest(): boolean {
    // Its place does not say how far apart they are
    return (this.said.stride === undefined && this.item.takesRest) || super.takesRest
  }
  override get expects(): boolean {
    return this.item.expects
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
    const least = item.size && roundUp(item.size, this.said.align ?? 1)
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
    if (typeof this.said.stride !== "object") return this.said.stride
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

/** What the items of a list are made from, if something says */
function itemsIn({ values, path }: Filling): readonly unknown[] | undefined {
  if (values === undefined || Array.isArray(values)) return values
  // One without a length can perhaps be gone through only once, and it can be made again, with more bytes
  if (typeof values === "object" && values !== null && "length" in values) {
    return Array.from(values as ArrayLike<unknown>)
  }
  throw new TypeError(`${whatIs(path)} must be an array`)
}

/** What the first item is made from, if there is one */
function firstOf(
  filling: Filling | undefined,
  items: readonly unknown[] | undefined,
): Filling | undefined {
  return items?.length ? fillingFor({ ...filling!, values: items }, 0) : undefined
}
