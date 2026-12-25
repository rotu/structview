/**
 * @file A library: a binary format as plain data, which can be written as JSON; and what TypeScript
 *   infers from one. See "Libraries and environments" in docs/design/combinators.md. These files
 *   are a draft of that design, and are not exported from the package.
 */

import type { Struct } from "./core.ts"
import type { WRITES } from "./internals.ts"

// ---------------------------------------------------------------------------------------------
// The data

/** The name of a var. It starts with `$`, so that it is never taken for that of a field. */
export type VarName = `$${string}`

/** A size, a count, or a position: a number, or one of the struct's `vars` */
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
   * What it takes from the struct it is in, as a template takes parameters: numbers, which sizes
   * and positions in it can be, and its hook can read. Each is what the struct around it has under
   * the same name, or what that one's hook gives. `$space` is the size of the space that the struct
   * is given. A struct written in place has none of its own: it shares those of the struct it is
   * in.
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
  readonly at?: Value
  /** Where its place ends, from the start of the struct, in place of a `size` */
  readonly to?: Value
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
export type PlacedField = FieldDeclaration & { readonly at: Value }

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
// What a type reads as

/**
 * The shapes the interpretations in library-shapes.ts give, for TypeScript to infer:
 *
 * - `"object"`: plain objects and arrays, copied out of the bytes
 * - `"json"`: what looks like those, live over the bytes
 * - `"view"`: a struct view, with arrays that have `item(i)`
 */
export type Shape = "object" | "json" | "view"

/** What the library `L` says of a name: nothing, for one that only the environment knows */
type Named<L, Name> = L extends { readonly types: infer Types }
  ? Name extends keyof Types
    ? Types[Name]
    : {}
  : never

/** What a type of the library `L` is made of: a struct, an array, or what the environment gives */
type Structure<L, T> = T extends string
  ? string extends T // a library whose names are not known
    ? never
    : Structure<L, Named<L, T>>
  : T extends { readonly fields: unknown } | { readonly of: unknown }
    ? T
    : T extends { readonly type: infer Name }
      ? Structure<L, Name>
      : T

type InEnvironment<E, T> = E extends { readonly types: infer Types }
  ? T extends keyof Types
    ? Types[T]
    : never
  : never

/** What a type `T` of the library `L` reads as, in the environment `E`, in the shape `S` */
export type Reads<L, E, T, S extends Shape> = T extends string
  ? string extends T
    ? unknown
    : Named<L, T> extends infer D
      ? D extends { readonly type: unknown }
        ? Reads<L, E, D, S>
        : InEnvironment<E, T> extends { read(...args: any[]): infer V }
          ? V
          : never
      : never
  : T extends { readonly fields: infer F }
    ? StructOf<L, E, F, S>
    : T extends { readonly of: infer Item }
      ? S extends "view"
        ? ArrayView<Reads<L, E, Item, S>, Writes<L, E, Item>>
        : Reads<L, E, Item, S>[]
      : T extends { readonly type: infer Name }
        ? Reads<L, E, Name, S>
        : never

type IsBasic<L, T> =
  Structure<L, T> extends { readonly fields: unknown } | { readonly of: unknown } ? false : true

/** What the environment `E` has for a type `T` of the library `L`, if that is a basic type */
type BasicOf<L, E, T> = T extends string
  ? string extends T
    ? never
    : Named<L, T> extends infer D
      ? D extends { readonly type: unknown }
        ? BasicOf<L, E, D>
        : InEnvironment<E, T>
      : never
  : T extends { readonly fields: unknown } | { readonly of: unknown }
    ? never
    : T extends { readonly type: infer Name }
      ? BasicOf<L, E, Name>
      : never

/** What the `write` of a basic type takes, which can be other than what its `read` gives */
type WriteValue<B> = B extends {
  write(dataView: any, byteOffset: any, value: infer V, ...more: any[]): unknown
}
  ? V
  : never

/** What can be written to a field or an item of the type `T`: `never`, if nothing can */
type Writes<L, E, T> = IsFixed<L, T> extends true ? never : WriteValue<BasicOf<L, E, T>>

/** What gives a field of the type `T` its value where it is not set: bytes, without a `write` */
type Fills<L, E, T> =
  BasicOf<L, E, T> extends infer B
    ? [B] extends [never]
      ? unknown
      : B extends { write: unknown }
        ? WriteValue<B>
        : B extends { write?: undefined }
          ? Uint8Array
          : unknown
    : never

/**
 * Whether a member of the type `T` can be set. A property that TypeScript works out has one type,
 * for reading and for setting, so what it reads as must be something that can be written.
 */
type CanSet<L, E, T> = [Writes<L, E, T>] extends [never]
  ? false
  : [Reads<L, E, T, "object">] extends [Writes<L, E, T>]
    ? true
    : false

