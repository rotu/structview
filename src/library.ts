/**
 * @file What TypeScript knows of a type: what it reads as, what it is written with, and what a
 *   struct's `layout` is given for it. A type is a value, which carries what was said of it: see
 *   docs/design/combinators.md. These files are a draft of that design, and are not exported from
 *   the package.
 */

import type { Struct } from "./core.ts"
import type { IS_SEQUENCE } from "./internals.ts"
import type { ITEMS, ItemSource, StructClass, Values, Viewer } from "./library-types.ts"
import type { TYPE, TypeInfo } from "./library-plan.ts"
import type { MixinFromProps } from "./types.ts"

// ---------------------------------------------------------------------------------------------
// Types

/** A basic type: what its values do in their places. Offsets are from the start of the DataView. */
export interface BasicType {
  /** Its size in bytes. Without one, its place gives it one. */
  readonly size?: number | undefined
  /** What a field of the type gives: its value, or something live, such as a `Uint8Array` */
  get(dataView: DataView, byteOffset: number, byteLength: number): unknown
  /**
   * What setting a field does. Without one it cannot be set. It takes what `get` gives. It is given
   * the bytes as they are, so it can leave some of the bits. Whether a value is valid is for it to
   * say, by throwing: what it writes is what the field holds.
   */
  set?(dataView: DataView, byteOffset: number, value: any, byteLength: number): void
  /** Gives the value, if `get` gives something live: nothing done to the bytes changes it */
  read?(dataView: DataView, byteOffset: number, byteLength: number): unknown
  /** Writes what `read` gives, if that is not what `set` does */
  write?(dataView: DataView, byteOffset: number, value: any, byteLength: number): void
  /**
   * How many bytes a value takes, for a type without a size: `sized` writes that before it, and a
   * fixed value has it as its size
   */
  sizeOf?(value: any): number
}

/** Any type: what `struct` takes for a field, and `array` for its items */
export interface AnyType {
  readonly [TYPE]: TypeInfo<any, any>
}
/** The fields of a struct, by name */
export interface Fields {
  readonly [name: string]: AnyType
}

/**
 * A type: call it with an object to say more of it, which gives another type. Of what is said
 * twice, the last holds.
 *
 * @example
 *   const port = u16({ at: 2 })
 *   const flags = array(u8)({ length: 4 })
 *
 * @template D What it is: one of those below
 * @template P What was said of it
 */
export type Type<D, P> = Known<D, P> & Merging<D, P>
export interface Known<D, P> {
  readonly [TYPE]: TypeInfo<D, P>
}
// Apart, so that a type is an intersection. TypeScript puts off a call that gives a generic function
// until after it has worked out the type of a `layout` beside it, but not one that gives this.
export interface Merging<D, P> {
  <const Q extends ParamsOf<D>>(
    more: Q & { readonly [K in Exclude<keyof Q, keyof ParamsOf<D>>]: never },
  ): TypeOf<D, Merged<P, Q>>
}
/** A type, and what it offers for bytes that are not in a struct */
export type TypeOf<D, P> = Type<D, P> &
  (D extends ArrayOf<unknown> | SequenceOf<unknown, unknown>
    ? ListViewer<ReadsAs<D>> & Values<ValueIn<D>, WrittenIn<D, P>, UnwritableIn<D, P>>
    : unknown)
/** The class of a struct, which is its type too */
export type StructType<F, Size, IsOpen> = StructClass<
  StructView<F>,
  WrittenIn<StructOf<F, Size, IsOpen>, {}>
> &
  Values<
    ValueIn<StructOf<F, Size, IsOpen>>,
    WrittenIn<StructOf<F, Size, IsOpen>, {}>,
    UnwritableIn<StructOf<F, Size, IsOpen>, {}>
  > &
  Type<StructOf<F, Size, IsOpen>, {}>

/** Makes views of the sequences or arrays of one type */
export interface ListViewer<List> extends Viewer<List> {
  readonly [ITEMS]: ItemSource<List extends SequenceView<infer Item> ? Item : never>
}

// What a type can be: the `D` of a `Type`
export interface BasicOf<B> {
  readonly basic: B
}
export interface StructOf<F, Size, IsOpen> {
  readonly fields: F
  /** A number, if it is always that */
  readonly size: Size
  /** `true`, if its place says where it ends */
  readonly open: IsOpen
}
export interface ArrayOf<Item> {
  readonly items: Item
}
export interface SequenceOf<Item, EndsItself> {
  readonly each: Item
  /** Whether it has a function that says when it ends */
  readonly next: EndsItself
}
export interface PrefixedOf<Content, Says> {
  readonly content: Content
  /** What is before it: its `"size"`, or its `"count"` */
  readonly says: Says
}
/** An array or a sequence that does not say its length: what `counted` takes */
export type Uncounted = Known<
  ArrayOf<unknown> | SequenceOf<unknown, unknown> | PrefixedOf<Uncounted, "size">,
  { readonly length?: never }
