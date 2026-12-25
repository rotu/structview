/**
 * @file A sequence, one item at a time. An array is one too, whose steps are all the same size, so
 *   that an item can also be found without them. `step` is what a sequence is: from a place in it
 *   and the bytes that there are, the next item, or that it is done, or that telling takes more
 *   bytes. It changes nothing and keeps nothing, so a step can be taken again, with more bytes,
 *   from the same cursor. What `more` means is for its caller to say: a loop over bytes that are
 *   all there throws (`itemsOf`), and a stream gets more (library-stream.ts).
 */

import {
  atMost,
  frameOf,
  NeedsBytes,
  previousPlace,
  exactly,
  type Filling,
  type Frame,
  type ListFrame,
  type Part,
} from "./library-frame.ts"
import {
  checkArrays,
  sizeOf,
  type ArrayPlan,
  type ListPlan,
  type SequencePlan,
} from "./library-plan.ts"

/** Where a sequence is, and how much of it is there */
export interface Region {
  /** It ends where the bytes that there are do */
  readonly dataView: DataView
  /** Where the sequence starts in it: less than 0, if its first bytes are not kept */
  readonly origin: number
  /** The size of the sequence, if something says that */
  readonly size?: number | undefined
  /** The most that it can be, if nothing does */
  readonly most?: number
}

/** A place between two items. Positions are from the start of the sequence. */
export interface Cursor {
  /** Where the item before it ends */
  readonly at: number
  /** How many items are before it */
  readonly index: number
  /** The item before it: all that an `onNext` hook is told */
  readonly previous: Part | undefined
}
export const START: Cursor = Object.freeze({ at: 0, index: 0, previous: undefined })

export type Step =
  /** An item: where it is, and for one that is not a value, the frame of it */
  | { readonly kind: "item"; readonly part: Part; readonly next: Cursor }
  /** There are no more. What the sequence was given past `end` is not part of it. */
  | { readonly kind: "done"; readonly end: number }
  /** To tell takes the bytes before `end`, or more */
  | {
      readonly kind: "more"
      readonly end: number
      /** Whether it is whole if there are none: nothing says where it ends, and no item is begun */
      readonly canEnd: boolean
    }

/**
 * The next item of a sequence or an array
 *
 * @param filling What the item is made from, if it is being made: then no bytes are needed
 * @throws {RangeError} If what is there cannot be the sequence, whatever follows
 */
export function step(plan: ListPlan, region: Region, cursor: Cursor, filling?: Filling): Step {
  if (plan.kind === "array") return arrayStep(plan, region, cursor)
  return sequenceStep(plan, region, cursor, filling)
}

/** Each item of an array has a stride to itself, whatever it takes of that */
function arrayStep(
  plan: ArrayPlan,
  { dataView, origin, size = Infinity }: Region,
  { at, index }: Cursor,
): Step {
  checkArrays(plan)
  const { path, item, length } = plan
  if (index === length) return { kind: "done", end: at }
  const stride = plan.stride!
  const end = at + stride
  if (size < end) throw new RangeError(`${path} has ${size} bytes, too few for item ${index}`)
  if (dataView.byteLength < origin + end) return { kind: "more", end, canEnd: false }
  const part =
    item.kind === "basic"
      ? { at, size: item.fixedSize! }
      : partOf(at, frameOf(item, dataView, origin + at, exactly(stride)))
  return { kind: "item", part, next: { at: end, index: index + 1, previous: part } }
}

const partOf = (at: number, frame: Frame): Part => ({ at, size: frame.byteLength, frame })

function sequenceStep(
  { path, item, length, onNext }: SequencePlan,
  { dataView, origin, size, most = Infinity }: Region,
  { at, index, previous }: Cursor,
  filling: Filling | undefined,
): Step {
  if (index === length) return { kind: "done", end: at }
  if (at === size) {
    if (length === undefined) return { kind: "done", end: at }
    throw new RangeError(`${path} ends after ${index} items, but it has ${length}`)
  }
  let start = at
  if (onNext !== undefined && previous !== undefined) {
    const given = onNext.run(previousPlace(previous)) as { at?: unknown }
    if (given === undefined) return { kind: "done", end: at }
    start = sizeOf(given?.at, `The offset that the hook ${onNext.name} gives in ${path}`)
    if (start < at) {
      throw new RangeError(`An item of ${path} starts at ${start}, before the last ends at ${at}`)
    }
    if (start === size && length === undefined) return { kind: "done", end: start }
  }
  const left = (size ?? most) - start
  if (left <= 0) throw new RangeError(`${path} has ${at} bytes, and no space for its next item`)

  const isOpen = (size ?? length ?? onNext) === undefined
  const more = (end: number): Step => ({
    kind: "more",
    end,
    canEnd: isOpen && dataView.byteLength <= origin + at,
  })
  let frame: Frame
  try {
    frame = frameOf(item, dataView, origin + start, atMost(left), filling)
  } catch (error) {
    if (error instanceof NeedsBytes) return more(error.count - origin)
    throw error
  }
  if (frame.byteLength === 0) throw new RangeError(`An item of ${path} takes no bytes`)
  const end = start + frame.byteLength
  if (filling === undefined && dataView.byteLength < origin + end) return more(end)
  const part = partOf(start, frame)
  return { kind: "item", part, next: { at: end, index: index + 1, previous: part } }
}

/** Go through a sequence whose bytes are all there: gives the items, and then where they end */
export function* itemsOf(list: ListFrame): Generator<Part, number, undefined> {
  const { plan, dataView, byteOffset: origin, byteLength: size } = list
  let cursor = START
  for (;;) {
    const taken = step(plan, { dataView, origin, size }, cursor)
    if (taken.kind === "done") return taken.end
    if (taken.kind === "more") throw new RangeError(`The bytes of ${plan.path} are not all there`)
    yield taken.part
    cursor = taken.next
  }
}

/** Where a sequence's items end, from its start. It goes through them, but for those of an array. */
export function endOf(list: ListFrame): number {
  if (list.plan.kind === "array") return list.byteLength
  const items = itemsOf(list)
  for (;;) {
    const { done, value } = items.next()
    if (done === true) return value
  }
}