/** Whether a field `F` can be set, in the shape `S` */
type IsSettable<L, E, F, S extends Shape> = S extends "object"
  ? true
  : F extends { readonly readonly: true }
    ? false
    : CanSet<L, E, F>

/** The name `K` of a field `F`, if it can be written with other than what it reads as */
type IfOther<L, E, F, K> = F extends { readonly readonly: true }
  ? never
  : [Writes<L, E, F>] extends [never]
    ? never
    : [Writes<L, E, F>, Reads<L, E, F, "object">] extends [
          Reads<L, E, F, "object">,
          Writes<L, E, F>,
        ]
      ? never
      : K
/** Tells `encode` what those of the fields `Fields` take, if there are any */
type WithWrites<L, E, Fields> = {
  readonly [K in keyof Fields as IfOther<L, E, Fields[K], K>]: Writes<L, E, Fields[K]>
} extends infer O
  ? [keyof O] extends [never]
    ? unknown
    : { readonly [WRITES]?: O }
  : never

type MemberValue<L, E, F, S extends Shape> =
  | Reads<L, E, F, S>
  | (F extends { readonly optional: true } ? undefined : never)

/** What a struct of the fields `Fields` reads as */
type StructOf<L, E, Fields, S extends Shape> = {
  -readonly [
    K in keyof Fields as IsSettable<L, E, Fields[K], S> extends true ? K : never
  ]: MemberValue<L, E, Fields[K], S>
} & {
  readonly [
    K in keyof Fields as IsSettable<L, E, Fields[K], S> extends true ? never : K
  ]: MemberValue<L, E, Fields[K], S>
} extends infer O
  ? (S extends "view" ? Struct & WithWrites<L, E, Fields> : unknown) & { [K in keyof O]: O[K] }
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

type Flat<T> = T extends unknown ? { [K in keyof T]: T[K] } : never

/** The vars that a struct lists */
type VarsIn<D> = D extends { readonly vars: readonly (infer V extends string)[] } ? V : never
/** What the struct `D` takes from what it is in, besides its space */
type OuterVars<D> = { readonly [K in Exclude<VarsIn<D>, "$space">]: number }

/**
 * What the type `T` of the library `L` takes from the struct around it, which its caller gives if
 * it is read by itself
 */
export type VarsFor<L, T> = L extends { readonly types: infer Types }
  ? string extends keyof Types // a library whose names are not known
    ? { readonly [name: string]: number }
    : OuterVars<Structure<L, T>>
  : never

/** Whether the library says what a field or a type `T` always holds */
type IsFixed<L, T> = T extends { readonly value: unknown }
  ? true
  : T extends string
    ? string extends T
      ? false
      : IsFixed<L, Named<L, T>>
    : T extends { readonly fields: unknown } | { readonly of: unknown }
      ? false
      : T extends { readonly type: infer Name }
        ? IsFixed<L, Name>
        : false
/** Whether `alloc` takes the value of a field `F`, which is then read-only */
type IsStatic<L, F> = F extends { readonly readonly: true }
  ? IsFixed<L, F> extends true
    ? false
    : true
  : false

/** What an `onFinish` hook can give for the struct `D`: what the fields in it should hold */
type FinishedFor<L, E, D> = D extends { readonly fields: infer F }
  ? {
      readonly [
        K in keyof F as F[K] extends { readonly fields: unknown }
          ? K
          : IsBasic<L, F[K]> extends true
            ? K
            : never
      ]?: F[K] extends { readonly fields: unknown }
        ? FinishedFor<L, E, F[K]>
        : Fills<L, E, F[K]> | undefined
    }
  : never

/** What `alloc` takes for a field `F`: nothing, `never`, for most */
type FieldParam<L, E, F> =
  IsStatic<L, F> extends true
    ? Fills<L, E, F>
    : [keyof MemberParams<L, E, F>] extends [never]
      ? never
      : MemberParams<L, E, F>

/** What `alloc` takes for the fields `F` of a struct, by name */
type StructParams<L, E, F> = {
  readonly [
    K in keyof F as [FieldParam<L, E, F[K]>] extends [never]
      ? never
      : F[K] extends { readonly optional: true }
        ? never
        : K
  ]: FieldParam<L, E, F[K]>
} & {
  readonly [
    K in keyof F as [FieldParam<L, E, F[K]>] extends [never]
      ? never
      : F[K] extends { readonly optional: true }
        ? K
        : never
  ]?: FieldParam<L, E, F[K]>
}

/** What `alloc` takes for a member of the type `T`: for an array, that for each item, in order */
type MemberParams<L, E, T> =
  Structure<L, T> extends infer D
    ? D extends { readonly fields: infer F }
      ? Flat<StructParams<L, E, F>>
      : D extends { readonly of: infer Item }
        ? [keyof MemberParams<L, E, Item>] extends [never]
          ? {}
          : readonly MemberParams<L, E, Item>[]
        : {}
    : never

