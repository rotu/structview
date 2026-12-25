/**
 * @file A library: a binary format as plain data, which can be written as JSON; and what TypeScript
 *   infers from one. See "Libraries and environments" in docs/design/combinators.md. These files
 *   are a draft of that design, and are not exported from the package.
 */

import type { Struct } from "./core.ts"
import type { IS_SEQUENCE } from "./internals.ts"
import type { MixinFromProps } from "./types.ts"

// ---------------------------------------------------------------------------------------------
// The data

/**
 * A struct. It is declared under a name: other types refer to it by that. It says its size, or has
 * an `onSize` hook that gives it. Or it has an `onLayout` hook, which gives where it ends, and
 * places its fields in place of their own hooks.
 */
export type StructExpression = {
  readonly type: "struct"
  /** The environment's hook that says what fields should hold once the rest are filled in */
  readonly onFinish?: string
} & (
  | {
      /** Its fields, by name. Each says where it is, or has a hook that does. */
      readonly fields: { readonly [name: string]: PlacedField }
      /** Its size in bytes. Its fields need not fill it. */
      readonly size: number
      readonly onSize?: never
      readonly onLayout?: never
    }
  | {
      /** Its fields, by name. Each says where it is, or has a hook that does. */
      readonly fields: { readonly [name: string]: PlacedField }
      /** The environment's hook that gives its size, from its fields */
      readonly onSize: string
      readonly size?: never
      readonly onLayout?: never
    }
  | {
      /** Its fields, by name */
      readonly fields: { readonly [name: string]: FieldDeclaration & { readonly onPlace?: never } }
      /** The environment's hook that places the fields without an `at`, and ends the struct */
      readonly onLayout: string
      readonly size?: never
      readonly onSize?: never
    }
)
/**
 * Items of one type at equal distances, so that where each one is follows from its index. A list of
 * bytes is usually better as `bytes`, which reads as a `Uint8Array`.
 */
export interface ArrayExpression {
  readonly type: "array"
  /** The items' type */
  readonly of: string | TypeExpression
  /** Number of items. Without one, an `onLayout` hook says. */
  readonly length?: number
  /** Bytes from the start of one item to the start of the next. Without one, the hook says. */
  readonly stride?: number
}
/**
 * Items of one type, each starting where the one before it ends. Their sizes can differ, so finding
 * one takes going through those before it.
 */
export interface SequenceExpression {
  readonly type: "sequence"
  /** The items' type: a struct, an array, or another sequence */
  readonly of: string | TypeExpression
  /** Number of items. Without one, a hook says, or it is as many as fill its place. */
  readonly length?: number
  /**
   * The environment's hook that says where the item after another starts, or that there is none.
   * Without one, an item starts where the one before it ends.
   */
  readonly onNext?: string
  readonly stride?: never
}
/** A type with a name, and what is particular to this use of it */
export interface NamedExpression {
  readonly type: string
  /** What it should always hold */
  readonly value?: unknown
  /** Its size, for a basic type that takes the size it is given */
  readonly size?: number
  // So that TypeScript does not take a mistaken struct or array for one
  readonly fields?: never
  readonly of?: never
}
/** A type written out: `type` says what kind it is, and the rest is what that kind takes */
export type TypeExpression = ArrayExpression | SequenceExpression | NamedExpression

export type FieldDeclaration = TypeExpression & {
  /** Where it starts, from the start of the struct. Without one, a hook says. */
  readonly at?: number
  /**
   * The environment's hook that says where it is, from the other fields: where it starts, and what
   * the library does not say of its size
   */
  readonly onPlace?: string
  /**
   * Whether it is decided when the struct is made: `alloc` takes it, and the view can only read it.
   * So a hook can work out a layout from it, as it can from a field with a `value`.
   */
  readonly readonly?: boolean
  /** Whether the hook can leave it out. It has no `at`. */
  readonly optional?: boolean
}
/** A field that says where it is, or has a hook of its own that does */
export type PlacedField = FieldDeclaration &
  (
    | { readonly at: number; readonly onPlace?: never; readonly optional?: never }
    | { readonly onPlace: string; readonly at?: never }
  )

