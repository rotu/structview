/**
 * @file The walk: from a library and an environment to a plan of where everything is, and from a
 *   plan and some bytes to a frame, which says where everything is in those bytes. Nothing here
 *   says what a struct or an array becomes: that is an interpretation's (library-interpret.ts). A
 *   named type has a scope of its own, the values its static fields have in the bytes, which the
 *   sizes and offsets in it read. A struct written in place shares the scope around it.
 */

import type {
  ArrayDeclaration,
  BaseDeclaration,
  BasicDeclaration,
  BasicType,
  Environment,
  ExpectationType,
  FieldDeclaration,
  Library,
  StructDeclaration,
  TypeDeclaration,
  TypeRef,
  Value,
} from "./library.ts"

/** The values read so far that sizes and offsets read, by slot */
type Scope = unknown[]
/** Works a size or an offset out. `space` is the space its struct is given. */
type Evaluate = (scope: Scope, space: number) => number

/** A type that the environment reads and writes */
export interface BasicPlan {
  readonly kind: "basic"
  readonly type: BasicType
  readonly readOnly: boolean
  readonly fixedSize: number | undefined
  readonly minSize: number
  /** Whether it takes all the space it is given */
  readonly takesRest: boolean
}

/** A member of a struct, placed */
export interface Entry {
  readonly name: string
  readonly index: number
  /** Its path from the start of the named struct, for messages and references */
  readonly path: string
  readonly plan: Plan
  readonly optional: boolean
  readonly readOnly: boolean
  readonly offset: Evaluate | undefined
  readonly size: Evaluate | undefined
  /** Where it starts, and its size, if they are the same whatever the bytes */
  readonly constOffset: number | undefined
  readonly constSize: number | undefined
  /** Where its value, start, and end are kept in the scope, if a size or an offset reads them */
  slot: number | undefined
  startSlot: number | undefined
  endSlot: number | undefined
}

export interface StructPlan {
  readonly kind: "struct"
  /** Whether it has a scope of its own */
  readonly named: boolean
  readonly path: string
  readonly entries: readonly Entry[]
  readonly size: Evaluate | undefined
  /** The members placed before its size can be worked out */
  readonly sizeAfter: number
  readonly fixedSize: number | undefined
  readonly minSize: number
  readonly takesRest: boolean
  /** Whether where it starts says where everything in it is, so that a frame needs no more */
  simple: boolean
}

export interface ArrayPlan {
  readonly kind: "array"
  readonly named: boolean
  readonly path: string
  readonly item: Plan
  readonly length: Evaluate | undefined
  readonly stride: Evaluate | undefined
  readonly fixedSize: number | undefined
  readonly minSize: number
  readonly takesRest: boolean
}

export type Plan = BasicPlan | StructPlan | ArrayPlan

/**
 * A struct or an array in some bytes. An interpretation can keep one, to give back to the members
 * and items it was given; where it is in the bytes is all it needs to know of one.
 */
export class Frame {
  readonly dataView: DataView
  /** Where it starts in the DataView */
  readonly byteOffset: number
  readonly byteLength: number
  /** @internal The scope it is in, or its own */
  readonly scope: Scope
  /** @internal Where each member or item starts in it, if that depends on the bytes */
  readonly offsets: readonly number[] | undefined
  /** @internal Each member's size, or -1 for an optional one that is not there */
  readonly sizes: readonly number[] | undefined
  /** @internal The frames of the structs and arrays in a struct */
  readonly children: readonly (Frame | undefined)[] | undefined
  /** @internal Number of items */
  readonly count: number
  /** @internal Bytes from one item to the next, if it is the same for each; else 0 */
  readonly stride: number

