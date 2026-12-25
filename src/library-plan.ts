/**
 * @file The walk: from a library and an environment to a plan of where everything is, and from a
 *   plan and some bytes to a frame, which says where everything is in those bytes. Nothing here
 *   says what a struct or an array becomes: that is an interpretation's (library-interpret.ts). A
 *   named struct has a scope of its own, which holds its vars: they are settled first, and then the
 *   sizes and positions in it read them, and the structs in it start with those they list too. A
 *   struct written in place shares the scope around it.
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

/** A member of a struct, placed */
export interface Entry {
  readonly name: string
  readonly index: number
  /** Its path from the start of the named struct, for messages and references */
  readonly path: string
  /** The index of each struct written in place that it is in, and its own, from the root */
  readonly steps: readonly number[]
  readonly plan: Plan
  readonly optional: boolean
  readonly readOnly: boolean
  readonly offset: Evaluate
  readonly size: Evaluate | undefined
  /** Where it starts, and its size, if they are the same whatever the bytes */
  readonly constOffset: number | undefined
  readonly constSize: number | undefined
  /** The var that it holds, if its value is one */
  readonly holds: string | undefined
}

/** Something a struct's layout can read, known before anything in it is placed */
export interface Var {
  readonly name: string
  /**
   * What gives it: a field of the struct, the space the struct is given, or else the `onLayout`
   * hook, which can take what the struct around it has for it
   */
  readonly from: Entry | "space" | "context"
  /** For a field, where it is from the start of the struct, and its size */
  readonly offset: number
  readonly size: number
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
  readonly path: string
  readonly entries: readonly Entry[]
  readonly size: Evaluate | undefined
  readonly fixedSize: number | undefined
  readonly minSize: number
  readonly takesRest: boolean
  /** Whether where it starts says where everything in it is, so that a frame needs no more */
  readonly simple: boolean
  /** Whether where its members are depends on the bytes, so that they could turn out to overlap */
  readonly moves: boolean
  /** Whether paths start from it: it has a name, or is an item of an array */
  readonly root: boolean
  readonly vars: readonly Var[]
  /** Gives the vars that no field does, from those that have a value and the bytes */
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
  readonly stride: Evaluate | undefined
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
  readonly children: readonly (Frame | undefined)[] | undefined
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
    children: readonly (Frame | undefined)[] | undefined,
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
    this.count = count
    this.stride = stride
  }
}

// ---------------------------------------------------------------------------------------------
// From a library to a plan

/** The names of a scope, while the type it belongs to is planned */
interface Names {
  readonly vars: Set<string>
  /** The field that holds each var, for those planned so far */
  readonly held: Map<string, Entry>
  /** Whether it is of an array's item written in place */
  readonly inItem: boolean
}

