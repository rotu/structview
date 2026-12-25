/**
 * @file From a library and an environment to plans: what each type is, with names followed, sizes
 *   worked out where they are always the same, and everything checked that can be without bytes.
 *   Finding where things are in some bytes is library-frame.ts. A struct without an `onLayout` hook
 *   has a fixed layout: each of its fields says where it is, and has a size that is always the
 *   same. Any other layout is the work of the struct's hook.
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
  readonly index: number
  readonly plan: Plan
  /** Where it starts: `undefined` if the struct's hook says */
  readonly at: number | undefined
  readonly optional: boolean
  /** Whether it is decided when the struct is made: `alloc` takes it, and nothing else writes it */
  readonly isStatic: boolean
}

/** A function of the environment's that a struct names */
export interface Hook {
  readonly name: string
  readonly run: (...args: unknown[]) => unknown
}

export interface StructPlan {
  readonly kind: "struct"
  /** Its name */
  readonly path: string
  readonly entries: readonly Entry[]
  /** Without an `onLayout` hook, it always has one */
  readonly fixedSize: number | undefined
  /** Places the fields that the library does not, and says where the struct ends */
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
  /** Its name, or the path to it from that of the type it is written in */
  readonly path: string
  readonly item: Plan
  readonly length: number | undefined
  readonly stride: number | undefined
  readonly fixedSize: number | undefined
  readonly needsParams: boolean
  readonly expects: boolean
}

export type Plan = BasicPlan | StructPlan | ArrayPlan

/** What an `onLayout` hook says of an array: what the library does not */
export interface ArrayOptions {
  readonly length?: number | undefined
  readonly stride?: number | undefined
  /** For an array of arrays, the same of each of those */
  readonly of?: ArrayOptions | undefined
}

/** The size of a type, if it is the same whatever the bytes */
export function fixedSizeOf(plan: Plan, options?: ArrayOptions): number | undefined {
  if (plan.kind !== "array" || options === undefined) return plan.fixedSize
  const { length = plan.length, stride = plan.stride ?? fixedSizeOf(plan.item, options.of) } =
    options
  return length === undefined || stride === undefined ? undefined : length * stride
}

/** Whether a type takes all the space it is given, so that something must say how much that is */
export function takesRest(plan: Plan, options?: ArrayOptions): boolean {
  if (plan.kind === "struct") return false
  if (plan.kind === "basic") return plan.fixedSize === undefined
  if ((options?.length ?? plan.length) === undefined) return true
  return (options?.stride ?? plan.stride) === undefined && takesRest(plan.item, options?.of)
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
    if (typeof type.read !== "function") {
      throw new TypeError(`The environment's type ${name} has no read function`)
    }
    return { kind: "basic", type, fixedSize: type.size, fixed: undefined }
  }

  function declared(type: StructExpression | TypeExpression, name: string): Plan {
    if (name === "struct" || name === "array") {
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
    checkOptions(what, type, ["type", "size", "value", ...more])
    return narrowed(named(type.type), type, what)
  }

  function array(type: ArrayExpression, path: string): ArrayPlan {
    const item = typeof type.of === "string" ? named(type.of) : expression(type.of, `${path}[]`)
    if (item.kind === "basic" && item.fixedSize === undefined) {
      throw new TypeError(`The items of ${path} must have a size`)
    }
    if (item.fixedSize === 0) throw new TypeError(`The items of ${path} take no bytes`)
    const length = type.length && sizeOf(type.length, `The length of ${path}`)
    const stride = type.stride && sizeOf(type.stride, `The stride of ${path}`)
    const size = stride ?? item.fixedSize
    return {
      kind: "array",
      path,
      item,
      length,
      stride,
      fixedSize: length === undefined || size === undefined ? undefined : length * size,
      needsParams: item.kind !== "basic" && item.needsParams,
      expects: expectsSomething(item),
    }
  }

  function struct(type: StructExpression, name: string): StructPlan {
    checkOptions(name, type, ["type", "fields", "size", "onLayout", "onFinish"])
    const onLayout = hook(type.onLayout, name)
    const entries = Object.entries(type.fields).map(([key, field], index) =>
      entry(key, index, field, `${name}.${key}`, onLayout !== undefined),
    )
    let fixedSize: number | undefined
    if (onLayout === undefined) {
      const extent = Math.max(0, ...entries.map((e) => e.at! + e.plan.fixedSize!))
      fixedSize = type.size === undefined ? extent : sizeOf(type.size, `The size of ${name}`)
      if (fixedSize < extent) {
        throw new RangeError(`The fields of ${name} need ${extent} bytes, but it has ${fixedSize}`)
      }
    } else if (type.size !== undefined) {
      throw new TypeError(`${name} says its size, but its onLayout hook gives where it ends`)
    }
    return {
      kind: "struct",
      path: name,
      entries,
      fixedSize,
      onLayout,
      onFinish: hook(type.onFinish, name),
      needsParams: entries.some(takesParams),
      expects: type.onFinish !== undefined || entries.some((e) => expectsSomething(e.plan)),
    }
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
    hasHook: boolean,
  ): Entry {
    // JavaScript puts such keys before the others, whatever order they were written in
    if (/^\d+$/.test(name)) throw new TypeError(`The name of ${what} is a number`)
    const plan = expression(field, what, ["at", "readonly", "optional"])
    const at = field.at === undefined ? undefined : sizeOf(field.at, `The offset of ${what}`)
    if (!hasHook && (at === undefined || plan.fixedSize === undefined)) {
      throw new TypeError(
        `${what} has no fixed ${at === undefined ? "place" : "size"}, so its struct needs an onLayout hook`,
      )
    }
    if (at !== undefined && takesRest(plan)) {
      throw new TypeError(`${what} does not say its size: leave its "at" to the onLayout hook too`)
    }
    if (at !== undefined && field.optional === true) {
      throw new TypeError(`${what} is optional, so its "at" is for an onLayout hook to give`)
    }
    if (field.readonly === true && plan.kind !== "basic") {
      throw new TypeError(`${what} is read-only, which only a value can be`)
    }
    return {
      name,
      index,
      plan,
      at,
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

function expectsSomething(plan: Plan): boolean {
  return plan.kind === "basic" ? plan.fixed !== undefined : plan.expects
}

export function sizeOf(value: unknown, what: string): number {
  if (typeof value === "number" && Number.isSafeInteger(value) && 0 <= value) return value
  const given = typeof value === "number" ? value : JSON.stringify(value)
  throw new RangeError(`${what} is ${given}, which is not a non-negative integer`)
}
