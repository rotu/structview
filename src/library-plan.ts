/**
 * @file The walk: from a library and an environment to a plan of where everything is, and from a
 *   plan and some bytes to a frame, which says where everything is in those bytes. Nothing here
 *   says what a struct or an array becomes: that is an interpretation's (library-interpret.ts). The
 *   fields that the library places come first, and then a struct's `onLayout` hook places the
 *   others, through `FieldPlace`. Making a struct is the same walk: what `alloc` is given stands in
 *   for the bytes, so a field has a value once it has a place, whichever of the two it is.
 */

import { encodeExactly } from "./library-values.ts"
import type {
  ArrayExpression,
  BasicDeclaration,
  BasicType,
  Environment,
  FieldDeclaration,
  Library,
  NamedExpression,
  StructExpression,
  TypeDeclaration,
  TypeExpression,
  TypeRef,
  Value,
} from "./library.ts"

/** The vars of a struct, by name, with what they are in one place */
export type Scope = { readonly [name: string]: unknown }
/** Works a size or an offset out */
type Evaluate = (scope: Scope) => number

/** The var that every struct can list: the size of the space it is given */
export const SPACE = "$space"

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
  readonly offset: Evaluate | undefined
  /** The size of its place, if the library says */
  readonly size: Evaluate | undefined
  /** Where it starts, and its size, if they are the same whatever the bytes */
  readonly constOffset: number | undefined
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
  /** Whether where its members are can vary, so that they could turn out to overlap */
  readonly moves: boolean
  /** Whether paths start from it: it has a name, or is an item of an array */
  readonly root: boolean
  readonly vars: readonly string[]
  /** Places the members that the library does not, and says where the struct ends */
  readonly onLayout: Hook | undefined
  /** Gives what fields should hold, from a view of the struct and its bytes */
  readonly onFinish: Hook | undefined
  /** Whether where things are in it depends on the space it is given */
  readonly needsSpace: boolean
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
  /** Whether the library says the stride */
  readonly hasStride: boolean
  readonly fixedSize: number | undefined
  readonly minSize: number
  readonly takesRest: boolean
  readonly needsSpace: boolean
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
  readonly byteLength: number
  /** @internal The scope it is in, or its own */
  readonly scope: Scope
  /** @internal Where each member or item starts in it, if that depends on the bytes */
  readonly offsets: readonly number[] | undefined
  /** @internal Each member's size, or -1 for an optional one that is not there */
  readonly sizes: readonly number[] | undefined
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
    offsets: readonly number[] | undefined,
    sizes: readonly number[] | undefined,
    children: (Frame | undefined)[] | undefined,
    values: unknown[] | undefined,
    count: number,
    stride: number,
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
      const plan = this.basic(undefined, name)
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
    const missing = plan.vars.find((name) => name !== SPACE && !names.vars.has(name))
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
  declared(type: TypeDeclaration, name: string, names: Names): Plan {
    if (name === "struct" || name === "array") {
      throw new TypeError(`${name} is not a name the library can declare: it is a kind of type`)
    }
    if (type.type === undefined) return this.basic(type, name)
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
    const more = isField ? ["at", "to", "readonly", "optional"] : []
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
    let plan = this.named(type.type)
    if (name === undefined) this.used(plan, names, path)
    if (type.size !== undefined) plan = withSize(plan, type.size, what, isField)
    return "value" in type ? withValue(plan, type, what) : plan
  }

  where(name: string | undefined, path: string): string {
    return path === "" ? (name ?? "The type") : `${this.open.at(-1) ?? ""}.${path}`
  }

  /** @param type What the library says of it, if it does: the environment must agree */
  basic(type: BasicDeclaration | undefined, name: string): BasicPlan {
    if (type !== undefined) checkOptions(name, type, ["size"])
    const given = this.environment.types[name] as BasicType | undefined
    if (typeof given?.read !== "function") {
      throw new TypeError(`The environment has no basic type ${name}`)
    }
    if (type !== undefined && given.size !== type.size) {
      const size = (n: number | undefined) => (n === undefined ? "no fixed size" : `${n} bytes`)
      throw new TypeError(
        `${name} has ${size(type.size)} in the library, but ${size(given.size)} in the environment`,
      )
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
      length: this.value(type.length, names, `The length of ${what}`),
      stride: this.value(stride, names, `The stride of ${what}`),
      hasStride: type.stride !== undefined,
      fixedSize:
        typeof type.length === "number" && typeof stride === "number"
          ? type.length * stride
          : undefined,
      minSize:
        typeof type.length === "number"
          ? type.length * (typeof stride === "number" ? stride : item.minSize)
          : 0,
      takesRest: type.length === undefined,
      needsSpace: type.length === undefined || needsSpace(item),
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
      const end = (e.constOffset ?? 0) + ((e.size && e.constSize) ?? e.plan.minSize)
      if (!e.optional) minSize = Math.max(minSize, end)
      const constEnd = constantEnd(e)
      extent =
        extent === undefined || constEnd === undefined ? undefined : Math.max(extent, constEnd)
    }
    checkOverlaps(what, entries)
    const size = this.value(type.size, names, `The size of ${what}`)
    const fixed = typeof type.size === "number" ? type.size : undefined
    if (fixed !== undefined && fixed < minSize) {
      throw new RangeError(`The members of ${what} need ${minSize} bytes, but its size is ${fixed}`)
    }
    // Those that a hook places are checked then
    const readsSpace =
      type.size === undefined &&
      entries.some(
        (e) =>
          e.offset !== undefined && (e.optional || (e.size === undefined && needsSpace(e.plan))),
      )
    if (name !== undefined && readsSpace && !names.vars.has(SPACE)) {
      throw new TypeError(
        `The layout of ${what} depends on the space it is given, so its vars must list "${SPACE}"`,
      )
    }
    const vars = name === undefined ? [] : [...names.vars]
    const onLayout = this.hook(type.onLayout, what)
    const fixedSize = onLayout !== undefined ? undefined : type.size === undefined ? extent : fixed
    const isFixed = (e: Entry) => e.constOffset !== undefined && e.constSize !== undefined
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
      needsSpace: readsSpace || vars.includes(SPACE),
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
          (e) => isFixed(e) && !e.optional && (e.plan.kind !== "struct" || e.plan.simple),
        ),
      moves: !entries.every(isFixed),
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
      const after = last === undefined ? "At the start" : `Right after ${last.name}`
      const isNamed = this.open.at(-1) === what.slice(0, -name.length - 1)
      throw new TypeError(
        `${what} does not say where it starts. ${
          next === undefined
            ? `${after} is a place that varies, so it needs an onLayout hook`
            : `${after} is "at": ${next}. Only an onLayout hook can say instead`
        }, and its struct ${isNamed ? "names none" : "has no name, so it can have none"}`,
      )
    }
    if (byHook && field.to !== undefined) {
      throw new TypeError(`${what} says where it ends, but its onLayout hook says where it is`)
    }
    const index = before.length
    const constAt = typeof field.at === "number" ? field.at : undefined
    const offset = this.value(field.at, names, `The offset of ${what}`)
    const [size, constSize] = this.place(field, offset, names, what)
    let plan = this.expression(field, undefined, { ...names, byHook }, path, true)
    if (field.to !== undefined && plan.kind === "basic") {
      if (plan.fixedSize !== undefined) {
        throw new TypeError(`${what} says where it ends, but its type has a size`)
      }
      if (constSize !== undefined) plan = withFixedSize(plan, constSize, what)
    }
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
      offset,
      size,
      constOffset: constAt,
      constSize: size === undefined ? plan.fixedSize : constSize,
    }
  }

  /** The size of a field's place, if it says, and that again if it is always the same */
  place(
    field: FieldDeclaration,
    offset: Evaluate | undefined,
    names: Names,
    what: string,
  ): readonly [size: Evaluate | undefined, constSize: number | undefined] {
    // A struct written in place has its own size
    const size = isStruct(field) ? undefined : field.size
    if (field.to === undefined) {
      return [
        this.value(size, names, `The size of ${what}`),
        typeof size === "number" ? size : undefined,
      ]
    }
    if (field.size !== undefined) {
      throw new TypeError(`${what} says both its size and where it ends`)
    }
    const to = this.value(field.to, names, `The end of ${what}`)
    if (typeof field.at === "number" && typeof field.to === "number") {
      const length = lengthOf(field.at, field.to, what)
      return [() => length, length]
    }
    return [(scope) => lengthOf(offset!(scope), to(scope), what), undefined]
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

function constantEnd({ constOffset, constSize, optional }: Entry): number | undefined {
  if (constOffset === undefined || constSize === undefined || optional) return undefined
  return constOffset + constSize
}

function lengthOf(start: number, end: number, what: string): number {
  if (start <= end) return end - start
  throw new RangeError(`${what} ends at ${end}, before it starts, at ${start}`)
}

/** Note the vars that a struct lists, so that what is in it can read them */
function declareVars(what: string, { vars = [] }: StructExpression, names: Names): void {
  for (const name of vars) {
    if (typeof name !== "string" || !/^\$[A-Za-z_]\w*$/.test(name)) {
      throw new TypeError(
        `${what} has a var ${JSON.stringify(name)}, which is not a name that starts with $, such as "$length"`,
      )
    }
    if (names.vars.has(name)) throw new TypeError(`${what} has two vars named ${name}`)
    names.vars.add(name)
  }
}

/** Whether a member takes something from `alloc`, or something in it does */
const takesParams = (e: Entry): boolean =>
  e.isStatic || (e.plan.kind !== "basic" && e.plan.needsParams)

/** The vars that a hook can give what it places: those of a named struct, or of an array's items */
function takenVars(plan: Plan): readonly string[] {
  if (plan.kind === "basic" || (plan.kind === "array" && plan.named)) return []
  return plan.kind === "array" ? takenVars(plan.item) : plan.vars.filter((name) => name !== SPACE)
}

const isStruct = (type: TypeExpression): type is StructExpression => type.type === "struct"
const isArray = (type: TypeExpression): type is ArrayExpression => type.type === "array"

function checkOptions(what: string, type: object, takes: readonly string[]): void {
  for (const [name, value] of Object.entries(type)) {
    if (value === undefined || takes.includes(name)) continue
    const kind = "type" in type ? `the type ${String(type.type)}` : "a declaration without a type"
    throw new TypeError(`${what} has ${name}, which ${kind} does not take here`)
  }
}

function throwNotBasic(what: string, plan: StructPlan | ArrayPlan): never {
  throw new TypeError(
    `${what} gives a value to ${plan.kind === "struct" ? "a struct" : "an array"}, which is not supported yet`,
  )
}

/** A type in a place of a given size */
function withSize(plan: Plan, size: Value, what: string, isField: boolean): Plan {
  if (plan.kind !== "basic") {
    if (isField) return plan
    throw new TypeError(`${what} gives a size to ${plan.path}, which only a field can`)
  }
  if (plan.fixedSize !== undefined) {
    throw new TypeError(`${what} is given a size, but its type has one`)
  }
  if (typeof size === "number")
    return withFixedSize(plan, sizeOf(size, `The size of ${what}`), what)
  if (isField) return plan
  throw new TypeError(`The size of ${what} is not a number: only a field's can be a var`)
}

/** A type that always holds one value */
function withValue(plan: Plan, type: NamedExpression, what: string): BasicPlan {
  if (plan.kind !== "basic") return throwNotBasic(what, plan)
  if (plan.fixed !== undefined) {
    throw new TypeError(`${what} gives a value, but its type does already`)
  }
  const value = plan.type.parse === undefined ? type.value : plan.type.parse(type.value)
  const size = plan.fixedSize
  const bytes = size === undefined ? undefined : encodeExactly(plan.type, value, size, what)
  return { ...plan, readOnly: true, fixed: { value, bytes } }
}

/** Check that no two of a struct's fields that always start at the same place share bytes */
function checkOverlaps(what: string, entries: readonly Entry[]): void {
  const placed = entries.flatMap((e) =>
    e.constOffset === undefined
      ? []
      : [{ name: e.name, start: e.constOffset, size: e.constSize ?? Infinity }],
  )
  // One whose size is not fixed can be empty, but it is there to have bytes
  checkApart(what, placed)
}

/** Check that no two places share bytes. One without a size takes as many as it finds. */
function checkApart(
  what: string,
  places: { readonly name: string; readonly start: number; readonly size: number }[],
): void {
  const placed = places.filter((p) => 0 < p.size).toSorted((a, b) => a.start - b.start)
  // If any two overlap, so do two that are next to each other
  for (const [i, b] of placed.entries()) {
    const a = placed[i - 1]
    if (a === undefined || a.start + a.size <= b.start) continue
    const extent =
      a.size === Infinity ? "whose size is not fixed" : `which ends at ${a.start + a.size}`
    throw new RangeError(`${what}.${b.name} is at ${b.start}, which is in ${a.name}, ${extent}`)
  }
}

function needsSpace(plan: Plan): boolean {
  return plan.kind === "basic" ? plan.takesRest : plan.needsSpace
}

function expectsSomething(plan: Plan): boolean {
  return plan.kind === "basic" ? plan.fixed !== undefined : plan.expects
}

/** A type without a size, in a place of a known one: a fixed value's bytes are then known */
function withFixedSize(plan: BasicPlan, size: number, what: string): BasicPlan {
  const value = plan.fixed?.value
  const fixed = plan.fixed && { value, bytes: encodeExactly(plan.type, value, size, what) }
  return { ...plan, fixedSize: size, minSize: size, takesRest: false, fixed }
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

/** What a caller gives a struct, as what it is in would */
export function callerScope(plan: StructPlan | ArrayPlan, vars: object = {}): Scope {
  const scope = Object.create(null) as Record<string, unknown>
  for (const [name, value] of Object.entries(vars)) {
    if (plan.kind !== "struct" || !takenVars(plan).includes(name)) {
      throw new TypeError(`${plan.path} does not take ${name}`)
    }
    if (typeof value !== "number") {
      throw new TypeError(`${plan.path} is given ${String(value)} as ${name}, not a number`)
    }
    scope[name] = value
  }
  return scope
}

/** A struct whose members are being placed: what will be its frame */
interface Placing extends Pick<Frame, "dataView" | "byteOffset" | "scope" | "values"> {
  readonly plan: StructPlan
  /** Where its members must end */
  readonly limit: number
  /** Each member's, or -1 for one that has no place yet */
  readonly offsets: number[]
  readonly sizes: number[]
  readonly children: (Frame | undefined)[]
  readonly filling: Filling | undefined
}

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
    const scope = plan.named ? NO_VARS : outer
    return new Frame(
      plan,
      dataView,
      start,
      size,
      scope,
      undefined,
      undefined,
      undefined,
      undefined,
      0,
      0,
    )
  }
  const filling = outerFilling && fillingOf(plan, outerFilling)
  const scope = plan.named ? varsOf(plan, space, outer) : outer
  const limit = plan.size === undefined ? space : plan.size(scope)
  if (space < limit) throwTooShort(plan.path, limit, space)
  const { entries, onLayout } = plan
  const offsets: number[] = []
  const sizes: number[] = []
  const children: (Frame | undefined)[] = []
  const values = onLayout === undefined && filling === undefined ? undefined : []
  const placing: Placing = {
    plan,
    dataView,
    byteOffset: start,
    scope,
    limit,
    offsets,
    sizes,
    children,
    values,
    filling,
  }
  for (const e of entries) {
    if (e.offset === undefined) leaveOut(placing, e, -1)
    else {
      const offset = e.offset(scope)
      const isThere = !e.optional || Math.max(e.constSize ?? 0, e.plan.minSize) <= limit - offset
      if (isThere) placeMember(placing, e, offset, e.size?.(scope), scope)
      else leaveOut(placing, e, offset)
    }
  }
  const end = onLayout === undefined ? undefined : runLayout(placing, onLayout)
  let extent = 0
  for (const [i, size] of sizes.entries()) {
    if (0 <= size) extent = Math.max(extent, offsets[i]! + size)
    else if (filling !== undefined) checkNotGiven(filling, entries[i]!)
  }
  if (plan.moves) {
    const places = entries.map(({ name }, i) => ({ name, start: offsets[i]!, size: sizes[i]! }))
    checkApart(plan.path, places)
  }
  const size = end ?? (plan.size === undefined ? extent : limit)
  if (space < size) throwTooShort(plan.path, size, space)
  if (size < extent) {
    throw new RangeError(`The members of ${plan.path} need ${extent} bytes, but it is ${size}`)
  }
  return new Frame(plan, dataView, start, size, scope, offsets, sizes, children, values, 0, 0)
}

