/**
 * @file `toObject` and `assign`: copy values between a struct and an ordinary JavaScript object,
 *   recursively. They work on any struct, through its properties, and are no part of how its bytes
 *   are laid out or accessed.
 */

import { Struct } from "./core.ts"
import { type IS_SEQUENCE, isArrayView } from "./internals.ts"

type Primitive = string | number | bigint | boolean | symbol | null | undefined

/** To TypeScript, a typed array has all that a `Struct` does; this tells them apart */
type NotBytes<V> = V extends ArrayBufferView ? never : unknown

/** An array of any kind: its items are values, or structs */
type ArrayOfItems<Item> = Struct & { readonly length: number; item(index: number): Item }

/** A sequence of a library's: its items are found by going through them */
type Sequence<Item> = Struct & { readonly [IS_SEQUENCE]: true } & Iterable<Item>

/** The names of a struct's properties, without its methods */
type FieldName<V, K extends keyof V> = K extends keyof Struct
  ? never
  : V[K] extends (...args: never[]) => unknown
    ? never
    : K

/**
 * What `toObject` gives for a struct `V`: a plain object of the same members. The structs in it are
 * plain objects, its arrays are JavaScript arrays, and its bytes are a `Uint8Array` of their own.
 */
export type Plain<V> = V extends Primitive | ArrayBufferView
  ? V
  : V extends ArrayOfItems<infer Item>
    ? Plain<Item>[]
    : V extends Sequence<infer Item>
      ? Plain<Item>[]
      : V extends Struct
        ? { -readonly [K in keyof V as FieldName<V, K>]: Plain<V[K]> }
        : V

/**
 * What `assign` takes for a struct `V`: an object of any of its members. What `toObject` gives for
 * it is one, and so is another struct with the same members.
 */
export type Assignable<V> = V extends Primitive | ArrayBufferView
  ? V
  : V extends ArrayOfItems<infer Item>
    ? Iterable<Assignable<Item>> & { readonly length: number }
    : V extends Sequence<infer Item>
      ? Iterable<Assignable<Item>> & { readonly length: number }
      : V extends Struct
        ? { readonly [K in keyof V as FieldName<V, K>]?: Assignable<V[K]> | undefined }
        : V

/**
 * Copy a struct's values out into a plain object: the structs in it to plain objects, its arrays to
 * JavaScript arrays, and its bytes to a `Uint8Array` of their own. What it gives stays as it is
 * whatever happens to the struct's bytes, and can be spread, logged, or cloned, which a struct
 * cannot, since its properties are on its prototype.
 *
 * It has every property the struct's class has a getter for: its fields, and any getter that a
 * class extending one from `defineStruct` adds.
 *
 * @example
 *   class Point extends defineStruct({ x: f32(0), y: f32(4) }) {}
 *   toObject(new Point(bytes)) // { x: 0.5, y: 2 }
 */
export function toObject<V extends Struct>(struct: V & NotBytes<V>): Plain<V>
export function toObject(struct: Struct): unknown {
  if (!(struct instanceof Struct)) throw new TypeError("Expected a struct")
  return copyOut(struct)
}

/**
 * Copy values from an object into a struct, recursively: the reverse of `toObject`. Members that
 * `values` leaves out, or gives as `undefined`, stay as they are. It gives back the struct.
 *
 * The struct's layout does not change, so arrays and bytes must have the length they have in the
 * struct. Members that cannot be set, such as computed ones, are skipped.
 *
 * If it throws, the members before the one at fault have been written.
 *
 * @example
 *   class Point extends defineStruct({ x: f32(0), y: f32(4) }) {}
 *   assign(new Point({ byteLength: 8 }), { x: 0.5, y: 2 })
 *
 * @throws {TypeError} If `values` has a member the struct does not, or one of another kind
 * @throws {RangeError} If an array or bytes do not have the length of the struct's, or an optional
 *   member is given that the struct does not have
 */
export function assign<V extends Struct>(
  struct: V & NotBytes<V>,
  values: NoInfer<Assignable<V>>,
): V {
  if (!(struct instanceof Struct)) throw new TypeError("Expected a struct")
  copyInto(struct, values, "")
  return struct
}

const accessorsOfClasses = new WeakMap<object, ReadonlyMap<string, PropertyDescriptor>>()

/** The accessors of a struct's properties, by name, in the order they were defined */
function accessorsOf(struct: Struct): ReadonlyMap<string, PropertyDescriptor> {
  const prototype = Object.getPrototypeOf(struct) as object
  let accessors = accessorsOfClasses.get(prototype)
  if (accessors === undefined) {
    accessors = findAccessors(prototype)
    accessorsOfClasses.set(prototype, accessors)
  }
  return accessors
}