  constructor(
    dataView: DataView,
    byteOffset: number,
    byteLength: number,
    scope: Scope,
    offsets: readonly number[] | undefined,
    sizes: readonly number[] | undefined,
    children: readonly (Frame | undefined)[] | undefined,
    count: number,
    stride: number,
  ) {
    this.dataView = dataView
    this.byteOffset = byteOffset
    this.byteLength = byteLength
    this.scope = scope
    this.offsets = offsets
    this.sizes = sizes
    this.children = children
    this.count = count
    this.stride = stride
  }
}

// ---------------------------------------------------------------------------------------------
// From a library to a plan

/** The names of a scope, while the type it belongs to is planned */
interface Names {
  /** What is placed so far, by path */
  readonly entries: Map<string, Entry>
  slots: number
}

/**
 * Plan every type of a library
 *
 * @throws {TypeError} If the library uses what it does not declare, a size or an offset reads what
 *   is not placed before it, a type contains itself, or the environment lacks something
 */
export function planLibrary(library: Library, environment: Environment): Map<string, Plan> {
  return new Planner(library, environment).all()
}

class Planner {
  readonly library: Library
  readonly environment: Environment
  readonly plans = new Map<string, Plan>()
  /** The named types being planned, each in the one before it */
  readonly open: string[] = []

  constructor(library: Library, environment: Environment) {
    this.library = library
    this.environment = environment
  }

  all(): Map<string, Plan> {
    for (const name of Object.keys(this.library.calcs ?? {})) this.calc(name)
    for (const name of Object.keys(this.library.types)) this.named(name)
    return this.plans
  }

  named(name: string): Plan {
    const known = this.plans.get(name)
    if (known !== undefined) return known
    if (!Object.hasOwn(this.library.types, name)) {
      throw new TypeError(`The library has no type ${name}`)
    }
    if (this.open.includes(name)) {
      throw new TypeError(
        `${name} contains itself, which is not supported: ${[...this.open, name].join(" > ")}`,
      )
    }
    this.open.push(name)
    const names: Names = { entries: new Map(), slots: 0 }
    const plan = this.declared(this.library.types[name]!, name, names, "")
    finish(plan)
    this.open.pop()
    this.plans.set(name, plan)
    return plan
  }

  /** The plan of a type where it is used: by name, or written in place there */
  type(ref: TypeRef, names: Names, path: string): Plan {
    return typeof ref === "string" ? this.named(ref) : this.declared(ref, undefined, names, path)
  }

  /** @param name The type's name, if it has one: what is written in place has none */
  declared(type: TypeDeclaration, name: string | undefined, names: Names, path: string): Plan {
    if ("fields" in type) return this.struct(type, name, names, path)
    if ("array" in type) return this.array(type, name, names, path)
    if ("base" in type) return this.withBase(type, name, names, path)
    return this.basic(type, name, path)
  }

  where(name: string | undefined, path: string): string {
    return path === "" ? (name ?? "The type") : `${this.open.at(-1) ?? ""}.${path}`
  }

  basic(type: BasicDeclaration, name: string | undefined, path: string): BasicPlan {
    if (name === undefined) {
      throw new TypeError(
        `${this.where(name, path)}: a basic type is declared by name, since the environment gives it by name`,
      )
    }
    const given = this.environment.types[name] as BasicType | undefined
    if (typeof given?.read !== "function") {
      throw new TypeError(`The environment has no basic type ${name}`)
    }
    if (given.size !== type.size) {
      const size = (n: number | undefined) => (n === undefined ? "no fixed size" : `${n} bytes`)
      throw new TypeError(
        `${name} has ${size(type.size)} in the library, but ${size(given.size)} in the environment`,
      )
    }
    return {
      kind: "basic",
      type: given,
      readOnly: typeof given.write !== "function",
      fixedSize: type.size,
      minSize: type.size ?? 0,
      takesRest: type.size === undefined,
    }
  }

