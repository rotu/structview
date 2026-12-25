/**
 * @file From a library and an environment to plans: what each type is, with names followed, sizes
 *   worked out where they are always the same, and everything checked that can be without bytes.
 *   Finding where things are in some bytes is library-frame.ts. A struct without hooks has a fixed
 *   layout: it says its size, and each of its fields says where it is, and has a size that is
 *   always the same. Any other layout is the work of hooks: an `onPlace` for each field that needs
 *   one and an `onSize` for the struct, or one `onLayout` for all of it.
 */

import { encodeValue } from "./library-values.ts"
import type {
  ArrayExpression,
  BasicType,
  Environment,
  FieldDeclaration,
  Library,
  NamedExpression,
  SequenceExpression,
  StructExpression,
  TypeExpression,
} from "./library.ts"

/** A type that the environment reads and writes */
export interface BasicPlan {
  readonly kind: "basic"
  readonly type: BasicType
  /** Without one, its place gives it one */
  readonly fixedSize: number | undefined
  /** The bytes that it always holds, if the library says */
  readonly fixed: Uint8Array | undefined
}

/** A field of a struct */
export interface Entry {
  readonly name: string
  /** With the name of its struct, for errors */
  readonly path: string
  readonly index: number
  readonly plan: Plan
  /** Where it starts: `undefined` if a hook says */
  readonly at: number | undefined
  /** Says where it is, if the library does not, and nor does the struct's `onLayout` */
  readonly onPlace: Hook | undefined
  readonly optional: boolean
  /** Whether it is decided when the struct is made: `alloc` takes it, and nothing else writes it */
  readonly isStatic: boolean
}

/** A function of the environment's that a struct names */
export interface Hook {
  readonly name: string
  readonly run: (...args: unknown[]) => unknown
}

/** Where a field is, from the start of its struct */
export interface Extent {
  readonly at: number
  readonly size: number
}

export interface StructPlan {
  readonly kind: "struct"
  /** Its name */
  readonly path: string
  readonly entries: readonly Entry[]
  /** Where each field is. With a hook that says that of any, it depends on the bytes. */
  readonly extents: readonly Extent[] | undefined
  /** Without an `onLayout` or an `onSize` hook, it always has one */
  readonly fixedSize: number | undefined
  /** Gives its size, from its fields */
  readonly onSize: Hook | undefined
  /** Places the fields that the library does not, and says where the struct ends */
  readonly onLayout: Hook | undefined
  /** Gives what fields should hold, from a view of the struct and its bytes */
  readonly onFinish: Hook | undefined
  /** Whether making it takes anything, for itself or for what is in it */
  readonly needsParams: boolean
  /** Whether something in it should have some value */
  readonly expects: boolean
}

/** Items at equal distances, so that where each one is follows from its index */
export interface ArrayPlan {
  readonly kind: "array"
  /** Its name, or the path to it from that of the type it is written in */
  readonly path: string
  readonly item: Plan
  readonly length: number | undefined
  /** Bytes from the start of one item to the start of the next */
  readonly stride: number | undefined
  readonly fixedSize: number | undefined
  readonly needsParams: boolean
  readonly expects: boolean
}

/**
 * Items one after another, each of its own size, so that finding one is going through those before:
 * see library-step.ts
 */
export interface SequencePlan {
  readonly kind: "sequence"
  readonly path: string
  readonly item: StructPlan | ListPlan
  readonly length: number | undefined
  /** Says where the item after another starts, or that there is none */
  readonly onNext: Hook | undefined
  readonly fixedSize: undefined
  readonly needsParams: boolean
  readonly expects: boolean
}

export type ListPlan = ArrayPlan | SequencePlan
export type Plan = BasicPlan | StructPlan | ListPlan

/** What an `onLayout` hook says of an array or a sequence: what the library does not */
export interface ListOptions {
  readonly length?: number | undefined
  /** For an array */
  readonly stride?: number | undefined
  /** If the items are arrays or sequences, the same of each of those */
  readonly of?: ListOptions | undefined
}

/** Whether a type takes all the space it is given, so that something must say how much that is */
export function takesRest(plan: Plan): boolean {
  if (plan.kind === "basic") return plan.fixedSize === undefined
  if (plan.kind !== "sequence") return false
  return (plan.length ?? plan.onNext) === undefined || takesRest(plan.item)
}