>

/** What can be said of a type that is the `D` of a `Type`, by calling it */
export type ParamsOf<D> = {
  /** Where it starts, for a field: from the start of the struct. Without one, the layout says. */
  readonly at?: number
  /**
   * For a field: whether it can be left out. With an `at`, in an open struct, it is there if all of
   * it fits. Without, it is if the layout places it.
   */
  readonly optional?: boolean
} & (D extends BasicOf<infer B>
  ? {
      /** What it should always hold */
      readonly value?: ReadBy<B>
    } & SizeIfNone<B>
  : D extends StructOf<unknown, unknown, infer IsOpen>
    ? IsOpen extends true
      ? SizeIfNone<{}>
      : unknown
    : D extends ArrayOf<unknown>
      ? {
          /** Number of items. Without one, they fill the array's place. */
          readonly length?: number
          /** Bytes from the start of one item to that of the next. Without one, an item's size. */
          readonly stride?: number
          readonly size?: number
        }
      : D extends SequenceOf<unknown, unknown>
        ? {
            /** Number of items. Without one, they fill the sequence's place. */
            readonly length?: number
            readonly size?: number
          }
        : unknown)
type SizeIfNone<S> = S extends { readonly size: number }
  ? unknown
  : {
      /** Its size in bytes: that of its place, whatever is in it */
      readonly size?: number
    }

type Flat<T> = T extends unknown ? { [K in keyof T]: T[K] } : never
export type Merged<P, Q> = [keyof P] extends [never] ? Q : Flat<Omit<P, keyof Q> & Q>

type IfOptional<T, V> = T extends { readonly [TYPE]: TypeInfo<any, infer P> }
  ? P extends { readonly optional: true }
    ? V
    : never
  : never

// ---------------------------------------------------------------------------------------------
// What a type reads as

/** What a type reads as, in a view */
export type Reads<T> = T extends { readonly [TYPE]: TypeInfo<infer D, any> } ? ReadsAs<D> : never
type ReadsAs<D> =
  D extends BasicOf<infer B>
    ? GotBy<B>
    : D extends StructOf<infer F, unknown, unknown>
      ? StructView<F>
      : D extends ArrayOf<infer Item>
        ? ArrayView<Reads<Item>, Writes<Item>>
        : D extends SequenceOf<infer Item, unknown>
          ? SequenceView<Reads<Item>>
          : D extends PrefixedOf<infer Content, unknown>
            ? Reads<Content>
            : unknown

/** What a field or an item of the basic type `B` gives */
type GotBy<B> = B extends { get(...args: any[]): infer V } ? V : unknown
type ReadBy<B> = B extends { read(...args: any[]): infer V } ? V : GotBy<B>
type SetBy<B> = B extends { set(dv: any, at: any, value: infer W, ...more: any[]): unknown }
  ? W
  : never
type WrittenBy<B> = B extends { write(dv: any, at: any, value: infer W, ...more: any[]): unknown }
  ? W
  : SetBy<B>
/** What a basic type gives, if it takes that too: if not, `never` */
type Both<Given, Taken> = [Given] extends [Taken] ? Given : never
type Value<B> = Both<ReadBy<B>, WrittenBy<B>>

/** The value of a type: what its `read` gives, and nothing live is in it */
export type ValueOf<T> = T extends { readonly [TYPE]: TypeInfo<infer D, any> } ? ValueIn<D> : never
type ValueIn<D> =
  D extends BasicOf<infer B>
    ? ReadBy<B>
    : D extends StructOf<infer F, unknown, unknown>
      ? { -readonly [K in keyof F]: ValueOf<F[K]> | IfOptional<F[K], undefined> }
      : D extends ArrayOf<infer Item> | SequenceOf<infer Item, unknown>
        ? ValueOf<Item>[]
        : D extends PrefixedOf<infer Content, unknown>
          ? ValueOf<Content>
          : unknown

/** What a type is written with: what `read` gives is that. Any field of a struct can be left out. */
export type Written<T> = T extends { readonly [TYPE]: TypeInfo<infer D, infer P> }
  ? WrittenIn<D, P>
  : never
type WrittenIn<D, P> =
  D extends BasicOf<infer B>
    ? P extends { readonly value: unknown }
      ? ReadBy<B>
      : Fills<B>
    : D extends StructOf<infer F, unknown, unknown>
      ? { readonly [K in keyof F]?: Written<F[K]> | undefined }
      : D extends ArrayOf<infer Item> | SequenceOf<infer Item, unknown>
        ? Iterable<Written<Item>>
        : D extends PrefixedOf<infer Content, unknown>
          ? Written<Content>
          : never

