/**
 * @file Binary formats as types that are values: see docs/design/combinators.md. A type says how
 *   bytes are read and written, and a field is a type in a struct, maybe with its place. These
 *   files are a draft of that design, and are not exported from the package.
 */

import { toObject, type Assignable, type Plain } from "./copy.ts"
import { Struct, structByteLength, structBytes } from "./core.ts"
import { DATAVIEW, IS_SEQUENCE, OFFSET, type StructInternals } from "./internals.ts"
import { BasicPlan, NONE } from "./library-basic.ts"
import { ArrayPlan, SequencePlan } from "./library-list.ts"
import {
  FIELD,
  nameOf,
  nameType,
  NeedsBytes,
  TYPE,
  type FieldInfo,
  type Frame,
  type Part,
  type Plan,
  type Region,
} from "./library-plan.ts"
import {
  chosenInfo,
  fieldOf,
  Par,
  sayFields,
  Seq,
  type FieldParams,
  type FieldsInfo,
  type Layout as LayoutOf,
  type Owner,
} from "./library-layout.ts"
import { StructPlan, type StructOptions } from "./library-struct.ts"
import { allocate, initialize, type ViewedPlan } from "./library-views.ts"

// ---------------------------------------------------------------------------------------------
// Types

/**
 * A field of a struct: a type, and maybe what `at` and `field` say of it
 *
 * @template D What its type is: one of those below
 */
export interface Field<D> {
  readonly [FIELD]: FieldInfo
  /** For TypeScript alone: it is not there */
  readonly [KNOWN]?: D
}
declare const KNOWN: unique symbol
/** A field that takes all that the ones before it leave of its struct, so that has no end itself */
export interface RestField<D> extends Field<D> {
  readonly isRest: true
}
/** One that a struct can end before, so that has no end itself */
export interface OptionalField<D> extends Field<D> {
  readonly isOptional: true
}
/** Anything that `struct` takes as a field: a type can be one that says no more */
export type AnyField = Field<any>
/** Any type: what `array` takes for its items */
export type AnyType = TypeOf<any>
type TypeOf<D> = Field<D> & { readonly [TYPE]: true }

/** A type. It has no place, and the same one can be used for any number of fields. */
export interface Type<D> extends Field<D> {
  readonly [TYPE]: true
  /**
   * A field of this type that starts at `offset`, from the start of its struct
   *
   * @example
   *   fields: { id: u16.at(0), name: utf8.at(2, { size: 8 }) }
   */
  at(offset: number, options?: SizeOptions<D>): Field<D>
}
type Flat<T> = { [K in keyof T]: T[K] }

// What a type can be: the `D` of a `Type`. Each says what it reads as, and what it can be set to:
// `never`, if it cannot be.
interface Kind {
  readonly kind: "basic" | "struct" | "array" | "sequence"
  readonly reads: unknown
  readonly sets: unknown
}
export interface BasicOf<Value, CanSet> extends Kind {
  readonly kind: "basic"
  readonly reads: Value
  readonly sets: CanSet extends true ? Value : never
}
export interface StructOf<F> extends Kind {
  readonly kind: "struct"
  readonly reads: StructView<F>
  readonly sets: never
}
export interface ArrayOf<Item> extends Kind {
  readonly kind: "array"
  readonly reads: ArrayView<Reads<Item>, Sets<Item>>
  readonly sets: never
}
export interface SequenceOf<Item> extends Kind {
  readonly kind: "sequence"
  readonly reads: SequenceView<Reads<Item>>
  readonly sets: never
}

/**
 * What can be said of how large something is, if its type does not: by a field, or by another that
 * is before it
 */
export type SizeOptions<D, N = number> = {
  /** Its size in bytes */
  readonly size?: N
} & (D extends { readonly kind: "array" }
  ? Length<N> & Stride<N>
  : D extends { readonly kind: "sequence" }
    ? Length<N>
    : unknown)