  withBase(type: BaseDeclaration, name: string | undefined, names: Names, path: string): Plan {
    const base = this.type(type.base, names, path)
    let computed = false
    if (!("value" in type)) {
      const given =
        name === undefined
          ? undefined
          : (this.environment.types[name] as ExpectationType | undefined)
      computed = typeof given?.value === "function"
      if (!computed && typeof given?.accepts !== "function") {
        throw new TypeError(
          `${this.where(name, path)} has a base and no value, so the environment must say what it expects, by its name`,
        )
      }
    }
    // It is laid out and read as its base
    if (base.kind === "basic") {
      return { ...base, readOnly: base.readOnly || "value" in type || computed }
    }
    if ("value" in type || computed) {
      throw new TypeError(`${this.where(name, path)} expects a value of a struct or an array`)
    }
    return base
  }

  array(type: ArrayDeclaration, name: string | undefined, names: Names, path: string): ArrayPlan {
    const what = this.where(name, path)
    // The fields of an item written in place have a value for each item, so nothing refers to them
    const inner: Names = { entries: new Map(names.entries), slots: names.slots }
    const before = inner.slots
    const item = this.type(type.array, inner, path === "" ? "[]" : `${path}[]`)
    names.slots += inner.slots - before
    if (item.kind === "basic" && item.fixedSize === undefined) {
      throw new TypeError(`The items of ${what} must have a size`)
    }
    const size = item.fixedSize
    if (size === 0) throw new TypeError(`The items of ${what} take no bytes`)
    if (typeof type.stride === "number" && type.stride < Math.max(size ?? item.minSize, 1)) {
      throw new RangeError(`The stride of ${what} must be at least its items' size`)
    }
    const stride = type.stride ?? size
    return {
      kind: "array",
      named: name !== undefined,
      path: what,
      item,
      length: this.value(type.length, names, `The length of ${what}`, undefined),
      stride: this.value(stride, names, `The stride of ${what}`, undefined),
      fixedSize:
        typeof type.length === "number" && typeof stride === "number"
          ? type.length * stride
          : undefined,
      minSize:
        typeof type.length === "number"
          ? type.length * (typeof stride === "number" ? stride : item.minSize)
          : 0,
      takesRest: type.length === undefined,
    }
  }

  struct(
    type: StructDeclaration,
    name: string | undefined,
    names: Names,
    path: string,
  ): StructPlan {
    const what = this.where(name, path)
    const prefix = path === "" ? "" : `${path}.`
    const entries: Entry[] = []
    const own = new Map<string, Entry>()
    let cursor: number | undefined = 0
    let least = 0
    let minSize = 0
    let extent: number | undefined = 0
    let before: Entry | undefined
    for (const field of type.fields) {
      const e = this.entry(field, entries.length, names, prefix, own, before, cursor)
      if (own.has(e.name)) throw new TypeError(`${what} has two fields named ${e.name}`)
      entries.push(e)
      own.set(e.name, e)
      names.entries.set(e.path, e)
      const size = e.optional ? undefined : e.constSize
      cursor = e.constOffset === undefined || size === undefined ? undefined : e.constOffset + size
      least = (e.constOffset ?? (e.offset === undefined ? least : 0)) + this.leastSize(field, e)
      if (!e.optional) minSize = Math.max(minSize, least)
      extent = extent === undefined || cursor === undefined ? undefined : Math.max(extent, cursor)
      before = e
    }
    const reads: Entry[] = []
    const size = this.value(type.size, names, `The size of ${what}`, own, reads)
    const fixed = typeof type.size === "number" ? type.size : undefined
    if (fixed !== undefined && fixed < minSize) {
      throw new RangeError(`The members of ${what} need ${minSize} bytes, but its size is ${fixed}`)
    }
    return {
      kind: "struct",
      named: name !== undefined,
      path: what,
      entries,
      size,
      sizeAfter: Math.max(
        0,
        ...reads.map((r) => entries.findIndex((e) => `${r.path}.`.startsWith(`${e.path}.`)) + 1),
      ),
      fixedSize: type.size === undefined ? extent : fixed,
      minSize: fixed ?? minSize,
      takesRest:
        type.size === undefined &&
        entries.some((e) => e.size === undefined && e.plan.takesRest && !e.optional),
      simple: false,
    }
  }

