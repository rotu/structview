/**
 * @file From a plan and some bytes to a frame, which says where everything is in those bytes.
 *   Nothing here says what a struct or an array becomes: that is an interpretation's
 *   (library-interpret.ts). The fields that the library places come first, and then a struct's
 *   `onLayout` hook places the others, through `FieldPlace`. Making a struct is the same walk: what
 *   `alloc` is given stands in for the bytes, so a field has a value once it has a place, whichever
 *   of the two it is.
 */

import {
  fixedSizeOf,
  sizeOf,
  takesParams,
  takesRest,
  type ArrayOptions,
  type ArrayPlan,
  type BasicPlan,
  type Entry,
  type Hook,
  type Plan,
  type StructPlan,
} from "./library-plan.ts"
import { encodeValue } from "./library-values.ts"

/**
 * A struct or an array in some bytes. An interpretation can keep one, to give back to the members
 * and items it was given; where it is in the bytes is all it needs to know of one.
 */
export class Frame {
  /** @internal */
  readonly plan: StructPlan | ArrayPlan
  readonly dataView: DataView
  /** Where it starts in the DataView */
  readonly byteOffset: number
  /** Until everything in a struct has its place, the most that it can be */
  byteLength: number
  /** @internal Number of items */
  readonly count: number
  /** @internal Bytes from one item to the next, if it is the same for each; else 0 */
  readonly stride: number
  /** @internal Where each field or item starts in it, if that depends on the bytes */
  readonly offsets: number[] | undefined
  /** @internal Each field's size, or -1 for one that is not there, or has no place yet */
  readonly sizes: number[] | undefined
  /** @internal What a hook says of the arrays that are an array's items */
  readonly items: ArrayOptions | undefined
  /** @internal The frames of the structs and arrays in a struct */
  children: (Frame | undefined)[] | undefined
  /** @internal What a hook has read of each field: the view keeps to it, as the layout does */
  values: unknown[] | undefined

  constructor(
    plan: StructPlan | ArrayPlan,
    dataView: DataView,
    byteOffset: number,
    byteLength: number,
    count = 0,
    stride = 0,
    offsets?: number[],
    sizes?: number[],
    items?: ArrayOptions,
  ) {
    this.plan = plan
    this.dataView = dataView
    this.byteOffset = byteOffset
    this.byteLength = byteLength
    this.count = count
    this.stride = stride
    this.offsets = offsets
    this.sizes = sizes
    this.items = items
    this.children = undefined
    this.values = undefined
  }
}

/** What a struct is being made from, in place of the bytes that are not there yet */
export interface Filling {
  /** Its read-only fields and what is in it is made from, by name; for an array, a list of that */
  readonly params: unknown
  /** What to write once there are bytes. Shared by everything in the struct. */
  readonly writes: { readonly start: number; readonly bytes: Uint8Array }[]
}

/**
 * Where everything in a struct or an array is, which starts at `start` in the DataView and is given
 * `space` bytes
 *
 * @throws {RangeError} If it needs more than that, or a size or an offset that a hook gives is not
 *   a non-negative integer
 */
export function frameOf(
  plan: Plan,
  dataView: DataView,
  start: number,
  space: number,
  filling?: Filling,
  options?: ArrayOptions,
): Frame {
  if (plan.kind === "struct") return structFrame(plan, dataView, start, space, filling)
  return arrayFrame(plan as ArrayPlan, dataView, start, space, filling, options)
}

function structFrame(
  plan: StructPlan,
  dataView: DataView,
  start: number,
  space: number,
  outer: Filling | undefined,
): Frame {
  const { entries, onLayout, fixedSize } = plan
  if (fixedSize !== undefined && space < fixedSize) throwTooShort(plan.path, fixedSize, space)
  if (onLayout === undefined && outer === undefined) {
    return new Frame(plan, dataView, start, fixedSize!)
  }
  const filling = outer && fillingOf(plan, outer)
  const offsets: number[] = []
  const sizes: number[] = []
  const frame = new Frame(plan, dataView, start, space, 0, 0, offsets, sizes)
  frame.children = []
  frame.values = []
  for (const e of entries) {
    offsets.push(-1)
    sizes.push(-1)
    if (e.at !== undefined) placeField(frame, filling, e, e.at)
  }
  const size = onLayout === undefined ? fixedSize! : runLayout(frame, filling, onLayout)
  if (space < size) throwTooShort(plan.path, size, space)
  for (const [i, e] of entries.entries()) {
    if (size < offsets[i]! + sizes[i]!) {
      throw new RangeError(
        `${plan.path}.${e.name} ends at ${offsets[i]! + sizes[i]!}, but ${plan.path} at ${size}`,
      )
    }
    if (sizes[i]! < 0 && (filling?.params as Params | undefined)?.[e.name] !== undefined) {
      throw new RangeError(`${plan.path}.${e.name} is given, but it is not in the struct`)
    }
  }
  frame.byteLength = size
  return frame
}