/** Note that a member is not there, or has no place yet */
function leaveOut({ offsets, sizes, children }: Placing, { index }: Entry, offset: number): void {
  offsets[index] = offset
  sizes[index] = -1
  children[index] = undefined
}

/**
 * Put a member in its place
 *
 * @param given The size of its place, if that does not follow from its type
 * @param scope The vars of what is in it
 */
function placeMember(
  placing: Placing,
  e: Entry,
  offset: number,
  given: number | undefined,
  scope: Scope,
  options?: ArrayOptions,
): void {
  const { dataView, byteOffset, limit, filling } = placing
  const left = limit - offset
  if (left < 0) throw new RangeError(`${e.path} starts ${-left} bytes past the end of its struct`)
  if (given !== undefined && left < given) throwTooShort(e.path, given, left)
  let size: number
  let child: Frame | undefined
  if (e.plan.kind === "basic") {
    size = given ?? e.plan.fixedSize ?? left
    if (left < size) throwTooShort(e.path, size, left)
    if (filling !== undefined) fill(placing, e, e.plan, byteOffset + offset, size, filling)
  } else {
    const own = filling && fillingFor(filling, e.name)
    child = frameOf(e.plan, dataView, byteOffset + offset, given ?? left, scope, own, options)
    size = given ?? child.byteLength
    // A struct must fill the place it is given
    if (child.byteLength !== size) {
      throw new RangeError(`${e.path} is ${child.byteLength} bytes, but its place is ${size}`)
    }
  }
  placing.offsets[e.index] = offset
  placing.sizes[e.index] = size
  placing.children[e.index] = child
}

