/**
 * @file What a struct and an array become: views, whose members and items are read from the bytes
 *   when asked for
 */

import { Struct } from "./core.ts"
import {
  DATAVIEW as importedDATAVIEW,
  IS_SEQUENCE,
  LENGTH as importedLENGTH,
  OFFSET as importedOFFSET,
  registerArrayView,
} from "./internals.ts"
import type { BasicType, SequenceView } from "./library.ts"
import {
  fieldFrame,
  isList,
  itemPart,
  itemStart,
  type ArrayFrame,
  type Frame,
  type ListFrame,
  type Part,
  type StructFrame,
} from "./library-frame.ts"
import {
  contentOf,
  type ArrayPlan,
  type BasicPlan,
  type Entry,
  type Extent,
  type Identity,
  type ListPlan,
  type Plan,
  type StructPlan,
  type ViewedPlan,
} from "./library-plan.ts"
import { endOf, itemsOf } from "./library-step.ts"

// Module-local aliases on purpose; see the note in fields.ts
const DATAVIEW: typeof importedDATAVIEW = importedDATAVIEW
const OFFSET: typeof importedOFFSET = importedOFFSET
const LENGTH: typeof importedLENGTH = importedLENGTH
const FRAME: unique symbol = Symbol("structview.frame")

/** A struct view, seen from inside: a `Struct`, so that what takes one takes this too */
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

/** Makes a view of what is at a frame, and is the class of those */
interface ViewType {
  readonly View: { readonly prototype: object }
  readonly make: (frame: Frame) => Struct
}
const viewTypes = new WeakMap<Identity, ViewType>()

/** The views of a type: made once for each */
export function viewsOf(plan: ViewedPlan): ViewType {
  let type = viewTypes.get(plan.id)
  if (type === undefined) {
    const View = plan.kind === "struct" ? structClass(plan) : listClass(plan)
    if (plan.kind !== "struct") registerArrayView(View.prototype)
    const Maker = framedMaker(View.prototype, DATAVIEW, OFFSET, LENGTH, FRAME)
    // The same function twice on purpose: V8 shares what it learns about one among all the closures
    // made from it, and items are made faster when lists and structs do not share
    const make: ViewType["make"] =
      plan.kind === "struct" ? (frame) => new Maker(frame) : (frame) => new Maker(frame)
    type = { View, make }
    viewTypes.set(plan.id, type)
  }
  return type
}

/** @throws {TypeError} If it is not a view of a library's type */
export function frameOfView(view: Struct): Frame {
  const frame = (view as unknown as Partial<Framed>)[FRAME]
  if (frame === undefined) throw new TypeError("Expected a view of a library's type")
  return frame
}

/** Whether a field or an item of a basic type can be set */
const canSet = ({ type, fixed }: BasicPlan): boolean =>
  fixed === undefined && type.set !== undefined

/** A member: a getter, and a setter if it can be set, which read and write the bytes */
function memberOf(e: Entry): PropertyDescriptor & ThisType<Framed<StructFrame>> {
  const { name, index, extent } = e
  const plan = contentOf(e.plan)
  if (plan.kind !== "basic") {
    const { make } = viewsOf(plan)
    return {
      get() {
        const part = this[FRAME].parts[index]
        return part && make(fieldFrame(this[FRAME], e, part))
      },
    }
  }
  const { type } = plan
  if (extent !== undefined) {
    return fixedMember(type, canSet(plan), extent, DATAVIEW, OFFSET)
  }
  return {
    get() {
      const { parts, dataView, byteOffset } = this[FRAME]
      const part = parts[index]
      if (part === undefined) return undefined
      return type.get(dataView, byteOffset + part.at, part.size)
    },
    ...(canSet(plan) && {
      set(value: unknown) {
        const { parts, dataView, byteOffset } = this[FRAME]
        const part = parts[index]
        if (part === undefined) throw new RangeError(`${name} is not in this struct`)
        type.set!(dataView, byteOffset + part.at, value, part.size)
      },
    }),
  }
}

