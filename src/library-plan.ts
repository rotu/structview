/**
 * @file The walk: from a library and an environment to a plan of where everything is, and from a
 *   plan and some bytes to a frame, which says where everything is in those bytes. Nothing here
 *   says what a struct or an array becomes: that is an interpretation's (library-interpret.ts). The
 *   fields that the library places come first, and then a struct's `onLayout` hook places the
 *   others, through `FieldPlace`. Making a struct is the same walk: what `alloc` is given stands in
 *   for the bytes, so a field has a value once it has a place, whichever of the two it is.
 */

import { encodeValue } from "./library-values.ts"
import type {
  ArrayExpression,
  BasicType,
  Environment,
  FieldDeclaration,
  Library,
  NamedExpression,
  StructExpression,
  TypeExpression,
  TypeRef,
  Value,
} from "./library.ts"

/** The vars of a struct, by name, with what they are in one place */
export type Scope = { readonly [name: string]: unknown }
/** Works a size or an offset out */
type Evaluate = (scope: Scope) => number

/** A value that is always the same, and its bytes, if its size is known */
export interface FixedValue {
  readonly value: unknown
  readonly bytes: Uint8Array | undefined
}

/** A type that the environment reads and writes */
export interface BasicPlan {
  readonly kind: "basic"
  readonly type: BasicType
  readonly readOnly: boolean
  readonly fixedSize: number | undefined
  readonly minSize: number
  /** Whether it takes all the space it is given */
  readonly takesRest: boolean
  /** What it always holds, if the library says */
  readonly fixed: FixedValue | undefined
}

/** A member of a struct */
export interface Entry {
  readonly name: string
  readonly index: number
  /** Its path from the start of the named struct, for messages */
  readonly path: string
  readonly plan: Plan
  readonly optional: boolean
  readonly readOnly: boolean
  /** Whether it is decided when the struct is made: `alloc` takes it, and nothing else writes it */
  readonly isStatic: boolean
  /** Where it starts: `undefined` if the struct's hook says */
  readonly at: number | undefined
  /** The size of its place, if the library says */
  readonly size: Evaluate | undefined
  /** Its size, if that is the same whatever the bytes */
  readonly constSize: number | undefined
}

/** A function of the environment's that a struct names */
export interface Hook {
  readonly name: string
  readonly run: (...args: unknown[]) => unknown
}

export interface StructPlan {
  readonly kind: "struct"
  /** Whether it has a scope of its own */
  readonly named: boolean
  /** Its name, or for one written in place, the path to it from the name of the one it is in */
  readonly path: string
  readonly entries: readonly Entry[]
  readonly size: Evaluate | undefined
  readonly fixedSize: number | undefined
  readonly minSize: number
  readonly takesRest: boolean
  /** Whether where it starts says where everything in it is, so that a frame needs no more */
  readonly simple: boolean
  /** Whether paths start from it: it has a name, or is an item of an array */
  readonly root: boolean
  readonly vars: readonly string[]
  /** Places the members that the library does not, and says where the struct ends */
  readonly onLayout: Hook | undefined
  /** Gives what fields should hold, from a view of the struct and its bytes */
  readonly onFinish: Hook | undefined
  /** Whether making it takes anything, for itself or for what is in it */
  readonly needsParams: boolean
  /** Whether something in it should have some value */
  readonly expects: boolean
}

export interface ArrayPlan {
  readonly kind: "array"
  readonly named: boolean
  readonly path: string
  readonly item: Plan
  readonly length: Evaluate | undefined
  /** What the library says, or else the items' size, if it is fixed */
  readonly stride: Evaluate | undefined
  readonly fixedSize: number | undefined
  readonly minSize: number
  readonly takesRest: boolean
  readonly needsParams: boolean
  readonly expects: boolean
}

