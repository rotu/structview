/**
 * @file Types that are made of others: `struct`, `array`, `sequence`, `sized` and `counted`;
 *   `basic`, which makes one from functions; and `library`, which names those of a format. A type
 *   is a function: called with an object, it gives the same type with more said of it.
 */

import { Struct, structByteLength, structBytes } from "./core.ts"
import { DATAVIEW, OFFSET, type StructInternals } from "./internals.ts"
import { exactly, frameOf, measure, partAt, type Frame } from "./library-frame.ts"
import {
  arrayPlan,
  basicPlan,
  canWrite,
  checkItem,
  nameInner,
  nameOf,
  contentOf,
  prefixedPlan,
  sequencePlan,
  structPlan,
  TYPE,
  withParams,
  type ListPlan,
  type Params,
  type Plan,
  type StructOptions,
  type ViewedPlan,
} from "./library-plan.ts"
import { initialize, itemReader, viewsOf } from "./library-shapes.ts"
import { allocate, encodeAll, readAll } from "./library-write.ts"
import type {
  AnyType,
  ArrayOf,
  BasicOf,
  BasicType,
  Fields,
  Finished,
  LayoutEnd,
  LayoutFields,
  Placed,
  PrefixedOf,
  Uncounted,
  SequenceOf,
  StructSource,
  StructType,
  StructView,
  Type,
  TypeOf,
} from "./library.ts"

// What can be done with a type, each apart from the others: a type has those that make sense for it.
// A function that takes one should ask for no more than it uses.

/** Gives a value of a type */
export interface ValueReader<Value> {
  /**
   * The value that `source` holds, which must be exactly one: plain objects and arrays, that
   * nothing that happens to the bytes changes
   *
   * @throws {RangeError} As viewing it does
   */
  read(source: StructSource): Value
}

/** Takes a value of a type */
export interface ValueWriter<Written> {
  /**
   * Write a whole value over all of `target`, whatever it held. Fields that `value` leaves out are
   * 0, but for those whose value is fixed or given by a struct's `finish`: those are written
   * whatever `value` has for them. To change some fields of what is there, use a view, or
   * `assign`.
   *
   * @throws {TypeError} If `value` has a field that there is not
   * @throws {RangeError} If something cannot hold what it is given, or it does not take all of
   *   `target`. Then nothing is written.
   */
  write(target: StructSource, value: Written): void
  /**
   * The bytes of a value: as `write` does, but new
   *
   * @param size Its size, for one that does not say where it ends
   */
  encode(value: Written, size?: number): Uint8Array<ArrayBuffer>
}

/** Makes views of a type: they show the bytes as they are, and change them */
export interface Viewer<T> {
  /**
   * A view of `source`, which must hold exactly one
   *
   * @throws {RangeError} If `source` is too short or too long, or a size or an offset read from it
   *   is not a non-negative integer
   */
  view(source: StructSource): T
  /**
   * As `view`, for the start of a `source` that may hold more
   *
   * @throws {RangeError} Also if it does not say where it ends
   */
  viewPrefix(source: StructSource): T
  /**
   * How many bytes the one at the start of `source` takes. They need not all be there: if there are
   * too few to tell, this is more than there are, and with that many it can tell more.
   *
   * @throws {RangeError} If it does not say where it ends, or a size or an offset read from
   *   `source` is not a non-negative integer
   */
  measure(source: StructSource): number
}

/**
 * The class of a struct type, for views of it. It can be extended, with methods and getters of your
 * own: views it makes are instances of the class you extend it with. Structs nested in others are
 * not: they are plain views.
 *
 * @example
 *   class Point extends struct({ size: 2, fields: { x: u8({ at: 0 }), y: u8({ at: 1 }) } }) {
 *     get norm(): number {
 *       return Math.hypot(this.x, this.y)
 *     }
 *   }
 *   new Point(bytes).norm
 */
