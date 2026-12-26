/**
 * @file Binary formats as types that are values: see docs/design/combinators.md. A type says how
 *   bytes are read and written, and a field is a type in a struct, maybe with its place. These
 *   files are a draft of that design, and are not exported from the package.
 */

import { toObject, type Assignable, type Plain } from "./copy.ts"
import { Struct, structByteLength, structBytes } from "./core.ts"
import { DATAVIEW, IS_SEQUENCE, OFFSET, type StructInternals } from "./internals.ts"
import { frameOf, NeedsBytes, type Frame } from "./library-layout.ts"
import {
  arrayPlan,
  basicPlan,
  canWrite,
  chosenInfo,
  FIELD,
  fieldOf,
  fit,
  linked,
  nameOf,
  nameType,
  NONE,
  packedFields,
  prefixedPlan,
  rowPlan,
  say,
  structOf,
  sequencePlan,
  structPlan,
  TYPE,
  type FieldInfo,
  type FieldParams,
  type FieldsInfo,
  type Link,
  type Plan,
  type StructOptions,
  type ViewedPlan,
} from "./library-plan.ts"
import { allocate, initialize, viewsOf } from "./library-views.ts"

// ---------------------------------------------------------------------------------------------
// Types

/**
 * A field of a struct: a type, and maybe what `at` and `field` say of it
 *
 * @template D What its type is: one of those below
 * @template P What it says as a field: `at`, `optional`, `value`
 */
export interface Field<D, P> {
  readonly [FIELD]: FieldInfo<D, P>
}
/** Anything that `struct` takes as a field: a type can be one that says no more */
export type AnyField = Field<any, any>
/** Any type: what `array` takes for its items */
export type AnyType = TypeOf<any>
type TypeOf<D> = Field<D, {}> & { readonly [TYPE]: true }

/** A type. It has no place, and the same one can be used for any number of fields. */
export interface Type<D> extends Field<D, {}> {
  readonly [TYPE]: true
  /**
   * A field of this type that starts at `offset`, from the start of its struct
   *
   * @example
   *   fields: { magic: u16.at(0, { value: 0x4d42 }), name: utf8.at(2, { size: 8 }) }
   */
  at(offset: number): Field<D, { readonly at: number }>
  at<const O extends FieldOptions<D>>(
    offset: number,
    options: O & NoOthers<O, FieldOptions<D>>,
  ): Field<D, { readonly at: number } & Said<O>>
}
type Said<O> = Pick<O, keyof O & ("optional" | "value")>
type NoOthers<O, Known> = { readonly [K in Exclude<keyof O, keyof Known>]: never }
type Flat<T> = { [K in keyof T]: T[K] }

// What a type can be: the `D` of a `Type`
export interface BasicOf<Value, CanSet> {
  readonly value: Value
  readonly canSet: CanSet
}
export interface StructOf<F> {
  readonly fields: F
}
export interface ArrayOf<Item> {
  readonly items: Item
}
export interface SequenceOf<Item> {
  readonly each: Item
}
export interface PrefixedOf<Content> {
  readonly content: Content
}

/** What a field can say beside its type and its place */
export type FieldOptions<D> = SizeOptions<D> & {
  /**
   * Whether it can be left out. With an `at`, in an open struct, it is there if all of it fits.
   * Without, it is if the layout places it.
   */
  readonly optional?: boolean
} & (D extends BasicOf<infer Value, true>
    ? {
        /** What it should always hold */
        readonly value?: Value
      }
    : unknown)

/** What can be said of how large something is, if its type does not: by a field, or by a layout */
export type SizeOptions<D> = {
  /** Its size in bytes */
  readonly size?: number
} & (D extends PrefixedOf<Field<infer Content, any>>
  ? SizeOptions<Content>
  : D extends ArrayOf<Field<infer Item, any>>
    ? ListOptions<Item> & Stride
    : D extends SequenceOf<Field<infer Item, any>>
      ? ListOptions<Item>
      : unknown)
interface Length {
  /** Number of items. Without one, they fill the list's place. */
  readonly length?: number
}
interface Stride {
  /** Bytes from the start of one item to that of the next. Without one, an item's size. */
  readonly stride?: number
  /** What the stride is a multiple of: an item's size is rounded up to that */
  readonly align?: number
}
interface ListOptions<Item> extends Length {
  /** The same of each item, for a list of lists */
  readonly of?: SizeOptions<Item>
}