export type Plan = BasicPlan | StructPlan | ArrayPlan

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
  /** @internal The scope it is in, or its own */
  readonly scope: Scope
  /** @internal Where each member or item starts in it, if that depends on the bytes */
  readonly offsets: number[] | undefined
  /** @internal Each member's size, or -1 for one that is not there, or has no place yet */
  readonly sizes: number[] | undefined
  /** @internal The frames of the structs and arrays in a struct */
  children: (Frame | undefined)[] | undefined
  /** @internal What a hook has read of each member: the view keeps to it, as the layout does */
  values: unknown[] | undefined
  /** @internal Number of items */
  readonly count: number
  /** @internal Bytes from one item to the next, if it is the same for each; else 0 */
  readonly stride: number

  constructor(
    plan: StructPlan | ArrayPlan,
    dataView: DataView,
    byteOffset: number,
    byteLength: number,
    scope: Scope,
    count = 0,
    stride = 0,
    offsets?: number[],
    sizes?: number[],
    children?: (Frame | undefined)[],
    values?: unknown[],
  ) {
    this.plan = plan
    this.dataView = dataView
    this.byteOffset = byteOffset
    this.byteLength = byteLength
    this.scope = scope
    this.offsets = offsets
    this.sizes = sizes
    this.children = children
    this.values = values
    this.count = count
    this.stride = stride
  }
}

// ---------------------------------------------------------------------------------------------
// From a library to a plan

/** What a type can use where it is written, besides the library's types */
interface Names {
  readonly vars: Set<string>
  /** Whether a hook places it, and so can give it vars */
  readonly byHook: boolean
  /** The `onLayout` hook of the struct whose fields these are, if they are not of one in place */
  readonly hook: string | undefined
}