/** As those of `defineStruct` are made: see `scalarAccessors` in fields.ts */
function fixedMember(
  type: BasicType,
  isSettable: boolean,
  { at, size }: Extent,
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

/** The class of a struct type: one that is made with a function, and not with `new` */
function structClass({ entries }: StructPlan): { readonly prototype: object } {
  class View extends Struct {}
  for (const e of entries) {
    Object.defineProperty(View.prototype, e.name, {
      ...memberOf(e),
      enumerable: true,
      configurable: true,
    })
  }
  return View
}

/** Make an instance of a class that extends that of a struct type a view of what is at a frame */
export function initialize(instance: object, frame: Frame): void {
  const view = instance as Framed
  view[DATAVIEW] = frame.dataView
  view[OFFSET] = frame.byteOffset
  view[LENGTH] = frame.byteLength
  view[FRAME] = frame
}

function listClass(plan: ListPlan): { readonly prototype: object } {
  const read = itemReader(plan.item)
  class SequenceView extends Struct {
    *[Symbol.iterator](): Generator<unknown, void, undefined> {
      const list = (this as unknown as Framed<ListFrame>)[FRAME]
      for (const part of itemsOf(list)) yield read(list.dataView, list.byteOffset, part)
    }
  }
  Object.defineProperty(SequenceView.prototype, IS_SEQUENCE, { value: true })
  return plan.kind === "array" ? arrayClass(plan, SequenceView) : SequenceView
}

/** What reads an item: a value, or a view */
export function itemReader(
  plan: Plan,
): (dataView: DataView, origin: number, part: Part) => unknown {
  const item = contentOf(plan)
  if (item.kind === "basic") {
    const { type } = item
    return (dataView, origin, { at, size }) => type.get(dataView, origin + at, size)
  }
  const { make } = viewsOf(item)
  return (_dataView, _origin, { frame }) => make(frame!)
}

/**
 * The bytes that a sequence was given and that are not part of it: those after its last item, if
 * its length or its `next` ends it before its place does. It goes through the items to find out.
 *
 * @throws {RangeError} If the items are not what they should be
 */
export function remainder(sequence: SequenceView<unknown>): Uint8Array {
  const frame = frameOfView(sequence)
  if (!isList(frame)) throw new TypeError("Expected a sequence")
  const { dataView, byteOffset, byteLength } = frame
  const end = endOf(frame)
  const { buffer, byteOffset: origin } = dataView
  return new Uint8Array(buffer, origin + byteOffset + end, byteLength - end)
}

/**
 * An array is a sequence that also has a length, and finds an item without those before it. Whether
 * its items can be set is another matter, and follows from their type.
 */
function arrayClass(
  { item }: ArrayPlan,
  SequenceView: typeof Struct,
): { readonly prototype: object } {
  const frameOfList = (list: object) => (list as Framed<ArrayFrame>)[FRAME]
  let get: (list: ArrayFrame, index: number) => unknown
  if (item.kind === "basic") {
    const { type } = item
    const size = item.fixedSize!
    get = (list, i) => type.get(list.dataView, itemStart(list, i), size)
  } else {
    // Made once, and not for each item
    const read = itemReader(item)
    get = (list, i) => read(list.dataView, list.byteOffset, itemPart(list, i))
  }
  /** The frame of an array, if it has an item `index` */
  const frameAt = (list: object, index: number): ArrayFrame => {
    const frame = frameOfList(list)
    if (!(Number.isInteger(index) && 0 <= index && index < frame.count)) {
      throw new RangeError(`Index ${index} is out of range`)
    }
    return frame
  }
  class ArrayView extends SequenceView {
    get length(): number {
      return frameOfList(this).count
    }
    item(index: number): unknown {
      return get(frameAt(this, index), index)
    }
  }
  if (item.kind !== "basic" || !canSet(item)) return ArrayView
  return class extends ArrayView {
    setItem(index: number, value: unknown): void {
      const list = frameAt(this, index)
      item.type.set!(list.dataView, itemStart(list, index), value, item.fixedSize!)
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