export interface StructClass<View, Values> {
  /**
   * A view of `source`, which must hold exactly one
   *
   * @throws {RangeError} If `source` is too short or too long, or a size or an offset read from it
   *   is not a non-negative integer
   */
  new (source: StructSource): View
  readonly prototype: View
  /** The same as `new` */
  view<T>(this: new (source: StructSource) => T, source: StructSource): T
  /**
   * As `new`, for the start of a `source` that may hold more
   *
   * @throws {RangeError} Also if the struct is open
   */
  viewPrefix<T>(this: new (source: StructSource) => T, source: StructSource): T
  /**
   * How many bytes the struct at the start of `source` takes. They need not all be there: if there
   * are too few to tell, this is more than there are, and with that many it can tell more.
   *
   * @throws {RangeError} If the struct is open, or a size or an offset read from `source` is not a
   *   non-negative integer
   */
  measure(source: StructSource): number
  /**
   * A view of a new struct, with what `values` has and fixed values written, and the rest 0. Fill
   * that in on the view, and then `update` it.
   *
   * @param values What its fields hold, by name, as `write` takes them. Those that the layout
   *   depends on are to be here: a view keeps the layout it is made with.
   * @param size Its size, for one that does not say where it ends
   * @throws {TypeError} If `values` has a field that there is not
   * @throws {RangeError} If a field cannot hold what it is given, or they do not fit together
   */
  alloc<T>(this: new (source: StructSource) => T, values?: Values, size?: number): T
}

/** What `StreamReader.readItems` goes through a sequence with */
export interface ItemSource<Item> {
  readonly plan: ListPlan
  /** An item that is all of `bytes`: a view of it, or its value */
  readonly read: (bytes: Uint8Array) => Item
}
export const ITEMS: unique symbol = Symbol("structview.items")

/** What a type offers for its values: no way to write one if it has a part without that */
export type Values<Value, Written, Unwritable> = ValueReader<Value> &
  ([Unwritable] extends [never] ? ValueWriter<Written> : unknown)

// ---------------------------------------------------------------------------------------------
// Declaring types

/**
 * A type that is not made of others: how its values are read, and written
 *
 * @example
 *   const flag = basic({ size: 1, get: (dv, at) => dv.getUint8(at) !== 0 })
 */
export function basic<const B extends BasicType>(type: B): Type<BasicOf<B>, {}> & B {
  return Object.freeze(Object.assign(typeOf(basicPlan(type)), type)) as never
}

/**
 * Items of one type at equal distances, so that where each one is follows from its index. As many
 * as fill its place, unless its `length` says. The distance is the size of an item, unless its
 * `stride` says. A list of bytes is usually better as `bytes`, which reads as a `Uint8Array`.
 *
 * @example
 *   const samples = array(i16)({ length: 8 })
 */
export function array<T extends AnyType>(item: T): TypeOf<ArrayOf<T>, {}> {
  return typeOf(arrayPlan(checkItem("array", item[TYPE].plan))) as never
}

/**
 * Items of one type, each starting where the one before it ends. Their sizes can differ, so finding
 * one takes going through those before it. As many as fill its place, unless its `length` says, or
 * `next`.
 *
 * @param options.next Says where the item after another starts, from the start of the sequence: not
 *   before that one ends. `undefined`, if that was the last. It is the same for reading a sequence
 *   and for making one, and can run more than once.
 */
export function sequence<T extends AnyType>(item: T): TypeOf<SequenceOf<T, false>, {}>
export function sequence<T extends AnyType>(
  item: T,
  options: {
    readonly next: (previous: Placed<NoInfer<T>>) => { readonly at: number } | undefined
  },
): TypeOf<SequenceOf<T, true>, {}>
export function sequence(item: AnyType, options?: { readonly next: (given: any) => unknown }) {
  return typeOf(sequencePlan(checkItem("sequence", item[TYPE].plan), options?.next)) as unknown
}

/** A number of a size that is always the same: what can be before something */
type Prefix = Type<BasicOf<{ readonly size: number; get(...args: any[]): number }>, any>

/**
 * Something after its size in bytes. A field of the type is that thing: its size is read, and
 * written, with it. The size does not count itself.
 *
 * @example
 *   const text = sized(u8, utf8)
 *
 * @param size The type of its size
 * @param content What there is
 */
export function sized<T extends AnyType>(
  size: Prefix,
  content: T,
): Type<PrefixedOf<T, "size">, {}> {
  return typeOf(prefixedPlan("size", size[TYPE].plan, content[TYPE].plan)) as never
}

