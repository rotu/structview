/**
 * @file Views of structs and lists, whose members and items are read from the bytes when asked for;
 *   and what goes through all of one: making it (`allocate`), and what its fields should hold
 *   (`check` and `update`)
 */

import { assign } from "./copy.ts"
import { Struct, structBytes } from "./core.ts"
import {
  DATAVIEW as importedDATAVIEW,
  IS_SEQUENCE,
  LENGTH as importedLENGTH,
  OFFSET as importedOFFSET,
  registerArrayView,
} from "./internals.ts"
import type { BasicType, SequenceView } from "./library.ts"
import {
  fitTo,
  frameOf,
  itemsOf,
  NeedsBytes,
  partAt,
  partFrame,
  placeIn,
  type Filling,
  type Frame,
  type ListFrame,
  type Part,
  type StructFrame,
} from "./library-layout.ts"
import {
  contentOf,
  fit,
  isNone,
  nameOf,
  writeValue,
  type ArrayPlan,
  type BasicPlan,
  type Entry,
  type Extent,
  type Plan,
  type ViewedPlan,
} from "./library-plan.ts"

// Module-local aliases on purpose; see the note in fields.ts
const DATAVIEW: typeof importedDATAVIEW = importedDATAVIEW
const OFFSET: typeof importedOFFSET = importedOFFSET
const LENGTH: typeof importedLENGTH = importedLENGTH
const FRAME: unique symbol = Symbol("structview.frame")

/** A view, seen from inside: a `Struct`, so that what takes one takes this too */
interface Framed<F extends Frame = Frame> {
  [DATAVIEW]: DataView
  [OFFSET]: number
  [LENGTH]: number
  [FRAME]: F
}

/**
 * What makes instances of a class from frames: a plain function, one for each class, for the
 * reasons in docs/performance.md. Its keys are parameters, for the one in `newMaker`
 * (internals.ts).
 */
function framedMaker(
  prototype: object,
  DATAVIEW: typeof importedDATAVIEW,
  OFFSET: typeof importedOFFSET,
  LENGTH: typeof importedLENGTH,
  FRAME_KEY: typeof FRAME,
): new (frame: Frame) => Struct {
  const Maker = function (this: Framed, frame: Frame) {
    this[DATAVIEW] = frame.dataView
    this[OFFSET] = frame.byteOffset
    this[LENGTH] = frame.byteLength
    this[FRAME_KEY] = frame
  } as unknown as new (frame: Frame) => Struct
  Maker.prototype = prototype
  return Maker
}

/** Make an instance of a class that extends that of a struct type a view of what is at a frame */
export function initialize(instance: object, frame: Frame): void {
  const view = instance as Framed
  view[DATAVIEW] = frame.dataView
  view[OFFSET] = frame.byteOffset
  view[LENGTH] = frame.byteLength
  view[FRAME] = frame
}

/** Makes a view of what is at a frame, and what those have */
interface ViewType {
  readonly prototype: object
  readonly make: (frame: Frame) => Struct
}
const viewTypes = new WeakMap<object, ViewType>()

/** The views of a type: made once for each, whatever more is said of it */
export function viewsOf(plan: ViewedPlan): ViewType {
  let type = viewTypes.get(plan.id)
  if (type === undefined) {
    const { prototype } = plan.kind === "struct" ? structClass(plan.entries) : listClass(plan)
    if (plan.kind !== "struct") registerArrayView(prototype)
    const Maker = framedMaker(prototype, DATAVIEW, OFFSET, LENGTH, FRAME)
    // The same function twice on purpose: V8 shares what it learns about one among all the closures
    // made from it, and items are made faster when lists and structs do not share
    const make: ViewType["make"] =
      plan.kind === "struct" ? (frame) => new Maker(frame) : (frame) => new Maker(frame)
    type = { prototype, make }
    viewTypes.set(plan.id, type)
  }
  return type
}