/** A format, as plain data */
export interface Library {
  /** The types that are made of others, by name. The rest are the environment's. */
  readonly types: { readonly [name: string]: StructExpression | TypeExpression }
}

// ---------------------------------------------------------------------------------------------
// The environment

/**
 * What can be done with a basic type. It need not offer all of these, only a `read` or a `view`,
 * and a type made of others offers what all of those do. Offsets are from the start of the
 * DataView.
 */
export interface BasicType {
  /** Its size in bytes. Without one, its place gives it one. */
  readonly size?: number
  /** Gives the value: nothing that happens to the bytes later changes it */
  read?(dataView: DataView, byteOffset: number, byteLength: number): unknown
  /**
   * Gives something that shows the bytes as they are, and can be there to change them with, such as
   * a `Uint8Array`. A field of the type gives this and not the value, and is not set, as one that
   * is a struct is not.
   */
  view?(dataView: DataView, byteOffset: number, byteLength: number): unknown
  /**
   * Writes a value. Without one, the type is read-only. It takes what `read` gives. Whether a value
   * is valid is for it to say, by throwing: what it writes is what the field holds.
   */
  write?(dataView: DataView, byteOffset: number, value: any, byteLength: number): void
  /**
   * The value that a fixed value in a library stands for, from the form it has in JSON. Without
   * one, that is the value. For a type that is read-only, it gives the bytes.
   */
  parse?(value: unknown): unknown
}

/** A basic type that has one of these */
type Offers<What extends "read" | "view"> = What extends unknown
  ? BasicType & { readonly [K in What]: NonNullable<BasicType[K]> }
  : never

/** The types an environment must have for the library `L`: those that it uses and does not declare */
export type TypesFor<L> = L extends { readonly types: infer T }
  ? string extends keyof T // a library whose names are not known
    ? unknown
    : { readonly [K in Exclude<NamesIn<T[keyof T]>, keyof T> & string]: Offers<"read" | "view"> }
  : unknown

type HookName<D, Kind extends string> = D extends {
  readonly [K in Kind]: infer Name extends string
}
  ? Name
  : never
/** The structs of the types `T` that name a hook */
type WithHook<T, Kind extends string, Name> = {
  [K in keyof T]: Name extends HookName<T[K], Kind> ? T[K] : never
}[keyof T]

/** The fields of the struct `D` that name an `onPlace` hook */
type PlacedBy<D, Name> = D extends { readonly fields: infer F }
  ? { [K in keyof F]: Name extends HookName<F[K], "onPlace"> ? F[K] : never }[keyof F]
  : never
/** The names of the `onPlace` hooks of the fields in the struct `D` */
type PlaceHookName<D> = D extends { readonly fields: infer F }
  ? HookName<F[keyof F], "onPlace">
  : never
/** The structs of the types `T` with a field that names an `onPlace` hook */
type WithPlaceHook<T, Name> = {
  [K in keyof T]: Name extends PlaceHookName<T[K]> ? T[K] : never
}[keyof T]

/** The sequences in the types `T`, wherever they are written */
type SequencesIn<T> = T extends { readonly fields: infer F }
  ? SequencesIn<F[keyof F]>
  : T extends { readonly of: infer Item }
    ? (T extends { readonly type: "sequence" } ? T : never) | SequencesIn<Item>
    : never
/** What the sequences with the `onNext` hook `Name` are of */
type ItemsBefore<S, Name> = S extends { readonly onNext: Name; readonly of: infer Item }
  ? Item
  : never

