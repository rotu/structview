/** @file Helper types for this library */

import type { Struct } from "./core.ts"

/** @deprecated Use `Struct` instead */
export type AnyStruct = Struct
export type Constructor<T> = { new (...args: any[]): T }

export type SubclassWithProperties<Ctor extends Constructor<object>, Mixin> = {
  [K in keyof Ctor]: Ctor[K]
} & {
  new (...args: ConstructorParameters<Ctor>): InstanceType<Ctor> & { [K in keyof Mixin]: Mixin[K] }
}

export type TPropertyDescriptor<T> = {
  enumerable?: boolean
  configurable?: boolean
  get?(): T
  set?(t: T): undefined
  value?: T
  writable?: boolean
}

/** Object type that would result from Object.defineProperties({}, p:Props) */
export type MixinFromProps<Props extends object> = {
  +readonly [
    K in keyof Props as Props[K] extends ReadOnlyAccessorDescriptor<unknown> ? K : never
  ]: Props[K] extends TPropertyDescriptor<infer V> ? V : unknown
} & {
  -readonly [
    K in keyof Props as Props[K] extends ReadOnlyAccessorDescriptor<unknown> ? never : K
  ]: Props[K] extends TPropertyDescriptor<infer V> ? V : unknown
}

/** Type of a property descriptor for a struct */
export type StructPropertyDescriptor<T> = ThisType<Struct> & TPropertyDescriptor<T>

export type ReadOnlyAccessorDescriptor<T> = { get(): T; set?: undefined }

export type StructConstructor<T extends object> = {
  new (arg: {
    readonly buffer: ArrayBufferLike
    readonly byteOffset: number
    readonly byteLength: number
  }): T
}

/**
 * A fixed-size value type: its size in bytes, and how to read and write one value.
 *
 * A scalar type decides the size and encoding of the value, including its byte order, and values
 * may start at any byte offset. Every built-in field factory for a fixed-size value, such as `f32`
 * or `u32be`, is also a scalar type, so it can be the `of` of `defineArray`. To use a scalar type
 * of your own as a field too, pass it to `fromDataView`.
 *
 * `decode` and `encode` are plain functions, not methods: they may be called without `this` (a
 * field calls them directly), so they must not use it.
 *
 * @template T The JavaScript type of a value
 */
export interface ScalarType<T> {
  /** Size of one value, in bytes. Must be a positive integer. */
  readonly BYTE_LENGTH: number
  /**
   * Read the value that starts at `byteOffset`. For a field or array item, `dataView` covers the
   * struct's whole buffer, and `byteOffset` is where the value is in it.
   */
  readonly decode: ScalarDecode<T>
  /** Write `value` starting at `byteOffset`, as `decode` reads it */
  readonly encode: ScalarEncode<T>
}

/** How a scalar type reads a value: see `ScalarType` */
export type ScalarDecode<T> = (dataView: DataView, byteOffset: number) => T

/** How a scalar type writes a value: see `ScalarType` */
export type ScalarEncode<T> = (dataView: DataView, byteOffset: number, value: T) => void

/**
 * A field factory for a fixed-size value that is also a scalar type: `f32(4)` is a field at byte 4,
 * and `f32` itself is the type, as in `defineArray({ of: f32 })`.
 */
export type ScalarField<T> = ((fieldOffset: number) => StructPropertyDescriptor<T>) & ScalarType<T>

/** Type of a TypedArray subclass constructor */
export type TypedArraySpecies<T> = {
  new (buffer: ArrayBufferLike, byteOffset?: number, length?: number): T
  readonly BYTES_PER_ELEMENT: number
}