/**
 * An array or a sequence after the number of its items. A field of the type is that list: its count
 * is read, and written, with it. For one with both, the first is on the outside: `counted(u8,
 * sized(u16, list))` has its count, its size, and its items.
 *
 * @example
 *   const points = counted(u16, array(Point))
 *
 * @param count The type of its count
 * @param list What there is, which does not say its own length
 */
export function counted<T extends Uncounted>(
  count: Prefix,
  list: T,
): Type<PrefixedOf<T, "count">, {}> {
  return typeOf(prefixedPlan("count", count[TYPE].plan, list[TYPE].plan)) as never
}

/** What declares a struct */
interface StructDeclaration<F, Size, IsOpen> {
  /**
   * Its fields, by name. One without an `at` is for its layout to place. They can overlap, and
   * bytes that are in none are left alone.
   */
  readonly fields: F
  /** Its size in bytes, if it is always that. Its fields need not fill it. */
  readonly size?: Size
  /** Whether it ends where its place does, and can hold more than its fields */
  readonly open?: IsOpen
  /**
   * Places the fields without an `at`, and gives where the struct ends, if nothing else says that.
   * If something does, `space` is its size.
   */
  readonly layout?: (
    given: { readonly fields: LayoutFields<NoInfer<F>> } & (NoInfer<Size | IsOpen> extends undefined
      ? unknown
      : { readonly space: number }),
  ) => LayoutEnd | void
  /** Gives what fields should hold, by name: `undefined` for one that is wrong anyway */
  readonly finish?: (view: StructView<NoInfer<F>>, bytes: Uint8Array) => Finished<NoInfer<F>>
}
/** What a struct must say of its end */
type SaysEnd<Size, IsOpen> = IsOpen extends true
  ? { readonly size?: never }
  : Size extends number
    ? unknown
    : { readonly layout: (given: never) => LayoutEnd }

/**
 * A struct. Something must say where it ends: its `size`; its `layout`; or, if it is `open`, its
 * place. A layout runs each time a struct is read or made, and can run more than once, so it must
 * do the same for the same values.
 *
 * It gives a class. It can be extended, and called as other types are.
 *
 * @example
 *   const Text = struct({
 *     fields: { length: u8({ at: 0 }), data: utf8 },
 *     layout: ({ fields: { length, data } }) => data.place({ at: 1, size: length.value }),
 *   })
 *
 * @throws {TypeError} If a field does not say where it is, and there is no layout to
 * @throws {RangeError} If a field goes past the end of the struct
 */
export function struct<
  const F extends Fields,
  const Size extends number | undefined = undefined,
  const IsOpen extends true | undefined = undefined,
>(
  declaration: StructDeclaration<F, Size, IsOpen> & SaysEnd<NoInfer<Size>, NoInfer<IsOpen>>,
): StructType<F, Size, IsOpen>
export function struct(declaration: StructOptions): unknown {
  const plan = structPlan(declaration)
  const source = sourceOf(plan)
  const View = function (this: object, given: StructSource | Params): unknown {
    if (new.target === undefined) return typeOf(plan, given as Params)
    initialize(this, source.locate(given as StructSource, true))
    return undefined
  } as unknown as new (source: StructSource) => Struct
  Object.setPrototypeOf(View, Struct)
  View.prototype = viewsOf(plan).View.prototype
  Object.defineProperty(View.prototype, "constructor", { value: View })
  const define = (name: string, value: unknown) =>
    Object.defineProperty(View, name, { value, configurable: true })
  Object.defineProperty(View, "name", { get: () => nameOf(plan), configurable: true })
  define(TYPE as never, { plan, base: plan, params: {} })
  define("view", function (this: typeof View, from: StructSource) {
    return new this(from)
  })
  define("viewPrefix", function (this: typeof View, from: StructSource) {
    const { dataView, byteOffset, byteLength } = source.locate(from, false)
    return new this({ buffer: dataView.buffer, byteOffset, byteLength })
  })
  // In place of Struct's, which takes a size
  define("alloc", function (this: typeof View, values?: object, size?: number) {
    return new this(allocate(plan, values, size))
  })
  define("measure", source.measure)
  for (const [name, value] of Object.entries(valuesOf(plan, source))) define(name, value)
  return View
}