interface Length<N = number> {
  /** Number of items. Without one, they fill the list's place. */
  readonly length?: N
}
interface Stride<N = number> {
  /** Bytes from the start of one item to that of the next. Without one, an item's size. */
  readonly stride?: N
}

// ---------------------------------------------------------------------------------------------
// Views and values

/** What a field, or an item, of a type reads as: its value, or a view */
export type Reads<T> = T extends Field<infer D extends Kind> ? D["reads"] : never
/** What it can be set to: `never`, if it cannot be */
type Sets<T> = T extends Field<infer D extends Kind> ? D["sets"] : never
/** What a member of a view for a field reads as */
type Member<T> = T extends OptionalField<any> ? Reads<T> | undefined : Reads<T>
/** What a struct of the fields `F` reads as */
export type StructView<F> = Struct &
  Flat<
    {
      readonly [K in keyof F as [Sets<F[K]>] extends [never] ? K : never]: Member<F[K]>
    } & {
      -readonly [K in keyof F as [Sets<F[K]>] extends [never] ? never : K]: Member<F[K]>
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
   * @throws {TypeError} If `value` has a field that there is not, or one of a type without a `set`
   * @throws {RangeError} If something cannot hold what it is given, or it does not take all of
   *   `target`. Then nothing is written.
   */
  write(target: StructSource, value: Value): void
}
/** Makes the bytes of a value of a type, which has to say how many those are */
export interface ValueEncoder<Value> {
  /** The bytes of a value: as `write` does, but new */
  encode(value: Value): Uint8Array<ArrayBuffer>
}

/** Says how large something is */
export interface Measurer {
  /**
   * How many bytes the one at the start of `source` takes. They need not all be there: if there are
   * too few to tell, this is more than there are, and with that many it can tell more.
   *
   * @throws {RangeError} If a size or an offset read from `source` is not a non-negative integer
   */
  measure(source: StructSource): number
}

/** Makes views of a type: they show the bytes as they are, and change them */
export interface Viewer<View> {
  /**
   * A view of `source`, which must hold exactly one
   *
   * @throws {RangeError} If `source` is too short or too long, or a size or an offset read from it
   *   is not a non-negative integer
   */
  view(source: StructSource): View
}

/**
 * What a type has if it says itself where it ends. One that does not can only be found in bytes
 * that hold no more, and made in bytes that are there: something else has to say its size.
 */
export interface Whole<View> extends Measurer, ValueEncoder<Assignable<View>> {
  /** As `view`, for the start of a `source` that may hold more */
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
export interface StructClass<View> {
  /** The same as `view`: see `Viewer` */
  new (source: StructSource): View
  readonly prototype: View
  view<T>(this: new (source: StructSource) => T, source: StructSource): T
}
/** As `Whole`, for a struct */
interface ClosedClass<View> extends Measurer, ValueEncoder<Assignable<View>> {
  viewPrefix<T>(this: new (source: StructSource) => T, source: StructSource): T
  /**
   * A view of a new struct, with what `values` has and constants written, and the rest 0. Fill that
   * in on the view, and then `update` it.
   *
   * @param values What its fields hold, by name, as `write` takes them. Numbers that say where
   *   others are should be here: a view does not look at them again.
   * @throws {TypeError} If `values` has a field that there is not
   * @throws {RangeError} If a field cannot hold what it is given, or they do not fit together
   */
  alloc<T>(this: new (source: StructSource) => T, values?: Assignable<NoInfer<View>>): T
}
/** What one has in place of that if it does not say itself where it ends */
interface OpenClass<View> {
  /** As that of a struct that says where it ends, of `size` bytes */
  alloc<T>(
    this: new (source: StructSource) => T,
    values: Assignable<NoInfer<View>> | undefined,
    size: number,
  ): T
}

type Values<View> = ValueReader<Plain<View>> & ValueWriter<Assignable<View>>
type ListType<D extends Kind, Open> = Type<D> &
  Viewer<D["reads"]> &
  Values<D["reads"]> &
  ([Open] extends [false] ? Whole<D["reads"]> : {})
/** @template Open Whether something else has to say where it ends: it has no `length` */
export type ArrayType<Item, Open = false> = ListType<ArrayOf<Item>, Open>
/** @template Open Whether something else has to say where it ends: it has no `length` or `until` */
export type SequenceType<Item, Open = false> = ListType<SequenceOf<Item>, Open>
/** @template Open Whether something else has to say where it ends */
export type StructType<F, Open = IsOpen<F>> = Type<StructOf<F>> &
  StructClass<StructView<F>> &
  Values<StructView<F>> &
  ([Open] extends [false] ? ClosedClass<StructView<F>> : OpenClass<StructView<F>>)
/** Whether a struct has a field that is optional, or the rest */
type IsOpen<F> = true extends {
  [K in keyof F]: F[K] extends RestField<any> | OptionalField<any> ? true : false
}[keyof F]
  ? true
  : false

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
  /**
   * How many bytes a value takes, for a type without a size: for a field that holds it, and for a
   * constant
   */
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
  return { ...type, ...typeOf(new BasicPlan(type)) }
}