/** Whether a type has a value to read: whether each basic type in it does */
export function canRead(plan: Plan): boolean {
  if (plan.kind === "basic") return plan.type.read !== undefined
  if (plan.kind === "struct") return plan.entries.every((e) => canRead(e.plan))
  return canRead(plan.item)
}

/** Whether all of a type can be written: whether each basic type in it can, or is fixed */
export function canWrite(plan: Plan): boolean {
  if (plan.kind === "basic") return plan.fixed !== undefined || plan.type.write !== undefined
  if (plan.kind === "struct") return plan.entries.every((e) => canWrite(e.plan))
  return canWrite(plan.item)
}

/** @throws {TypeError} If nothing gives an array its length or its stride: it, or one in it */
export function checkArrays(plan: Plan): void {
  if (plan.kind === "basic" || plan.kind === "struct") return
  if (plan.kind === "array" && (plan.length === undefined || plan.stride === undefined)) {
    const missing = plan.length === undefined ? "length" : "stride"
    throw new TypeError(`${plan.path} is an array, so something must say its ${missing}`)
  }
  checkArrays(plan.item)
}

function arrayOf(
  path: string,
  item: Plan,
  length: number | undefined,
  stride: number | undefined,
): ArrayPlan {
  if (length !== undefined) sizeOf(length, `The length of ${path}`)
  const least = item.fixedSize || 1
  if (stride !== undefined && sizeOf(stride, `The stride of ${path}`) < least) {
    throw new RangeError(`The stride of ${path} must be at least ${least}, not ${stride}`)
  }
  return {
    kind: "array",
    path,
    item,
    length,
    stride,
    fixedSize: length === undefined || stride === undefined ? undefined : length * stride,
    needsParams: item.kind !== "basic" && item.needsParams,
    expects: expectsSomething(item),
  }
}

function sequenceOf(
  path: string,
  item: SequencePlan["item"],
  length: number | undefined,
  onNext: Hook | undefined,
): SequencePlan {
  if (length !== undefined) sizeOf(length, `The length of ${path}`)
  const { needsParams } = item
  // That its items fill its place is something to expect too, if both say how long it is
  const expects = true
  return {
    kind: "sequence",
    path,
    item,
    length,
    onNext,
    fixedSize: undefined,
    needsParams,
    expects,
  }
}

/** The plan of an array or a sequence with what a hook says of it; of any other type, as it is */
export function arranged<P extends Plan>(plan: P, options: ListOptions): P
export function arranged(plan: Plan, { length, stride, of }: ListOptions): Plan {
  if (plan.kind === "basic" || plan.kind === "struct") return plan
  if ((length ?? stride ?? of) === undefined) return plan
  const { path } = plan
  const count = length ?? plan.length
  if (plan.kind === "sequence") {
    return sequenceOf(
      path,
      of === undefined ? plan.item : arranged(plan.item, of),
      count,
      plan.onNext,
    )
  }
  const item = of === undefined ? plan.item : arranged(plan.item, of)
  return arrayOf(path, item, count, stride ?? plan.stride)
}

/**
 * Plan every type of a library
 *
 * @throws {TypeError} If the library uses a type that neither it nor the environment has, a type
 *   contains itself, a struct without a hook has a field whose place or size varies, or the
 *   environment lacks something
 */