// ---------------------------------------------------------------------------------------------
// Views and values

/** What a field, or an item, of a type reads as: its value, or a view */
export type Reads<T> =
  T extends Field<infer D, any>
    ? D extends BasicOf<infer Value, any>
      ? Value
      : D extends StructOf<infer F>
        ? StructView<F>
        : D extends ArrayOf<infer Item>
          ? ArrayView<Reads<Item>, Sets<Item>>
          : D extends SequenceOf<infer Item>
            ? SequenceView<Reads<Item>>
            : D extends PrefixedOf<infer Content>
              ? Reads<Content>
              : never
    : never
/** What it can be set to: `never`, if it cannot be */
type Sets<T> =
  T extends Field<infer D, infer P>
    ? D extends PrefixedOf<infer Content>
      ? Sets<Content>
      : D extends BasicOf<infer Value, true>
        ? P extends { readonly value: unknown }
          ? never
          : [Value] extends [undefined]
            ? never
            : Value
        : never
    : never
type IfOptional<T, V> = T extends Field<any, { readonly optional: true }> ? V : never

/** What a struct of the fields `F` reads as */
export type StructView<F> = Struct &
  Flat<
    {
      readonly [K in keyof F as [Sets<F[K]>] extends [never] ? K : never]:
        | Reads<F[K]>
        | IfOptional<F[K], undefined>
    } & {
      -readonly [K in keyof F as [Sets<F[K]>] extends [never] ? never : K]:
        | Reads<F[K]>
        | IfOptional<F[K], undefined>
    }
  >

/**
 * A sequence in a struct view. Its items are found by going through it, each time that is done: so
 * one that is not as it should be is a `RangeError` then, and not when the view is made. For an
 * array of the items, spread it: `[...view.items]`.
 */
export type SequenceView<Item> = Struct & {
  readonly [IS_SEQUENCE]: true
  [Symbol.iterator](): IterableIterator<Item>
}

/**
 * An array in a struct view: a sequence that knows its length, and finds an item without those
 * before it. So it can be used as a sequence, and one whose items can be set as one whose cannot.
 *
 * @template Written What an item can be set to: `never`, if it cannot be set
 */
export type ArrayView<Item, Written = never> = SequenceView<Item> & {
  readonly length: number
  /** @throws {RangeError} If `index` is not an integer from 0 up to (not including) `length` */
  item(index: number): Item
} & ([Written] extends [never] ? unknown : SettableItems<Written>)

/** What an array has if its items can be set. Structs and lists are changed through themselves. */
export interface SettableItems<Written> {
  /** @throws {RangeError} If `index` is not an integer from 0 up to (not including) `length` */
  setItem(index: number, value: Written): void
  /** Write every item from as many values, as `assign` does */
  set(values: Iterable<Written> & { readonly length: number }): void
}

/** Where a view goes: a buffer, or a region of one, such as a `Uint8Array` */
export type StructSource =
  | ArrayBufferLike
  | {
      readonly buffer: ArrayBufferLike
      readonly byteOffset?: number
      readonly byteLength?: number
    }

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
export interface ValueWriter<Value> {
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
  write(target: StructSource, value: Value): void
  /**
   * The bytes of a value: as `write` does, but new
   *
   * @param size Its size, for one that does not say where it ends
   */
  encode(value: Value, size?: number): Uint8Array<ArrayBuffer>
}

/** Says how large something is */
export interface Measurer {
  /**
   * How many bytes the one at the start of `source` takes. They need not all be there: if there are
   * too few to tell, this is more than there are, and with that many it can tell more.
   *
   * @throws {RangeError} If it does not say where it ends, or a size or an offset read from
   *   `source` is not a non-negative integer
   */
  measure(source: StructSource): number
}

/** Makes views of a type: they show the bytes as they are, and change them */
export interface Viewer<View> extends Measurer {
  /**
   * A view of `source`, which must hold exactly one
   *
   * @throws {RangeError} If `source` is too short or too long, or a size or an offset read from it
   *   is not a non-negative integer
   */
  view(source: StructSource): View
  /**
   * As `view`, for the start of a `source` that may hold more
   *
   * @throws {RangeError} Also if it does not say where it ends
   */
  viewPrefix(source: StructSource): View
}