/**
 * A type that should always hold one value, such as a magic number. That is written for it, and it
 * cannot be set. Reading another is not an error: `check` finds it.
 *
 * @example
 *   const Header = struct({ fields: { magic: constant(utf8, "RIFF"), size: u32 } })
 *
 * @throws {RangeError} If the type cannot hold it
 */
export const constant = <Value>(
  type: TypeOf<BasicOf<Value, true>>,
  value: NoInfer<Value>,
): Type<BasicOf<Value, false>> => {
  const plan = planOf(type)
  if (!(plan instanceof BasicPlan)) throw new TypeError(`${nameOf(plan)} cannot be a constant`)
  return typeOf(plan.constant(value)) as never
}

/** The type of a field that is not there: it takes no bytes, and is always `undefined` */
export const none: Basic<undefined> = basic(NONE as SettableType<undefined>)

// ---------------------------------------------------------------------------------------------
// Types that are made of others

type HasLength = Required<Length<Count>>
type ArrayOptions = Length<Count> & Stride<Count> & { readonly align?: number }
type Until<T> = { readonly until?: (item: Reads<NoInfer<T>>) => boolean }
type SequenceOptions<T> = Length<Count> & Until<T>

/**
 * Items of one type at equal distances, so that where each one is follows from its index. As many
 * as fill its place, unless its `length` says. The distance is the size of an item, unless its
 * `stride` says. A list of bytes is usually better as `bytes`, which reads as a `Uint8Array`.
 *
 * Its `length` and its `stride` can be fields that hold a number. Then it is only for the struct
 * that they are in, as they are.
 *
 * @example
 *   const samples = array(i16, { length: 8 })
 *   const rows = array(array(Pixel, { length: width }), { length: height, align: 4 })
 *
 * @param options.align What the stride is a multiple of, in place of a `stride`: the size of an
 *   item is rounded up to that
 */
export function array<T extends AnyType>(item: T, options: ArrayOptions & HasLength): ArrayType<T>
export function array<T extends AnyType>(item: T, options?: ArrayOptions): ArrayType<T, true>
export function array(item: AnyType, options: ArrayOptions = {}): unknown {
  return listOf(sayFields(new ArrayPlan(planOf(item)), options), options.length !== undefined)
}

/**
 * Items of one type, each starting where the one before it ends. Their sizes can differ, so finding
 * one takes going through those before it. As many as fill its place, unless its `length` says, or
 * `until`.
 *
 * @param options.length Its number of items, or a field that holds it, as for an array
 * @param options.until Whether an item is the last. It can run more than once.
 */