/** `true`, if something in a type cannot be written; `never`, if all of it can */
type Unwritable<T> = T extends { readonly [TYPE]: TypeInfo<infer D, infer P> }
  ? UnwritableIn<D, P>
  : never
type UnwritableIn<D, P> =
  D extends BasicOf<infer B>
    ? P extends { readonly value: unknown }
      ? never
      : [Value<B>] extends [never]
        ? true
        : never
    : D extends StructOf<infer F, unknown, unknown>
      ? { [K in keyof F]: Unwritable<F[K]> }[keyof F]
      : D extends
            | ArrayOf<infer Item>
            | SequenceOf<infer Item, unknown>
            | PrefixedOf<infer Item, unknown>
        ? Unwritable<Item>
        : never

/** What can be written to a field or an item: `never`, if nothing can */
type Writes<T> = T extends { readonly [TYPE]: TypeInfo<infer D, infer P> }
  ? P extends { readonly value: unknown }
    ? never
    : D extends BasicOf<infer B>
      ? Both<GotBy<B>, SetBy<B>>
      : never
  : never
/** The same for a field, which is what is in it if that has a prefix */
type FieldWrites<T> = T extends {
  readonly [TYPE]: TypeInfo<PrefixedOf<infer Content, unknown>, any>
}
  ? FieldWrites<Content>
  : Writes<T>

/** What gives a field of the basic type `B` its value where it is not set: bytes, without a `write` */
type Fills<B> = B extends { write: unknown } | { set: unknown }
  ? Value<B>
  : B extends { set?: undefined; write?: undefined }
    ? Uint8Array
    : unknown

/** The property that a field of the type `T` is, in a struct */
type Property<T> = {
  get: () => Reads<T> | IfOptional<T, undefined>
} & ([FieldWrites<T>] extends [never]
  ? unknown
  : { set: (value: FieldWrites<T> | IfOptional<T, undefined>) => void })

/** What a struct of the fields `F` reads as */
export type StructView<F> = Flat<MixinFromProps<{ [K in keyof F]: Property<F[K]> }>> & Struct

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
 * @template Item What an item reads as
 * @template Written What an item can be set to: `never`, if it cannot be set
 */
export type ArrayView<Item, Written = never> = SequenceView<Item> & {
  readonly length: number
  /** @throws {RangeError} If `index` is not an integer from 0 up to (not including) `length` */
  item(index: number): Item
} & ([Written] extends [never] ? unknown : SettableItems<Written>)

/**
 * What an array has if its items can be set. Those that cannot are structs and arrays, which are
 * changed through themselves; fixed values; and those of a basic type without a `set`.
 */
export interface SettableItems<Written> {
  /** @throws {RangeError} If `index` is not an integer from 0 up to (not including) `length` */
  setItem(index: number, value: Written): void
  /** Write every item from as many values, as `assign` does */
  set(values: Iterable<Written> & { readonly length: number }): void
}

/** What `finish` can give for a struct of the fields `F`: what those with a value should hold */
export type Finished<F> = {
  readonly [
    K in keyof F as F[K] extends { readonly [TYPE]: TypeInfo<BasicOf<unknown>, any> } ? K : never
  ]?: Written<F[K]> | undefined
}

// ---------------------------------------------------------------------------------------------
// What a struct is made from

/** Where a view goes: a buffer, or a region of one, such as a `Uint8Array` */
export type StructSource =
  | ArrayBufferLike
  | {
      readonly buffer: ArrayBufferLike
      readonly byteOffset?: number
      readonly byteLength?: number
    }

// ---------------------------------------------------------------------------------------------
// What a `layout` is given

/** What the `layout` of a struct that is not open gives */
export interface LayoutEnd {
  /** Where the struct ends, from its start: its size */
  readonly end: number
}

/** What a `layout` is given for the fields `F`: those that have an `at`, and those it is to place */
export type LayoutFields<F> = {
  readonly [K in keyof F]: F[K] extends { readonly [TYPE]: TypeInfo<infer D, infer P> }
    ? P extends { readonly at: number }
      ? PlacedField<F[K]>
      : Unplaced<PlaceOptions<D, P>, Placed<F[K]>>
    : never
}

/** A field that the layout is to place */
export interface Unplaced<Options, Field> {
  /**
   * Say where it is, and whatever else its type leaves to say. When a struct is read, it is read
   * there; when one is made, what `alloc` was given for it goes there.
   *
   * @throws {RangeError} If it does not fit there
   */
  place(options: Options): Field
}