/** A named struct's vars: what the struct around it has under the same names */
function varsOf(plan: StructPlan, space: number, outer: Scope): Scope {
  if (plan.vars.length === 0) return NO_VARS
  const scope = Object.create(null) as Record<string, unknown>
  for (const name of plan.vars) {
    if (name === SPACE) scope[name] = space
    else if (name in outer) scope[name] = outer[name]
    else throw new TypeError(`${plan.path} needs ${name}`)
  }
  return scope
}

// ---------------------------------------------------------------------------------------------
// What an `onLayout` hook is given

/** Have a struct's hook place the members that the library does not, and say where it ends */
function runLayout(placing: Placing, { name, run }: Hook): number {
  const { plan, scope, offsets } = placing
  const given = run({
    fields: fieldsOf(placing),
    vars: scope === NO_VARS ? scope : { ...scope },
  }) as { readonly end?: unknown } | undefined | null
  const end = given?.end
  if (typeof end !== "number") {
    throw new TypeError(
      `The hook ${name} must give where ${plan.path} ends, as { end: 8 }, not ${JSON.stringify(given)}`,
    )
  }
  for (const e of plan.entries) {
    if (offsets[e.index] !== -1 || e.optional) continue
    throw new TypeError(`The hook ${name} must place ${plan.path}.${e.name}`)
  }
  return sizeOf(end, `The end of ${plan.path}`)
}