/** The hooks that the structs of the library `L` name, with types that read as those of `E` do */
type HooksFor<L, E> = L extends { readonly types: infer T }
  ? string extends keyof T // a library whose names are not known
    ? {}
    : {
        /**
         * Places the fields without an `at`, and gives where the struct ends. It is the same for
         * reading a struct and for making one.
         */
        readonly [Name in HookName<T[keyof T], "onLayout">]: (
          context: ContextOf<L, E, WithHook<T, "onLayout", Name>>,
        ) => LayoutEnd
      } & {
        /**
         * Says where a field is: `undefined` for an optional one that is not there. It is the same
         * for reading a struct and for making one.
         */
        readonly [Name in PlaceHookName<T[keyof T]>]: (
          fields: PlacedFields<L, E, WithPlaceHook<T, Name>>,
        ) => PlaceOf<L, E, PlacedBy<WithPlaceHook<T, Name>, Name>>
      } & {
        /**
         * Says where the item of a sequence after another starts, from the start of the sequence:
         * not before that one ends. `undefined`, if that was the last. It is the same for reading a
         * sequence and for making one.
         */
        readonly [Name in HookName<SequencesIn<T[keyof T]>, "onNext">]: (
          previous: Placed<L, E, ItemsBefore<SequencesIn<T[keyof T]>, Name>>,
        ) => { readonly at: number } | undefined
      } & {
        /** Gives the size of a struct */
        readonly [Name in HookName<T[keyof T], "onSize">]: (
          fields: PlacedFields<L, E, WithHook<T, "onSize", Name>>,
        ) => number
      } & {
        /** Gives what fields should hold, by name: `undefined` for one that is wrong anyway */
        readonly [Name in HookName<T[keyof T], "onFinish">]: (
          view: Reads<L, E, WithHook<T, "onFinish", Name>>,
          bytes: Uint8Array,
        ) => FinishedFor<L, E, WithHook<T, "onFinish", Name>>
      }
  : {}

/** What an environment, whose types are `T`, must have for the library `L` */
export type EnvironmentFor<L, T> = { readonly types: T } & ([
  keyof HooksFor<L, { readonly types: T }>,
] extends [never]
  ? { readonly hooks?: object }
  : {
      /**
       * The functions that structs name as their `onSize`, `onLayout` and `onFinish`, and fields as
       * their `onPlace`. All but `onFinish` run each time a struct is read or made, so they must do
       * the same for the same values.
       */
      readonly hooks: HooksFor<L, { readonly types: T }>
    })

/** An environment, whatever library it is for */
export interface Environment {
  readonly types: { readonly [name: string]: BasicType }
  readonly hooks?: { readonly [name: string]: (...args: any[]) => unknown }
}

/** The names of the types that a type refers to */
type NamesIn<T> = T extends string
  ? T
  : T extends { readonly fields: infer F }
    ? { [K in keyof F]: NamesIn<F[K]> }[keyof F]
    : T extends { readonly of: infer Item }
      ? NamesIn<Item>
      : T extends { readonly type: infer Name }
        ? Name
        : never

// ---------------------------------------------------------------------------------------------
// What a type is

/**
 * What a type `T` of the library `L` is, once every name is followed: a struct, array or sequence,
 * as the library writes it; or `basic`, what the environment `E` has for it, with the `size` and
 * `value` that the library gives it on the way. Everything below is worked out from this.
 */
type Resolved<L, E, T, Said = unknown> = T extends string
  ? string extends T // a library whose names are not known
    ? { readonly basic: unknown }
    : L extends { readonly types: { readonly [K in T]: infer D } }
      ? Resolved<L, E, D, Said>
      : { readonly basic: E extends { types: { readonly [K in T]: infer B } } ? B : unknown } & Said
  : T extends { readonly fields: unknown } | { readonly of: unknown }
    ? T
    : T extends { readonly type: infer Name }
      ? Resolved<L, E, Name, Said & Pick<T, keyof T & ("size" | "value")>>
      : never

/**
 * Whether a type of the library `L` is a struct, an array (or a sequence, which reads alike), or
 * neither
 */
export type KindOf<L, T> =
  Resolved<L, unknown, T> extends infer R
    ? R extends { readonly fields: unknown }
      ? "struct"
      : R extends { readonly of: unknown }
        ? "array"
        : "basic"
    : never

type Flat<T> = T extends unknown ? { [K in keyof T]: T[K] } : never
type IfOptional<F, T> = F extends { readonly optional: true } ? T : never

// ---------------------------------------------------------------------------------------------
// What a type reads as

