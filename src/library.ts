/**
 * @file A library: a binary format as plain data, which can be written as JSON; and what TypeScript
 *   infers from one. See "Libraries and environments" in docs/design/combinators.md. These files
 *   are a draft of that design, and are not exported from the package.
 */

import type { Struct } from "./core.ts"
import type { WRITES } from "./internals.ts"
import type { MixinFromProps } from "./types.ts"

// ---------------------------------------------------------------------------------------------
// The data

/** The name of a var. It starts with `$`, so that it is never taken for that of a field. */
export type VarName = `$${string}`

/** A size or a count: a number, or one of the struct's `vars` */
export type Value = number | VarName

/** A type: the name of one, which the library declares or the environment has, or one written out */
export type TypeRef = string | TypeExpression

/** Fields. Each says where it is, or in a struct with an `onLayout` hook, can leave that to it. */
export type StructExpression = StructOptions &
  (
    | {
        /** Its fields, by name */
        readonly fields: { readonly [name: string]: PlacedField }
        readonly onLayout?: never
      }
    | {
        /** Its fields, by name */
        readonly fields: { readonly [name: string]: FieldDeclaration }
        /** The environment's hook that places the fields without an `at`, and ends the struct */
        readonly onLayout: string
      }
  )
/** What a struct says besides its fields, and where they are */
export interface StructOptions {
  readonly type: "struct"
  /** Its size, if it is not where its last field ends. With an `onLayout` hook, that says. */
  readonly size?: Value
  /**
   * What it takes from the struct it is in, as a template takes parameters: numbers, which sizes in
   * it can be, and its hook can read. Each is what the struct around it has under the same name, or
   * what that one's hook gives. A struct written in place has none of its own: it shares those of
   * the struct it is in.
   */
  readonly vars?: readonly VarName[]
  /** The environment's hook that says what fields should hold once the rest are filled in */
  readonly onFinish?: string
}
/** Items of one type, one after another */
export interface ArrayExpression {
  readonly type: "array"
  /** The items' type */
  readonly of: TypeRef
  /** Number of items. Without one, as many as fill the space left. */
  readonly length?: Value
  /** Bytes from the start of one item to the start of the next. Defaults to the item's size. */
  readonly stride?: Value
  /** The size of its place, for a field */
  readonly size?: Value
}
/** A type with a name, and what is particular to this use of it */
export interface NamedExpression {
  readonly type: string
  /** What it should always hold */
  readonly value?: unknown
  /** The size of its place, for a type that takes the size it is given. Only a field's can be a var. */
  readonly size?: Value
  // So that TypeScript does not take a mistaken struct or array for one
  readonly fields?: never
  readonly of?: never
}
/** A type written out: `type` says what kind it is, and the rest is what that kind takes */
export type TypeExpression = StructExpression | ArrayExpression | NamedExpression

/** What a field says besides its type */
export interface Placement {
  /** Where it starts, from the start of the struct. Without one, the struct's `onLayout` hook says. */
  readonly at?: number
  /**
   * Whether it is decided when the struct is made: `alloc` takes it, and the view can only read it.
   * So an `onLayout` hook can read it, as it can a field with a `value`.
   */
  readonly readonly?: boolean
  /** Whether it is there only if the space left can hold it, or the hook places it */
  readonly optional?: boolean
}
export type FieldDeclaration = TypeExpression & Placement
/** A field that says where it is */
export type PlacedField = FieldDeclaration & { readonly at: number }

/** A format, as plain data */
export interface Library {
  /** The types that are made of others, by name. The rest are the environment's. */
  readonly types: { readonly [name: string]: TypeExpression }
}

// ---------------------------------------------------------------------------------------------
// The environment

/** How a basic type is read and written. Offsets are from the start of the DataView. */
export interface BasicType {
  /** Its size in bytes. Without one, its place gives it one. */
  readonly size?: number
  read(dataView: DataView, byteOffset: number, byteLength: number): unknown
  /**
   * Without one, the type is read-only. It can take other values than `read` gives, such as a
   * `number` where that gives a `Date`. Whether a value is valid is for it to say, by throwing:
   * what it writes is what the field holds.
   */
  write?(dataView: DataView, byteOffset: number, value: any, byteLength: number): void
  /**
   * The value that a fixed value in a library stands for, from the form it has in JSON. Without
   * one, that is the value. For a type that is read-only, it gives the bytes.
   */
  parse?(value: unknown): unknown
}