type Layout = Placing | Frame

/** The fields of a struct, as a hook is given them */
function fieldsOf(struct: Layout): { readonly [name: string]: FieldPlace | undefined } {
  const fields = Object.create(null) as Record<string, FieldPlace | undefined>
  for (const e of (struct.plan as StructPlan).entries) {
    // One that is for the hook to place is there for that, though it has no size yet
    const isThere = 0 <= sizeIn(struct, e) || (e.offset === undefined && "limit" in struct)
    fields[e.name] = isThere ? new FieldPlace(struct, e) : undefined
  }
  return fields
}

/** What a hook can say of a field's place, besides where it starts */
const PLACE_OPTIONS = ["at", "size", "to", "length", "stride", "vars"]

/**
 * A field, as an `onLayout` hook is given it: where it is, and what it holds; and for one that the
 * library leaves to the hook, `place`
 */
class FieldPlace {
  readonly #struct: Layout
  readonly #entry: Entry

  constructor(struct: Layout, entry: Entry) {
    this.#struct = struct
    this.#entry = entry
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
    // One that is being placed has the frame already
    if (!("limit" in struct)) {
      struct.children ??= []
      struct.children[this.#entry.index] ??= memberFrame(struct, this.#entry)
    }
    return fieldsOf(struct.children![this.#entry.index]!)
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
    if (e.offset !== undefined || !("limit" in struct)) {
      throw new TypeError(`${this.#path} is placed already, by the library`)
    }
    if (struct.offsets[e.index] !== -1) throw new TypeError(`${this.#path} is placed twice`)
    for (const name in options) {
      if (PLACE_OPTIONS.includes(name)) continue
      throw new TypeError(`${this.#path} is given ${name}, which no place takes`)
    }
    const at = this.#number(options.at, "offset")
    const size = this.#sizeOfPlace(at, options)
    const { plan } = e
    const isArray = plan.kind === "array"
    const length = this.#option(options.length, "length", isArray && plan.length === undefined)
    const stride = this.#option(options.stride, "stride", isArray && !plan.hasStride)
    // As for a field that the library places, which is checked when it is bound
    const isOpen = isArray && length !== undefined ? needsSpace(plan.item) : needsSpace(plan)
    if (size === undefined && e.size === undefined && isOpen && !struct.plan.vars.includes(SPACE)) {
      throw new TypeError(
        `${this.#path} would take the rest of the space: give it a size, or list "${SPACE}" in the vars of ${struct.plan.path}`,
      )
    }
    const scope = options.vars === undefined ? struct.scope : this.#scope(options.vars)
    placeMember(struct, e, at, size ?? e.size?.(struct.scope), scope, { length, stride })
    return this
  }

  get #path(): string {
    return `${this.#struct.plan.path}.${this.#entry.name}`
  }

  #placed(): Layout {
    const struct = this.#struct
    if (0 <= sizeIn(struct, this.#entry)) return struct
    throw new TypeError(`${this.#path} has no place yet`)
  }

  #sizeOfPlace(
    at: number,
    options: { readonly size?: number; readonly to?: number },
  ): number | undefined {
    const { plan, size } = this.#entry
    if (options.size === undefined && options.to === undefined) return undefined
    if (options.size !== undefined && options.to !== undefined) {
      throw new TypeError(`${this.#path} is given both its size and where it ends`)
    }
    if (size !== undefined || (plan.kind === "basic" && plan.fixedSize !== undefined)) {
      throw new TypeError(`${this.#path} is given a size, but the library says it`)
    }
    if (options.size !== undefined) return this.#number(options.size, "size")
    const to = this.#number(options.to, "end")
    return at <= to ? to - at : lengthOf(at, to, this.#path)
  }

  /** A size or a position. The text of an error takes longer to make than all the rest. */
  #number(value: unknown, name: string): number {
    if (typeof value === "number" && Number.isSafeInteger(value) && 0 <= value) return value
    return sizeOf(value, `The ${name} of ${this.#path}`)
  }

  #option(value: number | undefined, name: string, isOpen: boolean): number | undefined {
    if (value === undefined) return undefined
    if (isOpen) return this.#number(value, name)
    const { kind } = this.#entry.plan
    throw new TypeError(
      `${this.#path} is given a ${name}, but ${kind === "array" ? "the library says it" : "it is not an array"}`,
    )
  }

  /** The vars of what is in it: those of the struct it is in, and those given */
  #scope(vars: { readonly [name: string]: number }): Scope {
    const { scope } = this.#struct
    const takes = takenVars(this.#entry.plan)
    for (const [name, value] of Object.entries(vars)) {
      if (!takes.includes(name)) throw new TypeError(`${this.#path} does not take ${name}`)
      if (typeof value !== "number") {
        throw new TypeError(`${this.#path} is given ${String(value)} as ${name}, not a number`)
      }
    }
    return Object.assign(Object.create(null) as Record<string, unknown>, scope, vars)
  }
}

// ---------------------------------------------------------------------------------------------
// Making a struct

/** Note what a field is to hold, if `alloc` is given that or the library says */
function fill(
  placing: Placing,
  { name, path, index, isStatic }: Entry,
  { type, fixed }: BasicPlan,
  start: number,
  size: number,
  { params, writes }: Filling,
): void {
  const value = isStatic ? (params as Scope)[name] : fixed?.value
  if (value === undefined) {
    if (isStatic) throw new TypeError(`${placing.plan.path} needs ${path}`)
    return
  }
  const bytes = encodeExactly(type, value, size, path)
  writes.push({ start, bytes })
  // What reading it will give
  placing.values![index] = type.read(new DataView(bytes.buffer, bytes.byteOffset, size), 0, size)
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
    return new Frame(
      plan,
      dataView,
      start,
      size,
      scope,
      undefined,
      undefined,
      undefined,
      undefined,
      count,
      stride,
    )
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
  return new Frame(
    plan,
    dataView,
    start,
    at,
    scope,
    offsets,
    undefined,
    undefined,
    undefined,
    offsets.length,
    0,
  )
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
    if (plan.vars.includes(name)) {
      throw new TypeError(`${plan.path} is given ${name}, which it takes from what it is in`)
    }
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
  return (
    struct.byteOffset + (struct.offsets === undefined ? e.constOffset! : struct.offsets[e.index]!)
  )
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

function numberOf(value: unknown, what: string): number {
  if (typeof value === "bigint" && BigInt(Number.MIN_SAFE_INTEGER) <= value) {
    if (value <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(value)
  }
  if (typeof value === "number") return value
  throw new RangeError(`${what} reads ${String(value)}, which is not a number it can use exactly`)
}

export function sizeOf(value: unknown, what: string): number {
  const n = numberOf(value, what)
  if (Number.isSafeInteger(n) && 0 <= n) return n
  throw new RangeError(`${what} is ${n}, which is not a non-negative integer`)
}

function throwTooShort(what: string, needed: number, available: number): never {
  throw new RangeError(`${what} needs ${needed} bytes, but only ${available} are left`)
}
