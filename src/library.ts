/**
 * @file A library: a binary format as plain data, which can be written as JSON; and what TypeScript
 *   infers from one. See "Libraries and environments" in docs/design/combinators.md. These files
 *   are a draft of that design, and are not exported from the package.
 */

import type { Struct } from "./core.ts"

// ---------------------------------------------------------------------------------------------
// The data

/** The name of a var. It starts with `$`, so that it is never taken for that of a field. */
export type VarName = `$${string}`

/** A size, a count, or a position: a number, or one of the struct's `vars` */
export type Value = number | VarName

/** A type: the name of one the library declares, or that and what is particular to this use of it */
export type TypeRef = string | TypeExpression

/** Fields, each of which says where it is */
export interface StructExpression {
  readonly type: "struct"
  /** Its fields, by name */
  readonly fields: { readonly [name: string]: FieldDeclaration }
  /** Its size, if it is not where its last field ends */
  readonly size?: Value
  /**
   * What sizes and positions in it can read, all known before anything is placed. Each starts with
   * its value in the struct around this one, if that lists it too, and never changes that. A field
   * can hold it, with `value`; or the `onLayout` hook gives it. `$space` is the size of the space
   * that the struct is given. A struct written in place has none of its own: it shares those of the
   * struct it is in.
   */
  readonly vars?: readonly VarName[]
  /** The environment's hook that gives the vars that no field holds */
  readonly onLayout?: string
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
/** One of the library's types, and what is particular to this use of it */
export interface NamedExpression {
  readonly type: string
  /**
   * What it should hold: what is always the same, or for a field, the name of a var, `"$length"`,
   * which it gives when the struct is read, and has written to it when one is made. A text that
   * starts with `$` is written with two: `"$$"` is one.
   */
  readonly value?: unknown
  /**
   * The size of its place, for a type that takes the size it is given. Only a field's can depend on
   * the bytes.
   */
  readonly size?: Value
  // So that TypeScript does not take a mistaken struct or array for one
  readonly fields?: never
  readonly of?: never
}
/** A type written out: `type` says what kind it is, and the rest is what that kind takes */
export type TypeExpression = StructExpression | ArrayExpression | NamedExpression

/** What a field says besides its type */
export interface Placement {
  /** Where it starts, from the start of the struct. Fields must not overlap. */
  readonly at: Value
  /** Where its place ends, from the start of the struct, in place of a `size` */
  readonly to?: Value
  /** Whether the view can only read it, as it can one with a `value` */
  readonly readonly?: boolean
  /** Whether it is there only if the space left can hold it */
  readonly optional?: boolean
}
export type FieldDeclaration = TypeExpression & Placement

/** A type the environment reads and writes. Without a size, its place gives it one. */
export interface BasicDeclaration {
  readonly size?: number
  readonly type?: never
}
/**
 * What a library says of a name: that the environment gives its meaning, or, with a `type`, what it
 * is made of, which needs nothing from the environment
 */
export type TypeDeclaration = BasicDeclaration | TypeExpression

/** A format, as plain data */
export interface Library {
  readonly types: { readonly [name: string]: TypeDeclaration }
}

// ---------------------------------------------------------------------------------------------
// The environment

/** How a basic type is read and written. Offsets are from the start of the DataView. */
export interface BasicType {
  /** Its size in bytes, which must be the one the library declares */
  readonly size?: number
  read(dataView: DataView, byteOffset: number, byteLength: number): unknown
  /** Without one, the type is read-only */
  write?(dataView: DataView, byteOffset: number, value: any, byteLength: number): void
  /**
   * The value that a fixed value in a library stands for, from the form it has in JSON. Without
   * one, that is the value. For a type that is read-only, it gives the bytes.
   */
  parse?(value: unknown): unknown
}

/** The types an environment must have for the library `L`: its basic types */
export type TypesFor<L> = L extends { readonly types: infer T }
  ? {
      readonly [K in keyof T as T[K] extends { readonly type: unknown } ? never : K]: BasicType
    }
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
         * Gives the vars that no field holds, by name, from those that have a value, and the bytes
         * from the start of the struct: for reading only, and there may be more than are its own
         */
        readonly [Name in HookName<T[keyof T], "onLayout">]: (
          vars: VarsFor<L, E, WithHook<T, "onLayout", Name>>,
          data: DataView,
        ) => GivenVars<WithHook<T, "onLayout", Name>>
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
       * each time a struct is read or made, so it must give the same for the same vars and bytes.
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

/**
 * An error, for TypeScript, if a type of the library `L` refers to one it does not declare: its
 * argument is then missing a property that says which
 */
export type NamesDeclared<L> = L extends { readonly types: infer T }
  ? string extends keyof T // a library whose names are not known
    ? unknown
    : [Exclude<NamesIn<T[keyof T]>, keyof T>] extends [never]
      ? unknown
      : { readonly "The library does not declare": Exclude<NamesIn<T[keyof T]>, keyof T> }
  : unknown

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

/** What the library `L` says of a name */
type Named<L, Name> = L extends { readonly types: infer Types }
  ? Name extends keyof Types
    ? Types[Name]
    : never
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
        ? ArrayView<Reads<L, E, Item, S>, IsBasic<L, Item>>
        : Reads<L, E, Item, S>[]
      : T extends { readonly type: infer Name }
        ? Reads<L, E, Name, S>
        : never

type IsBasic<L, T> =
  Structure<L, T> extends { readonly fields: unknown } | { readonly of: unknown } ? false : true

/** Whether a member of the type `T` can be set: a basic type without a fixed value */
type CanSet<L, E, T> = T extends string
  ? Named<L, T> extends infer D
    ? D extends { readonly type: unknown }
      ? CanSet<L, E, D>
      : InEnvironment<E, T> extends { write: unknown }
        ? true
        : false
    : never
  : T extends { readonly fields: unknown } | { readonly of: unknown } | { readonly value: unknown }
    ? false
    : T extends { readonly type: infer Name }
      ? CanSet<L, E, Name>
      : false

/** Whether a field `F` can be set, in the shape `S` */
type IsSettable<L, E, F, S extends Shape> = S extends "object"
  ? true
  : F extends { readonly readonly: true }
    ? false
    : CanSet<L, E, F>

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
  ? (S extends "view" ? Struct : unknown) & { [K in keyof O]: O[K] }
  : never

/** An array in a struct view: its items are read when asked for */
export type ArrayView<Item, Basic extends boolean> = Struct & {
  readonly length: number
  /** @throws {RangeError} If `index` is not an integer from 0 up to (not including) `length` */
  item(index: number): Item
  [Symbol.iterator](): IterableIterator<Item>
} & (Basic extends true
    ? {
        /** @throws {RangeError} If `index` is not an integer from 0 up to (not including) `length` */
        setItem(index: number, value: Item): void
        /** Write every item from as many values, as `encode` does */
        set(values: Iterable<Item> & { readonly length: number }): void
      }
    : unknown)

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
/** The var that a field holds */
type VarIn<F> = F extends { readonly value: infer V extends string }
  ? V extends `$$${string}`
    ? never
    : V extends VarName
      ? V
      : never
  : never
/** Each var that one of the fields `F` holds, in structs written in place too, and that field */
type HeldIn<F> = {
  [K in keyof F]: F[K] extends { readonly fields: infer Inner }
    ? HeldIn<Inner>
    : VarIn<F[K]> extends infer V extends string
      ? readonly [name: V, field: F[K]]
      : never
}[keyof F]
/** The vars that the fields `F` hold, and what those read as */
type HeldVars<L, E, F> = {
  readonly [
    H in HeldIn<F> as H extends readonly [infer V extends string, unknown] ? V : never
  ]: H extends readonly [string, infer Field] ? Reads<L, E, Field, "object"> : never
}
/** The space, if the struct `D` lists it */
type SpaceIn<D> = { readonly [K in Extract<VarsIn<D>, "$space">]: number }
/** The vars that no field holds: the struct around it gives them, or its hook does */
type UnheldVars<D> = D extends { readonly fields: infer F }
  ? Exclude<VarsIn<D>, "$space" | HeldIn<F>[0]>
  : never

/**
 * What the `onLayout` hook of the struct `D` is given: the vars that have a value. Those that no
 * field holds do if the struct is in one that has them.
 */
type VarsFor<L, E, D> = D extends { readonly fields: infer F }
  ? Flat<HeldVars<L, E, F> & SpaceIn<D> & { readonly [K in UnheldVars<D>]?: number }>
  : never

/** What the `onLayout` hook of the struct `D` gives: the vars that no field holds */
type GivenVars<D> = D extends unknown ? { readonly [K in UnheldVars<D>]?: number } : never

/** What the struct `D` takes from the one around it. With a hook, it may do without. */
type ContextVars<D> = D extends { readonly onLayout: string }
  ? { readonly [K in UnheldVars<D>]?: number }
  : { readonly [K in UnheldVars<D>]: number }

/**
 * What the type `T` of the library `L` takes from the struct around it, which its caller gives if
 * it is read by itself
 */
export type ContextFor<L, T> = L extends { readonly types: infer Types }
  ? string extends keyof Types // a library whose names are not known
    ? { readonly [name: string]: number }
    : ContextVars<Structure<L, T>>
  : never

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
        : Reads<L, E, F[K], "object"> | undefined
    }
  : never