/** A field, or an item of a sequence, that has its place */
export type Placed<T> = {
  /** Where it starts, from the start of the struct or sequence it is in */
  readonly at: number
  /** Where it ends */
  readonly end: number
} & PlacedContent<T>
type PlacedContent<T> = T extends { readonly [TYPE]: TypeInfo<infer D, any> }
  ? D extends BasicOf<infer B>
    ? {
        /** What it holds. If that changes later, the layout of a view that is there does not. */
        readonly value: ReadBy<B>
      }
    : D extends StructOf<infer F, unknown, unknown>
      ? {
          /** The fields in it, whose positions are from its own start */
          readonly fields: { readonly [K in keyof F]: PlacedField<F[K]> }
        }
      : D extends PrefixedOf<infer Content, unknown>
        ? PlacedContent<Content>
        : unknown
  : never

/** `undefined` is for an optional one that is not there */
type PlacedField<T> = Placed<T> | IfOptional<T, undefined>

/** What a layout says of the place of a field: at least what nothing said of its type */
export type PlaceOptions<D, P> = {
  /** Where it starts, from the start of the struct */
  readonly at: number
} & (P extends { readonly size: number } | { readonly value: unknown }
  ? NoSize
  : D extends BasicOf<infer B>
    ? B extends { readonly size: number }
      ? NoSize
      : SomeSize
    : D extends StructOf<unknown, unknown, infer IsOpen>
      ? IsOpen extends true
        ? SomeSize
        : NoSize
      : D extends ArrayOf<infer Item>
        ? StrideOption<Item, P> &
            OfOption<Item> &
            (P extends { readonly length: number }
              ? NoSize & NoLength
              : SomeCount | (SomeSize & { readonly length?: number }))
        : D extends SequenceOf<infer Item, infer EndsItself>
          ? NoStride &
              OfOption<Item> &
              (P extends { readonly length: number }
                ? (SomeSize | NoSize) & NoLength
                : EndsItself extends true
                  ? (SomeSize | NoSize) & { readonly length?: number }
                  : (SomeSize & { readonly length?: number }) | SomeCount)
          : D extends PrefixedOf<infer Content, infer Says>
            ? AfterPrefix<Content, Says>
            : NoSize)

/** What a layout says of a list with something before it: what that does not say, if it is known */
type AfterPrefix<T, Said> = T extends { readonly [TYPE]: TypeInfo<infer D, infer P> }
  ? D extends PrefixedOf<infer Content, infer Says>
    ? AfterPrefix<Content, Said | Says>
    : D extends ArrayOf<infer Item>
      ? StrideOption<Item, P> & OfOption<Item> & Unsaid<P, Said>
      : D extends SequenceOf<infer Item, unknown>
        ? NoStride & OfOption<Item> & Unsaid<P, Said>
        : NoSize
  : never
type Unsaid<P, Said> = ("size" extends Said
  ? NoSize
  : P extends { readonly size: number }
    ? NoSize
    : SomeSize | NoSize) &
  ("count" extends Said ? NoLength : LengthOption<P>)

/** Its size, or where it ends */
type SomeSize =
  | { readonly size: number; readonly to?: never }
  | { readonly to: number; readonly size?: never }
type NoSize = { readonly size?: never; readonly to?: never }
type NoLength = { readonly length?: never }
type NoStride = { readonly stride?: never }
type SomeCount = NoSize & { readonly length: number }

/** Whether each item of the type has one size, once a layout has said what it has to */
type HasStride<T> = T extends { readonly [TYPE]: TypeInfo<infer D, infer P> }
  ? P extends { readonly size: number } | { readonly value: unknown }
    ? true
    : D extends BasicOf<unknown>
      ? true
      : D extends StructOf<unknown, infer Size, unknown>
        ? Size extends number
          ? true
          : false
        : D extends ArrayOf<infer Item>
          ? P extends { readonly stride: number }
            ? true
            : HasStride<Item>
          : false
  : false
type StrideOption<Item, P> = P extends { readonly stride: number }
  ? NoStride
  : HasStride<Item> extends true
    ? { readonly stride?: number }
    : { readonly stride: number }

/** What a layout says of the items of an array or a sequence, if those are lists too */
type OfOption<Item> = Item extends { readonly [TYPE]: TypeInfo<infer D, infer P> }
  ? D extends ArrayOf<infer Inner>
    ? {
        /** The same of each item */
        readonly of?: StrideOption<Inner, P> & OfOption<Inner> & LengthOption<P>
      }
    : D extends SequenceOf<infer Inner, unknown>
      ? { readonly of?: NoStride & OfOption<Inner> & LengthOption<P> }
      : { readonly of?: never }
  : never
type LengthOption<P> = P extends { readonly length: number }
  ? NoLength
  : { readonly length?: number }
