/**
 * @file A library: a binary format as plain data, which can be written as JSON; and what TypeScript
 *   infers from one. See "Libraries and environments" in docs/design/combinators.md. These files
 *   are a draft of that design, and are not exported from the package.
 */

import type { Struct } from "./core.ts"

// ---------------------------------------------------------------------------------------------
// The data

/** Where a size, a count, or a position comes from */
export type Value =
  | number
  /** One of the struct's `vars`, by its name */
  | string
  /** Where a field of the same struct, listed before it, starts or ends */
  | { readonly offset: string }
  | { readonly end: string }

/**
 * What a function that works out what a field should hold is given. Here a name can be that of any
 * field too, by its path from the start of the named struct it is in.
 */
export type Argument =
  | Value
  /** Bytes of the struct the field is in, from one place in it to another */
  | { readonly span: readonly [from: Value, to: Value] }

/** A number that the layout of a struct can read */
export type VarDeclaration =
  /**
   * The name of a field, or its path if it is in a struct written in place, `"info.width"`: what
   * that field holds. Any other name is for the environment's hook to set.
   */
  | string
  /** A name for the size of the space the struct is given */
  | { readonly space: string }

/** A type: the name of one the library declares, or that and what is particular to this use of it */
export type TypeRef = string | TypeExpression

/** Fields, each of which says where it is */
export interface StructExpression {
  readonly type: "struct"
  /** Its fields, by name. One whose place depends on another's is listed after it. */
  readonly fields: { readonly [name: string]: FieldDeclaration }
  /** Its size, if it is not where its last field ends */
  readonly size?: Value
  /**
   * What sizes and positions in it can read, all known before anything is placed: fields, which
   * `alloc` takes, and what the environment's hook works out from those. A struct written in place
   * has none of its own: it reads those of the struct it is in.
   */
  readonly vars?: readonly VarDeclaration[]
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
  /** What it should hold, if it is always the same */
  readonly value?: unknown
  /**
   * The size of its place, for a type that takes the size it is given. Only a field's can depend on
   * the bytes.
   */
  readonly size?: Value
  /** What the function that works out its type's expectation is given, for a field */
  readonly args?: readonly Argument[]
  // So that TypeScript does not take a mistaken struct or array for one
  readonly fields?: never
  readonly of?: never
}
/** A type written out: `type` says what kind it is, and the rest is what that kind takes */
export type TypeExpression = StructExpression | ArrayExpression | NamedExpression

