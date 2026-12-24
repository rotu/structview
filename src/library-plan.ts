/**
 * @file The walk: from a library and an environment to a plan of where everything is, and from a
 *   plan and some bytes to a frame, which says where everything is in those bytes. Nothing here
 *   says what a struct or an array becomes: that is an interpretation's (library-interpret.ts). A
 *   named type has a scope of its own, the values its static fields have in the bytes, which the
 *   sizes and offsets in it read. A struct written in place shares the scope around it.
 */

import { encodeExactly } from "./library-values.ts"
import type {
  Argument,
  ArrayExpression,
  BaseDeclaration,
  BasicDeclaration,
  BasicType,
  Environment,
  ExpectationType,
  FieldDeclaration,
  Library,
  NamedExpression,
  StructExpression,
  TypeDeclaration,
  TypeExpression,
  TypeRef,
  Value,
} from "./library.ts"

/** The values read so far that sizes and offsets read, by slot */
type Scope = unknown[]
/** Works a size or an offset out. `space` is the space its struct is given. */
type Evaluate = (scope: Scope, space: number) => number

/** What a value should be: one that is always the same, one worked out, or one that is accepted */
export interface Expectation {
  /** The value it always has, and its bytes, if its size is known */
  readonly fixed?: { readonly value: unknown; readonly bytes: Uint8Array | undefined }
  readonly value?: (...args: unknown[]) => unknown
  /** What `value` takes */
  readonly takes: readonly ("bytes" | "number")[]
  readonly accepts?: (value: unknown) => boolean
}

/**
 * What `value` is given, from the bytes. `root` is the struct that paths start from: a named one,
 * or an item of an array.
 */
export interface Given {
  readonly get: (root: Frame) => unknown
  /** The fields it reads */
  readonly reads: readonly Entry[]
  /** Which bytes it reads, from the start of the DataView */
  readonly span: ((root: Frame) => readonly [from: number, to: number]) | undefined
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
  readonly expects: readonly Expectation[]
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
  /** Whether it is a field for the layout to read */
  readonly isStatic: boolean
  readonly readOnly: boolean
  readonly offset: Evaluate
  readonly size: Evaluate | undefined
  /** Where it starts, and its size, if they are the same whatever the bytes */
  readonly constOffset: number | undefined
  readonly constSize: number | undefined
  /** Where its value, start, and end are kept in the scope, if a size or an offset reads them */
  slot: number | undefined
  startSlot: number | undefined
  endSlot: number | undefined
  /** What the function that works out its value is given */
  given: readonly Given[]
}