/** What a type `T` of the library `L` reads as, in the environment `E` */
export type Reads<L, E, T> =
  Resolved<L, E, T> extends infer R
    ? R extends { readonly fields: infer Fields }
      ? StructOf<L, E, Fields>
      : R extends { readonly of: infer Item }
        ? R extends { readonly type: "sequence" }
          ? SequenceView<Reads<L, E, Item>>
          : ArrayView<Reads<L, E, Item>, Writes<L, E, Item>>
        : R extends { readonly basic: infer B }
          ? Shows<T, B>
          : unknown
    : never
/** What a field or an item that is a `T`, of the basic type `B`, gives: a view, if it has one */
type Shows<T, B> = T extends { readonly readonly: true }
  ? ReadBy<B>
  : B extends { view(...args: any[]): infer V }
    ? V
    : ReadBy<B>
type ReadBy<B> = B extends { read(...args: any[]): infer V } ? V : unknown

/**
 * What a basic type can be written with: what it reads as, if it takes that and, if it has no value
 * to read, whatever it takes. `never`, if there is nothing.
 */
type Value<B> = B extends {
  write(dataView: any, byteOffset: any, value: infer W, ...more: any[]): unknown
}
  ? B extends { read(...args: any[]): infer V }
    ? [V] extends [W]
      ? V
      : never
    : W
  : never

/** The value of a type `T` of the library `L`: what its `read` gives, and nothing live is in it */
export type ValueOf<L, E, T> =
  Resolved<L, E, T> extends infer R
    ? R extends { readonly fields: infer Fields }
      ? {
          -readonly [K in keyof Fields]: ValueOf<L, E, Fields[K]> | IfOptional<Fields[K], undefined>
        }
      : R extends { readonly of: infer Item }
        ? ValueOf<L, E, Item>[]
        : R extends { readonly basic: { read(...args: any[]): infer V } }
          ? V
          : unknown
    : never

/**
 * What a type `T` of the library `L` is written with: what `read` gives is that. A struct can be
 * without all of its fields but those that its layout needs.
 */
export type Written<L, E, T> =
  Resolved<L, E, T> extends infer R
    ? R extends { readonly fields: infer Fields }
      ? Flat<
          {
            readonly [K in keyof Fields as Needs<L, E, Fields[K], K>]: Written<L, E, Fields[K]>
          } & {
            readonly [
              K in Exclude<
                keyof Fields,
                { [N in keyof Fields]: Needs<L, E, Fields[N], N> }[keyof Fields]
              >
            ]?: Written<L, E, Fields[K]> | undefined
          }
        >
      : R extends { readonly of: infer Item }
        ? Iterable<Written<L, E, Item>>
        : R extends { readonly value: unknown }
          ? ValueOf<L, E, T>
          : R extends { readonly basic: infer B }
            ? Value<B>
            : never
    : never
/** The name of a field, if the struct's layout cannot do without it */
type Needs<L, E, F, Name> = [Param<L, E, F>] extends [never]
  ? never
  : F extends { readonly optional: true }
    ? never
    : Name

/** `true`, if something in the type `T` cannot be read or written; `never`, if all of it can */
export type Lacks<L, E, T, What extends "read" | "write"> =
  Resolved<L, E, T> extends infer R
    ? R extends { readonly fields: infer Fields }
      ? { [K in keyof Fields]: Lacks<L, E, Fields[K], What> }[keyof Fields]
      : R extends { readonly of: infer Item }
        ? Lacks<L, E, Item, What>
        : R extends { readonly basic: infer B }
          ? What extends "read"
            ? B extends { read(...args: any[]): unknown }
              ? never
              : true
            : R extends { readonly value: unknown }
              ? never
              : [Value<B>] extends [never]
                ? true
                : never
          : never
    : never

/** What can be written to a field or an item of the type `T`: `never`, if nothing can */
type Writes<L, E, T> = T extends { readonly readonly: true }
  ? never
  : Resolved<L, E, T> extends infer R
    ? R extends { readonly value: unknown }
      ? never
      : R extends { readonly basic: infer B }
        ? B extends { view(...args: any[]): unknown }
          ? never
          : Value<B>
        : never
    : never