/** What a field says besides its type */
export interface Placement {
  /**
   * Where it starts, from the start of the struct. Fields must not overlap, except one placed where
   * another is on purpose, by its name: `{ offset: "other" }`.
   */
  readonly at: Value
  /** Where its place ends, from the start of the struct, in place of a `size` */
  readonly to?: Value
  /** Whether the view can only read it. A field that is one of the `vars` must say that it is. */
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
 * A type with the bytes of another, `base`, and an expectation of what they hold that only the
 * environment can say
 */
export interface BaseDeclaration {
  readonly base: TypeRef
  /** What the environment's function takes, if it works the value out: its fields give it */
  readonly args?: readonly ("bytes" | "number")[]
}
/**
 * What a library says of a name: that the environment gives its meaning, or, with a `type`, what it
 * is made of, which needs nothing from the environment
 */
export type TypeDeclaration = BasicDeclaration | BaseDeclaration | TypeExpression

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

/** What a type with a `base` should hold, where the library does not say */
export interface ExpectationType {
  /** The value it should have, from its `args`. A field of the type is read-only. */
  value?(...args: any[]): unknown
  /** Whether a value is one it may have */
  accepts?(value: any): boolean
}

type GivenFor<Args extends readonly unknown[]> = {
  [K in keyof Args]: Args[K] extends "bytes" ? Uint8Array : number
}
/** An expectation that takes arguments works out the value from them */
type ExpectationFor<D> = D extends { readonly args: infer A extends readonly unknown[] }
  ? ExpectationType & { value(...args: GivenFor<A>): unknown }
  : ExpectationType

/** The types an environment must have for the library `L`: its basic types, and expectations */
export type TypesFor<L> = L extends { readonly types: infer T }
  ? {
      readonly [K in keyof T as T[K] extends { readonly type: unknown } ? never : K]: T[K] extends {
        readonly base: unknown
      }
        ? ExpectationFor<T[K]>
        : BasicType
    }
  : unknown

/**
 * The hooks it must have, with types that read as those of `E` do: one for each struct with vars to
 * set
 */
type HooksFor<L, E> = L extends { readonly types: infer T }
  ? string extends keyof T // a library whose names are not known
    ? {}
    : {
        readonly [K in keyof T as [UnsetVars<T[K]>] extends [never] ? never : K]: (
          vars: VarsFor<L, E, T[K]>,
        ) => void
      }
  : {}

/** What an environment, whose types are `T`, must have for the library `L` */
export type EnvironmentFor<L, T> = { readonly types: T } & ([
  keyof HooksFor<L, { readonly types: T }>,
] extends [never]
  ? { readonly hooks?: object }
  : {
      /**
       * By struct, what sets those of its `vars` that are not fields, from those that are. It runs
       * each time a struct is read or made, so it must set the same values for the same fields.
       */
      readonly hooks: HooksFor<L, { readonly types: T }>
    })

/** An environment, whatever library it is for */
export interface Environment {
  readonly types: { readonly [name: string]: BasicType | ExpectationType }
  readonly hooks?: { readonly [name: string]: (vars: any) => void }
}

/** The names of the types that a type refers to */
type NamesIn<T> = T extends string
  ? T
  : T extends { readonly fields: infer F }
    ? { [K in keyof F]: NamesIn<F[K]> }[keyof F]
    : T extends { readonly of: infer Item }
      ? NamesIn<Item>
      : T extends { readonly base: infer Base }
        ? NamesIn<Base>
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
        : D extends { readonly base: infer Base }
          ? Reads<L, E, Base, S>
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

/** Whether a member of the type `T` can be set: a basic type that no value is expected of */
type CanSet<L, E, T> = T extends string
  ? Named<L, T> extends infer D
    ? D extends { readonly type: unknown }
      ? CanSet<L, E, D>
      : D extends { readonly base: infer Base }
        ? InEnvironment<E, T> extends { value: unknown }
          ? false
          : CanSet<L, E, Base>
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

/** What `alloc` takes, as arguments: none, if it needs nothing */
export type ParamArguments<P> = [keyof P] extends [never]
  ? [params?: { readonly [name: string]: never }]
  : [params: P]

type Flat<T> = T extends unknown ? { [K in keyof T]: T[K] } : never

/** The vars that a struct declares: names, and `{ space }` */
type VarsIn<D> = D extends { readonly vars: readonly (infer V)[] } ? V : never
/** The rest of each path in `V` that goes into the struct `K` */
type Into<V, K> = V extends `${K & string}.${infer Rest}` ? Rest : never
type SpaceName<V> = V extends { readonly space: infer N extends string } ? N : never
/** The vars that no field gives */
type UnsetVars<D> = D extends { readonly fields: infer F; readonly vars: readonly (infer V)[] }
  ? V extends string
    ? V extends keyof F | `${string}.${string}`
      ? never
      : V
    : never
  : never

/** What the fields among the vars `V` hold, in the shape of the structs they are in */
type FieldVars<L, E, F, V> = {
  readonly [K in keyof F as K extends V ? K : [Into<V, K>] extends [never] ? never : K]: K extends V
    ? Reads<L, E, F[K], "object">
    : F[K] extends { readonly fields: infer Inner }
      ? FieldVars<L, E, Inner, Into<V, K>>
      : never
}

/** What the hook of the struct `D` is given: it sets the numbers that are not read-only */
type VarsFor<L, E, D> = D extends { readonly fields: infer F }
  ? Flat<
      FieldVars<L, E, F, VarsIn<D>> & { [K in UnsetVars<D>]: number } & {
        readonly [K in SpaceName<VarsIn<D>>]: number
      }
    >
  : never

/** What `alloc` takes for fields: those among the vars `V`, and what is needed by those in them */
type FieldParams<L, E, F, V> = {
  readonly [
    K in keyof F as K extends V
      ? K
      : [keyof MemberParams<L, E, F[K], Into<V, K>>] extends [never]
        ? never
        : K
  ]: K extends V ? Reads<L, E, F[K], "object"> : MemberParams<L, E, F[K], Into<V, K>>
}

/**
 * What `alloc` takes for a member of the type `T`: for an array, that for each item, in order
 *
 * @param V The vars in it, if it is a struct written in place
 */
type MemberParams<L, E, T, V = never> = T extends string
  ? string extends T // a library whose names are not known
    ? {}
    : MemberParams<L, E, Named<L, T>>
  : T extends { readonly fields: infer F }
    ? FieldParams<L, E, F, V | VarsIn<T>>
    : T extends { readonly of: infer Item }
      ? [keyof MemberParams<L, E, Item>] extends [never]
        ? {}
        : readonly MemberParams<L, E, Item>[]
      : T extends { readonly type: infer Name }
        ? MemberParams<L, E, Name>
        : {}

/**
 * What `alloc` takes for the struct type `T` of the library `L`: the fields among its vars, its
 * space if that is one, and what its members take, by their names
 */
export type ParamsFor<L, E, T> = L extends { readonly types: infer Types }
  ? string extends keyof Types // a library whose names are not known
    ? { readonly [name: string]: unknown }
    : Flat<
        MemberParams<L, E, T> & {
          // Only here: as a member, a struct is given its space by its place
          readonly [K in SpaceName<VarsIn<Structure<L, T>>>]: number
        }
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