/** The types an environment must have for the library `L`: those that it uses and does not declare */
export type TypesFor<L> = L extends { readonly types: infer T }
  ? string extends keyof T // a library whose names are not known
    ? unknown
    : { readonly [K in Exclude<NamesIn<T[keyof T]>, keyof T> & string]: BasicType }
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
        /** Gives what fields should hold, by name: `undefined` for one that is wrong anyway */
        readonly [Name in HookName<T[keyof T], "onFinish">]: (
          view: Reads<L, E, WithHook<T, "onFinish", Name>, "view">,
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
       * The functions that structs name as their `onLayout` and `onFinish`. An `onLayout` hook runs
       * each time a struct is read or made, so it must do the same for the same values.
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
 * What a type `T` of the library `L` is, once every name is followed: a struct or an array, as the
 * library writes it; or `basic`, what the environment `E` has for it, with the `size` and `value`
 * that the library gives it on the way. Everything below is worked out from this.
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

/** Whether a type of the library `L` is a struct, an array, or neither */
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

/**
 * The shapes the interpretations in library-shapes.ts give, for TypeScript to infer:
 *
 * - `"object"`: plain objects and arrays, copied out of the bytes
 * - `"json"`: what looks like those, live over the bytes
 * - `"view"`: a struct view, with arrays that have `item(i)`
 */
export type Shape = "object" | "json" | "view"

/** What a type `T` of the library `L` reads as, in the environment `E`, in the shape `S` */
export type Reads<L, E, T, S extends Shape> =
  Resolved<L, E, T> extends infer R
    ? R extends { readonly fields: infer Fields }
      ? StructOf<L, E, Fields, S>
      : R extends { readonly of: infer Item }
        ? S extends "view"
          ? ArrayView<Reads<L, E, Item, S>, Writes<L, E, Item>>
          : Reads<L, E, Item, S>[]
        : R extends { readonly basic: { read(...args: any[]): infer V } }
          ? V
          : unknown
    : never

/** What the `write` of a basic type takes, which can be other than what its `read` gives */
type WriteValue<B> = B extends {
  write(dataView: any, byteOffset: any, value: infer V, ...more: any[]): unknown
}
  ? V
  : never

/** What can be written to a field or an item of the type `T`: `never`, if nothing can */
type Writes<L, E, T> = T extends { readonly readonly: true }
  ? never
  : Resolved<L, E, T> extends infer R
    ? R extends { readonly value: unknown }
      ? never
      : R extends { readonly basic: infer B }
        ? WriteValue<B>
        : never
    : never

/** What gives a field of the basic type `B` its value where it is not set: bytes, without a `write` */
type Fills<B> = B extends { write: unknown }
  ? WriteValue<B>
  : B extends { write?: undefined }
    ? Uint8Array
    : unknown

/** The property that a field `F` is, in a struct */
type Property<L, E, F, S extends Shape> = {
  get: () => Reads<L, E, F, S> | IfOptional<F, undefined>
} & (S extends "object"
  ? { set: (value: unknown) => void }
  : [Writes<L, E, F>] extends [never]
    ? unknown
    : { set: (value: Writes<L, E, F> | IfOptional<F, undefined>) => void })

/** What a struct of the fields `Fields` reads as */
type StructOf<L, E, Fields, S extends Shape> = Flat<
  MixinFromProps<{ [K in keyof Fields]: Property<L, E, Fields[K], S> }>
> &
  (S extends "view" ? Struct & WithWrites<L, E, Fields> : unknown)

/** Tells `encode` which of the fields `Fields` can be written with other than what they read as */
type WithWrites<L, E, Fields> = {
  readonly [
    K in keyof Fields as [Writes<L, E, Fields[K]>] extends [never]
      ? never
      : [Writes<L, E, Fields[K]>, Reads<L, E, Fields[K], "view">] extends [
            Reads<L, E, Fields[K], "view">,
            Writes<L, E, Fields[K]>,
          ]
        ? never
        : K
  ]: Writes<L, E, Fields[K]>
} extends infer Other
  ? [keyof Other] extends [never]
    ? unknown
    : { readonly [WRITES]?: Other }
  : never

/**
 * An array in a struct view: its items are read when asked for
 *
 * @template Item What an item reads as
 * @template Written What an item can be set to: `never`, if it cannot be set
 */
export type ArrayView<Item, Written> = Struct & {
  readonly length: number
  /** @throws {RangeError} If `index` is not an integer from 0 up to (not including) `length` */
  item(index: number): Item
  [Symbol.iterator](): IterableIterator<Item>
} & ([Written] extends [never]
    ? unknown
    : {
        /** @throws {RangeError} If `index` is not an integer from 0 up to (not including) `length` */
        setItem(index: number, value: Written): void
        /** Write every item from as many values, as `encode` does */
        set(values: Iterable<Written> & { readonly length: number }): void
      })

/** What an `onFinish` hook can give for the struct `D`: what the fields in it should hold */
type FinishedFor<L, E, D> = D extends { readonly fields: infer Fields }
  ? {
      readonly [
        K in keyof Fields as Fields[K] extends { readonly fields: unknown }
          ? K
          : KindOf<L, Fields[K]> extends "basic"
            ? K
            : never
      ]?: Resolved<L, E, Fields[K]> extends { readonly basic: infer B }
        ? Fills<B> | undefined
        : FinishedFor<L, E, Fields[K]>
    }
  : never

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

/** The vars that a struct lists */
type VarsIn<D> = D extends { readonly vars: readonly (infer V extends string)[] } ? V : never

/**
 * What the type `T` of the library `L` takes from the struct around it, which its caller gives if
 * it is read by itself
 */
export type VarsFor<L, T> = {
  readonly [K in VarsIn<Resolved<L, unknown, T>>]: number
}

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

/** What `alloc` takes for the struct type `T` of the library `L`; and as it is by itself, its vars */
export type ParamsFor<L, E, T> = Flat<
  ([Param<L, E, T>] extends [never] ? unknown : Param<L, E, T>) & VarsFor<L, T>
>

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
          : Unplaced<PlaceOptions<L, E, F[K], VarsIn<D>>, Placed<L, E, F[K]>>
      }
      /** Its vars, by name */
      readonly vars: { readonly [K in VarsIn<D>]: number }
      /**
       * The size of the space that it is given: the rest of what it is in, or as many bytes as its
       * caller says
       *
       * @throws {RangeError} If `alloc` makes the struct, and is not given its size
       */
      readonly space: number
    }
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
            readonly value: Reads<L, E, F, "object">
          }
        : unknown
  : never)