/**
 * Plan every type of a library
 *
 * @throws {TypeError} If the library uses a type that neither it nor the environment has, a size or
 *   an offset reads what is not a var of its struct, a type contains itself, or the environment
 *   lacks something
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
    for (const name of Object.keys(this.library.types)) this.named(name)
    return this.plans
  }

  named(name: string): Plan {
    const known = this.plans.get(name)
    if (known !== undefined) return known
    if (!Object.hasOwn(this.library.types, name)) {
      if (!Object.hasOwn(this.environment.types, name)) {
        throw new TypeError(`Neither the library nor the environment has a type ${name}`)
      }
      const plan = this.basic(name)
      this.plans.set(name, plan)
      return plan
    }
    if (this.open.includes(name)) {
      throw new TypeError(
        `${name} contains itself, which is not supported: ${[...this.open, name].join(" > ")}`,
      )
    }
    this.open.push(name)
    const names: Names = { vars: new Set(), byHook: false, hook: undefined }
    const plan = this.declared(this.library.types[name]!, name, names)
    this.open.pop()
    this.plans.set(name, plan)
    return plan
  }

  /** The plan of a type where it is used, by name or written out there, except as a field */
  type(ref: TypeRef, names: Names, path: string): Plan {
    return typeof ref === "string"
      ? this.used(this.named(ref), names, path)
      : this.expression(ref, undefined, names, path, false)
  }

  /** Check that a struct can have what it needs from the one that it is used in */
  used(plan: Plan, names: Names, path: string): Plan {
    if (plan.kind !== "struct" || names.byHook) return plan
    const missing = plan.vars.find((name) => !names.vars.has(name))
    if (missing === undefined) return plan
    const outer = this.open.at(-1)!
    throw new TypeError(
      `${this.where(undefined, path)} is a ${plan.path}, which needs ${missing}, ${
        this.library.types[outer]?.type === "array"
          ? "but an array with a name has no vars: write it in place"
          : `so ${outer} must list that in its vars too, or its onLayout hook must place it`
      }`,
    )
  }

  /** The plan of what a library says of a name */
  declared(type: TypeExpression, name: string, names: Names): Plan {
    if (name === "struct" || name === "array") {
      throw new TypeError(`${name} is not a name the library can declare: it is a kind of type`)
    }
    return this.expression(type, name, names, "", false)
  }

  /**
   * The plan of a type written out
   *
   * @param name The type's name, if it has one: what is written in place has none
   * @param isField Whether it is a field, whose struct says more about it
   */
  expression(
    type: TypeExpression,
    name: string | undefined,
    names: Names,
    path: string,
    isField: boolean,
  ): Plan {
    const what = this.where(name, path)
    if (typeof type?.type !== "string") throw new TypeError(`${what} has no type`)
    const more = isField ? ["at", "readonly", "optional"] : []
    if (isStruct(type)) {
      checkOptions(what, type, ["type", "fields", "size", "vars", "onLayout", "onFinish", ...more])
      return this.struct(type, name, names, path, isField)
    }
    if (isArray(type)) {
      const place = isField ? ["size"] : []
      checkOptions(what, type, ["type", "of", "length", "stride", ...place, ...more])
      return this.array(type, name, names, path)
    }
    checkOptions(what, type, ["type", "value", "size", ...more])
    const plan = this.named(type.type)
    if (name === undefined) this.used(plan, names, path)
    return narrowed(plan, type, what, isField)
  }

  where(name: string | undefined, path: string): string {
    return path === "" ? (name ?? "The type") : `${this.open.at(-1) ?? ""}.${path}`
  }

  basic(name: string): BasicPlan {
    const given = this.environment.types[name]!
    if (typeof given.read !== "function") {
      throw new TypeError(`The environment's type ${name} has no read function`)
    }
    return {
      kind: "basic",
      type: given,
      readOnly: typeof given.write !== "function",
      fixedSize: given.size,
      minSize: given.size ?? 0,
      takesRest: given.size === undefined,
      fixed: undefined,
    }
  }

  array(type: ArrayExpression, name: string | undefined, names: Names, path: string): ArrayPlan {
    const what = this.where(name, path)
    const item = this.type(type.of, names, path === "" ? "[]" : `${path}[]`)
    if (item.kind === "basic" && item.fixedSize === undefined) {
      throw new TypeError(`The items of ${what} must have a size`)
    }
    if (item.fixedSize === 0) throw new TypeError(`The items of ${what} take no bytes`)
    const stride = type.stride ?? item.fixedSize
    return {
      kind: "array",
      named: name !== undefined,
      path: what,
      item,
      length: this.value(type.length, names, `The length of ${what}`),
      stride: this.value(stride, names, `The stride of ${what}`),
      fixedSize:
        typeof type.length === "number" && typeof stride === "number"
          ? type.length * stride
          : undefined,
      minSize:
        typeof type.length === "number"
          ? type.length * (typeof stride === "number" ? stride : item.minSize)
          : 0,
      takesRest: type.length === undefined || item.takesRest,
      needsParams: item.kind !== "basic" && item.needsParams,
      expects: expectsSomething(item),
    }
  }

  struct(
    type: StructExpression,
    name: string | undefined,
    names: Names,
    path: string,
    isField: boolean,
  ): StructPlan {
    const what = this.where(name, path)
    const prefix = path === "" ? "" : `${path}.`
    if (name !== undefined) declareVars(what, type, names)
    else if (
      type.vars !== undefined ||
      type.onLayout !== undefined ||
      type.onFinish !== undefined
    ) {
      const has = type.vars === undefined ? "names a hook" : "lists vars"
      throw new TypeError(`${what} ${has}, but it has no name: give it one`)
    }
    if (type.size !== undefined && type.onLayout !== undefined) {
      throw new TypeError(`${what} says its size, but its onLayout hook gives where it ends`)
    }
    const within: Names = { ...names, byHook: false, hook: type.onLayout }
    const entries: Entry[] = []
    let minSize = 0
    let extent: number | undefined = 0
    for (const [key, field] of Object.entries(type.fields)) {
      // JavaScript puts such keys before the others, whatever order they were written in
      if (/^\d+$/.test(key)) throw new TypeError(`${what} has a field named ${key}, a number`)
      if (key.startsWith("$")) {
        throw new TypeError(`${what} has a field named ${key}: names that start with $ are vars`)
      }
      const e = this.entry(key, field, entries, within, prefix)
      entries.push(e)
      const end = (e.at ?? 0) + (e.constSize ?? e.plan.minSize)
      if (!e.optional) minSize = Math.max(minSize, end)
      const constEnd = constantEnd(e)
      extent =
        extent === undefined || constEnd === undefined ? undefined : Math.max(extent, constEnd)
    }
    const size = this.value(type.size, names, `The size of ${what}`)
    const fixed = typeof type.size === "number" ? type.size : undefined
    if (fixed !== undefined && fixed < minSize) {
      throw new RangeError(`The members of ${what} need ${minSize} bytes, but its size is ${fixed}`)
    }
    const vars = name === undefined ? [] : [...names.vars]
    const onLayout = this.hook(type.onLayout, what)
    const fixedSize = onLayout !== undefined ? undefined : type.size === undefined ? extent : fixed
    return {
      kind: "struct",
      named: name !== undefined,
      root: !isField,
      path: what,
      entries,
      size,
      vars,
      onLayout,
      onFinish: this.hook(type.onFinish, what),
      needsParams: entries.some(takesParams),
      expects: type.onFinish !== undefined || entries.some((e) => expectsSomething(e.plan)),
      fixedSize,
      minSize: fixed ?? minSize,
      takesRest:
        type.size === undefined &&
        onLayout === undefined &&
        entries.some((e) => e.size === undefined && e.plan.takesRest && !e.optional),
      simple:
        fixedSize !== undefined &&
        vars.length === 0 &&
        entries.every(
          (e) =>
            e.constSize !== undefined && !e.optional && (e.plan.kind !== "struct" || e.plan.simple),
        ),
    }
  }

  hook(name: string | undefined, what: string): Hook | undefined {
    if (name === undefined) return undefined
    const { hooks } = this.environment
    if (typeof hooks?.[name] !== "function") {
      throw new TypeError(`The environment has no hook ${name}, which ${what} names`)
    }
    return { name, run: (...args) => hooks[name]!(...args) }
  }

  entry(
    name: string,
    field: FieldDeclaration,
    before: readonly Entry[],
    names: Names,
    prefix: string,
  ): Entry {
    const path = prefix + name
    const what = this.where(undefined, path)
    const byHook = field.at === undefined
    if (byHook && names.hook === undefined) {
      const last = before.at(-1)
      const next = last === undefined ? 0 : constantEnd(last)
      throw new TypeError(
        `${what} does not say where it starts${
          next === undefined ? "" : ` ("at": ${next} is right after the one before)`
        }, and its struct names no onLayout hook to place it`,
      )
    }
    if (field.at !== undefined && typeof field.at !== "number") {
      throw new TypeError(`${what} is at ${JSON.stringify(field.at)}, not a number`)
    }
    const index = before.length
    const at = field.at === undefined ? undefined : sizeOf(field.at, `The offset of ${what}`)
    // A struct written in place has its own size
    const given = isStruct(field) ? undefined : field.size
    const size = this.value(given, names, `The size of ${what}`)
    const plan = this.expression(field, undefined, { ...names, byHook }, path, true)
    const isReadOnly = field.readonly === true
    if (isReadOnly && plan.kind !== "basic") {
      throw new TypeError(`${what} is read-only, which only a value can be`)
    }
    return {
      name,
      index,
      path,
      plan,
      optional: field.optional === true,
      readOnly: isReadOnly || plan.kind !== "basic" || plan.readOnly,
      isStatic: isReadOnly && (plan as BasicPlan).fixed === undefined,
      at,
      size,
      constSize:
        given === undefined ? plan.fixedSize : typeof given === "number" ? given : undefined,
    }
  }

  /** What works a size or an offset out */
  value(value: Value, names: Names, what: string): Evaluate
  value(value: Value | undefined, names: Names, what: string): Evaluate | undefined
  value(value: Value | undefined, names: Names, what: string): Evaluate | undefined {
    if (value === undefined) return undefined
    if (typeof value === "number") {
      const size = sizeOf(value, what)
      return () => size
    }
    if (typeof value !== "string") {
      throw new TypeError(`${what} is ${JSON.stringify(value)}, not a number or the name of a var`)
    }
    if (!names.vars.has(value)) {
      throw new TypeError(
        `${what} reads ${value}, which is not one of the vars of ${this.open.at(-1)}`,
      )
    }
    return (scope) => sizeOf(scope[value], what)
  }
}

