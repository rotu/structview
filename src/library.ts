/**
 * @file A library: a binary format as plain data, which can be written as JSON; and what TypeScript
 *   infers from one. See "Libraries and environments" in docs/design/combinators.md. These files
 *   are a draft of that design, and are not exported from the package.
 */

import type { Struct } from "./core.ts"

// ---------------------------------------------------------------------------------------------
// The data

/** Where a size, a count, or an offset comes from */
export type Value =
  | number
  /** A static field placed before it, by its path from the start of the named struct it is in */
  | { readonly ref: string }
  /** A function of the environment's, declared in the library's `calcs` */
  | { readonly calc: string; readonly args: readonly Value[] }
  /** Where a member of the same struct, placed before it, starts or ends */
  | { readonly offset: string }
  | { readonly end: string }
  /** The size of the space the struct is given */
  | { readonly space: true }

/** A type: the name of one the library declares, or one written in place */
export type TypeRef = string | TypeDeclaration

/** A type the environment reads and writes. Without a size, its place gives it one. */
export interface BasicDeclaration {
  readonly size?: number
}
/** A type with the bytes of another, `base`, and an expectation of what they hold */
export interface BaseDeclaration {
  readonly base: TypeRef
  /** What they should hold, if it is always the same */
  readonly value?: unknown
  /** What the environment's function takes, if it works the value out */
  readonly args?: readonly string[]
}
export interface ArrayDeclaration {
  /** The items' type */
  readonly array: TypeRef
  /** Number of items. Without one, as many as fill the space left. */
  readonly length?: Value
  /** Bytes from the start of one item to the start of the next. Defaults to the item's size. */
  readonly stride?: Value
}
export interface StructDeclaration {
  readonly fields: readonly FieldDeclaration[]
  /** The struct's size, if it is not where its last member ends */
  readonly size?: Value
}
export interface FieldDeclaration {
  readonly name: string
  readonly type: TypeRef
  /** `"static"`: read when the struct is, for sizes and offsets to read, and read-only */
  readonly role?: "static"
  /** The size of its place, for a type that takes the size it is given */
  readonly size?: Value
  /** Where it starts, from the start of the struct. Defaults to where the member before it ends. */
  readonly at?: Value
  /** Whether it is there only if the space left can hold it */
  readonly optional?: boolean
  /** What the function that works out its type's expectation is given */
  readonly args?: readonly unknown[]
}
export type TypeDeclaration =
  | BasicDeclaration
  | BaseDeclaration
  | ArrayDeclaration
  | StructDeclaration

/** A format, as plain data */
export interface Library {
  readonly types: { readonly [name: string]: TypeDeclaration }
  readonly calcs?: { readonly [name: string]: { readonly args: readonly "number"[] } }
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
}

/** What a type with a `base` should hold, where the library does not say */
export interface ExpectationType {
  /** The value it should have, from its `args`. A field of the type is read-only. */
  value?(...args: any[]): unknown
  /** Whether a value is one it may have */
  accepts?(value: any): boolean
}

type NumbersFor<Args extends readonly unknown[]> = { [K in keyof Args]: number }

type Structured = { readonly fields: unknown } | { readonly array: unknown }

/** What an environment must have for the library `L`: its basic types, expectations, and calcs */
export type EnvironmentFor<L> = (L extends { readonly types: infer T }
  ? {
      readonly types: {
        readonly [
          K in keyof T as T[K] extends Structured | { readonly value: unknown } ? never : K
        ]: T[K] extends { readonly base: unknown } ? ExpectationType : BasicType
      }
    }
  : { readonly types: unknown }) &
  (L extends { readonly calcs: infer C }
    ? {
        readonly calcs: {
          readonly [K in keyof C]: C[K] extends {
            readonly args: infer A extends readonly unknown[]
          }
            ? (...args: NumbersFor<A>) => number
            : never
        }
      }
    : unknown)

/** An environment, whatever library it is for */
export interface Environment {
  readonly types: { readonly [name: string]: BasicType | ExpectationType }
  readonly calcs?: { readonly [name: string]: (...args: any[]) => number }
}

/** The names of the types that a type refers to */
type NamesIn<T> = T extends string
  ? T
  : T extends { readonly fields: readonly (infer F)[] }
    ? F extends { readonly type: infer X }
      ? NamesIn<X>
      : never
    : T extends { readonly array: infer Item }
      ? NamesIn<Item>
      : T extends { readonly base: infer Base }
        ? NamesIn<Base>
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

/** The declaration of a type of the library `L`, by name or written in place */
type Declared<L, T> = T extends string
  ? L extends { readonly types: infer Types }
    ? T extends keyof Types
      ? Types[T]
      : never
    : never
  : T

type InEnvironment<E, T> = E extends { readonly types: infer Types }
  ? T extends keyof Types
    ? Types[T]
    : never
  : never

/** What a type `T` of the library `L` reads as, in the environment `E`, in the shape `S` */
export type Reads<L, E, T, S extends Shape> =
  Declared<L, T> extends infer D
    ? D extends { readonly fields: readonly (infer F)[] }
      ? StructOf<L, E, F, S>
      : D extends { readonly array: infer Item }
        ? S extends "view"
          ? ArrayView<Reads<L, E, Item, S>, IsBasic<L, Item>>
          : Reads<L, E, Item, S>[]
        : D extends { readonly base: infer Base }
          ? Reads<L, E, Base, S>
          : InEnvironment<E, T> extends { read(...args: any[]): infer V }
            ? V
            : never
    : never

type IsBasic<L, T> =
  Declared<L, T> extends infer D
    ? D extends Structured
      ? false
      : D extends { readonly base: infer Base }
        ? IsBasic<L, Base>
        : true
    : never

/** Whether a member of the type `T` can be set: a basic type that no value is expected of */
type CanSet<L, E, T> =
  Declared<L, T> extends infer D
    ? D extends Structured | { readonly value: unknown }
      ? false
      : D extends { readonly base: infer Base }
        ? InEnvironment<E, T> extends { value: unknown }
          ? false
          : CanSet<L, E, Base>
        : InEnvironment<E, T> extends { write: unknown }
          ? true
          : false
    : never

type NameOf<F> = F extends { readonly name: infer N extends string } ? N : never
type SettableName<L, E, F, S extends Shape> = S extends "object"
  ? NameOf<F>
  : F extends { readonly role: "static" }
    ? never
    : F extends { readonly name: infer N extends string; readonly type: infer T }
      ? CanSet<L, E, T> extends true
        ? N
        : never
      : never

type MemberValue<L, E, F, S extends Shape> = F extends { readonly type: infer T }
  ? Reads<L, E, T, S> | (F extends { readonly optional: true } ? undefined : never)
  : never

type StructOf<L, E, F, S extends Shape> = {
  -readonly [X in F as SettableName<L, E, X, S>]: MemberValue<L, E, X, S>
} & {
  readonly [X in F as Exclude<NameOf<X>, SettableName<L, E, X, S>>]: MemberValue<L, E, X, S>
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