/** What a struct needs to be made: a field in it, or, without one, its space */
export interface Param {
  readonly name: string
  readonly entry: Entry | undefined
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
  /** Whether paths start from it: it has a name, or is an item of an array */
  readonly root: boolean
  readonly params: readonly Param[]
  /** Whether where things are in it depends on the space it is given */
  readonly needsSpace: boolean
  /** Whether making it as a member takes params, its own or those of what is in it */
  readonly needsParams: boolean
  /** Whether something in it is expected to have some value */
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
  /** What is placed so far, by path */
  readonly entries: Map<string, Entry>
  slots: number
  /** What to do once everything in the scope is placed */
  readonly later: (() => void)[]
  /** Whether it is of an array's item written in place */
  readonly inItem: boolean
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
    const names: Names = { entries: new Map(), slots: 0, later: [], inItem: false }
    const plan = this.declared(this.library.types[name]!, name, names)
    for (const step of names.later) step()
    finish(plan)
    this.open.pop()
    this.plans.set(name, plan)
    return plan
  }

  /** The plan of a type where it is used, by name or written out there, except as a field */
  type(ref: TypeRef, names: Names, path: string): Plan {
    return typeof ref === "string"
      ? this.named(ref)
      : this.expression(ref, undefined, names, path, [], false)
  }

  /** The plan of what a library says of a name */
  declared(type: TypeDeclaration, name: string, names: Names): Plan {
    if (name === "struct" || name === "array") {
      throw new TypeError(`${name} is not a name the library can declare: it is a kind of type`)
    }
    if ("base" in type) return this.withBase(type, name, names)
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
    const more = isField ? ["at", "role", "optional"] : []
    if (isStruct(type)) {
      checkOptions(what, type, ["type", "fields", "size", "params", ...more])
      return this.struct(type, name, names, path, steps)
    }
    if (isArray(type)) {
      const place = isField ? ["size"] : []
      checkOptions(what, type, ["type", "of", "length", "stride", ...place, ...more])
      return this.array(type, name, names, path)
    }
    checkOptions(what, type, ["type", "value", "size", ...(isField ? ["args"] : []), ...more])
    let plan = this.named(type.type)
    if (type.size !== undefined) plan = withSize(plan, type.size, what, isField)
    return "value" in type ? withValue(plan, type, what) : plan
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
      expects: [],
    }
  }

  /** A type with an expectation that the environment gives. It is laid out and read as its base. */
  withBase(type: BaseDeclaration, name: string, names: Names): Plan {
    checkOptions(name, type, ["base", "args"])
    const base = this.type(type.base, names, "")
    const takes = type.args ?? []
    const given = this.environment.types[name] as ExpectationType | undefined
    const isWorkedOut = typeof given?.value === "function"
    if (!isWorkedOut && typeof given?.accepts !== "function") {
      throw new TypeError(`${name} has a base, so the environment must say what it expects`)
    }
    if (base.kind !== "basic") throwNotBasic(name, base)
    if (0 < takes.length && !isWorkedOut) {
      throw new TypeError(`${name} takes args, but nothing works its value out from them`)
    }
    for (const kind of takes) {
      if (kind !== "bytes" && kind !== "number") {
        throw new TypeError(`${name} takes ${String(kind)}, which is not "bytes" or "number"`)
      }
    }
    if (isWorkedOut && base.expects.some(givesValue)) throwHasValue(name)
    const expectation: Expectation = {
      takes,
      ...(isWorkedOut && { value: (...args) => given.value!(...args) }),
      ...(typeof given?.accepts === "function" && { accepts: (value) => given.accepts!(value) }),
    }
    return {
      ...base,
      readOnly: base.readOnly || isWorkedOut,
      expects: [...base.expects, expectation],
    }
  }

  array(type: ArrayExpression, name: string | undefined, names: Names, path: string): ArrayPlan {
    const what = this.where(name, path)
    // The fields of an item written in place have a value for each item, so nothing refers to them
    const inner: Names = {
      entries: new Map(names.entries),
      slots: names.slots,
      later: names.later,
      inItem: true,
    }
    const before = inner.slots
    const item = this.type(type.of, inner, path === "" ? "[]" : `${path}[]`)
    names.slots += inner.slots - before
    if (item.kind === "basic" && item.fixedSize === undefined) {
      throw new TypeError(`The items of ${what} must have a size`)
    }
    if (item.kind === "basic" && item.expects.some((x) => 0 < x.takes.length)) {
      throw new TypeError(`The items of ${what} are of a type that takes args, which a field gives`)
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
    const entries: Entry[] = []
    const own = new Map<string, Entry>()
    let minSize = 0
    let extent: number | undefined = 0
    /** The least that each starts and ends at, as far as the library says */
    const least = new Map<string, readonly [start: number, end: number]>()
    for (const [key, field] of Object.entries(type.fields)) {
      // JavaScript puts such keys before the others, whatever order they were written in
      if (/^\d+$/.test(key)) throw new TypeError(`${what} has a field named ${key}, a number`)
      const e = this.entry(key, field, entries, names, prefix, steps, own)
      entries.push(e)
      own.set(e.name, e)
      names.entries.set(e.path, e)
      const start = e.constOffset ?? leastPosition(field.at, least)
      const end = start + (isPlaced(field) && isNumber(field.size) ? field.size : e.plan.minSize)
      least.set(key, [start, end])
      if (!e.optional) minSize = Math.max(minSize, end)
      const constEnd = constantEnd(e)
      extent =
        extent === undefined || constEnd === undefined ? undefined : Math.max(extent, constEnd)
    }
    checkOverlaps(what, entries, type.fields)
    const reads: Entry[] = []
    const size = this.value(type.size, names, `The size of ${what}`, own, reads)
    const fixed = typeof type.size === "number" ? type.size : undefined
    if (fixed !== undefined && fixed < minSize) {
      throw new RangeError(`The members of ${what} need ${minSize} bytes, but its size is ${fixed}`)
    }
    const sizeAfter = Math.max(
      0,
      ...reads.map((r) => entries.findIndex((e) => `${r.path}.`.startsWith(`${e.path}.`)) + 1),
    )
    const spaceMatters =
      readsSpace(type.size) ||
      Object.values(type.fields).some((f) => readsSpace(f.size) || readsSpace(f.at)) ||
      entries.some(
        (e, i) =>
          (type.size === undefined || i < sizeAfter) &&
          (e.optional || (e.size === undefined && needsSpace(e.plan))),
      )
    return {
      kind: "struct",
      named: name !== undefined,
      root: steps.length === 0,
      path: what,
      entries,
      size,
      sizeAfter,
      params: this.params(type, name, names, what, entries, spaceMatters),
      needsSpace: spaceMatters,
      needsParams:
        (type.params ?? []).some((p) => typeof p === "string" || "ref" in p) ||
        entries.some((e) => e.plan.kind !== "basic" && e.plan.needsParams),
      expects: entries.some((e) => expectsSomething(e.plan)),
      fixedSize: type.size === undefined ? extent : fixed,
      minSize: fixed ?? minSize,
      takesRest:
        type.size === undefined &&
        entries.some((e) => e.size === undefined && e.plan.takesRest && !e.optional),
      simple: false,
    }
  }

  /** What a struct lists that it needs to be made, which must be all that its layout reads */
  params(
    type: StructExpression,
    name: string | undefined,
    names: Names,
    what: string,
    entries: readonly Entry[],
    spaceMatters: boolean,
  ): Param[] {
    if (name === undefined) {
      if (type.params === undefined) return []
      throw new TypeError(
        `${what} lists params, but it has no name: they are among those of the struct it is in`,
      )
    }
    const params: Param[] = []
    for (const declared of type.params ?? []) {
      const param = typeof declared === "string" ? declared : declared.name
      if (params.some((p) => p.name === param)) {
        throw new TypeError(`${what} has two params named ${param}`)
      }
      if (entries.some((e) => e.name === param && e.plan.kind !== "basic" && e.plan.needsParams)) {
        throw new TypeError(`${what} has a param ${param}, the name of a member that takes params`)
      }
      if (typeof declared !== "string" && !("ref" in declared)) {
        params.push({ name: param, entry: undefined })
        continue
      }
      if (typeof declared === "string" && declared.includes(".")) {
        throw new TypeError(
          `${what} has a param ${declared}, a path: give it a name, as ${paramFor(declared)}`,
        )
      }
      const ref = typeof declared === "string" ? declared : declared.ref
      const entry = names.entries.get(ref)
      if (entry === undefined || entry.plan.kind !== "basic" || !entry.readOnly) {
        throw new TypeError(`${what} has a param ${param}: ${ref} is not a read-only field`)
      }
      if (fixedValue(entry) !== undefined) {
        throw new TypeError(`${what} has a param ${param}, but ${ref} always has one value`)
      }
      params.push({ name: param, entry })
    }
    for (const e of names.entries.values()) {
      if (e.slot === undefined || fixedValue(e) !== undefined) continue
      if (!params.some((p) => p.entry === e)) {
        throw new TypeError(
          `The layout of ${what} reads ${e.path}, so its params must list it, as ${paramFor(e.path)}`,
        )
      }
    }
    if (spaceMatters && !params.some((p) => p.entry === undefined)) {
      throw new TypeError(
        `The layout of ${what} depends on the space it is given, so its params must list it, as { "name": "size", "space": true }`,
      )
    }
    return params
  }

  entry(
    name: string,
    field: FieldDeclaration,
    before: readonly Entry[],
    names: Names,
    prefix: string,
    outerSteps: readonly number[],
    own: ReadonlyMap<string, Entry>,
  ): Entry {
    const path = prefix + name
    const what = this.where(undefined, path)
    if (field.at === undefined) {
      const last = before.at(-1)
      const next = last === undefined ? 0 : (constantEnd(last) ?? { end: last.name })
      throw new TypeError(
        `${what} does not say where it starts. ${last === undefined ? "At the start" : `Right after ${last.name}`} is "at": ${JSON.stringify(next)}`,
      )
    }
    const index = before.length
    // Before its type is planned, so that they cannot read what is in it
    const constAt = constantPosition(field.at, own)
    const offset = this.value(constAt ?? field.at, names, `The offset of ${what}`, own)
    // A struct written in place has its own size, which can read what is in it
    const place = isPlaced(field) ? field.size : undefined
    const size = this.value(place, names, `The size of ${what}`, own)
    const steps = [...outerSteps, index]
    const plan = this.expression(field, undefined, names, path, steps, true)
    const role = field.role as string | undefined
    if (role !== undefined && role !== "static") throw new TypeError(`${what} has a role ${role}`)
    // Nothing could read it, and it could not be written: it has no one value to be a param
    if (role === "static" && names.inItem) {
      throw new TypeError(
        `${what} is static, in an array's item written in place: give the item's type a name`,
      )
    }
    if (role === "static" && plan.kind !== "basic") {
      throw new TypeError(`${what} is static, so it must be of a basic type`)
    }
    const optional = field.optional === true
    const after = typeof field.at === "object" && "end" in field.at && own.get(field.at.end)
    if (after && after.optional && !optional) {
      throw new TypeError(`${what} follows an optional member, so it must be optional too`)
    }
    if (after && after.size === undefined && after.plan.takesRest) {
      throw new TypeError(`${what} follows ${after.path}, which takes the rest of the space`)
    }
    const takes = plan.kind === "basic" ? plan.expects.flatMap((x) => x.takes) : []
    const args = ("args" in field && field.args) || []
    if (args.length !== takes.length) {
      throw new TypeError(`${what} gives its type ${args.length} args, not ${takes.length}`)
    }
    const entry: Entry = {
      name,
      index,
      path,
      steps,
      plan,
      optional,
      isStatic: role === "static",
      readOnly: role === "static" || plan.kind !== "basic" || plan.readOnly,
      offset,
      size,
      constOffset: constAt,
      constSize: place === undefined ? plan.fixedSize : isNumber(place) ? place : undefined,
      slot: undefined,
      startSlot: undefined,
      endSlot: undefined,
      given: [],
    }
    // They can read what is placed after it
    if (0 < args.length) {
      names.later.push(() => {
        entry.given = args.map((arg, i) =>
          this.given(arg, takes[i]!, names, `Argument ${i + 1} of ${what}`, own, outerSteps),
        )
      })
    }
    return entry
  }

  /**
   * What a function that works a field's value out is given
   *
   * @param own The members of the struct the field is in
   * @param steps How to get to that struct from the root
   */
  given(
    arg: Argument,
    kind: "bytes" | "number",
    names: Names,
    what: string,
    own: ReadonlyMap<string, Entry>,
    steps: readonly number[],
  ): Given {
    const reads: Entry[] = []
    const number = (value: Value): ((root: Frame) => number) => {
      if (typeof value === "number") return () => value
      if ("calc" in value) {
        const fn = this.calc(value.calc)
        this.checkArguments(value, what)
        const args = value.args.map(number)
        return (root) => numberOf(fn(...args.map((get) => get(root))), what)
      }
      if ("ref" in value) {
        if (names.inItem) {
          throw new TypeError(
            `${what} reads ${value.ref} from an array's item written in place: give the item's type a name`,
          )
        }
        const e = names.entries.get(value.ref)
        if (e?.plan.kind !== "basic") {
          throw new TypeError(`${what} reads ${value.ref}, which is not a field`)
        }
        reads.push(e)
        const { type } = e.plan
        return (root) => {
          const struct = structAt(root, e.steps.slice(0, -1))
          const size = sizeIn(struct, e)
          if (size < 0) throw new RangeError(`${what} reads ${value.ref}, which is not there`)
          return numberOf(type.read(struct.dataView, startIn(struct, e), size), what)
        }
      }
      if ("space" in value) throw new TypeError(`${what} reads the space of a struct`)
      const name = "end" in value ? value.end : value.offset
      const e = own.get(name)
      if (e === undefined)
        throw new TypeError(`${what} reads where ${name} is: it has no such member`)
      return (root) => {
        const struct = structAt(root, steps)
        const start = startIn(struct, e) - struct.byteOffset
        return "end" in value ? start + Math.max(sizeIn(struct, e), 0) : start
      }
    }
    if (kind === "number") {
      if (typeof arg === "object" && "span" in arg) {
        throw new TypeError(`${what} is a span, but its type takes a number`)
      }
      return { get: number(arg), reads, span: undefined }
    }
    if (typeof arg !== "object" || !("span" in arg)) {
      throw new TypeError(`${what} is a number, but its type takes bytes: a span`)
    }
    const from = number(arg.span[0])
    const to = number(arg.span[1])
    const span = (root: Frame) => {
      const { byteOffset, byteLength } = structAt(root, steps)
      const [start, end] = [from(root), to(root)]
      if (!(0 <= start && start <= end && end <= byteLength)) {
        throw new RangeError(
          `${what} is from ${start} to ${end}, in a struct of ${byteLength} bytes`,
        )
      }
      return [byteOffset + start, byteOffset + end] as const
    }
    return {
      get(root) {
        const [start, end] = span(root)
        const { buffer, byteOffset } = root.dataView
        return new Uint8Array(buffer, byteOffset + start, end - start)
      },
      reads,
      span,
    }
  }

  checkArguments(value: Extract<Value, { calc: string }>, what: string): void {
    const takes = this.library.calcs![value.calc]!.args.length
    if (value.args.length !== takes) {
      throw new TypeError(
        `${what} gives the calc ${value.calc} ${value.args.length} arguments, not ${takes}`,
      )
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
    value: Value,
    names: Names,
    what: string,
    own: ReadonlyMap<string, Entry> | undefined,
    reads?: Entry[],
  ): Evaluate
  value(
    value: Value | undefined,
    names: Names,
    what: string,
    own: ReadonlyMap<string, Entry> | undefined,
    reads?: Entry[],
  ): Evaluate | undefined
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
      this.checkArguments(value, what)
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

/** A position in a struct, if it is the same whatever the bytes */
function constantPosition(
  at: Value | undefined,
  own: ReadonlyMap<string, Entry>,
): number | undefined {
  if (typeof at !== "object") return at
  if ("offset" in at) return own.get(at.offset)?.constOffset
  if (!("end" in at)) return undefined
  const e = own.get(at.end)
  return e && constantEnd(e)
}

function constantEnd({ constOffset, constSize, optional }: Entry): number | undefined {
  if (constOffset === undefined || constSize === undefined || optional) return undefined
  return constOffset + constSize
}

/** The least a position that depends on the bytes can be, from those of the fields before it */
function leastPosition(
  at: Value,
  least: ReadonlyMap<string, readonly [start: number, end: number]>,
): number {
  if (typeof at !== "object") return at
  if ("offset" in at) return least.get(at.offset)![0]
  return "end" in at ? least.get(at.end)![1] : 0
}

const isNumber = (value: unknown): value is number => typeof value === "number"
const isStruct = (type: TypeExpression): type is StructExpression => type.type === "struct"
const isArray = (type: TypeExpression): type is ArrayExpression => type.type === "array"
/** Whether its `size` is that of its place, not its own */
const isPlaced = (type: TypeExpression): type is ArrayExpression | NamedExpression =>
  !isStruct(type)

function checkOptions(what: string, type: object, takes: readonly string[]): void {
  for (const [name, value] of Object.entries(type)) {
    if (value === undefined || takes.includes(name)) continue
    const kind = "type" in type ? `the type ${String(type.type)}` : "a declaration without a type"
    throw new TypeError(`${what} has ${name}, which ${kind} does not take here`)
  }
}

function throwNotBasic(what: string, plan: StructPlan | ArrayPlan): never {
  throw new TypeError(
    `${what} expects something of ${plan.kind === "struct" ? "a struct" : "an array"}, which is not supported yet`,
  )
}

function throwHasValue(what: string): never {
  throw new TypeError(`${what} gives a value, but its type does already`)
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

/** A type that always holds one value */
function withValue(plan: Plan, type: NamedExpression, what: string): BasicPlan {
  if (plan.kind !== "basic") return throwNotBasic(what, plan)
  if (plan.expects.some(givesValue)) throwHasValue(what)
  const value = plan.type.parse === undefined ? type.value : plan.type.parse(type.value)
  const size = plan.fixedSize
  const bytes = size === undefined ? undefined : encodeExactly(plan.type, value, size, what)
  const expectation: Expectation = { fixed: { value, bytes }, takes: [] }
  return { ...plan, readOnly: true, expects: [...plan.expects, expectation] }
}

/**
 * Check that no two of a struct's fields that always start at the same place share bytes, unless
 * one is placed where the other is, by its name, or both are placed where a third is
 */
function checkOverlaps(
  what: string,
  entries: readonly Entry[],
  fields: StructExpression["fields"],
): void {
  const over = (name: string): string => {
    const at = fields[name]!.at
    return typeof at === "object" && "offset" in at ? over(at.offset) : name
  }
  const placed = entries.flatMap((e) =>
    e.constOffset === undefined
      ? []
      : [{ name: e.name, start: e.constOffset, size: e.constSize ?? Infinity }],
  )
  placed.sort((a, b) => a.start - b.start)
  for (const [i, a] of placed.entries()) {
    for (const b of placed.slice(i + 1)) {
      if (a.start + a.size <= b.start) break
      if (b.size === 0 || over(a.name) === over(b.name)) continue
      const extent =
        a.size === Infinity ? "whose size is not fixed" : `which ends at ${a.start + a.size}`
      throw new RangeError(
        `${what}.${b.name} is at ${b.start}, which is in ${a.name}, ${extent}. To place it there on purpose, say so: "at": { "offset": "${a.name}" }`,
      )
    }
  }
}

/** How a struct's params list a field, for messages */
function paramFor(path: string): string {
  const name = path.slice(path.lastIndexOf(".") + 1)
  return name === path ? `"${path}"` : `{ "name": "${name}", "ref": "${path}" }`
}

const givesValue = (x: Expectation) => x.fixed !== undefined || x.value !== undefined

function needsSpace(plan: Plan): boolean {
  return plan.kind === "basic" ? plan.takesRest : plan.needsSpace
}

function expectsSomething(plan: Plan): boolean {
  return plan.kind === "basic" ? 0 < plan.expects.length : plan.expects
}

/** What a field always holds, if the library says */
function fixedValue(e: Entry): Expectation["fixed"] {
  if (e.plan.kind !== "basic") return undefined
  return e.plan.expects.find((x) => x.fixed !== undefined)?.fixed
}

/** A type without a size, in a place of a known one: a fixed value's bytes are then known */
function withFixedSize(plan: BasicPlan, size: number, what: string): BasicPlan {
  const bytes = (value: unknown) => encodeExactly(plan.type, value, size, what)
  return {
    ...plan,
    fixedSize: size,
    minSize: size,
    takesRest: false,
    expects: plan.expects.map((x) =>
      x.fixed === undefined
        ? x
        : { ...x, fixed: { value: x.fixed.value, bytes: bytes(x.fixed.value) } },
    ),
  }
}

/** Whether a size or an offset reads the space its struct is given */
function readsSpace(value: Value | undefined): boolean {
  if (typeof value !== "object") return false
  return "space" in value || ("calc" in value && value.args.some(readsSpace))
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

/** The params a struct is being made from, in place of the bytes that are not there yet */
export interface Filling {
  /** Its params, and its members' by the member's name; for an array, those of each item */
  readonly params: unknown
  /** What the params say that fields hold, in the scope */
  readonly values: ReadonlyMap<Entry, unknown>
  /** What to write, once there are bytes: shared by everything in the struct */
  readonly writes: Write[]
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
  const scope = plan.named ? [] : outer
  return plan.kind === "struct"
    ? structFrame(plan, dataView, start, space, scope, filling)
    : arrayFrame(plan, dataView, start, space, scope, filling)
}

function structFrame(
  plan: StructPlan,
  dataView: DataView,
  start: number,
  space: number,
  scope: Scope,
  outerFilling: Filling | undefined,
): Frame {
  if (plan.simple && outerFilling === undefined) {
    const size = plan.fixedSize!
    if (space < size) throwTooShort(plan.path, size, space)
    return new Frame(plan, dataView, start, size, scope, undefined, undefined, undefined, 0, 0)
  }
  const { entries } = plan
  const filling = outerFilling && fillingOf(plan, outerFilling)
  const offsets: number[] = []
  const sizes: number[] = []
  const children: (Frame | undefined)[] = []
  let limit = space
  let extent = 0
  for (let i = 0; i <= entries.length; i++) {
    if (plan.size !== undefined && i === plan.sizeAfter) {
      limit = plan.size(scope, space)
      if (space < limit) throwTooShort(plan.path, limit, space)
    }
    const e = entries[i]
    if (e === undefined) break
    const offset = e.offset(scope, space)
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
        if (filling !== undefined) fill(e, e.plan.type, start + offset, size, scope, filling)
        else if (e.slot !== undefined) {
          scope[e.slot] = e.plan.type.read(dataView, start + offset, size)
        }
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
    offsets.push(offset)
    sizes.push(size)
    children.push(child)
    const end = offset + Math.max(size, 0)
    extent = Math.max(extent, end)
    if (e.startSlot !== undefined) scope[e.startSlot] = offset
    if (e.endSlot !== undefined) scope[e.endSlot] = end
  }
  if (limit < extent) {
    throw new RangeError(`The members of ${plan.path} need ${extent} bytes, but it is ${limit}`)
  }
  const size = plan.size === undefined ? extent : limit
  return new Frame(plan, dataView, start, size, scope, offsets, sizes, children, 0, 0)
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
    throw new TypeError(`The params of ${plan.path} are not an object`)
  }
  const takes = new Map(plan.params.map((p) => [p.name, p]))
  for (const name of Object.keys(params)) {
    const param = takes.get(name)
    if (param !== undefined && param.entry === undefined) {
      throw new TypeError(`${plan.path} is given ${name}, but its place gives it its space`)
    }
    const takesParams = (e: Entry) =>
      e.name === name && e.plan.kind !== "basic" && e.plan.needsParams
    if (param === undefined && !plan.entries.some(takesParams)) {
      throw new TypeError(`${plan.path} takes no param ${name}`)
    }
  }
  if (!plan.named) return { ...filling, params }
  const values = new Map<Entry, unknown>()
  for (const { name, entry } of plan.params) {
    if (entry === undefined) continue
    const value = Object.hasOwn(params, name)
      ? (params as Record<string, unknown>)[name]
      : undefined
    if (value === undefined) throw new TypeError(`${plan.path} needs the param ${name}`)
    values.set(entry, value)
  }
  return { params, values, writes: filling.writes }
}

/** Note what a field is to hold, if the params or the library say, for its size to read too */
function fill(
  entry: Entry,
  type: BasicType,
  start: number,
  size: number,
  scope: Scope,
  { values, writes }: Filling,
): void {
  const value = values.has(entry) ? values.get(entry) : fixedValue(entry)?.value
  if (value === undefined) return
  if (entry.slot !== undefined) scope[entry.slot] = value
  writes.push({ entry, type, start, size, value })
}

function checkCount(plan: ArrayPlan, { params }: Filling, count: number): void {
  if (Array.isArray(params) && params.length === count) return
  throw new RangeError(
    `${plan.path} has ${count} items, so it needs the params of as many${Array.isArray(params) ? `, not ${params.length}` : ""}`,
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

/** The struct that is so many steps into another, each to one written in place */
function structAt(root: Frame, steps: readonly number[]): Frame {
  let struct = root
  for (const i of steps) struct = memberFrame(struct, (struct.plan as StructPlan).entries[i]!)
  return struct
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