  /** The least a member takes, for whether an optional one is there */
  leastSize(field: FieldDeclaration, e: Entry): number {
    return typeof field.size === "number" ? field.size : e.plan.minSize
  }

  entry(
    field: FieldDeclaration,
    index: number,
    names: Names,
    prefix: string,
    own: ReadonlyMap<string, Entry>,
    before: Entry | undefined,
    cursor: number | undefined,
  ): Entry {
    const path = prefix + field.name
    const what = this.where(undefined, path)
    // Before its type is planned, so that they cannot read what is in it
    const offset = this.value(field.at, names, `The offset of ${what}`, own)
    const size = this.value(field.size, names, `The size of ${what}`, own)
    const plan = this.type(field.type, names, path)
    const role = field.role as string | undefined
    if (role !== undefined && role !== "static") throw new TypeError(`${what} has a role ${role}`)
    if (role === "static" && plan.kind !== "basic") {
      throw new TypeError(`${what} is static, so it must be of a basic type`)
    }
    if (plan.fixedSize !== undefined && field.size !== undefined && plan.kind === "basic") {
      throw new TypeError(`${what} is given a size, but its type has one`)
    }
    const optional = field.optional === true
    if (before?.optional && !optional && field.at === undefined) {
      throw new TypeError(`${what} follows an optional member, so it must be optional too`)
    }
    if (
      field.at === undefined &&
      before !== undefined &&
      before.size === undefined &&
      before.plan.takesRest
    ) {
      throw new TypeError(`${what} follows ${before.path}, which takes the rest of the space`)
    }
    const constSize = typeof field.size === "number" ? field.size : plan.fixedSize
    return {
      name: field.name,
      index,
      path,
      plan,
      optional,
      readOnly: role === "static" || plan.kind !== "basic" || plan.readOnly,
      offset,
      size,
      constOffset:
        field.at === undefined ? cursor : typeof field.at === "number" ? field.at : undefined,
      constSize: field.size === undefined || typeof field.size === "number" ? constSize : undefined,
      slot: undefined,
      startSlot: undefined,
      endSlot: undefined,
    }
  }

  calc(name: string): (...args: number[]) => number {
    const declared = this.library.calcs
    if (declared === undefined || !Object.hasOwn(declared, name)) {
      throw new TypeError(`The library has no calc ${name}`)
    }
    const fn = this.environment.calcs?.[name]
    if (typeof fn !== "function") throw new TypeError(`The environment has no calc ${name}`)
    return fn
  }

  /**
   * What works a size or an offset out
   *
   * @param own The members of the struct it is in placed so far, for positions
   * @param reads Where to add the fields and members it reads
   */
  value(
    value: Value | undefined,
    names: Names,
    what: string,
    own: ReadonlyMap<string, Entry> | undefined,
    reads: Entry[] = [],
  ): Evaluate | undefined {
    if (value === undefined) return undefined
    const read = this.input(value, names, what, own, reads)
    return (scope, space) => sizeOf(read(scope, space), what)
  }