/** A type that is not a struct, or a struct that more is said of */
function typeOf(base: Plan, params: Params = {}): AnyType {
  const plan = withParams(base, params)
  const type = (more: Params) => typeOf(base, { ...params, ...more })
  Object.defineProperty(type, TYPE, { value: { plan, base, params } })
  if (plan.kind === "array" || plan.kind === "sequence") {
    const source = sourceOf(plan)
    const { make } = viewsOf(plan)
    Object.assign(type, {
      view: (from: StructSource) => make(source.locate(from, true)),
      viewPrefix: (from: StructSource) => make(source.locate(from, false)),
      measure: source.measure,
      ...valuesOf(plan, source),
      [ITEMS]: itemSource(plan),
    })
  }
  return type as unknown as AnyType
}

/**
 * The types of a format. It gives those that `declare` does, which have their names in errors. The
 * `tools` that they are made with are `be` or `le`, whose numbers have that byte order, or others:
 * a format that has either order can be declared once, and made with both.
 *
 * @example
 *   const { Point } = library(le, ({ struct, u16 }) => ({
 *     Point: struct({ size: 4, fields: { x: u16({ at: 0 }), y: u16({ at: 2 }) } }),
 *   }))
 *   const p = new Point(bytes)
 *   p.x += 1
 */
export function library<Tools, Types extends { readonly [name: string]: AnyType }>(
  tools: Tools,
  declare: (tools: Tools) => Types,
): Types {
  const types = declare(tools)
  const named = Object.entries(types).map(([name, type]) => {
    const plan = contentOf(type[TYPE].plan)
    if (plan.kind !== "basic") plan.id.path ??= name
    return plan
  })
  for (const plan of named) nameInner(plan)
  return Object.freeze(types)
}

// ---------------------------------------------------------------------------------------------
// Reading and writing

/** What finds a struct or a list in the bytes that a program gives */
function sourceOf(plan: ViewedPlan) {
  return {
    /** Where everything is in the bytes it is read from, which it must fill if `exact` */
    locate: (source: StructSource, exact: boolean): Frame => {
      const region = regionOf(source)
      const { [DATAVIEW]: dataView, [OFFSET]: start } = region as unknown as StructInternals
      const space = structByteLength(region)
      const frame = frameOf(plan, dataView, start, { size: space, exact })
      if (exact && frame.byteLength !== space) {
        throw new RangeError(
          `${nameOf(plan)} is ${frame.byteLength} bytes, but it is given ${space}. Use viewPrefix to view the start of the bytes.`,
        )
      }
      return frame
    },
    /** How many bytes the one at the start of it takes, as far as they tell */
    measure: (source: StructSource): number => {
      // A DataView of these bytes alone, so that it ends where they do
      const { buffer, byteOffset, byteLength } = structBytes(regionOf(source))
      return measure(plan, new DataView(buffer, byteOffset, byteLength))
    },
  }
}

const valuesOf = (plan: ViewedPlan, { locate }: ReturnType<typeof sourceOf>) => ({
  read: (source: StructSource) => readAll(locate(source, true)),
  ...(canWrite(plan) && {
    write(target: StructSource, value: unknown) {
      const bytes = structBytes(regionOf(target))
      bytes.set(encodeAll(plan, value, bytes.length))
    },
    encode: (value: unknown, size?: number) => encodeAll(plan, value, size),
  }),
})

function itemSource(plan: ListPlan): ItemSource<unknown> {
  const readItem = itemReader(plan.item)
  return {
    plan,
    read({ buffer, byteOffset, byteLength }) {
      const dataView = new DataView(buffer, byteOffset, byteLength)
      return readItem(dataView, 0, partAt(plan.item, dataView, 0, 0, exactly(byteLength)))
    },
  }
}

/** Checked as the sources of other structs are */
function regionOf(source: StructSource): Struct {
  if (typeof source !== "object" || source === null) {
    throw new TypeError("Expected a buffer, or a region of one such as a Uint8Array")
  }
  return new Struct("buffer" in source ? source : { buffer: source })
}