function findAccessors(prototype: object): Map<string, PropertyDescriptor> {
  // A view's are all on one prototype, but a class that extends one from defineStruct can add its own
  const prototypes: object[] = []
  let p: object | null = prototype
  for (; p !== null && p !== Struct.prototype; p = Object.getPrototypeOf(p)) prototypes.unshift(p)
  const accessors = new Map<string, PropertyDescriptor>()
  for (const owner of prototypes) {
    for (const name of Object.getOwnPropertyNames(owner)) {
      const descriptor = Object.getOwnPropertyDescriptor(owner, name)!
      if ("get" in descriptor) accessors.set(name, descriptor)
    }
  }
  return accessors
}

/** The members of an object, by name */
type Named = Record<string, unknown>

const DATA = { enumerable: true, configurable: true, writable: true } as const

function copyOut(value: unknown): unknown {
  if (value instanceof DataView) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    return new DataView(bytes.slice().buffer)
  }
  if (ArrayBuffer.isView(value)) return (value as Uint8Array).slice()
  if (!(value instanceof Struct)) return value
  if (isArrayView(value)) return Array.from(value as Struct & Iterable<unknown>, copyOut)
  const fields = value as unknown as Named
  const copy: Named = {}
  for (const name of accessorsOf(value).keys()) {
    const member = copyOut(fields[name])
    // A member like any other, where assignment would set the prototype
    if (name === "__proto__") Object.defineProperty(copy, name, { ...DATA, value: member })
    else copy[name] = member
  }
  return copy
}

/**
 * Copy `values` into a struct
 *
 * @param path Where the struct is, for messages, such as `"points.2."`
 */
function copyInto(struct: Struct, values: unknown, path: string): void {
  if (typeof values !== "object" || values === null) {
    const kind = isArrayView(struct) ? "an array" : "an object"
    throw new TypeError(`${path === "" ? "The values" : path.slice(0, -1)} must be ${kind}`)
  }
  if (isArrayView(struct)) {
    copyItems(struct as unknown as Items, values, path)
    return
  }
  const accessors = accessorsOf(struct)
  // Another struct's members are not its own keys
  const given = values instanceof Struct ? accessorsOf(values).keys() : Object.keys(values)
  for (const name of given) {
    if (!accessors.has(name)) throw new TypeError(`${path}${name} is not a member of the struct`)
  }
  const target = struct as unknown as Named
  // In the struct's order, so that a length is written before the array it gives the length of
  for (const [name, accessor] of accessors) {
    // An own property, or one of a struct: not one that every object has, such as "constructor"
    if (!(values instanceof Struct) && !Object.hasOwn(values, name)) continue
    const value = (values as Named)[name]
    if (value === undefined) continue
    if (accessor.set !== undefined) {
      target[name] = value
      continue
    }
    const current = target[name]
    if (copyInPlace(current, value, path + name)) continue
    if (current === undefined) {
      throw new RangeError(`${path}${name} is not in this struct`)
    }
  }
}

/** An array or a sequence, as `assign` writes one: only one whose items can be set has `set` */
type Items = Iterable<unknown> & ({} | SettableItems)
interface SettableItems {
  readonly length: number
  setItem(index: number, value: unknown): void
  set(source: unknown): void
}

function copyItems(items: Items, values: object, path: string): void {
  const source = values as Iterable<unknown> & { readonly length: number }
  const where = path === "" ? "The array" : path.slice(0, -1)
  if (typeof source.length !== "number" || typeof source[Symbol.iterator] !== "function") {
    throw new TypeError(`${where} must be an array`)
  }
  if ("setItem" in items) {
    checkLength(items.length, source.length, "items", where)
    items.set(source)
    return
  }
  // Items that cannot be set can still be changed in place, if they are structs or bytes. Those of a
  // sequence are found once, before any is written.
  const targets = [...items]
  checkLength(targets.length, source.length, "items", where)
  let i = 0
  for (const value of source) {
    copyInPlace(targets[i], value, `${path}${i}`)
    i += 1
  }
}

/**
 * Copy into what a member or an item reads as
 *
 * @returns Whether it is something to copy into: a struct, an array, or bytes
 */
function copyInPlace(target: unknown, value: unknown, where: string): boolean {
  if (target instanceof Struct) copyInto(target, value, `${where}.`)
  else if (ArrayBuffer.isView(target) && !(target instanceof DataView)) {
    copyBytes(target as Uint8Array, value, where)
  } else return false
  return true
}

function copyBytes(target: Uint8Array, value: unknown, where: string): void {
  if (!ArrayBuffer.isView(value) || value instanceof DataView) {
    throw new TypeError(`${where} must be a typed array`)
  }
  checkLength(target.length, (value as Uint8Array).length, "bytes", where)
  target.set(value as Uint8Array)
}

function checkLength(length: number, given: number, unit: string, where: string): void {
  if (given !== length) {
    throw new RangeError(`${where} has ${length} ${unit} in this struct, but is given ${given}`)
  }
}