/** What gives a field of the basic type `B` its value where it is not set: bytes, without a `write` */
type Fills<B> = B extends { write: unknown }
  ? Value<B>
  : B extends { write?: undefined }
    ? Uint8Array
    : unknown

/** The property that a field `F` is, in a struct */
type Property<L, E, F> = {
  get: () => Reads<L, E, F> | IfOptional<F, undefined>
} & ([Writes<L, E, F>] extends [never]
  ? unknown
  : { set: (value: Writes<L, E, F> | IfOptional<F, undefined>) => void })

/** What a struct of the fields `Fields` reads as */
type StructOf<L, E, Fields> = Flat<
  MixinFromProps<{ [K in keyof Fields]: Property<L, E, Fields[K]> }>
> &
  Struct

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
 * changed through themselves; fixed values; and those of a type that the environment cannot write.
 */
export interface SettableItems<Written> {
  /** @throws {RangeError} If `index` is not an integer from 0 up to (not including) `length` */
  setItem(index: number, value: Written): void
  /** Write every item from as many values, as `assign` does */
  set(values: Iterable<Written> & { readonly length: number }): void
}

/** What an `onFinish` hook can give for the struct `D`: what the fields in it should hold */
type FinishedFor<L, E, D> = D extends { readonly fields: infer Fields }
  ? {
      readonly [K in keyof Fields as KindOf<L, Fields[K]> extends "basic" ? K : never]?:
        | FillsOf<Resolved<L, E, Fields[K]>>
        | undefined
    }
  : never
type FillsOf<R> = R extends { readonly basic: infer B } ? Fills<B> : never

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

/** What `alloc` takes, or a struct's caller gives it, as arguments: none, if it needs nothing */
export type ParamArguments<P> = [keyof P] extends [never]
  ? [params?: { readonly [name: string]: never }]
  : {} extends P
    ? [params?: P]
    : [params: P]

/**
 * What `alloc` takes for a field or an item of the type `T`: the value of a read-only field; for a
 * struct, what the fields in it take, by name; for an array, a list of what each item takes; and
 * `never` for what takes nothing
 */
type Param<L, E, T> =
  Resolved<L, E, T> extends infer R
    ? R extends { readonly fields: infer Fields }
      ? Flat<StructParams<L, E, Fields>> extends infer P
        ? [keyof P] extends [never]
          ? never
          : P
        : never
      : R extends { readonly of: infer Item }
        ? [Param<L, E, Item>] extends [never]
          ? never
          : readonly Param<L, E, Item>[]
        : R extends { readonly value: unknown }
          ? never
          : R extends { readonly basic: infer B }
            ? T extends { readonly readonly: true }
              ? Fills<B>
              : never
            : never
    : never
type StructParams<L, E, Fields> = {
  readonly [
    K in keyof Fields as [Param<L, E, Fields[K]>] extends [never]
      ? never
      : Fields[K] extends { readonly optional: true }
        ? never
        : K
  ]: Param<L, E, Fields[K]>
} & {
  readonly [
    K in keyof Fields as [Param<L, E, Fields[K]>] extends [never] ? never : IfOptional<Fields[K], K>
  ]?: Param<L, E, Fields[K]>
}

/** What `alloc` takes for the struct type `T` of the library `L` */
export type ParamsFor<L, E, T> = [Param<L, E, T>] extends [never] ? {} : Param<L, E, T>

// ---------------------------------------------------------------------------------------------
// What an `onLayout` hook is given

/** What an `onLayout` hook gives */
export interface LayoutEnd {
  /** Where the struct ends, from its start: its size */
  readonly end: number
}