export function planLibrary(library: Library, environment: Environment): Map<string, Plan> {
  const plans = new Map<string, Plan>()
  /** The named types being planned, each in the one before it */
  const open: string[] = []

  function named(name: string): Plan {
    const known = plans.get(name)
    if (known !== undefined) return known
    if (open.includes(name)) {
      throw new TypeError(
        `${name} contains itself, which is not supported: ${[...open, name].join(" > ")}`,
      )
    }
    open.push(name)
    const plan = Object.hasOwn(library.types, name)
      ? declared(library.types[name]!, name)
      : basic(name)
    open.pop()
    plans.set(name, plan)
    return plan
  }

  function basic(name: string): BasicPlan {
    if (!Object.hasOwn(environment.types, name)) {
      throw new TypeError(`Neither the library nor the environment has a type ${name}`)
    }
    const type = environment.types[name]!
    if (typeof type.read !== "function" && typeof type.view !== "function") {
      throw new TypeError(`The environment's type ${name} has neither a read nor a view function`)
    }
    return { kind: "basic", type, fixedSize: type.size, fixed: undefined }
  }

  function declared(type: StructExpression | TypeExpression, name: string): Plan {
    if (name === "struct" || name === "array" || name === "sequence") {
      throw new TypeError(`${name} is not a name the library can declare: it is a kind of type`)
    }
    return isStruct(type) ? struct(type, name) : expression(type, name)
  }

  /**
   * The plan of a type written out
   *
   * @param more What a field says besides its type
   */
  function expression(type: TypeExpression, what: string, more: readonly string[] = []): Plan {
    if (typeof type?.type !== "string") throw new TypeError(`${what} has no type`)
    if (type.type === "struct") {
      throw new TypeError(`${what} is a struct without a name: declare it as a type of its own`)
    }
    if (isArray(type)) {
      checkOptions(what, type, ["type", "of", "length", "stride", ...more])
      return array(type, what)
    }
    if (isSequence(type)) {
      checkOptions(what, type, ["type", "of", "length", "onNext", ...more])
      return sequence(type, what)
    }
    checkOptions(what, type, ["type", "size", "value", ...more])
    return narrowed(named(type.type), type, what)
  }

  function itemOf({ of }: ArrayExpression | SequenceExpression, path: string): Plan {
    const item = typeof of === "string" ? named(of) : expression(of, `${path}[]`)
    if (item.fixedSize === 0) throw new TypeError(`The items of ${path} take no bytes`)
    return item
  }

  function array(type: ArrayExpression, path: string): ArrayPlan {
    const item = itemOf(type, path)
    if (item.kind === "basic" && item.fixedSize === undefined) {
      throw new TypeError(`The items of ${path} must have a size`)
    }
    return arrayOf(path, item, type.length, type.stride)
  }

  function sequence(type: SequenceExpression, path: string): SequencePlan {
    const item = itemOf(type, path)
    if (item.kind === "basic") {
      throw new TypeError(`The items of ${path} are values, which only an array can have`)
    }
    return sequenceOf(path, item, type.length, hook(type.onNext, path))
  }

  function struct(type: StructExpression, name: string): StructPlan {
    checkOptions(name, type, ["type", "fields", "size", "onSize", "onLayout", "onFinish"])
    const onLayout = hook(type.onLayout, name)
    const onSize = hook(type.onSize, name)
    const entries = Object.entries(type.fields).map(([key, field], index) =>
      entry(key, index, field, `${name}.${key}`, type),
    )
    const isFixed = (onLayout ?? onSize) === undefined && entries.every((e) => e.at !== undefined)
    const extents = isFixed
      ? entries.map((e) => ({ at: e.at!, size: e.plan.fixedSize! }))
      : undefined
    const fixedSize = structSize(type, name)
    for (const [i, { at, size }] of (extents ?? []).entries()) {
      if (fixedSize! < at + size) {
        throw new RangeError(
          `${entries[i]!.path} ends at ${at + size}, but ${name} at ${fixedSize}`,
        )
      }
    }
    return {
      kind: "struct",
      path: name,
      entries,
      extents,
      fixedSize,
      onSize,
      onLayout,
      onFinish: hook(type.onFinish, name),
      needsParams: entries.some(takesParams),
      expects: type.onFinish !== undefined || entries.some((e) => expectsSomething(e.plan)),
    }
  }

  /** What a struct says its size is: `undefined` if a hook does */
  function structSize(
    { size, onSize, onLayout }: StructExpression,
    name: string,
  ): number | undefined {
    if (onSize !== undefined && onLayout !== undefined) {
      throw new TypeError(`${name} has an onSize hook, but its onLayout hook gives where it ends`)
    }
    if (onSize === undefined && onLayout === undefined) {
      if (size !== undefined) return sizeOf(size, `The size of ${name}`)
      throw new TypeError(`${name} must say its size, or have an onSize or an onLayout hook`)
    }
    if (size === undefined) return undefined
    throw new TypeError(
      onSize === undefined
        ? `${name} says its size, but its onLayout hook gives where it ends`
        : `${name} says its size, but has an onSize hook too`,
    )
  }

  function hook(name: string | undefined, what: string): Hook | undefined {
    if (name === undefined) return undefined
    const { hooks } = environment
    if (typeof hooks?.[name] !== "function") {
      throw new TypeError(`The environment has no hook ${name}, which ${what} names`)
    }
    return { name, run: (...args) => hooks[name]!(...args) }
  }

  function entry(
    name: string,
    index: number,
    field: FieldDeclaration,
    what: string,
    { onSize, onLayout }: StructExpression,
  ): Entry {
    // JavaScript puts such keys before the others, whatever order they were written in
    if (/^\d+$/.test(name)) throw new TypeError(`The name of ${what} is a number`)
    const plan = expression(field, what, ["at", "onPlace", "readonly", "optional"])
    const onPlace = hook(field.onPlace, what)
    if (onPlace !== undefined && (field.at !== undefined || onLayout !== undefined)) {
      const other = onLayout === undefined ? `an "at"` : "a struct with an onLayout hook"
      throw new TypeError(`${what} has an onPlace hook and ${other}, which place it too`)
    }
    const at = field.at === undefined ? undefined : sizeOf(field.at, `The offset of ${what}`)
    // The hook of its struct could only say more of it with its place
    if (at !== undefined) checkArrays(plan)
    if (at === undefined && onPlace === undefined && onLayout === undefined) {
      throw new TypeError(`${what} does not say where it is: it needs an "at" or an onPlace hook`)
    }
    if (at !== undefined && takesRest(plan)) {
      throw new TypeError(`${what} does not say its size: leave its "at" to a hook too`)
    }
    if (at !== undefined && plan.fixedSize === undefined && (onSize ?? onLayout) === undefined) {
      throw new TypeError(`${what} has no fixed size, so its struct needs an onSize hook`)
    }
    if (at !== undefined && field.optional === true) {
      throw new TypeError(`${what} is optional, so its "at" is for a hook to give`)
    }
    if (field.readonly === true && (plan.kind !== "basic" || !canRead(plan))) {
      throw new TypeError(`${what} is read-only, which only a value can be`)
    }
    return {
      name,
      path: what,
      index,
      plan,
      at,
      onPlace,
      optional: field.optional === true,
      isStatic: field.readonly === true && (plan as BasicPlan).fixed === undefined,
    }
  }

  for (const name of Object.keys(library.types)) named(name)
  return plans
}