/**
 * Plan every type of a library
 *
 * @throws {TypeError} If the library uses what it does not declare, a size or an offset reads what
 *   is not a var of its struct, a type contains itself, or the environment lacks something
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
      throw new TypeError(`The library has no type ${name}`)
    }
    if (this.open.includes(name)) {
      throw new TypeError(
        `${name} contains itself, which is not supported: ${[...this.open, name].join(" > ")}`,
      )
    }
    this.open.push(name)
    const names: Names = { vars: new Set(), held: new Map(), inItem: false }
    const plan = this.declared(this.library.types[name]!, name, names)
    this.open.pop()
    this.plans.set(name, plan)
    return plan
  }

  /** The plan of a type where it is used, by name or written out there, except as a field */
  type(ref: TypeRef, names: Names, path: string): Plan {
    return typeof ref === "string"
      ? this.used(this.named(ref), names, path)
      : this.expression(ref, undefined, names, path, [], false)
  }

  /** Check that a struct can have what it needs from the one that it is used in */
  used(plan: Plan, names: Names, path: string): Plan {
    if (plan.kind !== "struct" || plan.onLayout !== undefined) return plan
    const missing = plan.vars.find((v) => v.from === "context" && !names.vars.has(v.name))
    if (missing === undefined) return plan
    const outer = this.open.at(-1)!
    throw new TypeError(
      `${this.where(undefined, path)} is a ${plan.path}, which needs ${missing.name}, ${
        this.library.types[outer]?.type === "array"
          ? "but an array with a name has no vars: write it in place"
          : `so ${outer} must list that in its vars too`
      }`,
    )
  }

  /** The plan of what a library says of a name */
  declared(type: TypeDeclaration, name: string, names: Names): Plan {
    if (name === "struct" || name === "array") {
      throw new TypeError(`${name} is not a name the library can declare: it is a kind of type`)
    }
    if (type.type === undefined) return this.basic(type, name)
    return this.expression(type, name, names, "", [], false)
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
    steps: readonly number[],
    isField: boolean,
  ): Plan {
    const what = this.where(name, path)
    if (typeof type?.type !== "string") throw new TypeError(`${what} has no type`)
    const more = isField ? ["at", "to", "readonly", "optional"] : []
    if (isStruct(type)) {
      checkOptions(what, type, ["type", "fields", "size", "vars", "onLayout", "onFinish", ...more])
      return this.struct(type, name, names, path, steps)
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
    return "value" in type ? withValue(plan, type, what, isField) : plan
  }

  where(name: string | undefined, path: string): string {
    return path === "" ? (name ?? "The type") : `${this.open.at(-1) ?? ""}.${path}`
  }

  basic(type: BasicDeclaration, name: string): BasicPlan {
    checkOptions(name, type, ["size"])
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
      fixed: undefined,
    }
  }

  array(type: ArrayExpression, name: string | undefined, names: Names, path: string): ArrayPlan {
    const what = this.where(name, path)
    // The fields of an item written in place have a value for each item, so they hold no vars
    const item = this.type(type.of, { ...names, inItem: true }, path === "" ? "[]" : `${path}[]`)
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
    steps: readonly number[],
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
      throw new TypeError(
        `${what} ${has}, but it has no name: ${names.inItem ? "give it one" : "that is for the struct it is in"}`,
      )
    }
    const entries: Entry[] = []
    let minSize = 0
    let extent: number | undefined = 0
    for (const [key, field] of Object.entries(type.fields)) {
      // JavaScript puts such keys before the others, whatever order they were written in
      if (/^\d+$/.test(key)) throw new TypeError(`${what} has a field named ${key}, a number`)
      const e = this.entry(key, field, entries, names, prefix, steps)
      entries.push(e)
      if (e.holds !== undefined) names.held.set(e.holds, e)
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
    const readsSpace =
      type.size === undefined &&
      entries.some((e) => e.optional || (e.size === undefined && needsSpace(e.plan)))
    const vars = name === undefined ? [] : this.vars(names, what, entries, readsSpace)
    const fixedSize = type.size === undefined ? extent : fixed
    const isFixed = (e: Entry) => e.constOffset !== undefined && e.constSize !== undefined
    return {
      kind: "struct",
      named: name !== undefined,
      root: steps.length === 0,
      path: what,
      entries,
      size,
      vars,
      onLayout: this.onLayout(type, what, vars),
      onFinish: this.hook(type.onFinish, what),
      needsSpace: readsSpace || vars.some((v) => v.from === "space"),
      needsParams: vars.some((v) => typeof v.from === "object") || entries.some(takesParams),
      expects: type.onFinish !== undefined || entries.some((e) => expectsSomething(e.plan)),
      fixedSize,
      minSize: fixed ?? minSize,
      takesRest:
        type.size === undefined &&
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

  /** What gives each of the vars that a named struct lists */
  vars(names: Names, what: string, entries: readonly Entry[], readsSpace: boolean): Var[] {
    if (readsSpace && !names.vars.has(SPACE)) {
      throw new TypeError(
        `The layout of ${what} depends on the space it is given, so its vars must list "${SPACE}"`,
      )
    }
    return Array.from(names.vars, (name) => {
      if (name === SPACE) return { name, from: "space", offset: 0, size: 0 }
      const e = names.held.get(name)
      if (e === undefined) return { name, from: "context", offset: 0, size: 0 }
      // It is read before anything is placed
      let offset = 0
      let within = entries
      for (const i of e.steps) {
        const step = within[i]!
        if (step.constOffset === undefined || step.optional) return throwMoves(what, e)
        offset += step.constOffset
        within = step.plan.kind === "struct" ? step.plan.entries : []
      }
      if (e.constSize === undefined) return throwMoves(what, e)
      return { name, from: e, offset, size: e.constSize }
    })
  }

  /** The hook that gives the vars that are not fields, if there are any */
  onLayout(type: StructExpression, what: string, vars: readonly Var[]): Hook | undefined {
    if (type.onLayout !== undefined && !vars.some((v) => v.from === "context")) {
      throw new TypeError(
        `${what} names an onLayout hook, ${type.onLayout}, but has no vars for it to give`,
      )
    }
    return this.hook(type.onLayout, what)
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
    outerSteps: readonly number[],
  ): Entry {
    const path = prefix + name
    const what = this.where(undefined, path)
    if (field.at === undefined) {
      const last = before.at(-1)
      const next = last === undefined ? 0 : constantEnd(last)
      const after = last === undefined ? "At the start" : `Right after ${last.name}`
      throw new TypeError(
        `${what} does not say where it starts. ${after} is ${
          next === undefined
            ? "a place that depends on the bytes: a var, which the onLayout hook gives"
            : `"at": ${next}`
        }`,
      )
    }
    const index = before.length
    const constAt = typeof field.at === "number" ? field.at : undefined
    const offset = this.value(field.at, names, `The offset of ${what}`)
    const [size, constSize] = this.place(field, offset, names, what)
    const holds = this.holds(field, names, what)
    const steps = [...outerSteps, index]
    let plan = this.expression(field, undefined, names, path, steps, true)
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
    const optional = field.optional === true
    return {
      name,
      index,
      path,
      steps,
      plan,
      optional,
      readOnly: isReadOnly || plan.kind !== "basic" || plan.readOnly,
      offset,
      size,
      constOffset: constAt,
      constSize: size === undefined ? plan.fixedSize : constSize,
      holds,
    }
  }

  /** The var that a field holds, if its value is one */
  holds(field: FieldDeclaration, names: Names, what: string): string | undefined {
    const name = "value" in field ? varIn(field.value) : undefined
    if (name === undefined) return undefined
    if (names.inItem) {
      throw new TypeError(
        `${what} holds ${name}, but it is in an item of an array, so each would have one: give the item's type a name`,
      )
    }
    if (name === SPACE) throw new TypeError(`${what} holds ${name}, which a struct's place gives`)
    if (!names.vars.has(name)) {
      throw new TypeError(
        `${what} holds ${name}, which is not one of the vars of ${this.open.at(-1)}. The text itself is written $${name}`,
      )
    }
    const other = names.held.get(name)
    if (other !== undefined) {
      throw new TypeError(`${what} holds ${name}, but ${other.path} does already`)
    }
    return name
  }

  /** The size of a field's place, if it says, and that again if it is the same whatever the bytes */
  place(
    field: FieldDeclaration,
    offset: Evaluate,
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
    return [(scope) => lengthOf(offset(scope), to(scope), what), undefined]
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

/** The var that a field's value names, if it does: a text that starts with `$` is written `$$` */
function varIn(value: unknown): string | undefined {
  return typeof value === "string" && /^\$(?!\$)/.test(value) ? value : undefined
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

function throwMoves(what: string, { path, holds }: Entry): never {
  throw new TypeError(
    `${what}.${path} holds ${holds}, but where it is depends on the bytes: vars are read before anything is placed`,
  )
}

/** Whether a member takes something from `alloc`, or something in it does */
const takesParams = (e: Entry): boolean => e.plan.kind !== "basic" && e.plan.needsParams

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
  throw new TypeError(`The size of ${what} is not a number: only a field's can depend on the bytes`)
}

/** A type that always holds one value, or for a field, a var */
function withValue(plan: Plan, type: NamedExpression, what: string, isField: boolean): BasicPlan {
  if (plan.kind !== "basic") return throwNotBasic(what, plan)
  if (plan.fixed !== undefined) {
    throw new TypeError(`${what} gives a value, but its type does already`)
  }
  const name = varIn(type.value)
  if (name !== undefined) {
    if (isField) return { ...plan, readOnly: true }
    throw new TypeError(
      `${what} holds ${name}, which only a field can. The text itself is written $${name}`,
    )
  }
  const written =
    typeof type.value === "string" && type.value.startsWith("$$") ? type.value.slice(1) : type.value
  const value = plan.type.parse === undefined ? written : plan.type.parse(written)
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
  /**
   * The vars that its fields hold, and what its members are made from, by the member's name; for an
   * array, that of each item
   */
  readonly params: unknown
  /** Shared by everything in the struct */
  readonly draft: Draft
}

/** What is placed so far of a struct that is being made */
export interface Draft {
  /** What to write, once there are bytes */
  readonly writes: Write[]
  /** Where the last of what is placed ends */
  end: number
  /** The bytes that `onLayout` hooks read, as far as they are known */
  readonly known: () => DataView
}

export interface Write {
  readonly entry: Entry
  readonly type: BasicType
  readonly start: number
  readonly size: number
  readonly value: unknown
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
): Frame {
  return plan.kind === "struct"
    ? structFrame(plan, dataView, start, space, outer, filling)
    : arrayFrame(plan, dataView, start, space, plan.named ? NO_VARS : outer, filling)
}

const NO_VARS: Scope = Object.freeze(Object.create(null) as Scope)

/** What a caller gives a struct, as what it is in would */
export function callerScope(plan: StructPlan | ArrayPlan, vars: object = {}): Scope {
  const scope = Object.create(null) as Record<string, unknown>
  for (const [name, value] of Object.entries(vars)) {
    if (plan.kind !== "struct" || !plan.vars.some((v) => v.name === name && v.from === "context")) {
      throw new TypeError(`${plan.path} does not take ${name}`)
    }
    if (typeof value !== "number") {
      throw new TypeError(`${plan.path} is given ${String(value)} as ${name}, not a number`)
    }
    scope[name] = value
  }
  return scope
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
    return new Frame(plan, dataView, start, size, scope, undefined, undefined, undefined, 0, 0)
  }
  const { entries } = plan
  const filling = outerFilling && fillingOf(plan, outerFilling)
  const scope = plan.named ? settle(plan, dataView, start, space, outer, filling) : outer
  const limit = plan.size === undefined ? space : plan.size(scope)
  if (space < limit) throwTooShort(plan.path, limit, space)
  const offsets: number[] = []
  const sizes: number[] = []
  const children: (Frame | undefined)[] = []
  let extent = 0
  for (const e of entries) {
    const offset = e.offset(scope)
    const left = limit - offset
    let size = -1
    let child: Frame | undefined
    if (!e.optional || Math.max(e.constSize ?? 0, e.plan.minSize) <= left) {
      if (left < 0)
        throw new RangeError(`${e.path} starts ${-left} bytes past the end of its struct`)
      const given = e.size === undefined ? undefined : e.size(scope)
      if (given !== undefined && left < given) throwTooShort(e.path, given, left)
      if (e.plan.kind === "basic") {
        size = given ?? e.plan.fixedSize ?? left
        if (left < size) throwTooShort(e.path, size, left)
        if (filling !== undefined) fill(e, e.plan.type, start + offset, size, scope, filling)
      } else {
        child = frameOf(
          e.plan,
          dataView,
          start + offset,
          given ?? left,
          scope,
          filling && fillingFor(filling, e.name),
        )
        size = given ?? child.byteLength
        // A struct must fill the place it is given
        if (child.byteLength !== size) {
          throw new RangeError(`${e.path} is ${child.byteLength} bytes, but its place is ${size}`)
        }
      }
    }
    if (filling !== undefined) {
      filling.draft.end = Math.max(filling.draft.end, start + offset + Math.max(size, 0))
    }
    offsets.push(offset)
    sizes.push(size)
    children.push(child)
    extent = Math.max(extent, offset + Math.max(size, 0))
  }
  if (plan.moves) {
    const places = entries.map(({ name }, i) => ({ name, start: offsets[i]!, size: sizes[i]! }))
    checkApart(plan.path, places)
  }
  if (limit < extent) {
    throw new RangeError(`The members of ${plan.path} need ${extent} bytes, but it is ${limit}`)
  }
  const size = plan.size === undefined ? extent : limit
  return new Frame(plan, dataView, start, size, scope, offsets, sizes, children, 0, 0)
}

/**
 * Work out a named struct's vars, before anything in it is placed. Each starts with what it is in
 * the struct around it, if that has it, and then a field or the hook of its own can give it.
 */
function settle(
  plan: StructPlan,
  dataView: DataView,
  start: number,
  space: number,
  outer: Scope,
  filling: Filling | undefined,
): Scope {
  const scope = Object.create(null) as Record<string, unknown>
  for (const { name, from, offset, size } of plan.vars) {
    if (from === "space") scope[name] = space
    else if (from === "context") {
      if (name in outer) scope[name] = numberOf(outer[name], `${name} of ${plan.path}`)
    } else if (filling === undefined) {
      if (space < offset + size) {
        throwTooShort(`${plan.path}.${from.path}`, size, Math.max(space - offset, 0))
      }
      scope[name] = (from.plan as BasicPlan).type.read(dataView, start + offset, size)
    } else {
      // Not what the struct around it has: a field that is left out is a mistake
      const value = (filling.params as Scope)[name]
      if (value === undefined) throw new TypeError(`${plan.path} needs ${name}`)
      scope[name] = value
    }
  }
  if (plan.onLayout !== undefined) {
    const all = filling === undefined ? dataView : filling.draft.known()
    const from = Math.min(start, all.byteLength)
    const size = Math.min(space, all.byteLength - from)
    const data = new DataView(all.buffer, all.byteOffset + from, size)
    runLayout(plan, plan.onLayout, scope, data)
  }
  for (const { name } of plan.vars) {
    if (name in scope) continue
    throw new TypeError(
      plan.onLayout === undefined
        ? `${plan.path} needs ${name}`
        : `The hook ${plan.onLayout.name} must give ${name} of ${plan.path}, since nothing else does`,
    )
  }
  return scope
}

/** Give a struct's hook the vars that have a value, and its bytes, and add the vars that it gives */
function runLayout(
  plan: StructPlan,
  { name, run }: Hook,
  scope: Record<string, unknown>,
  data: DataView,
): void {
  const given = run({ ...scope }, data)
  if (typeof given !== "object" || given === null) {
    throw new TypeError(
      `The hook ${name} must give an object for ${plan.path}, not ${String(given)}`,
    )
  }
  for (const [key, value] of Object.entries(given)) {
    if (!plan.vars.some((v) => v.name === key && v.from === "context")) {
      throw new TypeError(
        `The hook ${name} gives ${key}, which is not a var of ${plan.path} for it to give`,
      )
    }
    if (typeof value !== "number") {
      throw new TypeError(
        `The hook ${name} must give a number for ${key} of ${plan.path}, not ${String(value)}`,
      )
    }
    scope[key] = value
  }
}

function arrayFrame(
  plan: ArrayPlan,
  dataView: DataView,
  start: number,
  space: number,
  scope: Scope,
  filling: Filling | undefined,
): Frame {
  const { item, path } = plan
  const length = plan.length?.(scope)
  if (plan.stride !== undefined) {
    const stride = plan.stride(scope)
    if (stride < 1) throw new RangeError(`The stride of ${path} must be positive, not ${stride}`)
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
      count,
      stride,
    )
  }
  // The items' sizes depend on their bytes, or on fields outside them: go through them all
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
    const from = plan.vars.find((v) => v.name === name)?.from
    if (from === "space") {
      throw new TypeError(`${plan.path} is given ${name}, but its place gives it that`)
    }
    if (from === "context") {
      throw new TypeError(`${plan.path} is given ${name}, which it takes from what it is in`)
    }
    if (from === undefined && !plan.entries.some((e) => e.name === name && takesParams(e))) {
      throw new TypeError(`${plan.path} does not take ${name}`)
    }
  }
  return { ...filling, params }
}

/** Note what a field is to hold, if the library says */
function fill(
  entry: Entry,
  type: BasicType,
  start: number,
  size: number,
  scope: Scope,
  { draft }: Filling,
): void {
  const value =
    entry.holds === undefined ? (entry.plan as BasicPlan).fixed?.value : scope[entry.holds]
  if (value === undefined) return
  draft.writes.push({ entry, type, start, size, value })
}

function checkCount(plan: ArrayPlan, { params }: Filling, count: number): void {
  if (Array.isArray(params) && params.length === count) return
  throw new RangeError(
    `${plan.path} has ${count} items, so it needs a list of what as many are made from${Array.isArray(params) ? `, not ${params.length}` : ""}`,
  )
}

/** Where a member starts in the DataView */
export function startIn(struct: Frame, e: Entry): number {
  return (
    struct.byteOffset + (struct.offsets === undefined ? e.constOffset! : struct.offsets[e.index]!)
  )
}

/** A member's size, or -1 for an optional one that is not there */
export function sizeIn(struct: Frame, e: Entry): number {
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