function constantEnd({ at, constSize, optional }: Entry): number | undefined {
  return at === undefined || constSize === undefined || optional ? undefined : at + constSize
}

/** Note the vars that a struct lists, so that what is in it can read them */
function declareVars(what: string, { vars = [] }: StructExpression, names: Names): void {
  for (const name of vars) {
    if (typeof name !== "string" || !name.startsWith("$")) {
      throw new TypeError(
        `${what} has a var ${JSON.stringify(name)}, which is not a name that starts with $, such as "$length"`,
      )
    }
    names.vars.add(name)
  }
}

/** Whether a member takes something from `alloc`, or something in it does */
const takesParams = (e: Entry): boolean =>
  e.isStatic || (e.plan.kind !== "basic" && e.plan.needsParams)

const isStruct = (type: TypeExpression): type is StructExpression => type.type === "struct"
const isArray = (type: TypeExpression): type is ArrayExpression => type.type === "array"

function checkOptions(what: string, type: TypeExpression, takes: readonly string[]): void {
  for (const [name, value] of Object.entries(type)) {
    if (value === undefined || takes.includes(name)) continue
    throw new TypeError(`${what} has ${name}, which the type ${type.type} does not take here`)
  }
}

/** A type with the size and the value that a use of it gives */
function narrowed(plan: Plan, type: NamedExpression, what: string, isField: boolean): Plan {
  const { size, value } = type
  if (size === undefined && value === undefined) return plan
  if (plan.kind !== "basic") {
    // A field's size is that of its place
    if (isField && value === undefined) return plan
    throw new TypeError(`${what} gives a ${value === undefined ? "size" : "value"} to ${plan.path}`)
  }
  if (size !== undefined && plan.fixedSize !== undefined) {
    throw new TypeError(`${what} is given a size, but its type has one`)
  }
  if (value !== undefined && plan.fixed !== undefined) {
    throw new TypeError(`${what} gives a value, but its type does already`)
  }
  if (typeof size === "string" && !isField) {
    throw new TypeError(`The size of ${what} is not a number: only a field's can be a var`)
  }
  const fixedSize = typeof size === "number" ? sizeOf(size, `The size of ${what}`) : plan.fixedSize
  const held = value === undefined || plan.type.parse === undefined ? value : plan.type.parse(value)
  const always = held ?? plan.fixed?.value
  const isKnown = always !== undefined && fixedSize !== undefined
  return {
    ...plan,
    readOnly: plan.readOnly || value !== undefined,
    fixedSize,
    minSize: fixedSize ?? 0,
    takesRest: fixedSize === undefined,
    fixed:
      always === undefined
        ? undefined
        : {
            value: always,
            bytes: isKnown ? encodeValue(plan.type, always, fixedSize, what) : undefined,
          },
  }
}