/**
 * The class of a struct type, for views of it. It can be extended, with methods and getters of your
 * own: views it makes are instances of the class you extend it with. Structs nested in others are
 * not: they are plain views.
 *
 * @example
 *   class Point extends struct({ size: 2, fields: { x: u8.at(0), y: u8.at(1) } }) {
 *     get norm(): number {
 *       return Math.hypot(this.x, this.y)
 *     }
 *   }
 *   new Point(bytes).norm
 */
export interface StructClass<View> extends Measurer {
  /** The same as `view`: see `Viewer` */
  new (source: StructSource): View
  readonly prototype: View
  view<T>(this: new (source: StructSource) => T, source: StructSource): T
  viewPrefix<T>(this: new (source: StructSource) => T, source: StructSource): T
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
  alloc<T>(
    this: new (source: StructSource) => T,
    values?: Assignable<NoInfer<View>>,
    size?: number,
  ): T
}

/** `true`, if something in a type cannot be written; `never`, if all of it can */
type Unwritable<T> =
  T extends Field<infer D, any>
    ? D extends BasicOf<any, infer CanSet>
      ? CanSet extends true
        ? never
        : true
      : D extends StructOf<infer F>
        ? { [K in keyof F]: Unwritable<F[K]> }[keyof F]
        : D extends ArrayOf<infer Item> | SequenceOf<infer Item> | PrefixedOf<infer Item>
          ? Unwritable<Item>
          : never
    : never
type Values<T> = ValueReader<Plain<Reads<T>>> &
  ([Unwritable<T>] extends [never] ? ValueWriter<Assignable<Reads<T>>> : unknown)

/** What a type offers for bytes that are not in a struct */
type Offers<D> = D extends ArrayOf<unknown> | SequenceOf<unknown>
  ? Viewer<Reads<Field<D, {}>>> & Values<Field<D, {}>>
  : D extends PrefixedOf<unknown>
    ? Measurer & Values<Field<D, {}>>
    : unknown
/** Something with its size or its count before it. What it holds is a value: it has no view. */
export type PrefixedType<Content> = Type<PrefixedOf<Content>> & Offers<PrefixedOf<Content>>
export type ArrayType<Item> = Type<ArrayOf<Item>> & Offers<ArrayOf<Item>>
export type SequenceType<Item> = Type<SequenceOf<Item>> & Offers<SequenceOf<Item>>
export type StructType<F> = Type<StructOf<F>> &
  StructClass<StructView<F>> &
  Values<Field<StructOf<F>, {}>>

// ---------------------------------------------------------------------------------------------
// Basic types

/** What a basic type does in its place. Offsets are from the start of the DataView. */
export interface BasicType<Value> {
  /** Its size in bytes. Without one, its place gives it one. */
  readonly size?: number | undefined
  /** What a field of the type gives: its value, or something live, such as a `Uint8Array` */
  get(dataView: DataView, byteOffset: number, byteLength: number): Value
  /**
   * What setting a field does. Without one it cannot be set. It is given the bytes as they are, so
   * it can leave some of the bits. Whether a value is valid is for it to say, by throwing: what it
   * writes is what the field holds.
   */
  set?(dataView: DataView, byteOffset: number, value: Value, byteLength: number): void
  /** How many bytes a value takes, for a type without a size: for `sized`, and for a fixed value */
  sizeOf?(value: Value): number
}
type SettableType<Value> = BasicType<Value> & Required<Pick<BasicType<Value>, "set">>
export type Basic<Value> = Type<BasicOf<Value, true>> & SettableType<Value>

/**
 * A type that is not made of others: how its values are read, and written
 *
 * @example
 *   const flag = basic({ size: 1, get: (dv, at) => dv.getUint8(at) !== 0 })
 */
export function basic<Value>(type: SettableType<Value>): Basic<Value>
export function basic<Value>(type: BasicType<Value>): Type<BasicOf<Value, false>> & BasicType<Value>
export function basic(type: BasicType<unknown>): unknown {
  if (typeof type.get !== "function") throw new TypeError("A basic type must have a get function")
  return { ...type, ...typeOf(basicPlan(type)) }
}

/** The type of a field that is not there: it takes no bytes, and is always `undefined` */
export const none: Basic<undefined> = basic(NONE as SettableType<undefined>)

// ---------------------------------------------------------------------------------------------
// Types that are made of others