/** @param given The size of its place, if that does not follow from its type */
function placeField(
  struct: Frame,
  filling: Filling | undefined,
  e: Entry,
  at: number,
  given?: number,
  options?: ArrayOptions,
): void {
  const { dataView, byteOffset, byteLength, plan } = struct
  const left = byteLength - at
  let size = given ?? fixedSizeOf(e.plan, options) ?? 0
  if (left < size) throwTooShort(`${plan.path}.${e.name}`, size, Math.max(left, 0))
  if (e.plan.kind === "basic") {
    if (filling !== undefined) fill(struct, e, e.plan, byteOffset + at, size, filling)
  } else {
    const own = filling && fillingFor(filling, e.name)
    const child = frameOf(e.plan, dataView, byteOffset + at, given ?? left, own, options)
    size = child.byteLength
    // It must fill the place that it is given
    if (given !== undefined && size !== given) {
      throw new RangeError(`${plan.path}.${e.name} is ${size} bytes, but its place is ${given}`)
    }
    struct.children![e.index] = child
  }
  struct.offsets![e.index] = at
  struct.sizes![e.index] = size
}

function arrayFrame(
  plan: ArrayPlan,
  dataView: DataView,
  start: number,
  space: number,
  filling: Filling | undefined,
  options: ArrayOptions = {},
): Frame {
  const { item, path } = plan
  const { length = plan.length, of } = options
  // For a struct that is being made, which has no bytes to give it an end
  if (length === undefined && space === Infinity) throwNoSpace(path)
  const least = fixedSizeOf(item, of)
  const stride = options.stride ?? plan.stride ?? least
  const own = plan.needsParams ? filling : undefined
  if (stride !== undefined) {
    if (stride < Math.max(least ?? 1, 1)) {
      throw new RangeError(`The stride of ${path} must be at least ${least || 1}, not ${stride}`)
    }
    const count = length ?? Math.floor(space / stride)
    const size = count * stride
    if (space < size) throwTooShort(path, size, space)
    if (length === undefined && size !== space) {
      throw new RangeError(`${path} is ${space} bytes, not a whole number of items of ${stride}`)
    }
    for (let i = 0; own !== undefined && i < count; i++) {
      frameOf(item, dataView, start + i * stride, stride, fillingFor(own, i), of)
    }
    if (own !== undefined) checkCount(plan, own, count)
    return new Frame(plan, dataView, start, size, count, stride, undefined, undefined, of)
  }
  // The items' sizes vary: go through them all
  const offsets: number[] = []
  let at = 0
  while (length === undefined ? at < space : offsets.length < length) {
    const params = own && fillingFor(own, offsets.length)
    const { byteLength } = frameOf(item, dataView, start + at, space - at, params, of)
    if (byteLength === 0) throw new RangeError(`An item of ${path} takes no bytes`)
    offsets.push(at)
    at += byteLength
  }
  if (own !== undefined) checkCount(plan, own, offsets.length)
  return new Frame(plan, dataView, start, at, offsets.length, 0, offsets, undefined, of)
}

/** Where a field starts in the DataView */
export function startIn({ byteOffset, offsets }: Frame, e: Entry): number {
  return byteOffset + (offsets === undefined ? e.at! : offsets[e.index]!)
}

/** A field's size, or -1 for one that is not there */
export function sizeIn({ sizes }: Frame, e: Entry): number {
  return sizes === undefined ? e.plan.fixedSize! : sizes[e.index]!
}