export function sequence<T extends AnyType>(
  item: T,
  options: SequenceOptions<T> & (HasLength | Required<Until<T>>),
): SequenceType<T>
export function sequence<T extends AnyType>(
  item: T,
  options?: SequenceOptions<T>,
): SequenceType<T, true>
export function sequence<T extends AnyType>(
  item: T,
  { until, ...options }: SequenceOptions<T> = {},
): unknown {
  const plan = planOf(item)
  const isLast = until && ((list: Region, part: Part) => until(plan.get(list, part) as never))
  const saysEnd = (options.length ?? until) !== undefined
  return listOf(sayFields(new SequencePlan(plan, isLast), options), saysEnd)
}

type FieldGroup = { readonly [name: string]: AnyField }
/** What declares a struct */
interface StructDeclaration<F> {
  /**
   * What a view of it has, by name. Each starts where the one written before it ends, unless it has
   * an `at`, or `layout` places them. They can overlap, and bytes that are in none are left alone.
   */
  readonly fields: F
  /** Its size in bytes, if that is not where the last field ends */
  readonly size?: number
  readonly finish?: Finish<F>
}
/** Gives what fields should hold, by name: `undefined` for one that is wrong anyway */
type Finish<F> = (
  view: StructView<NoInfer<F>>,
  bytes: Uint8Array,
) => {
  readonly [K in keyof F as F[K] extends Field<BasicOf<any, any>> ? K : never]?:
    | Reads<F[K]>
    | undefined
}
/** Gives what a field holds that is before the one that asks */
export type Get = <V>(field: Field<BasicOf<V, any>>) => V
/** A field, of the type `T` */
type FieldOfType<T> = T extends Field<infer D> ? Field<D> : never
type RestOfType<T> = T extends Field<infer D> ? RestField<D> : never
/** A field that holds a number, before the one that it says something of */
type NumberField = Field<BasicOf<number | undefined, any>>
type Count = number | NumberField

/** What another field can say of any field, even one whose type depends on others */
interface LinkOptions {
  /** Where it starts, from the start of the struct. One that is made starts there if it is given. */
  readonly at?: NumberField
  /** Where it ends, from the start of the struct, in place of its size */
  readonly to?: NumberField
  /** Its size in bytes */
  readonly size?: NumberField
  /**
   * What the size, or where it ends, is a multiple of. That is rounded up when it is written, for a
   * list that can have bytes after its last item.
   */
  readonly align?: number
}
/** What a field says in a struct whose fields are in order: a number, or a field that holds it */
type RowOptions<D> = SizeOptions<D, Count> &
  Pick<LinkOptions, "to" | "align"> & { readonly at?: Count }

/**
 * Makes the fields of one struct, which others after them can depend on. Each is a field of that
 * struct and of no other: to use one in another struct is an error, as it is to give it two names.
 *
 * Where a field takes a number, it takes another field that holds one: its size, say. That is read
 * to find it, and written from it.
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
  field<T extends AnyType>(choose: (get: Get) => T, options?: LinkOptions): FieldOfType<T>
  /**
   * A field of a type, for others to depend on, or that does. The type alone will do otherwise.
   *
   * @example
   *   const length = e.field(u16)
   *   const name = e.field(utf8, { size: length })
   */
  field<D>(type: TypeOf<D>, options?: RowOptions<D>): Field<D>
  /**
   * The last field of a struct, that takes all that the others leave. So the struct ends where its
   * place does, and what takes it must say its size.
   *
   * @example
   *   const Block = struct((e) => ({ fields: { kind: u8, data: e.rest(bytes) } }))
   *
   * @param type A type that does not say where it ends, or a function, as `field` takes
   */
  rest<T extends AnyType>(choose: (get: Get) => T): RestOfType<T>
  rest<D>(type: TypeOf<D>): RestField<D>
  /**
   * Says where the fields are, if that is not one after another in the order of `fields`. It can
   * have fields that those do not, so that a view does not have them either. It has all of those,
   * but for any with an `at`. It is called once.
   *
   * @example
   *   e.layout(e.seq(kind, e.par(code, ratio), sum))
   *   return { fields: { kind, code, ratio, sum } }
   */
  layout(layout: Layout): void
  /** A layout: each starts where the one before it ends */
  seq(...items: readonly Layout[]): Layout
  /**
   * A layout: each starts at the same place, and what is after them starts where the longest ends.
   * A view has the fields of all of them, since nothing says which is there. If a field does, each
   * can go by that: see `field`.
   */
  par(...items: readonly Layout[]): Layout
  /**
   * For the `fields` of a struct: one that is `undefined` if it would end after the struct does. It
   * has its place, whether it is there or not. What takes such a struct must say its size.
   *
   * @example
   *   return { fields: { id: u8, angle: e.optional(u16) } }
   */
  optional<D>(field: Field<D>): OptionalField<D>
}
/**
 * Where fields are in their struct: one that an `e` made, or what `seq` and `par` make of those. It
 * is not a type, since it says nothing of what is there, and a type is not one, since it has no
 * place.
 */