function expectsSomething(plan: Plan): boolean {
  return plan.kind === "basic" ? plan.fixed !== undefined : plan.expects
}

// ---------------------------------------------------------------------------------------------
// From a plan and bytes to a frame

/** What a struct is being made from, in place of the bytes that are not there yet */
export interface Filling {
  /** Its read-only fields and what its members are made from, by name; for an array, a list of that */
  readonly params: unknown
  /** What to write once there are bytes. Shared by everything in the struct. */
  readonly writes: Write[]
}

export interface Write {
  readonly start: number
  readonly bytes: Uint8Array
}

/** What the `onLayout` hook of the struct around an array says of it */
interface ArrayOptions {
  readonly length?: number | undefined
  readonly stride?: number | undefined
}

/**
 * Where everything in a struct or an array is, which starts at `start` in the DataView and is given
 * `space` bytes
 *
 * @param outer The vars of what it is in
 * @throws {RangeError} If it needs more than that, or a size or an offset read from the bytes is
 *   not a non-negative integer
 */
export function frameOf(
  plan: StructPlan | ArrayPlan,
  dataView: DataView,
  start: number,
  space: number,
  outer: Scope,
  filling?: Filling,
  options?: ArrayOptions,
): Frame {
  return plan.kind === "struct"
    ? structFrame(plan, dataView, start, space, outer, filling)
    : arrayFrame(plan, dataView, start, space, plan.named ? NO_VARS : outer, filling, options)
}

const NO_VARS: Scope = Object.freeze(Object.create(null) as Scope)

function structFrame(
  plan: StructPlan,
  dataView: DataView,
  start: number,
  space: number,
  outer: Scope,
  outerFilling: Filling | undefined,
): Frame {
  if (plan.simple && outerFilling === undefined) {
    const size = plan.fixedSize!
    if (space < size) throwTooShort(plan.path, size, space)
    return new Frame(plan, dataView, start, size, plan.named ? NO_VARS : outer)
  }
  const filling = outerFilling && fillingOf(plan, outerFilling)
  const scope = plan.named ? varsOf(plan, outer) : outer
  const limit = plan.size === undefined ? space : plan.size(scope)
  if (space < limit) throwTooShort(plan.path, limit, space)
  const { entries, onLayout } = plan
  const offsets: number[] = []
  const sizes: number[] = []
  const values = onLayout === undefined && filling === undefined ? undefined : []
  const frame = new Frame(plan, dataView, start, limit, scope, 0, 0, offsets, sizes, [], values)
  for (const e of entries) {
    const isThere = !e.optional || (e.at ?? 0) + (e.constSize ?? e.plan.minSize) <= limit
    if (e.at !== undefined && isThere) placeMember(frame, filling, e, e.at, e.size?.(scope), scope)
    else {
      offsets[e.index] = e.at ?? -1
      sizes[e.index] = -1
    }
  }
  const end = onLayout === undefined ? undefined : runLayout(frame, filling, onLayout)
  let extent = 0
  for (const [i, size] of sizes.entries()) {
    if (0 <= size) extent = Math.max(extent, offsets[i]! + size)
    else if (filling !== undefined) checkNotGiven(filling, entries[i]!)
  }
  const size = end ?? (plan.size === undefined ? extent : limit)
  if (space < size) throwTooShort(plan.path, size, space)
  if (size < extent) {
    throw new RangeError(`The members of ${plan.path} need ${extent} bytes, but it is ${size}`)
  }
  frame.byteLength = size
  return frame
}