  input(
    value: Value,
    names: Names,
    what: string,
    own: ReadonlyMap<string, Entry> | undefined,
    reads: Entry[],
  ): (scope: Scope, space: number) => unknown {
    if (typeof value === "number") {
      sizeOf(value, what)
      return () => value
    }
    if ("ref" in value) {
      const e = names.entries.get(value.ref)
      if (e === undefined) {
        throw new TypeError(`${what} reads ${value.ref}, which is not a field placed before it`)
      }
      // It has a value for each item, but the items share a scope
      if (value.ref.includes("[]")) {
        throw new TypeError(
          `${what} reads ${value.ref}, a field of an array's item written in place: give the item's type a name`,
        )
      }
      // Its value must not change once the layout is resolved
      if (e.plan.kind !== "basic" || !e.readOnly) {
        throw new TypeError(`${what} reads ${value.ref}, which is not a static field`)
      }
      reads.push(e)
      const slot = (e.slot ??= names.slots++)
      return (scope) => scope[slot]
    }
    if ("calc" in value) {
      const fn = this.calc(value.calc)
      const takes = this.library.calcs![value.calc]!.args.length
      if (value.args.length !== takes) {
        throw new TypeError(
          `${what} gives the calc ${value.calc} ${value.args.length} arguments, not ${takes}`,
        )
      }
      const args = value.args.map((arg) => this.input(arg, names, what, own, reads))
      return (scope, space) => fn(...args.map((arg) => numberOf(arg(scope, space), what)))
    }
    if ("space" in value) {
      if (own === undefined) throw new TypeError(`${what} reads the space of a struct`)
      return (_scope, space) => space
    }
    const [side, name] =
      "end" in value ? (["end", value.end] as const) : (["start", value.offset] as const)
    const e = own?.get(name)
    if (e === undefined) {
      throw new TypeError(`${what} reads where ${name} is, which is not placed before it`)
    }
    reads.push(e)
    const slot = side === "end" ? (e.endSlot ??= names.slots++) : (e.startSlot ??= names.slots++)
    return (scope) => scope[slot]
  }
}

/**
 * Work out which structs are simple, once everything in a scope is planned: what is placed later
 * may read a member of one
 */
function finish(plan: Plan): void {
  if (plan.kind === "array" && !(plan.item.kind === "struct" && plan.item.named)) finish(plan.item)
  if (plan.kind !== "struct") return
  for (const e of plan.entries) if (e.plan.kind !== "struct" || !e.plan.named) finish(e.plan)
  plan.simple =
    plan.fixedSize !== undefined &&
    plan.entries.every(
      (e) =>
        !e.optional &&
        e.constOffset !== undefined &&
        e.constSize !== undefined &&
        e.slot === undefined &&
        e.startSlot === undefined &&
        e.endSlot === undefined &&
        (e.plan.kind !== "struct" || e.plan.simple),
    )
}

// ---------------------------------------------------------------------------------------------
// From a plan and bytes to a frame

/**
 * Where everything in a struct or an array is, which starts at `start` in the DataView and is given
 * `space` bytes
 *
 * @throws {RangeError} If it needs more than that, or a size or an offset read from the bytes is
 *   not a non-negative integer
 */
export function frameOf(
  plan: StructPlan | ArrayPlan,
  dataView: DataView,
  start: number,
  space: number,
  outer: Scope,
): Frame {
  const scope = plan.named ? [] : outer
  return plan.kind === "struct"
    ? structFrame(plan, dataView, start, space, scope)
    : arrayFrame(plan, dataView, start, space, scope)
}

