/**
 * @file Three interpretations of a type (see library-interpret.ts), which differ only in what a
 *   struct and an array become: `object`, copied out of the bytes; `json`, a live one that looks
 *   like it; and `structView`, whose members and items are read when asked for.
 */

import { registerArrayView } from "./arrays.ts"
import { Struct } from "./core.ts"
import {
  DATAVIEW as importedDATAVIEW,
  LENGTH as importedLENGTH,
  OFFSET as importedOFFSET,
  STATIC_FIELDS,
} from "./internals.ts"
import type { Interpretation, Items, Make, Source } from "./library-interpret.ts"
import type { Shape, StructSource } from "./library.ts"
import type { Frame, Plan } from "./library-plan.ts"

// Module-local aliases on purpose; see the note in fields.ts
const DATAVIEW: typeof importedDATAVIEW = importedDATAVIEW
const OFFSET: typeof importedOFFSET = importedOFFSET
const LENGTH: typeof importedLENGTH = importedLENGTH

/** Only for TypeScript: which shape an interpretation gives */
declare const shape: unique symbol

/** An interpretation whose results TypeScript can infer */
export interface ShapedInterpretation<S extends Shape> extends Interpretation {
  /** Only for TypeScript; never there */
  readonly [shape]?: S
}

/**
 * Plain objects and arrays, read now and copied out of the bytes. (A type that reads as a view of
 * the bytes, such as `bytes` in the ready-made environment, is one here too.)
 */
export const object: ShapedInterpretation<"object"> = {
  struct: (members) => (frame) => {
    const result: Record<string, unknown> = {}
    for (const { name, get } of members) {
      const value = get(frame)
      if (name === "__proto__") defineValue(result, name, value)
      else result[name] = value
    }
    return result
  },
  array: (items) => (frame) => {
    const result: unknown[] = []
    for (let i = 0; i < items.count(frame); i++) result.push(items.get(frame, i))
    return result
  },
}

function defineValue(target: object, name: string, value: unknown): void {
  Object.defineProperty(target, name, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  })
}

// ---------------------------------------------------------------------------------------------
// Struct views

const FRAME: unique symbol = Symbol("structview.frame")

/** A struct view, seen from inside: a `Struct`, so that what takes one takes this too */
interface Framed {
  [DATAVIEW]: DataView
  [OFFSET]: number
  [LENGTH]: number
  [FRAME]: Frame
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
): new (frame: Frame) => unknown {
  const Maker = function (this: Framed, frame: Frame) {
    this[DATAVIEW] = frame.dataView
    this[OFFSET] = frame.byteOffset
    this[LENGTH] = frame.byteLength
    this[FRAME_KEY] = frame
  } as unknown as new (frame: Frame) => unknown
  Maker.prototype = prototype
  return Maker
}

/**
 * Struct views: each member is a getter, and a setter if it can be set, which read and write the
 * bytes. They are instances of `Struct`, as other views are, so `structBytes`, `decode`, `encode`
 * and the like take them.
 */
export const structView: ShapedInterpretation<"view"> = {
  struct(members) {
    const View = structClass()
    for (const { name, get, set } of members) {
      Object.defineProperty(View.prototype, name, {
        get(this: Framed) {
          return get(this[FRAME])
        },
        ...(set && {
          set(this: Framed, value: unknown) {
            set(this[FRAME], value)
          },
        }),
        enumerable: true,
        configurable: true,
      })
    }
    const statics = new Set(members.filter((m) => m.isStatic).map((m) => m.name))
    Object.defineProperty(View.prototype, STATIC_FIELDS, { value: statics })
    const Maker = framedMaker(View.prototype, DATAVIEW, OFFSET, LENGTH, FRAME)
    const make: Make = (frame) => new Maker(frame)
    viewClasses.set(make, View)
    return make
  },
  entry(name, make, source) {
    const View = viewClasses.get(make)!
    View[SOURCE] = source
    Object.defineProperty(View, "name", { value: name, configurable: true })
    return View
  },
  array(items) {
    const { prototype } = arrayViewClass(items)
    registerArrayView(prototype)
    const Maker = framedMaker(prototype, DATAVIEW, OFFSET, LENGTH, FRAME)
    return (frame) => new Maker(frame)
  },
}

/** The class of the views that each function from `structView.struct` makes */
const viewClasses = new WeakMap<Make, ReturnType<typeof structClass>>()

/** Where a class gets the bytes of its views from: given once the library is bound */
const SOURCE: unique symbol = Symbol("structview.source")

/** @throws {TypeError} If it is not a view that `structView` makes */
export function frameOfView(view: Struct): Frame {
  const frame = (view as unknown as Partial<Framed>)[FRAME]
  if (frame === undefined) throw new TypeError("Expected a struct view that bind made")
  return frame
}

/** What makes the views of each plan that was bound to `structView` */
const viewMakers = new WeakMap<Plan, Make>()

export function rememberViews(made: ReadonlyMap<Plan, Make>): void {
  for (const [plan, make] of made) viewMakers.set(plan, make)
}

/** A view of a frame whose plan is bound to `structView` */
export function viewOfFrame(frame: Frame): Struct {
  return viewMakers.get(frame.plan)!(frame) as Struct
}

/**
 * The class of a struct type. `new` views a source that holds exactly one; views nested in others
 * are made without it, as those of other classes are (`viewMaker` in internals.ts).
 */
