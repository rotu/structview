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
  STATIC_FIELDS,
} from "./internals.ts"
import type { BasicType, SequenceView, StructSource } from "./library.ts"
import {
  fieldFrame,
  isList,
  itemFrame,
  itemStart,
  type ArrayFrame,
  type Frame,
  type ListFrame,
  type StructFrame,
} from "./library-frame.ts"
import type {
  ArrayPlan,
  BasicPlan,
  Entry,
  Extent,
  ListPlan,
  Plan,
  StructPlan,
} from "./library-plan.ts"
import { endOf, itemsOf } from "./library-step.ts"
import { readValue } from "./library-values.ts"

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
  readonly View: ReturnType<typeof structClass>
  readonly make: (frame: Frame) => Struct
}
const viewTypes = new WeakMap<Plan, ViewType>()

/** The views of a plan: made once for each */
export function viewsOf(plan: StructPlan | ListPlan): ViewType {
  let type = viewTypes.get(plan)
  if (type === undefined) {
    const View = plan.kind === "struct" ? structClass(plan) : listClass(plan)
    if (plan.kind !== "struct") registerArrayView(View.prototype)
    const Maker = framedMaker(View.prototype as object, DATAVIEW, OFFSET, LENGTH, FRAME)
    // The same function twice on purpose: V8 shares what it learns about one among all the closures
    // made from it, and items are made faster when lists and structs do not share
    const make: ViewType["make"] =
      plan.kind === "struct" ? (frame) => new Maker(frame) : (frame) => new Maker(frame)
    type = { View: View as ReturnType<typeof structClass>, make }
    viewTypes.set(plan, type)
  }
  return type
}

/** @throws {TypeError} If it is not a view that `bind` makes */
export function frameOfView(view: Struct): Frame {
  const frame = (view as unknown as Partial<Framed>)[FRAME]
  if (frame === undefined) throw new TypeError("Expected a struct view that bind made")
  return frame
}

/** Whether a field or an item of a basic type can be set */
const canSet = ({ type, fixed }: BasicPlan): boolean =>
  fixed === undefined && type.set !== undefined

/**
 * A member: a getter, and a setter if it can be set, which read and write the bytes
 *
 * @param extent Where it is, if that is the same in every struct. One that is read-only still keeps
 *   to the value that a layout had it at.
 */
function memberOf(
  e: Entry,
  extent: Extent | undefined,
): PropertyDescriptor & ThisType<Framed<StructFrame>> {
  const { name, plan, isStatic, index } = e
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
  if (extent !== undefined && !isStatic) {
    return fixedMember(type, canSet(plan), extent, DATAVIEW, OFFSET)
  }
  return {
    get() {
      const { parts, dataView, byteOffset } = this[FRAME]
      const part = parts[index]
      if (part === undefined) return undefined
      // One that the layout read keeps the value it had then
      const known = isStatic && type.read === undefined ? part.value : undefined
      if (known !== undefined) return known
      // The layout depends on one that is read-only, so what it gives is no way to change it
      const start = byteOffset + part.at
      return isStatic
        ? readValue(type, dataView, start, part.size)
        : type.get(dataView, start, part.size)
    },
    ...(!isStatic &&
      canSet(plan) && {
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

/** Where a class gets the bytes of its views from: given once the library is bound */
export interface Source {
  /** Where everything is in the bytes it is read from, which it must fill if `exact` */
  readonly locate: (source: StructSource, exact: boolean) => Frame
  /** How many bytes the struct at the start of it takes, as far as they tell */
  readonly measure: (source: StructSource) => number
  /** The bytes of a new one */
  readonly allocate: (params?: object, size?: number) => Uint8Array<ArrayBuffer>
}
export const SOURCE: unique symbol = Symbol("structview.source")

/**
 * The class of a struct type. `new` views a source that holds exactly one; views nested in others
 * are made without it, as those of other classes are (`viewMaker` in internals.ts).
 */
function structClass({ path, entries, extents }: StructPlan) {
  class View extends Struct {
    static [SOURCE]: Source | undefined

    constructor(source: StructSource) {
      const frame = View[SOURCE]!.locate(source, true)
      const { dataView, byteOffset, byteLength } = frame
      super({ buffer: dataView.buffer, byteOffset, byteLength })
      ;(this as unknown as Framed)[FRAME] = frame
    }
    static view(source: StructSource): unknown {
      return new this(source)
    }
    static viewPrefix(source: StructSource): unknown {
      const { dataView, byteOffset, byteLength } = View[SOURCE]!.locate(source, false)
      return new this({ buffer: dataView.buffer, byteOffset, byteLength })
    }
    static measure(source: StructSource): number {
      return View[SOURCE]!.measure(source)
    }
  }
  // In place of Struct's, which takes a size: not a method, since TypeScript wants one to fit that
  Object.defineProperty(View, "alloc", {
    value(this: typeof View, params?: object, size?: number) {
      return new this(View[SOURCE]!.allocate(params, size))
    },
    writable: true,
    configurable: true,
  })
  Object.defineProperty(View, "name", { value: path, configurable: true })
  for (const e of entries) {
    Object.defineProperty(View.prototype, e.name, {
      ...memberOf(e, extents?.[e.index]),
      enumerable: true,
      configurable: true,
    })
  }
  const statics = new Set(entries.filter((e) => e.isStatic).map((e) => e.name))
  Object.defineProperty(View.prototype, STATIC_FIELDS, { value: statics })
  return View
}

function listClass(plan: ListPlan): { readonly prototype: object } {
  const read = itemReader(plan.item)
  class SequenceView extends Struct {
    *[Symbol.iterator](): Generator<unknown, void, undefined> {
      const list = (this as unknown as Framed<ListFrame>)[FRAME]
      for (const { at, size, frame } of itemsOf(list)) {
        yield read(list.dataView, list.byteOffset + at, size, frame)
      }
    }
  }
  Object.defineProperty(SequenceView.prototype, IS_SEQUENCE, { value: true })
  return plan.kind === "array" ? arrayClass(plan, SequenceView) : SequenceView
}

/** What reads an item: a value, or the view of one that has a frame */
export function itemReader(
  item: Plan,
): (dataView: DataView, start: number, size: number, frame: Frame | undefined) => unknown {
  if (item.kind === "basic") {
    const { type } = item
    return (dataView, start, size) => type.get(dataView, start, size)
  }
  const { make } = viewsOf(item)
  return (_dataView, _start, _size, frame) => make(frame!)
}

/**
 * The bytes that a sequence was given and that are not part of it: those after its last item, if
 * its length or its hook ends it before its place does. It goes through the items to find out.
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
    // Looked up once, and not for each item
    const { make } = viewsOf(item)
    get = (list, i) => make(itemFrame(list, i))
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