/**
 * Put a member in its place
 *
 * @param given The size of its place, if that does not follow from its type
 * @param scope The vars of what is in it
 */
function placeMember(
  struct: Frame,
  filling: Filling | undefined,
  e: Entry,
  offset: number,
  given: number | undefined,
  scope: Scope,
  options?: ArrayOptions,
): void {
  const { dataView, byteOffset } = struct
  const left = struct.byteLength - offset
  if (left < 0) throw new RangeError(`${e.path} starts ${-left} bytes past the end of its struct`)
  if (given !== undefined && left < given) throwTooShort(e.path, given, left)
  let size: number
  if (e.plan.kind === "basic") {
    size = given ?? e.plan.fixedSize ?? left
    if (size === Infinity) throwNoSpace(e.path)
    if (left < size) throwTooShort(e.path, size, left)
    if (filling !== undefined) fill(struct, e, e.plan, byteOffset + offset, size, filling)
  } else {
    const own = filling && fillingFor(filling, e.name)
    const child = frameOf(e.plan, dataView, byteOffset + offset, given ?? left, scope, own, options)
    size = given ?? child.byteLength
    // A struct must fill the place it is given
    if (child.byteLength !== size) {
      throw new RangeError(`${e.path} is ${child.byteLength} bytes, but its place is ${size}`)
    }
    struct.children![e.index] = child
  }
  struct.offsets![e.index] = offset
  struct.sizes![e.index] = size
}

/** A named struct's vars: what the struct around it has under the same names */
function varsOf(plan: StructPlan, outer: Scope): Scope {
  if (plan.vars.length === 0) return NO_VARS
  const scope = Object.create(null) as Record<string, unknown>
  for (const name of plan.vars) {
    if (name in outer) scope[name] = outer[name]
    else throw new TypeError(`${plan.path} needs ${name}`)
  }
  return scope
}

// ---------------------------------------------------------------------------------------------
// What an `onLayout` hook is given

/** What a hook is given. A class, since V8 is slow to make an object literal with a getter. */
class Context {
  readonly fields: ReturnType<typeof fieldsOf>
  readonly vars: Scope
  readonly #struct: Frame

  constructor(struct: Frame, placing: Placing) {
    this.fields = fieldsOf(struct, placing)
    this.vars = struct.scope
    this.#struct = struct
  }

  /** The size of the space that the struct is given */
  get space(): number {
    const { byteLength, plan } = this.#struct
    return byteLength === Infinity ? throwNoSpace(plan.path) : byteLength
  }
}

/** Have a struct's hook place the members that the library does not, and say where it ends */
function runLayout(struct: Frame, filling: Filling | undefined, { name, run }: Hook): number {
  const { plan } = struct
  const { entries } = plan as StructPlan
  const given = run(new Context(struct, { filling })) as { readonly end?: unknown } | undefined
  const end = given?.end
  if (typeof end !== "number") {
    throw new TypeError(
      `The hook ${name} must give where ${plan.path} ends, as { end: 8 }, not ${JSON.stringify(given)}`,
    )
  }
  for (const e of entries) {
    if (e.optional || 0 <= sizeIn(struct, e)) continue
    throw new TypeError(`The hook ${name} must place ${plan.path}.${e.name}`)
  }
  return sizeOf(end, `The end of ${plan.path}`)
}

/** For a struct whose hook is placing its fields: what it is made from, if it is being made */
interface Placing {
  readonly filling: Filling | undefined
}