export type Layout = (AnyField & { readonly [TYPE]?: never }) | LayoutGroup
interface LayoutGroup {
  readonly items: readonly Layout[]
}

/**
 * A struct, given its fields, or a function that gives them. Each starts where the one written
 * before it ends, unless it has an `at`, and the struct ends where the last one does, unless it has
 * a `size`, or that is the `rest`.
 *
 * The function is run once. It is given what makes fields that others depend on, such as the size
 * of one that is not always the same.
 *
 * It gives a class, which can be extended.
 *
 * @example
 *   const Point = struct({ fields: { x: f32, y: f32 } })
 *   const Chunk = struct((e) => {
 *     const length = e.field(u32)
 *     const data = e.field(bytes, { size: length })
 *     return { fields: { length, type: u32, data } }
 *   })
 *
 * @throws {TypeError} If nothing says the size of a field
 * @throws {RangeError} If a field goes past the end of the struct
 */
export function struct<const F extends FieldGroup>(
  declare: (e: FieldMaker) => Omit<StructDeclaration<F>, "finish"> & { readonly finish?: never },
  // Apart, since TypeScript knows the fields only once it is through with `declare`
  options?: {
    // Of any fields, for a function that is declared elsewhere: TypeScript looks at that first
    readonly finish?: string extends keyof F ? (view: any, bytes: Uint8Array) => any : Finish<F>
  },
): StructType<F>
export function struct<const F extends FieldGroup>(declaration: StructDeclaration<F>): StructType<F>
export function struct(
  declaration: StructOptions | ((e: FieldMaker) => StructOptions),
  options?: Pick<StructOptions, "finish">,
): unknown {
  const plan =
    typeof declaration === "function"
      ? declaredBy(declaration, options)
      : new StructPlan(declaration)
  const View = function (this: object, source: StructSource): void {
    if (new.target === undefined) throw new TypeError(`${nameOf(plan)} is a class: use "new"`)
    initialize(this, locate(plan, source, true))
  } as unknown as new (source: StructSource) => Struct
  Object.setPrototypeOf(View, Struct)
  View.prototype = plan.views.prototype
  Object.defineProperty(View.prototype, "constructor", { value: View })
  Object.defineProperty(View, "name", { get: () => nameOf(plan), configurable: true })
  const own = {
    ...typeOf(plan),
    ...offersOf(plan, !plan.takesRest),
    view(this: typeof View, from: StructSource) {
      return new this(from)
    },
    // In place of Struct's, which takes a size
    alloc(this: typeof View, values?: object, size?: number) {
      return new this(allocate(plan, values, size, false))
    },
    ...(!plan.takesRest && {
      viewPrefix(this: typeof View, from: StructSource) {
        const { dataView, byteOffset, byteLength } = locate(plan, from, false)
        return new this({ buffer: dataView.buffer, byteOffset, byteLength })
      },
    }),
  }
  for (const key of Reflect.ownKeys(own)) {
    Object.defineProperty(View, key, { value: own[key as "view"], configurable: true })
  }
  return View
}