/** @throws {TypeError} If it is not a view of one of these types */
function frameOfView(view: Struct): Frame {
  const frame = (view as unknown as Partial<Framed>)[FRAME]
  if (frame === undefined) throw new TypeError("Expected a view of a declared type")
  return frame
}

// ---------------------------------------------------------------------------------------------
// Structs

function structClass(entries: readonly Entry[]): { readonly prototype: object } {
  class View extends Struct {}
  for (const e of entries) {
    const member = { ...memberOf(e), enumerable: true, configurable: true }
    Object.defineProperty(View.prototype, e.name, member)
  }
  return View
}

/** Whether a field or an item can be set: not if it is always the same */
const canSet = ({ type, said }: BasicPlan): boolean =>
  said.value === undefined && type.set !== undefined

/** A member: a getter, and a setter if it can be set, which read and write the bytes */
function memberOf({
  name,
  index,
  at,
  optional,
  choose,
  plan,
}: Entry): PropertyDescriptor & ThisType<Framed<StructFrame>> {
  if (choose !== undefined) return chosenMember(name, index)
  const content = contentOf(plan)
  if (content.kind !== "basic") {
    const { make } = viewsOf(content)
    return {
      get() {
        const frame = this[FRAME]
        const part = frame.parts[index]
        return part && make(partFrame(plan, frame, part))
      },
    }
  }
  const { type } = content
  const isSettable = canSet(content)
  if (at !== undefined && optional !== true && plan.fixedSize !== undefined) {
    return fixedMember(type, isSettable, { at, size: plan.fixedSize }, DATAVIEW, OFFSET)
  }
  return {
    get() {
      const { parts, dataView, byteOffset } = this[FRAME]
      const part = parts[index]
      return part && type.get(dataView, byteOffset + part.at, part.size)
    },
    ...(isSettable && {
      set(value: unknown) {
        const { parts, dataView, byteOffset } = this[FRAME]
        const part = parts[index]
        if (part === undefined) throw new RangeError(`${name} is not in this struct`)
        type.set!(dataView, byteOffset + part.at, value, part.size)
      },
    }),
  }
}

/** A member whose type is not the same in every struct */
function chosenMember(
  name: string,
  index: number,
): PropertyDescriptor & ThisType<Framed<StructFrame>> {
  const read = (frame: StructFrame) => {
    const part = frame.parts[index]!
    return itemReader(part.plan!)(frame, part)
  }
  return {
    get() {
      return read(this[FRAME])
    },
    set(value: unknown) {
      const frame = this[FRAME]
      const { plan, at, size } = frame.parts[index]!
      const content = contentOf(plan!)
      // Others are changed in place, as `assign` does for those that cannot be set
      if (content.kind !== "basic") assign(read(frame) as Struct, value as object)
      else if (canSet(content)) {
        content.type.set!(frame.dataView, frame.byteOffset + at, value, size)
      } else throw new TypeError(`${name} cannot be set`)
    },
  }
}

/** As those of `defineStruct` are made: see `scalarAccessors` in fields.ts */
function fixedMember(
  type: BasicType<unknown>,
  isSettable: boolean,
  { at, size }: Pick<Extent, "at" | "size">,
  DATAVIEW: typeof importedDATAVIEW,
  OFFSET: typeof importedOFFSET,
): PropertyDescriptor & ThisType<Framed> {
  return {
    get() {
      return type.get(this[DATAVIEW], this[OFFSET] + at, size)
    },
    ...(isSettable && {
      set(value: unknown) {
        type.set!(this[DATAVIEW], this[OFFSET] + at, value, size)
      },
    }),
  }
}

// ---------------------------------------------------------------------------------------------
// Lists

function listClass(plan: Exclude<ViewedPlan, { kind: "struct" }>): { readonly prototype: object } {
  const read = itemReader(plan.item)
  class SequenceView extends Struct {
    *[Symbol.iterator](): Generator<unknown, void, undefined> {
      const list = (this as unknown as Framed<ListFrame>)[FRAME]
      for (const part of itemsOf(list)) yield read(list, part)
    }
  }
  Object.defineProperty(SequenceView.prototype, IS_SEQUENCE, { value: true })
  return plan.kind === "array" ? arrayClass(plan, SequenceView, read) : SequenceView
}