/** What the `onLayout` hook of the struct `D` is given */
export type ContextOf<L, E, D> = D extends { readonly fields: infer F }
  ? {
      /** Its fields, by name: those that the library places, and those that are for the hook to */
      readonly fields: {
        readonly [K in keyof F]: F[K] extends { readonly at: unknown }
          ? PlacedMember<L, E, F[K]>
          : Unplaced<PlaceOptions<Resolved<L, E, F[K]>, L, E>, Placed<L, E, F[K]>>
      }
      /**
       * The size of the space that it is given: that of its place, its array's stride, or that of
       * the bytes it is read from
       *
       * @throws {RangeError} If nothing says what that is, so that what follows the struct could be
       *   taken for its own: it is in a sequence, or in a place without a size; it is read from the
       *   start of a longer source; or `alloc` makes it, and is not given its size
       */
      readonly space: number
    }
  : never

/**
 * What the `onPlace` hooks of the fields in the struct `D` are given, and its `onSize` hook: its
 * fields, by name, each in its place. To read one from this is to place it first, if it has a hook
 * too: so they can depend on each other in any order, but not in a circle.
 */
export type PlacedFields<L, E, D> = D extends { readonly fields: infer F }
  ? { readonly [K in keyof F]: PlacedMember<L, E, F[K]> }
  : never

/** What the `onPlace` hook of the field `F` gives */
type PlaceOf<L, E, F> = F extends unknown
  ? PlaceOptions<Resolved<L, E, F>, L, E> | IfOptional<F, undefined>
  : never

/** A field that the hook is to place */
export interface Unplaced<Options, Field> {
  /**
   * Say where it is. When a struct is read, it is read there; when one is made, what `alloc` was
   * given for it goes there.
   *
   * @throws {RangeError} If it does not fit there
   */
  place(options: Options): Field
}

/** A field that has its place */
export type Placed<L, E, F> = {
  /** Where it starts, from the start of the struct it is in */
  readonly at: number
  /** Where it ends */
  readonly end: number
} & (Resolved<L, E, F> extends infer R
  ? R extends { readonly fields: infer Inner }
    ? {
        /** The fields in it, whose positions are from its own start */
        readonly fields: { readonly [K in keyof Inner]: PlacedMember<L, E, Inner[K]> }
      }
    : R extends { readonly of: unknown }
      ? unknown
      : F & R extends { readonly readonly: true } | { readonly value: unknown }
        ? {
            /** What it holds. Only a field that is read-only has one: the layout is settled by it. */
            readonly value: ValueOf<L, E, F>
          }
        : unknown
  : never)

/** `undefined` is for an optional one that is not there */
type PlacedMember<L, E, F> = Placed<L, E, F> | IfOptional<F, undefined>

/** What a hook says of the place of a field that is an `R`: what the library does not */
type PlaceOptions<R, L, E> = {
  /** Where it starts, from the start of the struct */
  readonly at: number
} & (R extends { readonly of: unknown }
  ? ItemOptions<R, L, E> &
      (R extends { readonly type: "array" } | { readonly length: unknown }
        ? NoSize
        : R extends { readonly onNext: unknown }
          ? SomeSize | NoSize
          : SomeSize | (NoSize & { readonly length: number }))
  : R extends { readonly fields: unknown }
    ? SomeSize | NoSize
    : R extends { readonly size: unknown } | { readonly basic: { readonly size: number } }
      ? NoSize
      : SomeSize)

/** Its size, or where it ends */
type SomeSize =
  | { readonly size: number; readonly to?: never }
  | { readonly to: number; readonly size?: never }
type NoSize = { readonly size?: never; readonly to?: never }

/** What a hook says of the items of the array or sequence `R` */
type ItemOptions<R, L, E> = (R extends { readonly type: "sequence" }
  ? { readonly [K in Exclude<"length", keyof R>]?: number }
  : { readonly [K in Exclude<"length" | "stride", keyof R>]: number }) &
  (R extends { readonly of: infer Item }
    ? Resolved<L, E, Item> extends infer Inner
      ? Inner extends { readonly of: unknown }
        ? {} extends ItemOptions<Inner, L, E>
          ? {
              /** The same of each item, which is an array or a sequence too */
              readonly of?: ItemOptions<Inner, L, E>
            }
          : { readonly of: ItemOptions<Inner, L, E> }
        : unknown
      : never
    : never)
