/** @file Helper types for this library */

import type { Struct } from "./core.ts"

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
export type StructPropertyDescriptor<T> = ThisType<AnyStruct> & TPropertyDescriptor<T>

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
 * or `bigendian.u32be`, is also a scalar type, so it can be the `of` of `defineArray`.
 *
 * `decode` and `encode` are given a struct (an array passes itself) or a `DataView`. A struct has a
 * DataView's internal slots but none of its methods, so `view.getUint8(...)` does not work on it.
 * To write your own scalar type with DataView methods, use `fromDataView({ BYTE_LENGTH, decode,
 * encode })`, which always gives your functions a real `DataView`.
 *
 * @template T The JavaScript type of a value
 */
export interface ScalarType<T> {
  /** Size of one value, in bytes. Must be a positive integer. */
  readonly BYTE_LENGTH: number
  /** Read the value that starts at `byteOffset` */
  decode(view: AnyStruct | DataView, byteOffset: number): T
  /** Write `value` starting at `byteOffset` */
  encode(view: AnyStruct | DataView, byteOffset: number, value: T): void
}

/**
 * A scalar type whose `decode` and `encode` take a real `DataView`, for `fromDataView`. The
 * `DataView` covers the whole struct or array the value is in, and `byteOffset` is relative to it.
 */
export interface DataViewScalarType<T> {
  /** Size of one value, in bytes. Must be a positive integer. */
  readonly BYTE_LENGTH: number
  /** Read the value that starts at `byteOffset` */
  decode(dataView: DataView, byteOffset: number): T
  /** Write `value` starting at `byteOffset` */
  encode(dataView: DataView, byteOffset: number, value: T): void
}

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