/** What `alloc` takes for the fields `F`, by name: what the structs with names in them need */
type FieldParams<L, E, F> = {
  readonly [
    K in keyof F as [keyof MemberParams<L, E, F[K]>] extends [never] ? never : K
  ]: MemberParams<L, E, F[K]>
}

/** What `alloc` takes for a struct with a name: the vars that its fields hold, and as above */
type StructParams<L, E, D> = D extends { readonly fields: infer F }
  ? Flat<HeldVars<L, E, F> & FieldParams<L, E, F>>
  : {}

/** What `alloc` takes for a member of the type `T`: for an array, that for each item, in order */
type MemberParams<L, E, T> = T extends string
  ? string extends T // a library whose names are not known
    ? {}
    : Named<L, T> extends infer D
      ? D extends { readonly fields: unknown }
        ? StructParams<L, E, D>
        : MemberParams<L, E, D>
      : never
  : T extends { readonly fields: infer F }
    ? FieldParams<L, E, F>
    : T extends { readonly of: infer Item }
      ? [keyof MemberParams<L, E, Item>] extends [never]
        ? {}
        : readonly MemberParams<L, E, Item>[]
      : T extends { readonly type: infer Name }
        ? MemberParams<L, E, Name>
        : {}

/**
 * What `alloc` takes for the struct type `T` of the library `L`: the vars that its fields hold, and
 * what its members take, by their names; and as it is by itself, its space, and what it would take
 * from a struct around it
 */
export type ParamsFor<L, E, T> = L extends { readonly types: infer Types }
  ? string extends keyof Types // a library whose names are not known
    ? { readonly [name: string]: unknown }
    : Flat<
        StructParams<L, E, Structure<L, T>> &
          SpaceIn<Structure<L, T>> &
          ContextVars<Structure<L, T>>
      >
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