/**
 * What `alloc` takes for the struct type `T` of the library `L`: its read-only fields, and what its
 * members take, by their names; and as it is by itself, its vars
 */
export type ParamsFor<L, E, T> = L extends { readonly types: infer Types }
  ? string extends keyof Types // a library whose names are not known
    ? { readonly [name: string]: unknown }
    : Flat<MemberParams<L, E, T> & { readonly [K in VarsIn<Structure<L, T>>]: number }>
  : never

/** Whether a type of the library `L` is a struct, an array, or neither */
export type KindOf<L, T> =
  Structure<L, T> extends infer D
    ? D extends { readonly fields: unknown }
      ? "struct"
      : D extends { readonly of: unknown }
        ? "array"
        : "basic"
    : never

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
          : Unplaced<PlaceOptions<L, E, F[K], D>, Placed<L, E, F[K]>>
      }
      /** Its vars, by name */
      readonly vars: { readonly [K in VarsIn<D>]: number }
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
} & (Structure<L, F> extends infer S
  ? S extends { readonly fields: infer Inner }
    ? {
        /** The fields in it, whose positions are from its own start */
        readonly fields: { readonly [K in keyof Inner]: PlacedMember<L, E, Inner[K]> }
      }
    : S extends { readonly of: unknown }
      ? unknown
      : true extends IsStatic<L, F> | IsFixed<L, F>
        ? {
            /** What it holds. Only a field that is read-only has one: the layout is settled by it. */
            readonly value: Reads<L, E, F, "object">
          }
        : unknown
  : never)

/** `undefined` is for an optional one that is not there */
type PlacedMember<L, E, F> =
  | Placed<L, E, F>
  | (F extends { readonly optional: true } ? undefined : never)

/** What a hook says of the place of the field `F`, in the struct `D`: what the library does not */
type PlaceOptions<L, E, F, D> = {
  /** Where it starts, from the start of the struct */
  readonly at: number
} & SizeOption<L, E, F, D> &
  (Structure<L, F> extends { readonly of: unknown }
    ? {
        readonly [
          K in "length" | "stride" as Structure<L, F> extends { readonly [P in K]: unknown }
            ? never
            : K
        ]?: number
      }
    : unknown) &
  VarsOption<L, F, D>

/** Its size, or where it ends */
type SomeSize =
  | { readonly size: number; readonly to?: never }
  | { readonly to: number; readonly size?: never }
type NoSize = { readonly size?: never; readonly to?: never }
type SizeOption<L, E, F, D> =
  HasSize<L, E, F> extends true
    ? NoSize
    : Structure<L, F> extends { readonly fields: unknown } | { readonly of: unknown }
      ? SomeSize | NoSize
      : SomeSize | ("$space" extends VarsIn<D> ? NoSize : never) // or the rest of the space

/** Whether a field or a type `T` says its size, for one of a basic type */
type HasSize<L, E, T> = T extends string
  ? Named<L, T> extends { readonly type: unknown }
    ? HasSize<L, E, Named<L, T>>
    : [InEnvironment<E, T>] extends [never] // for a hook written apart from the environment
      ? false
      : InEnvironment<E, T> extends { readonly size: number }
        ? true
        : false
  : T extends { readonly fields: unknown }
    ? false
    : T extends { readonly size: unknown }
      ? true
      : T extends { readonly of: unknown }
        ? false
        : T extends { readonly type: infer Name }
          ? Structure<L, Name> extends { readonly fields: unknown } | { readonly of: unknown }
            ? false
            : HasSize<L, E, Name>
          : false

/** What the struct `D` lists too, a struct in it has without being given it */
type VarsOption<L, F, D> = [TakenVars<L, F>] extends [never]
  ? { readonly vars?: never }
  : [Exclude<TakenVars<L, F>, VarsIn<D>>] extends [never]
    ? { readonly vars?: { readonly [K in TakenVars<L, F>]?: number } }
    : {
        /** What the struct takes, or each of an array's items */
        readonly vars: { readonly [K in Exclude<TakenVars<L, F>, VarsIn<D>>]: number } & {
          readonly [K in Extract<TakenVars<L, F>, VarsIn<D>>]?: number
        }
      }
/** The vars that a hook can give a member of the type `T`: a struct with a name, or items */
type TakenVars<L, T> = T extends { readonly fields: unknown }
  ? Exclude<VarsIn<T>, "$space">
  : T extends string
    ? TakenVars<L, Named<L, T>>
    : T extends { readonly of: infer Item }
      ? TakenVars<L, Item>
      : T extends { readonly type: infer Name }
        ? TakenVars<L, Name>
        : never