function structFrame(
  plan: StructPlan,
  dataView: DataView,
  start: number,
  space: number,
  scope: Scope,
): Frame {
  if (plan.simple) {
    const size = plan.fixedSize!
    if (space < size) throwTooShort(plan.path, size, space)
    return new Frame(dataView, start, size, scope, undefined, undefined, undefined, 0, 0)
  }
  const { entries } = plan
  const offsets: number[] = []
  const sizes: number[] = []
  const children: (Frame | undefined)[] = []
  let limit = space
  let cursor = 0
  let extent = 0
  for (let i = 0; i <= entries.length; i++) {
    if (plan.size !== undefined && i === plan.sizeAfter) {
      limit = plan.size(scope, space)
      if (space < limit) throwTooShort(plan.path, limit, space)
    }
    const e = entries[i]
    if (e === undefined) break
    const offset = e.offset === undefined ? cursor : e.offset(scope, space)
    const left = limit - offset
    let size = -1
    let child: Frame | undefined
    if (!e.optional || Math.max(e.constSize ?? 0, e.plan.minSize) <= left) {
      if (left < 0)
        throw new RangeError(`${e.path} starts ${-left} bytes past the end of its struct`)
      const given = e.size === undefined ? undefined : e.size(scope, space)
      if (given !== undefined && left < given) throwTooShort(e.path, given, left)
      if (e.plan.kind === "basic") {
        size = given ?? e.plan.fixedSize ?? left
        if (left < size) throwTooShort(e.path, size, left)
        if (e.slot !== undefined) {
          scope[e.slot] = e.plan.type.read(dataView, start + offset, size)
        }
      } else {
        child = frameOf(e.plan, dataView, start + offset, given ?? left, scope)
        size = given ?? child.byteLength
        // A struct must fill the place it is given
        if (child.byteLength !== size) {
          throw new RangeError(`${e.path} is ${child.byteLength} bytes, but its place is ${size}`)
        }
      }
    }
    offsets.push(offset)
    sizes.push(size)
    children.push(child)
    cursor = offset + Math.max(size, 0)
    extent = Math.max(extent, cursor)
    if (e.startSlot !== undefined) scope[e.startSlot] = offset
    if (e.endSlot !== undefined) scope[e.endSlot] = cursor
  }
  if (limit < extent) {
    throw new RangeError(`The members of ${plan.path} need ${extent} bytes, but it is ${limit}`)
  }
  const size = plan.size === undefined ? extent : limit
  return new Frame(dataView, start, size, scope, offsets, sizes, children, 0, 0)
}

function arrayFrame(
  plan: ArrayPlan,
  dataView: DataView,
  start: number,
  space: number,
  scope: Scope,
): Frame {
  const { item, path } = plan
  const length = plan.length?.(scope, space)
  if (plan.stride !== undefined) {
    const stride = plan.stride(scope, space)
    if (stride < 1) throw new RangeError(`The stride of ${path} must be positive, not ${stride}`)
    const count = length ?? Math.floor(space / stride)
    const size = count * stride
    if (space < size) throwTooShort(path, size, space)
    if (length === undefined && size !== space) {
      throw new RangeError(`${path} is ${space} bytes, not a whole number of items of ${stride}`)
    }
    return new Frame(dataView, start, size, scope, undefined, undefined, undefined, count, stride)
  }
  // The items' sizes depend on their bytes, or on fields outside them: go through them all
  const offsets: number[] = []
  let at = 0
  while (length === undefined ? at < space : offsets.length < length) {
    const frame = frameOf(item as StructPlan | ArrayPlan, dataView, start + at, space - at, scope)
    if (frame.byteLength === 0) throw new RangeError(`An item of ${path} takes no bytes`)
    offsets.push(at)
    at += frame.byteLength
  }
  return new Frame(dataView, start, at, scope, offsets, undefined, undefined, offsets.length, 0)
}

/** Where item `index` of an array starts in the DataView */
export function itemStart(array: Frame, index: number): number {
  const { offsets } = array
  return array.byteOffset + (offsets === undefined ? index * array.stride : offsets[index]!)
}

/** The space item `index` of an array has: its stride, or the rest of the array */
export function itemSpace(array: Frame, index: number): number {
  return array.stride === 0 ? array.byteLength - array.offsets![index]! : array.stride
}

function numberOf(value: unknown, what: string): number {
  if (typeof value === "bigint" && BigInt(Number.MIN_SAFE_INTEGER) <= value) {
    if (value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value)
  }
  if (typeof value === "number") return value
  throw new RangeError(`${what} reads ${String(value)}, which is not a number it can use exactly`)
}

function sizeOf(value: unknown, what: string): number {
  const n = numberOf(value, what)
  if (Number.isSafeInteger(n) && 0 <= n) return n
  throw new RangeError(`${what} is ${n}, which is not a non-negative integer`)
}

function throwTooShort(what: string, needed: number, available: number): never {
  throw new RangeError(`${what} needs ${needed} bytes, but only ${available} are left`)
}