type ItemReader = (list: Pick<Frame, "dataView" | "byteOffset">, part: Part) => unknown

/** What reads an item: a value, or a view */
export function itemReader(plan: Plan): ItemReader {
  const item = contentOf(plan)
  if (item.kind !== "basic") {
    const { make } = viewsOf(item)
    return (_list, { frame }) => make(frame!)
  }
  const { type } = item
  return ({ dataView, byteOffset }, { at, size }) => type.get(dataView, byteOffset + at, size)
}

function arrayClass(
  { item }: ArrayPlan,
  SequenceView: typeof Struct,
  read: ItemReader,
): { readonly prototype: object } {
  /** The frame of an array, if it has an item `index`, and where that is */
  const find = (list: object, index: number): readonly [ListFrame, Part] => {
    const frame = (list as Framed<ListFrame>)[FRAME]
    const { each, stride, length } = frame.plan as ArrayPlan
    if (!(Number.isInteger(index) && 0 <= index && index < length!)) {
      throw new RangeError(`Index ${index} is out of range`)
    }
    return [frame, partAt(each, frame, index * stride!, stride!)]
  }
  class ArrayView extends SequenceView {
    get length(): number {
      return (this as unknown as Framed<ListFrame>)[FRAME].plan.length!
    }
    item(index: number): unknown {
      return read(...find(this, index))
    }
  }
  const content = contentOf(item)
  if (content.kind !== "basic" || !canSet(content)) return ArrayView
  return class extends ArrayView {
    setItem(index: number, value: unknown): void {
      const [{ dataView, byteOffset }, { at, size }] = find(this, index)
      content.type.set!(dataView, byteOffset + at, value, size)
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

/** Where a list's items end, from its start. It goes through them, but for those of an array. */
function endOf(list: ListFrame): number {
  if (list.plan.kind === "array") return list.byteLength
  const items = itemsOf(list)
  for (;;) {
    const { done, value } = items.next()
    if (done === true) return value
  }
}

/**
 * The bytes that a sequence was given and that are not part of it: those after its last item, if
 * its length or its `next` ends it before its place does. It goes through the items to find out.
 *
 * @throws {RangeError} If the items are not what they should be
 */
export function remainder(sequence: SequenceView<unknown>): Uint8Array {
  const frame = frameOfView(sequence)
  if (frame.plan.kind === "struct") throw new TypeError("Expected a sequence")
  return structBytes(sequence, endOf(frame as ListFrame))
}

// ---------------------------------------------------------------------------------------------
// Making one

/**
 * The bytes of a new struct or list that holds `values`, and fixed values. What they leave out is 0.
 *
 * @param size Its size, for one that does not say where it ends
 * @param isWhole Whether to write what each `finish` gives too, and to make a list that does not
 *   say its size as long as `values`
 */
export function allocate(
  plan: ViewedPlan,
  values: unknown,
  size: number | undefined,
  isWhole: boolean,
): Uint8Array<ArrayBuffer> {
  const filling: Filling = { values, path: "" }
  const whole = isWhole && size === undefined ? fitTo(plan, filling) : plan
  const fitted = (size === undefined ? whole : fit(plan, size)) as ViewedPlan
  // There is no telling how many bytes it takes before it is made, so it starts again with more
  for (let count = size ?? 256; ;) {
    const bytes = new Uint8Array(count)
    try {
      const frame = frameOf(fitted, new DataView(bytes.buffer), 0, size ?? Infinity, filling)
      const { byteLength } = frame
      if (byteLength !== (size ?? byteLength)) {
        throw new RangeError(`${nameOf(plan)} is ${byteLength} bytes, not ${size}`)
      }
      if (count < byteLength) throw new NeedsBytes(byteLength)
      if (isWhole) for (const { write } of expected(frame, "")) write()
      return bytes.slice(0, byteLength)
    } catch (error) {
      if (!(error instanceof NeedsBytes)) throw error
      count = Math.max(error.count, 2 * count)
    }
  }
}

// ---------------------------------------------------------------------------------------------
// What fields should hold

/** Something that should hold in a struct or a list */
interface Expected {
  readonly path: string
  readonly isMet: () => boolean
  readonly write: () => void
}

/**
 * Everything that should hold in a struct or a list: what is in it first, and then what its own
 * `finish` gives, which is not asked before those are written, if they are
 */
function* expected(frame: Frame, prefix: string): Generator<Expected, void, undefined> {
  const { plan } = frame
  if (!plan.expects) return
  if (plan.kind !== "struct") {
    const list = frame as ListFrame
    // How many items a sequence has, and its size, if both are said. One that `next` ends says
    // itself what is not part of it.
    if (plan.kind === "sequence" && plan.length !== undefined && plan.next === undefined) {
      const isMet = () => endOf(list) === list.byteLength
      yield { path: prefix.slice(0, -1), isMet, write() {} }
    }
    if (!plan.item.expects) return
    let i = 0
    for (const part of itemsOf(list)) yield* expectedIn(plan.item, frame, part, `${prefix}${i++}`)
    return
  }
  const { parts } = frame as StructFrame
  for (const { name, index, plan: field } of plan.entries) {
    const part = parts[index]
    if (part !== undefined) yield* expectedIn(part.plan ?? field, frame, part, prefix + name)
  }
  if (plan.finish === undefined) return
  const view = viewsOf(plan).make(frame)
  const values = plan.finish(view, structBytes(view))
  if (typeof values !== "object" || values === null) {
    throw new TypeError(`The finish of ${nameOf(plan)} must give an object, not ${String(values)}`)
  }
  for (const [name, value] of Object.entries(values)) {
    const e = plan.entries.find((entry) => entry.name === name)
    const part = e && parts[e.index]
    const own = part?.plan ?? e?.plan
    if (own?.kind !== "basic") {
      throw new TypeError(
        `The finish of ${nameOf(plan)} gives ${name}, which is not a field with a value`,
      )
    }
    if (part !== undefined && !isNone(own))
      yield expectedValue(own, placeIn(frame, part), prefix + name, value)
  }
}

function* expectedIn(plan: Plan, frame: Frame, part: Part, path: string): Generator<Expected> {
  const content = contentOf(plan)
  if (!content.expects) return
  if (content.kind !== "basic") yield* expected(partFrame(plan, frame, part), `${path}.`)
  else yield expectedValue(content, placeIn(frame, part), path, content.said.value)
}

/** @param value `undefined`, if there is no telling what it should be, but it is wrong */
function expectedValue(
  { type }: BasicPlan,
  place: DataView,
  path: string,
  value: unknown,
): Expected {
  const bytes = new Uint8Array(place.buffer, place.byteOffset, place.byteLength)
  return {
    path,
    /** Whether writing it would change nothing */
    isMet() {
      if (value === undefined) return false
      const written = bytes.slice()
      writeValue(type, new DataView(written.buffer), value, path)
      return written.every((x, i) => x === bytes[i])
    },
    write() {
      if (value !== undefined) writeValue(type, place, value, path)
    },
  }
}

/**
 * Which fields do not hold what they should, by path: `["points.0.kind", "sum"]`
 *
 * @throws {TypeError} If `view` is not one of a declared type
 */
export function check(view: Struct): string[] {
  const failing: string[] = []
  for (const { path, isMet } of expected(frameOfView(view), "")) if (!isMet()) failing.push(path)
  return failing
}

/**
 * Write every field whose value is fixed, or given by the `finish` of the struct it is in: that of
 * a struct in another first. It sees the struct as it is before anything it gives is written. If
 * what it writes changes the layout, that of `view` stays: view the bytes again.
 *
 * @returns `view`
 * @throws {TypeError} As `check` does, or if `finish` gives what is not a field
 */
export function update<V extends Struct>(view: V): V {
  for (const { write } of expected(frameOfView(view), "")) write()
  return view
}