/** The frame of a field that is a struct or an array, and is there */
export function fieldFrame(struct: Frame, e: Entry): Frame {
  return (
    struct.children?.[e.index] ??
    frameOf(e.plan, struct.dataView, startIn(struct, e), sizeIn(struct, e))
  )
}

/** Where item `index` of an array starts in the DataView */
export function itemStart({ byteOffset, offsets, stride }: Frame, index: number): number {
  return byteOffset + (offsets === undefined ? index * stride : offsets[index]!)
}

/** The frame of an item that is a struct or an array */
export function itemFrame(array: Frame, index: number): Frame {
  const { plan, dataView, byteLength, stride, offsets, items } = array
  const space = stride === 0 ? byteLength - offsets![index]! : stride
  const { item } = plan as ArrayPlan
  return frameOf(item, dataView, itemStart(array, index), space, undefined, items)
}

// ---------------------------------------------------------------------------------------------
// What an `onLayout` hook is given

/** Have a struct's hook place the fields that the library does not, and say where it ends */
function runLayout(struct: Frame, filling: Filling | undefined, { name, run }: Hook): number {
  const { path, entries } = struct.plan as StructPlan
  const given = run(new Context(struct, { filling })) as { readonly end?: unknown } | undefined
  if (typeof given?.end !== "number") {
    throw new TypeError(
      `The hook ${name} must give where ${path} ends, as { end: 8 }, not ${JSON.stringify(given)}`,
    )
  }
  const missing = entries.find((e) => !e.optional && sizeIn(struct, e) < 0)
  if (missing) throw new TypeError(`The hook ${name} must place ${path}.${missing.name}`)
  return sizeOf(given.end, `The end of ${path}`)
}

/** For a struct whose hook is placing its fields: what it is made from, if it is being made */
interface Placing {
  readonly filling: Filling | undefined
}
type Fields = { readonly [name: string]: FieldPlace | undefined }

/** What a hook is given. A class, since V8 is slow to make an object literal with a getter. */
class Context {
  readonly fields: Fields
  readonly #struct: Frame

  constructor(struct: Frame, placing: Placing) {
    this.fields = fieldsOf(struct, placing)
    this.#struct = struct
  }

  /** The size of the space that the struct is given */
  get space(): number {
    const { byteLength, plan } = this.#struct
    return byteLength === Infinity ? throwNoSpace(plan.path) : byteLength
  }
}

/** The fields of a struct, as a hook is given them */
function fieldsOf(struct: Frame, placing?: Placing): Fields {
  const fields = Object.create(null) as Record<string, FieldPlace | undefined>
  for (const e of (struct.plan as StructPlan).entries) {
    // One that is for the hook to place is there for that, though it has no size yet
    const isThere = placing !== undefined || 0 <= sizeIn(struct, e)
    fields[e.name] = isThere ? new FieldPlace(struct, e, placing) : undefined
  }
  return fields
}

/**
 * A field, as an `onLayout` hook is given it: where it is, and what it holds; and for one that the
 * library leaves to the hook, `place`
 */
class FieldPlace {
  readonly #struct: Frame
  readonly #entry: Entry
  readonly #placing: Placing | undefined

  constructor(struct: Frame, entry: Entry, placing: Placing | undefined) {
    this.#struct = struct
    this.#entry = entry
    this.#placing = placing
  }