function structClass() {
  class View extends Struct {
    /** Only a named type has one: a struct written in place is not made by itself */
    static [SOURCE]: Source | undefined

    constructor(source: StructSource, vars?: object) {
      const frame = View[SOURCE]!.locate(source, true, vars)
      const { dataView, byteOffset, byteLength } = frame
      super({ buffer: dataView.buffer, byteOffset, byteLength })
      ;(this as unknown as Framed)[FRAME] = frame
    }
    static read(source: StructSource, vars?: object): unknown {
      return new this(source, vars)
    }
    static readPrefix(source: StructSource, vars?: object): unknown {
      const { dataView, byteOffset, byteLength } = View[SOURCE]!.locate(source, false, vars)
      return new this({ buffer: dataView.buffer, byteOffset, byteLength }, vars)
    }
  }
  // In place of Struct's, which takes a size: not a method, since TypeScript wants one to fit that
  Object.defineProperty(View, "alloc", {
    value(this: typeof View, params?: object, size?: number) {
      const { bytes, vars } = View[SOURCE]!.allocate(params, size)
      return new this(bytes, vars)
    },
    writable: true,
    configurable: true,
  })
  return View
}

function arrayViewClass({ count, get, set }: Items): { readonly prototype: object } {
  /** The frame of an array, if it has an item `index` */
  const frameAt = (array: object, index: number): Frame => {
    const frame = (array as Framed)[FRAME]
    if (!(Number.isInteger(index) && 0 <= index && index < count(frame))) {
      throw new RangeError(`Index ${index} is out of range`)
    }
    return frame
  }
  class ArrayView extends Struct {
    get length(): number {
      return count((this as unknown as Framed)[FRAME])
    }
    item(index: number): unknown {
      return get(frameAt(this, index), index)
    }
    *[Symbol.iterator](): Generator<unknown, void, undefined> {
      const frame = (this as unknown as Framed)[FRAME]
      for (let i = 0; i < count(frame); i++) yield get(frame, i)
    }
  }
  if (set === undefined) return ArrayView
  return class extends ArrayView {
    setItem(index: number, value: unknown): void {
      set(frameAt(this, index), index, value)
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

// ---------------------------------------------------------------------------------------------
// What looks like JSON

/**
 * What looks like plain objects and arrays, but is live over the bytes: `JSON.stringify`,
 * spreading, and the methods of arrays work on it, and setting a member writes the bytes. What the
 * bytes cannot do is a TypeError: a new member, a longer array, or another value for a read-only
 * member. Each struct and array is a `Proxy`, which `structuredClone` does not take.
 */
export const json: ShapedInterpretation<"json"> = {
  struct(members) {
    const byName = new Map<PropertyKey, (typeof members)[number]>(members.map((m) => [m.name, m]))
    const names = members.map((m) => m.name)
    return (frame) =>
      new Proxy(
        {},
        {
          ...fixedShape,
          get: (target, key, receiver) => {
            const member = byName.get(key)
            return member === undefined
              ? (Reflect.get(target, key, receiver) as unknown)
              : member.get(frame)
          },
          set: (_target, key, value) => write(byName.get(key)?.set, frame, value),
          has: (target, key) => byName.has(key) || Reflect.has(target, key),
          ownKeys: () => names,
          getOwnPropertyDescriptor(_target, key) {
            const member = byName.get(key)
            return member && property(member.get(frame), member.set !== undefined)
          },
        },
      )
  },
  array({ count, get, set }) {
    return (frame) => {
      const length = count(frame)
      return new Proxy([] as unknown[], {
        ...fixedShape,
        get(target, key, receiver) {
          if (key === "length") return length
          const i = indexOf(key, length)
          return i < 0 ? (Reflect.get(target, key, receiver) as unknown) : get(frame, i)
        },
        set(_target, key, value) {
          const i = indexOf(key, length)
          if (i < 0 || set === undefined) return false
          set(frame, i, value)
          return true
        },
        has: (target, key) => 0 <= indexOf(key, length) || Reflect.has(target, key),
        ownKeys: () => [...Array.from({ length }, (_, i) => String(i)), "length"],
        getOwnPropertyDescriptor(_target, key) {
          // As an array's own is: a proxy must say so, since its target's cannot be reconfigured
          if (key === "length") {
            return { value: length, writable: true, enumerable: false, configurable: false }
          }
          const i = indexOf(key, length)
          return i < 0 ? undefined : property(get(frame, i), set !== undefined)
        },
      })
    }
  },
}

/** The members a struct has, and an array's length, are the bytes': nothing adds or removes one */
const fixedShape: Pick<
  ProxyHandler<object>,
  "defineProperty" | "deleteProperty" | "preventExtensions" | "setPrototypeOf"
> = {
  defineProperty: () => false,
  deleteProperty: () => false,
  preventExtensions: () => false,
  setPrototypeOf: () => false,
}

function write(
  set: ((frame: Frame, value: unknown) => void) | undefined,
  frame: Frame,
  value: unknown,
): boolean {
  if (set === undefined) return false
  set(frame, value)
  return true
}

function property(value: unknown, writable: boolean): PropertyDescriptor {
  return { value, writable, enumerable: true, configurable: true }
}

/** The index a property key names, or -1 if it is not one of an array of `length` items */
function indexOf(key: PropertyKey, length: number): number {
  if (typeof key !== "string" || !/^(?:0|[1-9]\d*)$/.test(key)) return -1
  const index = Number(key)
  return index < length ? index : -1
}