/** Whether a field takes something from `alloc`, or something in it does */
export const takesParams = ({ isStatic, plan }: Entry): boolean =>
  isStatic || (plan.kind !== "basic" && plan.needsParams)

const isStruct = (type: StructExpression | TypeExpression): type is StructExpression =>
  type?.type === "struct"
const isArray = (type: TypeExpression): type is ArrayExpression => type.type === "array"
const isSequence = (type: TypeExpression): type is SequenceExpression => type.type === "sequence"

function checkOptions(what: string, type: { type: string }, takes: readonly string[]): void {
  for (const [name, value] of Object.entries(type)) {
    if (value === undefined || takes.includes(name)) continue
    throw new TypeError(`${what} has ${name}, which the type ${type.type} does not take here`)
  }
}

/** A type with the size and the value that a use of it gives */
function narrowed(plan: Plan, { size, value }: NamedExpression, what: string): Plan {
  if (size === undefined && value === undefined) return plan
  if (plan.kind !== "basic") {
    throw new TypeError(
      `${what} gives a ${value === undefined ? "size" : "value"} to ${plan.path}, which is not a basic type`,
    )
  }
  if ((size !== undefined && plan.fixedSize !== undefined) || plan.fixed !== undefined) {
    throw new TypeError(
      `${what} is given a ${size === undefined ? "value" : "size"}, but its type has one`,
    )
  }
  const { type } = plan
  const fixedSize = size === undefined ? plan.fixedSize : sizeOf(size, `The size of ${what}`)
  if (value === undefined) return { ...plan, fixedSize }
  if (fixedSize === undefined) throw new TypeError(`${what} has a value, so it needs a size`)
  const fixed = type.parse === undefined ? value : type.parse(value)
  return { ...plan, fixedSize, fixed: encodeValue(type, fixed, fixedSize, what) }
}

export function expectsSomething(plan: Plan): boolean {
  return plan.kind === "basic" ? plan.fixed !== undefined : plan.expects
}

export function sizeOf(value: unknown, what: string): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && 0 <= value) return value
  const given = typeof value === "number" ? value : JSON.stringify(value)
  throw new RangeError(`${what} is ${given}, which is not a non-negative integer`)
}