/**
 * Items of one type at equal distances, so that where each one is follows from its index. As many
 * as fill its place, unless its `length` says. The distance is the size of an item, unless its
 * `stride` says. A list of bytes is usually better as `bytes`, which reads as a `Uint8Array`.
 *
 * @example
 *   const samples = array(i16, { length: 8 })
 */
export const array = <T extends AnyType>(item: T, options: Length & Stride = {}): ArrayType<T> =>
  typeOf(say(arrayPlan(planOf(item)), options)) as never

/**
 * Items of one type, each starting where the one before it ends. Their sizes can differ, so finding
 * one takes going through those before it. As many as fill its place, unless its `length` says, or
 * `next`.
 *
 * @param options.next Says where the item after another starts, from the start of the sequence: not
 *   before that one ends. `undefined`, if that was the last. It is the same for reading a sequence
 *   and for making one, and can run more than once.
 */
export const sequence = <T extends AnyType>(
  item: T,
  {
    next,
    ...options
  }: Length & {
    readonly next?: (previous: Placed<NoInfer<T>>) => { readonly at: number } | undefined
  } = {},
): SequenceType<T> => typeOf(say(sequencePlan(planOf(item), next), options)) as never

/**
 * Something after its size in bytes. A field of the type is that thing: its size is read, and
 * written, with it. The size does not count itself.
 *
 * @example
 *   const text = sized(u8, utf8)
 */
export const sized = <T extends AnyType>(
  size: TypeOf<BasicOf<number, true>>,
  content: T,
): PrefixedType<T> => typeOf(prefixedPlan("size", planOf(size), planOf(content))) as never

/**
 * An array or a sequence after the number of its items. A field of the type is that list: its count
 * is read, and written, with it. For one with both, the first is on the outside: `counted(u8,
 * sized(u16, list))` has its count, its size, and its items.
 *
 * @example
 *   const points = counted(u16, array(Point))
 */
export const counted = <T extends TypeOf<ListOf | PrefixedOf<TypeOf<ListOf>>>>(
  count: TypeOf<BasicOf<number, true>>,
  list: T,
): PrefixedType<T> => typeOf(prefixedPlan("count", planOf(count), planOf(list))) as never
type ListOf = ArrayOf<unknown> | SequenceOf<unknown>

/** A field, or an item of a sequence, that has its place */
export type Placed<T> = {
  /** Where it starts, from the start of the struct or sequence it is in */
  readonly at: number
  /** Where it ends */
  readonly end: number
} & Held<T>
type Held<T> =
  T extends Field<infer D, any>
    ? D extends PrefixedOf<infer Content>
      ? Held<Content>
      : D extends BasicOf<infer Value, any>
        ? {
            /** What it holds. If that changes later, the layout of a view that is there does not. */
            readonly value: Value
          }
        : D extends StructOf<infer F>
          ? {
              /** The fields in it, whose positions are from its own start */
              readonly fields: { readonly [K in keyof F]: PlacedField<F[K]> }
            }
          : unknown
    : never
/** `undefined` is for an optional one that is not there */
type PlacedField<T> = Placed<T> | IfOptional<T, undefined>

/** What a `layout` is given for the fields `F`: those that have an `at`, and those it is to place */
export type LayoutFields<F> = {
  readonly [K in keyof F]: F[K] extends Field<infer D, infer P>
    ? P extends { readonly at: number }
      ? PlacedField<F[K]>
      : {
          /**
           * Say where it is, and whatever else its type leaves to say. When a struct is read, it is
           * read there; when one is made, what it is made from goes there.
           *
           * @param options.to Where it ends, in place of its `size`
           * @throws {RangeError} If it does not fit there
           */
          place(
            options: { readonly at: number; readonly to?: number } & SizeOptions<D>,
          ): Placed<F[K]>
        }
    : never
}

/** What the `layout` of a struct that is not open gives */
export interface LayoutEnd {
  /** Where the struct ends, from its start: its size */
  readonly end: number
}

