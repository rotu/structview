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
 * How a value is read from bytes and written to them, apart from where the bytes are. A codec is
 * one of three kinds, by how the size of a value is known:
 *
 * - Fixed: every value takes `BYTE_LENGTH` bytes. A scalar type such as `u32` is a fixed codec.
 * - Self-delimiting: `measure` finds the size from the bytes, as a zero byte ends a C string.
 * - Bounded: the value takes whatever bytes it is given, as a string runs to the end of its field.
 *   Where it goes, a size must be given: a field's length, or a record's `sized` or `rest`.
 *
 * Where a codec is used decides what can be read and written: a field of a struct can only write a
 * value that fits its bytes, while a record, written in order, gives each value the size it takes.
 *
 * Its functions are plain functions, not methods: they may be called without `this`. Each gets the
 * DataView of a whole buffer, and the byte offset of the value in it.
 *
 * @template Out What reading gives
 * @template In What writing takes
 */
export interface Codec<Out, In = Out> {
  /** The size of every value, in bytes, for a fixed codec */
  readonly BYTE_LENGTH?: number | undefined
  /**
   * For a self-delimiting codec: the size of the value at `byteOffset`, or -1 if it does not end
   * before byte `end`. `searched` (at least `byteOffset`) is how far an earlier call looked for the
   * same value, which a scan may go on from. A fixed codec may have one too, to check its bytes
   * before they are read. It throws a `RecordError` for bytes that are not a value.
   */
  readonly measure?: CodecMeasure | undefined
  /** Read the value of `byteLength` bytes at `byteOffset` */
  readonly decode: CodecDecode<Out>
  /**
   * For a codec whose values vary in size: the size of `value`, checking that it can be written
   * (else throwing a `RecordError` with reason `"value"`)
   */
  readonly byteLengthOf?: ((value: In) => number) | undefined
  /**
   * Write `value` into the `byteLength` bytes at `byteOffset`, which are zero. For a fixed or
   * self-delimiting codec, `byteLength` is its own size for the value (`BYTE_LENGTH`, or what
   * `byteLengthOf` gave, which has checked the value). A bounded codec may be given another size,
   * where the place it goes has one, and throws a `RecordError` if the value does not fit it.
   */
  readonly encode?: CodecEncode<In> | undefined
  /** The value written where none is given. Without one, a fixed codec's bytes stay zero. */
  readonly default?: In | undefined
}

/** How a codec finds the size of a value: see `Codec` */
export type CodecMeasure = (
  dataView: DataView,
  byteOffset: number,
  end: number,
  searched: number,
) => number

/** How a codec reads a value: see `Codec` */
export type CodecDecode<Out> = (dataView: DataView, byteOffset: number, byteLength: number) => Out

/** How a codec writes a value: see `Codec` */
export type CodecEncode<In> = (
  dataView: DataView,
  byteOffset: number,
  value: In,
  byteLength: number,
) => void

/**
 * A fixed-size value type: its size in bytes, and how to read and write one value. It is a fixed
 * `Codec` whose values are copies (numbers, bigints, booleans).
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
export interface ScalarType<T> extends Codec<T> {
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