  /** Where it starts, from the start of its struct */
  get at(): number {
    const struct = this.#placed()
    return startIn(struct, this.#entry) - struct.byteOffset
  }

  /** Where it ends */
  get end(): number {
    return this.at + sizeIn(this.#struct, this.#entry)
  }

  /** What it holds. Only one that nothing can change later has one: the layout is settled by it. */
  get value(): unknown {
    const struct = this.#placed()
    const { plan, index, isStatic } = this.#entry
    if (plan.kind !== "basic") {
      const what = plan.kind === "array" ? "an array" : "a struct"
      throw new TypeError(`${this.#path} is ${what}, not a value`)
    }
    if (!isStatic && plan.fixed === undefined) {
      throw new TypeError(
        `The layout of ${struct.plan.path} depends on ${this.#path}, so that must say "readonly": true`,
      )
    }
    struct.values ??= []
    return (struct.values[index] ??= plan.type.read(
      struct.dataView,
      startIn(struct, this.#entry),
      sizeIn(struct, this.#entry),
    ))
  }

  /** The fields of a struct, by name: `undefined` for an optional one that is not there */
  get fields(): Fields {
    const struct = this.#placed()
    if (this.#entry.plan.kind !== "struct") throw new TypeError(`${this.#path} has no fields`)
    struct.children ??= []
    return fieldsOf((struct.children[this.#entry.index] ??= fieldFrame(struct, this.#entry)))
  }

  /** Say where it is */
  place(
    options: ArrayOptions & {
      readonly at: number
      readonly size?: number
      readonly to?: number
    },
  ): this {
    const struct = this.#struct
    const e = this.#entry
    if (this.#placing === undefined || 0 <= sizeIn(struct, e)) {
      throw new TypeError(`${this.#path} has a place already`)
    }
    const at = this.#number(options.at, "offset")
    const { to, size = to === undefined ? to : this.#number(to - at, "size") } = options
    if (size !== undefined) this.#number(size, "size")
    for (let o: ArrayOptions | undefined = options; o !== undefined; o = o.of) {
      if (o.length !== undefined) this.#number(o.length, "length")
      if (o.stride !== undefined) this.#number(o.stride, "stride")
    }
    if (size === undefined && takesRest(e.plan, options)) {
      throw new TypeError(
        `${this.#path} would take the rest of the space: give it a size, or "to", which can be the space of its struct`,
      )
    }
    placeField(struct, this.#placing.filling, e, at, size, options)
    return this
  }

  get #path(): string {
    return `${this.#struct.plan.path}.${this.#entry.name}`
  }

  #placed(): Frame {
    if (0 <= sizeIn(this.#struct, this.#entry)) return this.#struct
    throw new TypeError(`${this.#path} has no place yet`)
  }

  /** A size or a position. The text of an error takes longer to make than all the rest. */
  #number(value: number, name: string): number {
    if (Number.isSafeInteger(value) && 0 <= value) return value
    return sizeOf(value, `The ${name} of ${this.#path}`)
  }
}

// ---------------------------------------------------------------------------------------------
// Making a struct

type Params = { readonly [key: PropertyKey]: unknown }

/** Note what a field is to hold, if `alloc` is given that or the library says */
function fill(
  struct: Frame,
  { name, index, isStatic }: Entry,
  { type, fixed }: BasicPlan,
  start: number,
  size: number,
  { params, writes }: Filling,
): void {
  const value = isStatic ? (params as Params)[name] : undefined
  if (isStatic && value === undefined) throw new TypeError(`${struct.plan.path} needs ${name}`)
  const bytes = isStatic ? encodeValue(type, value, size, `${struct.plan.path}.${name}`) : fixed
  if (bytes === undefined) return
  writes.push({ start, bytes })
  // What reading it will give
  struct.values![index] = type.read(new DataView(bytes.buffer, bytes.byteOffset, size), 0, size)
}

/** What a field or an item is made from. That it is there is checked by what takes it. */
function fillingFor({ params, writes }: Filling, key: string | number): Filling {
  return { params: (params as Params | undefined)?.[key], writes }
}

/** What a struct is made from, checked against what it takes */
function fillingOf(plan: StructPlan, { params = {}, writes }: Filling): Filling {
  if (typeof params !== "object" || params === null) {
    throw new TypeError(`What ${plan.path} is made from is not an object`)
  }
  for (const name of Object.keys(params)) {
    if (plan.entries.some((e) => e.name === name && takesParams(e))) continue
    throw new TypeError(`${plan.path} does not take ${name}`)
  }
  return { params, writes }
}

function checkCount({ path }: ArrayPlan, { params }: Filling, count: number): void {
  if (Array.isArray(params) && params.length === count) return
  throw new RangeError(
    `${path} has ${count} items, so it needs a list of what as many are made from`,
  )
}

function throwNoSpace(what: string): never {
  throw new RangeError(`${what} takes all the space there is: give alloc the size of the struct`)
}

function throwTooShort(what: string, needed: number, available: number): never {
  throw new RangeError(`${what} needs ${needed} bytes, but only ${available} are left`)
}