function declaredBy(
  declare: (e: FieldMaker) => StructOptions,
  options: Pick<StructOptions, "finish"> | undefined,
): StructPlan {
  const owner: Owner = {}
  const declaration = declare(makerOf(owner))
  owner.isDeclared = true
  return new StructPlan({ ...declaration, ...options }, owner)
}

/** What makes the fields of one struct, which `owner` stands for */
const makerOf = (owner: Owner): FieldMaker => {
  type Source = AnyType | ((get: Get) => AnyType)
  type Item = LayoutOf<FieldsInfo[string]>
  const infoOf = (type: Source): FieldInfo =>
    typeof type === "function" && !(TYPE in type)
      ? chosenInfo(type, owner)
      : { plan: planOf(type as AnyType), owner }
  return {
    field: (type: Source, options: FieldParams = {}) => ({
      [FIELD]: fieldOf(infoOf(type), options),
    }),
    rest: (type: Source) => ({ [FIELD]: infoOf(type), isRest: true }),
    optional: (field: AnyField) => ({
      [FIELD]: field[FIELD],
      isRest: (field as FieldsInfo[string]).isRest,
      isOptional: true,
    }),
    seq: (...items: readonly Item[]) => new Seq(items),
    par: (...items: readonly Item[]) => new Par(items),
    layout: (layout: Item) => {
      if (owner.isDeclared === true) throw new TypeError("The struct is declared already")
      if (owner.layout !== undefined) throw new TypeError("A struct has one layout")
      owner.layout = layout
    },
  } as unknown as FieldMaker
}

const listOf = (plan: ViewedPlan, saysEnd: boolean) => ({
  ...typeOf(plan),
  ...offersOf(plan, saysEnd),
})
/** What every type has */
function typeOf(plan: Plan): object {
  return {
    [TYPE]: true,
    [FIELD]: { plan },
    at: (at: number, options?: FieldParams) => ({ [FIELD]: fieldOf({ plan }, { ...options, at }) }),
  }
}

/** Checked, since a field would be taken for its type, and what it says ignored */
function planOf(type: AnyType): Plan {
  if (type?.[TYPE] !== true) throw new TypeError("Expected a type, and not a field or a layout")
  return type[FIELD].plan
}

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
  const from = regionOf(source)
  const { [DATAVIEW]: dataView, [OFFSET]: byteOffset } = from as unknown as StructInternals
  const space = structByteLength(from)
  const region = { dataView, byteOffset }
  const { frame } = plan.place(region, 0, space, plan.shape(isExact ? space : undefined))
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

interface Offered extends Viewer<Struct>, ValueWriter<unknown>, Partial<Whole<Struct>> {
  read(source: StructSource): any
}

/** What a type is used by, and what it is too if it says where it ends */
const offersOf = (plan: ViewedPlan, saysEnd: boolean): Offered => ({
  view: (source: StructSource) => plan.views.make(locate(plan, source, true)),
  read: (source: StructSource) => toObject(plan.views.make(locate(plan, source, true))),
  write: (target: StructSource, value: unknown) => {
    const bytes = structBytes(regionOf(target))
    bytes.set(allocate(plan, value, bytes.length, true))
  },
  ...(saysEnd && {
    encode: (value: unknown) => allocate(plan, value, undefined, true),
    viewPrefix: (source: StructSource) => plan.views.make(locate(plan, source, false)),
    measure: (source: StructSource): number => {
      // A DataView of these bytes alone, so that it ends where they do
      const { buffer, byteOffset, byteLength } = structBytes(regionOf(source))
      try {
        const region = { dataView: new DataView(buffer, byteOffset, byteLength), byteOffset: 0 }
        return plan.place(region, 0, Infinity, plan.shape()).size
      } catch (error) {
        if (error instanceof NeedsBytes) return error.count
        throw error
      }
    },
  }),
})