/** `undefined` is for an optional one that is not there */
type PlacedMember<L, E, F> = Placed<L, E, F> | IfOptional<F, undefined>

/** What a hook says of the place of the field `F`, in a struct of the vars `Vars` */
type PlaceOptions<L, E, F, Vars> = {
  /** Where it starts, from the start of the struct */
  readonly at: number
} & (Resolved<L, E, F> extends infer R
  ? (R extends { readonly basic: infer B }
      ? R extends { readonly size: unknown }
        ? NoSize
        : B extends { readonly size: number }
          ? NoSize
          : SomeSize
      : F extends { readonly size: unknown }
        ? NoSize
        : SomeSize | NoSize) &
      (R extends { readonly of: unknown }
        ? { readonly [K in Exclude<"length" | "stride", keyof R>]?: number }
        : unknown)
  : never) &
  VarsOption<TakenVars<L, F>, Vars>

/** Its size, or where it ends */
type SomeSize =
  | { readonly size: number; readonly to?: never }
  | { readonly to: number; readonly size?: never }
type NoSize = { readonly size?: never; readonly to?: never }

/** What the struct around it lists too, a struct in it has without being given it */
type VarsOption<Taken extends string, Vars> = [Taken] extends [never]
  ? { readonly vars?: never }
  : [Exclude<Taken, Vars>] extends [never]
    ? { readonly vars?: { readonly [K in Taken]?: number } }
    : {
        /** What the struct takes, or each of an array's items */
        readonly vars: { readonly [K in Exclude<Taken, Vars>]: number } & {
          readonly [K in Extract<Taken, Vars>]?: number
        }
      }
/** The vars that a hook can give a member of the type `T`: a struct with a name, or items */
type TakenVars<L, T> =
  Resolved<L, unknown, T> extends infer R
    ? R extends { readonly of: infer Item }
      ? TakenVars<L, Item>
      : VarsIn<R>
    : never