/** What declares a struct */
interface StructDeclaration<F, Size, IsOpen> {
  /**
   * Its fields, by name: a type alone, or without an `at`, is one for the layout to place. They can
   * overlap, and bytes that are in none are left alone.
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
  readonly finish?: Finish<F>
}
/** Gives what fields should hold, by name: `undefined` for one that is wrong anyway */
type Finish<F> = (
  view: StructView<NoInfer<F>>,
  bytes: Uint8Array,
) => {
  readonly [K in keyof F as F[K] extends Field<BasicOf<any, any>, any> ? K : never]?:
    | Reads<F[K]>
    | undefined
}
/** Gives what a field holds that is before the one that asks */
export type Get = <V>(field: Field<BasicOf<V, any>, any>) => V
/** A type, or what gives one for each struct, from the fields before it */
type TypeOrChoice<T> = T | ((get: Get) => T)
type NumberType = TypeOf<BasicOf<number, true>> | TypeOf<BasicOf<undefined, true>>
type ListType = TypeOf<ListOf | PrefixedOf<TypeOf<ListOf>>>
/** A field, of the type `T` */
type FieldOfType<T> = T extends Field<infer D, any> ? Field<D, {}> : never
/** It can be the items of a list too: then what the number says is so of each */
type LinkedType<T> = T extends Field<infer D, any> ? TypeOf<D> : never

/**
 * Makes the fields of a struct whose fields are in order. What it gives stands for a field, so that
 * others can depend on it: each is for one field of that struct.
 *
 * `sized`, `counted` and `offset` give two that belong together: a number, and what it says
 * something of. They can have others between them, but the number is first. It is read to find the
 * other, and written from it.
 */
export interface FieldMaker {
  /**
   * A field whose type depends on fields before it. For one that is not always there, the other
   * type is `none`.
   *
   * @example
   *   const kind = e.field(u8)
   *   const data = e.field((get) => (get(kind) === 1 ? Text : none))
   *
   * @param choose It runs each time a struct is read or made, and can run more than once
   */
  field<T extends AnyType>(choose: (get: Get) => T): FieldOfType<T>
  /** A field of a type, and what else there is to say of it. The type alone will do otherwise. */
  field<T extends AnyType>(type: T): FieldOfType<T>
  field<D, const O extends FieldOptions<D>>(
    type: TypeOf<D>,
    options: O & NoOthers<O, FieldOptions<D>>,
  ): Field<D, Said<O>>
  /**
   * A size in bytes, and what has that size
   *
   * @param options.from `"start"`, if the number counts from the start of the struct: it is where
   *   `content` ends. Without it, it counts `content` alone.
   * @param options.align What the number is a multiple of. It is rounded up to that when it is
   *   written, for a list that can have bytes after its last item.
   */
  sized<N extends NumberType, T extends AnyType>(
    size: TypeOrChoice<N>,
    content: TypeOrChoice<T>,
    options?: { readonly from?: "start"; readonly align?: number },
  ): readonly [size: FieldOfType<N>, content: LinkedType<T>]
  /** A number of items, and the list of them */
  counted<N extends NumberType, T extends ListType>(
    count: N,
    list: T,
  ): readonly [count: FieldOfType<N>, list: LinkedType<T>]
  /**
   * Where something starts, from the start of the struct, and what starts there. When it is
   * written, that is where the field before it ends, unless the number is given.
   */
  offset<N extends NumberType, T extends AnyType>(
    offset: N,
    content: T,
  ): readonly [offset: FieldOfType<N>, content: LinkedType<T>]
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
 * Or it is given a function, that gives fields in order: each starts where the one written before
 * it ends, unless it has an `at`, and the struct ends where the last one does. The function is run
 * once, and is given what makes fields that others depend on.
 *
 * It gives a class, which can be extended.
 *
 * @example
 *   const Text = struct({
 *     fields: { length: u8.at(0), data: utf8 },
 *     layout: ({ fields: { length, data } }) => data.place({ at: 1, size: length.value }),
 *   })
 *   const Chunk = struct((e) => {
 *     const [length, data] = e.sized(u32, bytes)
 *     return { fields: { length, type: u32, data } }
 *   })
 *
 * @throws {TypeError} If a field does not say where it is, and there is no layout to
 * @throws {RangeError} If a field goes past the end of the struct
 */
export function struct<const F extends { readonly [name: string]: AnyField }>(
  declare: (e: FieldMaker) => { readonly fields: F } & {
    readonly [K in "size" | "open" | "layout" | "finish"]?: never
  },
  // Apart, since TypeScript knows the fields only once it is through with `declare`
  options?: {
    // Of any fields, for a function that is declared elsewhere: TypeScript looks at that first
    readonly finish?: string extends keyof F ? (view: any, bytes: Uint8Array) => any : Finish<F>
  },
): StructType<F>
export function struct<
  const F extends { readonly [name: string]: AnyField },
  const Size extends number | undefined = undefined,
  const IsOpen extends true | undefined = undefined,
>(
  declaration: StructDeclaration<F, Size, IsOpen> & SaysEnd<NoInfer<Size>, NoInfer<IsOpen>>,
): StructType<F>
export function struct(
  declaration: StructOptions | ((e: FieldMaker) => StructOptions),
  options?: Pick<StructOptions, "finish">,
): unknown {
  const plan =
    typeof declaration === "function"
      ? rowPlan(declaration(maker), options?.finish)
      : structPlan(declaration)
  const View = function (this: object, source: StructSource): void {
    if (new.target === undefined) throw new TypeError(`${nameOf(plan)} is a class: use "new"`)
    initialize(this, locate(plan, source, true))
  } as unknown as new (source: StructSource) => Struct
  Object.setPrototypeOf(View, Struct)
  View.prototype = viewsOf(plan).prototype
  Object.defineProperty(View.prototype, "constructor", { value: View })
  Object.defineProperty(View, "name", { get: () => nameOf(plan), configurable: true })
  const own = {
    ...typeOf(plan),
    ...offersOf(plan),
    view(this: typeof View, from: StructSource) {
      return new this(from)
    },
    viewPrefix(this: typeof View, from: StructSource) {
      const { dataView, byteOffset, byteLength } = locate(plan, from, false)
      return new this({ buffer: dataView.buffer, byteOffset, byteLength })
    },
    // In place of Struct's, which takes a size
    alloc(this: typeof View, values?: object, size?: number) {
      return new this(allocate(plan, values, size, false))
    },
  }
  for (const key of Reflect.ownKeys(own)) {
    Object.defineProperty(View, key, { value: own[key as "view"], configurable: true })
  }
  return View
}

/**
 * A field without a place, of which there is more to say than its type, for a struct whose `layout`
 * places it. In a function that is given `e`, that is `e.field`.
 */
export const field = <D, const O extends FieldOptions<D>>(
  type: TypeOf<D>,
  options: O & NoOthers<O, FieldOptions<D>>,
): Field<D, Said<O>> => ({ [FIELD]: fieldOf(planOf(type), options as FieldParams) }) as never

type InfoSource = AnyType | ((get: Get) => AnyType)
const infoFrom = (type: InfoSource): FieldInfo<unknown, unknown> =>
  typeof type === "function" && !(TYPE in type)
    ? chosenInfo(type)
    : { plan: planOf(type as AnyType) }
const link = (says: Link["says"], number: InfoSource, content: InfoSource, align = 1): never => {
  const [first, second] = linked(says, infoFrom(number), infoFrom(content), align)
  return [{ [FIELD]: first }, { [FIELD]: second, [TYPE]: second.choose === undefined }] as never
}
const maker: FieldMaker = Object.freeze({
  field: (type: InfoSource, options?: FieldParams): never =>
    (options === undefined
      ? { [FIELD]: infoFrom(type) }
      : { [FIELD]: fieldOf(planOf(type as AnyType), options) }) as never,
  sized: (size, content, { from, align } = {}) =>
    link(from === "start" ? "end" : "size", size, content, align),
  counted: (count, list) => link("count", count, list),
  offset: (offset, content) => link("offset", offset, content),
} satisfies FieldMaker)

/** What every type has, and what a list does by itself */
function typeOf(plan: Plan): object {
  return {
    [TYPE]: true,
    [FIELD]: { plan },
    at: (at: number, options?: FieldParams) => ({ [FIELD]: fieldOf(plan, { ...options, at }) }),
    ...((plan.kind === "array" || plan.kind === "sequence") && offersOf(plan)),
    ...(plan.kind === "prefixed" && offersOfPrefixed(plan)),
  }
}

/** Checked, since a field would be taken for its type, and what it says ignored */
function planOf(type: AnyType): Plan {
  if (type?.[TYPE] !== true) throw new TypeError("Expected a type, and not a field")
  return type[FIELD].plan
}

/** Fields that have a place, and the size of them all: what `struct` takes */
export interface Packed<F> {
  readonly size: number
  readonly fields: {
    readonly [K in keyof F]: F[K] extends Field<infer D, infer P>
      ? Field<D, P & { readonly at: number }>
      : never
  }
}

/**
 * Give fields their places: each where the one before it ends, in the order they are written, but
 * for those that have an `at`. It takes those whose size is always the same, and gives what
 * `struct` takes. For one that has others after them, use its `fields` and its `size`.
 *
 * @example
 *   const Header = struct(packed({ kind: u8, length: u16 })) // at 0 and 1, and 3 bytes
 *
 *   const head = packed({ kind: u8, length: u16 })
 *   const Message = struct({
 *     fields: { ...head.fields, data: bytes },
 *     layout: ({ fields: { length, data } }) => data.place({ at: head.size, size: length.value }),
 *   })
 *
 * @throws {TypeError} If the size of a field is not always the same
 */
export const packed = <const F extends { readonly [name: string]: AnyField }>(
  fields: F,
): Packed<F> => packedFields(fields as FieldsInfo) as never

/**
 * The types of a format. It gives those that `declare` does, which have their names in errors. The
 * `tools` that they are made with are `be` or `le`, whose numbers have that byte order, or others:
 * a format that has either order can be declared once, and made with both.
 *
 * @example
 *   const { Point } = namespace(le, ({ struct, u16 }) => ({
 *     Point: struct({ size: 4, fields: { x: u16.at(0), y: u16.at(2) } }),
 *   }))
 *   const p = new Point(bytes)
 *   p.x += 1
 */
export function namespace<Tools, Types extends { readonly [name: string]: AnyType }>(
  tools: Tools,
  declare: (tools: Tools) => Types,
): Types {
  const types = declare(tools)
  for (const [name, type] of Object.entries(types)) nameType(planOf(type), name)
  return types
}

// ---------------------------------------------------------------------------------------------
// Reading and writing

/** Where everything is in the bytes that something is read from, which it must fill if `isExact` */
function locate(plan: ViewedPlan, source: StructSource, isExact: boolean): Frame {
  const region = regionOf(source)
  const { [DATAVIEW]: dataView, [OFFSET]: start } = region as unknown as StructInternals
  const space = structByteLength(region)
  const fitted = (isExact ? fit(plan, space) : plan) as ViewedPlan
  const frame = frameOf(fitted, dataView, start, space)
  if (isExact && frame.byteLength !== space) {
    throw new RangeError(
      `${nameOf(plan)} is ${frame.byteLength} bytes, but it is given ${space}. If they hold more than one, measure says where the first ends.`,
    )
  }
  return frame
}

/** Checked as the sources of other structs are */
function regionOf(source: StructSource): Struct {
  if (typeof source !== "object" || source === null) {
    throw new TypeError("Expected a buffer, or a region of one such as a Uint8Array")
  }
  return new Struct("buffer" in source ? source : { buffer: source })
}

interface Offered extends Viewer<Struct>, Partial<ValueWriter<unknown>> {
  read(source: StructSource): any
}

/** Those of a struct with nothing else in it, but for its views */
function offersOfPrefixed(plan: Plan): object {
  const whole = offersOf(structOf(plan))
  return {
    measure: (source: StructSource) => whole.measure(source),
    read: (source: StructSource) => whole.read(source)[""],
    ...(canWrite(plan) && {
      write: (target: StructSource, value: unknown) => whole.write!(target, { "": value }),
      encode: (value: unknown) => whole.encode!({ "": value }),
    }),
  }
}

function offersOf(plan: ViewedPlan): Offered {
  const view = (source: StructSource, isExact: boolean) =>
    viewsOf(plan).make(locate(plan, source, isExact))
  return {
    view: (source: StructSource) => view(source, true),
    viewPrefix: (source: StructSource) => view(source, false),
    measure(source: StructSource): number {
      // A DataView of these bytes alone, so that it ends where they do
      const { buffer, byteOffset, byteLength } = structBytes(regionOf(source))
      try {
        return frameOf(plan, new DataView(buffer, byteOffset, byteLength), 0, Infinity).byteLength
      } catch (error) {
        if (error instanceof NeedsBytes) return error.count
        throw error
      }
    },
    read: (source: StructSource) => toObject(view(source, true)),
    ...(canWrite(plan) && {
      write(target: StructSource, value: unknown) {
        const bytes = structBytes(regionOf(target))
        bytes.set(allocate(plan, value, bytes.length, true))
      },
      encode: (value: unknown, size?: number) => allocate(plan, value, size, true),
    }),
  }
}