/** The fields of a struct, as a hook is given them */
function fieldsOf(
  struct: Frame,
  placing?: Placing,
): { readonly [name: string]: FieldPlace | undefined } {
  const fields = Object.create(null) as Record<string, FieldPlace | undefined>
  for (const e of (struct.plan as StructPlan).entries) {
    // One that is for the hook to place is there for that, though it has no size yet
    const isOpen = e.at === undefined && placing !== undefined
    fields[e.name] =
      isOpen || 0 <= sizeIn(struct, e) ? new FieldPlace(struct, e, placing) : undefined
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
    const { byteOffset } = this.#placed()
    return startIn(this.#struct, this.#entry) - byteOffset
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
      throw new TypeError(
        `${this.#path} is ${plan.kind === "struct" ? "a struct" : "an array"}, which has no value`,
      )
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
  get fields(): { readonly [name: string]: FieldPlace | undefined } {
    const struct = this.#placed()
    if (this.#entry.plan.kind !== "struct") throw new TypeError(`${this.#path} has no fields`)
    struct.children ??= []
    return fieldsOf((struct.children[this.#entry.index] ??= memberFrame(struct, this.#entry)))
  }

  /** Say where it is */
  place(
    options: ArrayOptions & {
      readonly at: number
      readonly size?: number
      readonly to?: number
      readonly vars?: { readonly [name: string]: number }
    },
  ): this {
    const struct = this.#struct
    const e = this.#entry
    if (e.at !== undefined || this.#placing === undefined) {
      throw new TypeError(`${this.#path} is placed already, by the library`)
    }
    if (0 <= sizeIn(struct, e)) throw new TypeError(`${this.#path} is placed twice`)
    const at = this.#number(options.at, "offset")
    const { length, stride, to, size = to === undefined ? to : this.#lengthTo(at, to) } = options
    const { plan } = e
    const takesRest =
      plan.kind === "array" && length !== undefined ? plan.item.takesRest : plan.takesRest
    if (size === undefined && e.size === undefined && takesRest) {
      throw new TypeError(
        `${this.#path} would take the rest of the space: give it a size, or "to", which can be the space of its struct`,
      )
    }
    if (size !== undefined) this.#number(size, "size")
    if (length !== undefined) this.#number(length, "length")
    if (stride !== undefined) this.#number(stride, "stride")
    const scope = options.vars === undefined ? struct.scope : { ...struct.scope, ...options.vars }
    const given = size ?? e.size?.(struct.scope)
    placeMember(struct, this.#placing.filling, e, at, given, scope, { length, stride })
    return this
  }

  get #path(): string {
    return `${this.#struct.plan.path}.${this.#entry.name}`
  }

  #placed(): Frame {
    const struct = this.#struct
    if (0 <= sizeIn(struct, this.#entry)) return struct
    throw new TypeError(`${this.#path} has no place yet`)
  }

  /** A size or a position. The text of an error takes longer to make than all the rest. */
  #number(value: unknown, name: string): number {
    if (typeof value === "number" && Number.isSafeInteger(value) && 0 <= value) return value
    return sizeOf(value, `The ${name} of ${this.#path}`)
  }

  #lengthTo(at: number, to: number): number {
    if (at <= to) return to - at
    throw new RangeError(`${this.#path} ends at ${to}, before it starts, at ${at}`)
  }
}

// ---------------------------------------------------------------------------------------------
// Making a struct

/** Note what a field is to hold, if `alloc` is given that or the library says */
function fill(
  struct: Frame,
  { name, path, index, isStatic }: Entry,
  { type, fixed }: BasicPlan,
  start: number,
  size: number,
  { params, writes }: Filling,
): void {
  const value = isStatic ? (params as Scope)[name] : fixed?.value
  if (value === undefined) {
    if (isStatic) throw new TypeError(`${struct.plan.path} needs ${path}`)
    return
  }
  const bytes = encodeValue(type, value, size, path)
  writes.push({ start, bytes })
  // What reading it will give
  struct.values![index] = type.read(new DataView(bytes.buffer, bytes.byteOffset, size), 0, size)
}

/** An optional member that is not there cannot be made from anything */
function checkNotGiven({ params }: Filling, { name, path }: Entry): void {
  if ((params as Scope)[name] === undefined) return
  throw new RangeError(`${path} is given, but there is no space for it`)
}

// ---------------------------------------------------------------------------------------------
// Arrays

function arrayFrame(
  plan: ArrayPlan,
  dataView: DataView,
  start: number,
  space: number,
  scope: Scope,
  filling: Filling | undefined,
  options: ArrayOptions | undefined,
): Frame {
  const { item, path } = plan
  if (space === Infinity && options?.length === undefined && plan.length === undefined) {
    throwNoSpace(path)
  }
  const length = options?.length ?? plan.length?.(scope)
  const stride = options?.stride ?? plan.stride?.(scope)
  if (stride !== undefined) {
    const least = Math.max(item.fixedSize ?? item.minSize, 1)
    if (stride < least) {
      throw new RangeError(`The stride of ${path} must be at least ${least}, not ${stride}`)
    }
    const count = length ?? Math.floor(space / stride)
    const size = count * stride
    if (space < size) throwTooShort(path, size, space)
    if (length === undefined && size !== space) {
      throw new RangeError(`${path} is ${space} bytes, not a whole number of items of ${stride}`)
    }
    if (filling !== undefined && plan.needsParams) {
      for (let i = 0; i < count; i++) {
        const own = fillingFor(filling, i)
        frameOf(item as StructPlan | ArrayPlan, dataView, start + i * stride, stride, scope, own)
      }
      checkCount(plan, filling, count)
    }
    return new Frame(plan, dataView, start, size, scope, count, stride)
  }
  // The items' sizes vary: go through them all
  const offsets: number[] = []
  let at = 0
  while (length === undefined ? at < space : offsets.length < length) {
    const frame = frameOf(
      item as StructPlan | ArrayPlan,
      dataView,
      start + at,
      space - at,
      scope,
      filling && fillingFor(filling, offsets.length),
    )
    if (frame.byteLength === 0) throw new RangeError(`An item of ${path} takes no bytes`)
    offsets.push(at)
    at += frame.byteLength
  }
  if (filling !== undefined && plan.needsParams) checkCount(plan, filling, offsets.length)
  return new Frame(plan, dataView, start, at, scope, offsets.length, 0, offsets)
}

/** What a member or an item is made from. That it is there is checked by what takes it. */
function fillingFor(filling: Filling, key: string | number): Filling {
  const params = (filling.params as { readonly [key: PropertyKey]: unknown } | undefined)?.[key]
  return { ...filling, params }
}

/** What a struct is made from, checked against what it takes */
function fillingOf(plan: StructPlan, filling: Filling): Filling {
  const { params = {} } = filling
  if (typeof params !== "object" || params === null) {
    throw new TypeError(`What ${plan.path} is made from is not an object`)
  }
  for (const name of Object.keys(params)) {
    if (!plan.entries.some((e) => e.name === name && takesParams(e))) {
      throw new TypeError(`${plan.path} does not take ${name}`)
    }
  }
  return { ...filling, params }
}

function checkCount(plan: ArrayPlan, { params }: Filling, count: number): void {
  if (Array.isArray(params) && params.length === count) return
  throw new RangeError(
    `${plan.path} has ${count} items, so it needs a list of what as many are made from${Array.isArray(params) ? `, not ${params.length}` : ""}`,
  )
}

/** Where a member starts in the DataView */
export function startIn(struct: Pick<Frame, "byteOffset" | "offsets">, e: Entry): number {
  return struct.byteOffset + (struct.offsets === undefined ? e.at! : struct.offsets[e.index]!)
}

/** A member's size, or -1 for an optional one that is not there */
export function sizeIn(struct: Pick<Frame, "sizes">, e: Entry): number {
  return struct.sizes === undefined ? e.constSize! : struct.sizes[e.index]!
}

/** The frame of a member that is a struct or an array, and is there */
export function memberFrame(struct: Frame, e: Entry): Frame {
  return (
    struct.children?.[e.index] ??
    frameOf(
      e.plan as StructPlan | ArrayPlan,
      struct.dataView,
      startIn(struct, e),
      sizeIn(struct, e),
      struct.scope,
    )
  )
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

export function sizeOf(value: unknown, what: string): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && 0 <= value) return value
  throw new RangeError(`${what} is ${String(value)}, which is not a non-negative integer`)
}

/** For a struct that is being made, which has no bytes to give it an end */
function throwNoSpace(what: string): never {
  throw new RangeError(`${what} takes all the space there is: give alloc the size of the struct`)
}

function throwTooShort(what: string, needed: number, available: number): never {
  throw new RangeError(`${what} needs ${needed} bytes, but only ${available} are left`)
}
