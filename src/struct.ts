/**
 * @file Layouts from combinators, such as `binary({ endian: "little" }).obj(...)`, and what uses
 *   them: the members a scope makes, how a definition is checked and planned when its outermost
 *   struct is made, how a view resolves its layout from its bytes (`view`, `viewPrefix`), `alloc`,
 *   `check` and `update`, and `layoutOf`. See docs/design/combinators.md. A layout is a frozen
 *   value that stands for its plan (`layoutPlans`); nothing outside this file sees how views are
 *   made. A definition is a tree of nodes: members, values (calcs and positions), spans. The
 *   members a scope makes (`d.u8()`, `d.bytes(...)`, `d.struct(...)`) have identity: each is placed
 *   once, where a struct's members name it, and the rest of the definition can read it. The members
 *   a namespace makes (`le.u8`, `le.bytes(...)`) are templates, placed as often as they are named.
 *   When the outermost struct is made, its tree is walked once, in order. That places every member,
 *   as an `Entry` in its struct's `StructPlan`, and compiles every value a size, an offset, a
 *   stride, or a constraint reads with one compiler (`value`), which checks what it may read and
 *   gives an `Expr`. An `Expr` runs as an `Evaluator` while a layout is resolved, or as a `Live`
 *   read of a view; its layout information is `valueInfo`. A definition lists its params
 *   (`readParams`): `d.param()` values from where it is used, read-only fields, and `d.space`; a
 *   value the layout reads must be one of them (`checkParams`). Each plan then gets layout
 *   information, and a private class for its views. Making a view takes its context params
 *   (`takeParams`) and resolves its layout (`resolve`): one walk over the plan, in order, reads
 *   each static field, works out each member's offset and size, and keeps them in the view's frame
 *   (`STATE`), one for each struct in it. An array's items share one frame: their layout depends
 *   only on fields outside them. A layout placed in another gets its context params from `d.bind`,
 *   as values of the outer struct's (`bindParams`). `alloc` is the same walk with the params given
 *   in place of the fields the bytes would give, in the space a `d.space` param gives or an open
 *   one; it then writes the field params and constants.
 */

import { Struct } from "./core.ts"
import {
  DATAVIEW as importedDATAVIEW,
  LENGTH as importedLENGTH,
  OFFSET as importedOFFSET,
  STATE as importedSTATE,
  byteLengthOf as importedByteLengthOf,
  checkInteger,
  viewMaker,
  type StructInternals,
  type ViewMaker,
} from "./internals.ts"
import { defineArray, isArrayView, structArrayClassOf } from "./arrays.ts"
import {
  layout,
  type AnyMember,
  type ArrayInfo,
  type BytesInfo,
  type CheckResult,
  type Codec,
  type FenceInfo,
  type MemberInfo,
  type OptionalInfo,
  type ScalarInfo,
  type CalcInfo,
  type ParamInfo,
  type PositionInfo,
  type SizeInfo,
  type StructInfo,
  type AllocParams,
  type ArrayLayout,
  type ParamArguments,
  type Plain,
  type StructLayout,
  type StructSource,
  type TypeInfo,
  type View as ViewOf,
  type ViewParams,
} from "./layout.ts"
import type { ScalarType } from "./types.ts"

// Module-local aliases on purpose; see the note in fields.ts
const DATAVIEW: typeof importedDATAVIEW = importedDATAVIEW
const OFFSET: typeof importedOFFSET = importedOFFSET
const LENGTH: typeof importedLENGTH = importedLENGTH
const STATE: typeof importedSTATE = importedSTATE
const byteLengthOf = importedByteLengthOf

// ---------------------------------------------------------------------------------------------
// Nodes

/** A definition's identity: the outermost struct's, shared by every scope inside it */
type Root = object

/**
 * What a size, an offset, or a constraint reads: a number, or a node (a field, a position,
 * `d.space`, a calc, or for a constraint, a span)
 */
type Input = unknown

type FieldRole = "field" | "static" | "const" | "expect"

interface ScalarNode {
  readonly kind: "scalar"
  readonly root: Root | undefined
  readonly role: FieldRole
  readonly scalar: ScalarType<unknown>
  /** A constant's value */
  readonly value: unknown
  /** What an expected field's value follows from */
  readonly expected: Input
}
interface BytesNode {
  readonly kind: "bytes"
  readonly root: Root | undefined
  readonly length: Input
}
interface ArrayNode {
  readonly kind: "array"
  readonly root: Root | undefined
  readonly of: unknown
  readonly length: Input
  readonly byteLength: Input
  readonly byteStride: Input
}
interface FenceNode {
  readonly kind: "fence"
  readonly root: Root | undefined
  readonly region: object
  readonly contents: unknown
  readonly prefix: boolean
}
interface OptionalNode {
  readonly kind: "optional"
  readonly root: Root | undefined
  readonly of: unknown
}
/**
 * Where a member goes: `"after"` the member before it (or at 0 in a union), plus `offset`;
 * `"start"` at `offset`; or `"end"` ending at `offset`
 */
type Placement = "after" | "start" | "end"
interface PositionNode {
  readonly kind: "position"
  readonly root: Root | undefined
  readonly placement: Placement
  readonly offset: Input
  readonly of: unknown
}
/** Where a member starts (`d.offset`) or ends (`d.end`), from the start of its struct */
interface WhereNode {
  readonly kind: "where"
  readonly root: Root
  readonly side: "offset" | "end"
  readonly of: unknown
}
interface StructNode {
  readonly kind: "struct"
  readonly root: Root
  readonly union: boolean
  members: object
  byteLength: Input
  /** The params its definition lists, for an obj */
  params: unknown
  /** The struct's `d.space` */
  space: object
}
/** A value a struct takes from where it is used, `d.param()` */
interface ParamNode {
  readonly kind: "param"
  readonly root: Root
}
/** A layout with its params bound, `d.bind(Type, params)` */
interface BindNode {
  readonly kind: "bind"
  readonly root: Root
  readonly type: object
  readonly params: { readonly [name: string]: Input }
}
/** A calc, `d.calc(inputs, fn)`: `fn` of the values of `inputs`, worked out when it is needed */
interface CalcNode {
  readonly kind: "calc"
  readonly root: Root
  readonly inputs: readonly Input[]
  readonly fn: (...values: unknown[]) => unknown
}
interface SpanNode {
  readonly kind: "span"
  readonly root: Root
  /** Where it starts and ends: positions, or members for where they start and end */
  readonly from: unknown
  readonly to: unknown
}
interface SpaceNode {
  readonly kind: "space"
  readonly root: Root
  /** The struct whose space it is */
  readonly struct: object
}

type Node =
  | ScalarNode
  | BytesNode
  | ArrayNode
  | FenceNode
  | OptionalNode
  | PositionNode
  | WhereNode
  | StructNode
  | CalcNode
  | SpanNode
  | SpaceNode
  | ParamNode
  | BindNode

/** Every node, by the object a combinator gave for it */
const nodes = new WeakMap<object, Node>()

function nodeOf(value: unknown): Node | undefined {
  return (typeof value === "object" || typeof value === "function") && value !== null
    ? nodes.get(value)
    : undefined
}

/** A new node's object. A template's is frozen with its layout information now; a handle's later. */
function newNode(data: Node, info?: TypeInfo): object {
  const handle = info === undefined ? {} : Object.freeze({ [layout]: info })
  nodes.set(handle, data)
  return handle
}

/** The key of a scope's scalar types (`d.u8`) on the function that makes a field of the type */
const SCALAR_OF: unique symbol = Symbol("structview.scalarOf")

function isScalarType(type: unknown): type is ScalarType<unknown> {
  return (
    (typeof type === "object" || typeof type === "function") &&
    type !== null &&
    typeof Reflect.get(type, "decode") === "function" &&
    typeof Reflect.get(type, "encode") === "function" &&
    typeof Reflect.get(type, "BYTE_LENGTH") === "number"
  )
}

/** A struct class: one from `defineStruct`, or another subclass of `Struct` */
function isStructClass(type: unknown): type is abstract new (...args: never[]) => Struct {
  return typeof type === "function" && type.prototype instanceof Struct
}

/** A struct that can be a member: a layout from a combinator, or a struct class */
function isStructType(type: unknown): type is object {
  return planOf(type) !== undefined || isStructClass(type)
}

/** The scalar type of `d.u8` or `le.u8` */
function scalarOf(type: unknown, what: string): ScalarType<unknown> {
  if (typeof type === "function" && SCALAR_OF in type) {
    return (type as { readonly [SCALAR_OF]: ScalarType<unknown> })[SCALAR_OF]
  }
  if (isScalarType(type) && !isStructClass(type)) return type
  throw new TypeError(`${what} must be a scalar type, such as d.u16`)
}

/** The scalar types a scope offers, by name, from its namespace */
export interface ScalarSet {
  readonly [name: string]: ScalarType<unknown>
}

/** The names of a namespace's scalar types */
export const scalarNames: readonly string[] = Object.freeze([
  "u8",
  "i8",
  "u16",
  "i16",
  "u32",
  "i32",
  "u64",
  "i64",
  "f16",
  "f32",
  "f64",
  "bool",
])

// ---------------------------------------------------------------------------------------------
// Templates: the members a namespace makes

const one = { alignment: 1 } as const

function optionalNumber(value: unknown, name: string, min: 0 | 1): number | undefined {
  if (value === undefined) return undefined
  if (typeof value === "object" && value !== null) {
    throw new TypeError(
      `${name} must be a number here; a size from a field or a calc is for a scope's members, such as d.bytes(...)`,
    )
  }
  return checkInteger(value, name, min)
}

/** The size of an array's items, if they have a fixed one */
function fixedItemSize(of: unknown): number | undefined {
  if (isStructType(of)) return structInfo(of).byteLength
  if (isScalarType(of)) return checkInteger(of.BYTE_LENGTH, "BYTE_LENGTH", 1)
  if (typeof of === "function" && SCALAR_OF in of) return scalarOf(of, "of").BYTE_LENGTH
  return undefined
}

/** Bytes: the namespace's `bytes` */
export function bytes(options: { readonly length?: number } = {}): AnyMember {
  const length = optionalNumber(options.length, "length", 0)
  const info: BytesInfo = Object.freeze({
    kind: "bytes",
    length,
    byteLength: length,
    minByteLength: length ?? 0,
    ...one,
  })
  return newNode({ kind: "bytes", root: undefined, length }, info) as AnyMember
}

/** An array: the namespace's `array` */
export function array(
  of: unknown,
  options: {
    readonly length?: number
    readonly byteLength?: number
    readonly byteStride?: number
  } = {},
): AnyMember {
  checkItemType(of)
  const size = fixedItemSize(of)
  if (size === undefined) {
    throw new TypeError(
      "An array's items must have a fixed size: this struct's size depends on its bytes",
    )
  }
  const length = optionalNumber(options.length, "length", 0)
  const byteLength = optionalNumber(options.byteLength, "byteLength", 0)
  const byteStride = optionalNumber(options.byteStride, "byteStride", 1) ?? size
  if (length !== undefined && byteLength !== undefined) {
    throw new TypeError("An array takes length or byteLength, not both")
  }
  if (byteStride < size) {
    throw new RangeError(`byteStride must be at least the item's size, ${size}`)
  }
  if (byteLength !== undefined && byteLength % byteStride !== 0) {
    throw new RangeError(
      `byteLength ${byteLength} is not a whole number of strides of ${byteStride}`,
    )
  }
  const fixed = length === undefined ? byteLength : length * byteStride
  const info: ArrayInfo = Object.freeze({
    kind: "array",
    of: of as AnyMember,
    length: length ?? (byteLength === undefined ? undefined : byteLength / byteStride),
    byteLength: fixed,
    byteStride,
    minByteLength: fixed ?? 0,
    ...one,
  })
  return newNode(
    { kind: "array", root: undefined, of, length, byteLength, byteStride: options.byteStride },
    info,
  ) as AnyMember
}

/**
 * An array whose length is a field of a class from `defineStruct`, named: only for its layout
 * information
 */
export function legacyArray(of: unknown, length: string, byteStride: number): AnyMember {
  const info: ArrayInfo = Object.freeze({
    kind: "array",
    of: of as AnyMember,
    length,
    byteLength: undefined,
    byteStride,
    minByteLength: 0,
    ...one,
  })
  return Object.freeze({ [layout]: info }) as AnyMember
}

function checkItemType(of: unknown): void {
  if (isStructType(of) || isScalarType(of)) return
  if (typeof of === "function" && SCALAR_OF in of) return
  const node = nodeOf(of)
  if (node?.kind === "struct" || node?.kind === "bind") return
  throw new TypeError("An array's items must be a scalar type or a struct")
}

function checkContents(contents: unknown): void {
  if (isStructType(contents)) {
    structInfo(contents)
    return
  }
  if (
    typeof contents === "object" &&
    contents !== null &&
    typeof Reflect.get(contents, "decode") === "function" &&
    typeof Reflect.get(contents, "encode") === "function"
  ) {
    return
  }
  throw new TypeError("A fence's contents must be a struct or a codec, such as binary.utf8")
}

/** The definition a node belongs to, if any: a template made of handles belongs to theirs */
function rootOf(value: unknown): Root | undefined {
  return nodeOf(value)?.root
}

/** A fence: the namespace's `as`, and the scope's */
export function as(
  region: unknown,
  contents: unknown,
  options: { readonly prefix?: boolean } = {},
  root?: Root,
): AnyMember {
  const regionNode = nodeOf(region)
  if (regionNode?.kind !== "bytes") {
    throw new TypeError("A fence's region must be bytes, such as d.bytes({ length })")
  }
  checkContents(contents)
  const prefix = options.prefix === true
  const data: FenceNode = {
    kind: "fence",
    root: root ?? regionNode.root,
    region: region as object,
    contents,
    prefix,
  }
  if (data.root !== undefined) return newNode(data) as AnyMember
  const regionInfo = (region as { readonly [layout]: BytesInfo })[layout]
  const contentsSize = isStructType(contents) ? structInfo(contents) : undefined
  if (contentsSize?.byteLength !== undefined && regionInfo.byteLength !== undefined) {
    checkFits(contentsSize.byteLength, regionInfo.byteLength, prefix)
  }
  const info: FenceInfo = Object.freeze({
    kind: "fence",
    region: region as AnyMember,
    contents: contents as FenceInfo["contents"],
    prefix,
    byteLength: regionInfo.byteLength,
    minByteLength: Math.max(regionInfo.minByteLength, contentsSize?.minByteLength ?? 0),
    ...one,
  })
  return newNode(data, info) as AnyMember
}

/** A struct of a fixed size in a region of a fixed size: it must fit, and fill it unless prefix */
function checkFits(size: number, region: number, prefix: boolean): void {
  if (size > region || (!prefix && size !== region)) {
    throw new TypeError(
      `A struct of ${size} bytes in a region of ${region}: ${size > region ? "it does not fit" : "bytes are left over; say { prefix: true } to allow that"}`,
    )
  }
}

/** An optional member: the namespace's `optional`, and the scope's */
export function optional(of: unknown, root?: Root): AnyMember {
  const inner = nodeOf(of)
  if (inner?.kind === "optional") {
    throw new TypeError("A member is optional or not: optional(optional(...))")
  }
  const data: OptionalNode = { kind: "optional", root: root ?? rootOf(of), of }
  if (data.root !== undefined) return newNode(data) as AnyMember
  const ofInfo = layoutOf(of as AnyMember)
  const info: OptionalInfo = Object.freeze({
    kind: "optional",
    of: of as AnyMember,
    byteLength: fixedSizeOf(ofInfo),
    minByteLength: 0,
    ...one,
  })
  return newNode(data, info) as AnyMember
}

function fixedSizeOf(info: TypeInfo): number | undefined {
  return typeof info.byteLength === "number" ? info.byteLength : undefined
}

// ---------------------------------------------------------------------------------------------
// Scopes

type Members0 = { readonly [name: string]: unknown }

/**
 * A struct node: its members, from an object (`struct`, `union`), or from the definition a callback
 * given a scope returns (`obj`)
 */
function structNode(
  root: Root,
  arg: unknown,
  union: boolean,
  scalars: ScalarSet,
  obj: boolean,
): object {
  const data: StructNode = {
    kind: "struct",
    root,
    union,
    members: {},
    byteLength: undefined,
    params: undefined,
    space: {},
  }
  const handle = newNode(data)
  data.space = newNode({ kind: "space", root, struct: handle })
  let members = arg
  if (obj) {
    if (typeof arg !== "function") {
      throw new TypeError(
        "obj takes a function that gets a scope and returns a definition, such as (d) => ({ fields: { x: d.u8() } })",
      )
    }
    const definition = (arg as (d: unknown) => unknown)(scope(root, data, scalars))
    if (typeof definition !== "object" || definition === null) {
      throw new TypeError(
        "An obj's function must return a definition: { fields, params, byteLength }",
      )
    }
    for (const key of Object.keys(definition)) {
      if (key !== "fields" && key !== "params" && key !== "byteLength") {
        throw new TypeError(`An obj's definition has fields, params, and byteLength, not ${key}`)
      }
    }
    const { fields, params, byteLength } = definition as Record<string, unknown>
    members = fields
    data.byteLength = byteLength
    if (params !== undefined) {
      if (typeof params !== "object" || params === null || Array.isArray(params)) {
        throw new TypeError(
          "An obj's params are an object of d.param(), fields, and d.space, by name",
        )
      }
      data.params = params
    }
  } else if (typeof arg === "function") {
    throw new TypeError(
      "struct and union take an object of members; for a scope, use obj((d) => ({ fields }))",
    )
  }
  if (typeof members !== "object" || members === null || Array.isArray(members)) {
    throw new TypeError(
      obj
        ? "An obj's fields are an object of members, such as { length: d.u16() }"
        : "Expected an object of members, such as { length: le.u16 }",
    )
  }
  data.members = members
  return handle
}

/** The scope of a struct node: `d` in `le.obj((d) => definition)` */
function scope(root: Root, data: StructNode, scalars: ScalarSet): object {
  const field = (role: FieldRole, type: unknown, extra: Partial<ScalarNode> = {}) =>
    newNode({
      kind: "scalar",
      root,
      role,
      scalar: scalarOf(type, "The type"),
      value: undefined,
      expected: undefined,
      ...extra,
    })
  /** A member argument: a scope's scalar type stands for a new field of it */
  const member = (value: unknown): unknown =>
    typeof value === "function" && SCALAR_OF in value ? field("field", value) : value
  const d: Record<string | symbol, unknown> = {}
  for (const name of scalarNames) {
    const type = scalars[name]!
    d[name] = Object.freeze(Object.assign(() => field("field", type), { [SCALAR_OF]: type }))
  }
  return Object.freeze(
    Object.assign(d, {
      static: (type: unknown) => field("static", type),
      const: (type: unknown, value: unknown) => field("const", type, { value }),
      expect: (type: unknown, value: unknown) => field("expect", type, { expected: value }),
      checksum(type: unknown, algorithm: unknown, span: unknown) {
        if (typeof algorithm !== "function") throw new TypeError("algorithm must be a function")
        if (nodeOf(span)?.kind !== "span") {
          throw new TypeError("A checksum takes the bytes it covers: d.span(from, to)")
        }
        const fn = algorithm as (...values: unknown[]) => unknown
        const expected = newNode({ kind: "calc", root, inputs: [span], fn })
        return field("expect", type, { expected })
      },
      calc(inputs: unknown, fn: unknown) {
        if (!Array.isArray(inputs)) throw new TypeError("A calc's inputs must be an array")
        if (typeof fn !== "function") throw new TypeError("A calc's function must be a function")
        return newNode({
          kind: "calc",
          root,
          inputs: [...(inputs as unknown[])],
          fn: fn as (...values: unknown[]) => unknown,
        })
      },
      span: (from: unknown, to: unknown) => newNode({ kind: "span", root, from, to }),
      space: data.space,
      param: () => newNode({ kind: "param", root }),
      bind(type: unknown, params: unknown) {
        if (planOf(type) === undefined) {
          throw new TypeError("d.bind takes a layout, such as one from le.obj, and its params")
        }
        if (typeof params !== "object" || params === null || Array.isArray(params)) {
          throw new TypeError("d.bind takes the values of the params, by name")
        }
        return newNode({ kind: "bind", root, type: type as object, params: { ...params } })
      },
      abs(at: unknown, of: unknown) {
        const byEnd = typeof at === "object" && at !== null && nodeOf(at) === undefined
        if (byEnd && !("end" in at)) throw new TypeError("abs takes an offset, or { end }")
        const offset = byEnd ? (at as { readonly end: unknown }).end : at
        const placement = byEnd ? "end" : "start"
        return newNode({ kind: "position", root, placement, offset, of: member(of) })
      },
      rel: (offset: unknown, of: unknown) =>
        newNode({ kind: "position", root, placement: "after", offset, of: member(of) }),
      offset: (of: unknown) => newNode({ kind: "where", root, side: "offset", of }),
      end: (of: unknown) => newNode({ kind: "where", root, side: "end", of }),
      bytes: (options: { readonly length?: unknown } = {}) =>
        newNode({ kind: "bytes", root, length: options.length }),
      array(
        of: unknown,
        options: {
          readonly length?: unknown
          readonly byteLength?: unknown
          readonly byteStride?: unknown
        } = {},
      ) {
        checkItemType(of)
        if (options.length !== undefined && options.byteLength !== undefined) {
          throw new TypeError("An array takes length or byteLength, not both")
        }
        return newNode({
          kind: "array",
          root,
          of,
          length: options.length,
          byteLength: options.byteLength,
          byteStride: options.byteStride,
        })
      },
      as: (region: unknown, contents: unknown, options?: { readonly prefix?: boolean }) =>
        as(region, contents, options, root),
      optional: (of: unknown) => optional(member(of), root),
      struct: (arg: unknown) => structNode(root, arg, false, scalars, false),
      union: (arg: unknown) => structNode(root, arg, true, scalars, false),
      obj: (arg: unknown) => structNode(root, arg, false, scalars, true),
    }),
  )
}

// ---------------------------------------------------------------------------------------------
// Plans

/**
 * Works out a value when a view is made, from what the walk has read so far, and where the members
 * of the struct being resolved are (its frame, as far as it goes)
 */
type Evaluator = (ctx: Ctx, frame: Frame) => unknown
/** Works out a value from a view, for a constraint */
type Live = (view: View) => unknown

/** How a value is used, which says what it may read: see `Definition.value` */
type Use = LayoutUse | ViewUse

interface LayoutUse {
  readonly kind: "layout"
  /** What the value is, for messages */
  readonly what: string
  /** The struct it is read in */
  readonly sp: StructPlan
  /** Its place in the walk: what it reads is placed before it */
  readonly order: number
  /** The members it reads, as they are found */
  readonly reads: Entry[]
}

type ViewUse =
  | { readonly kind: "position"; readonly what: string; readonly sp: StructPlan }
  | {
      readonly kind: "constraint"
      readonly what: string
      readonly sp: StructPlan
      /** The spans it reads, as they are found */
      readonly spans: ((view: View) => readonly [number, number])[]
    }

function notAValue(use: Use): TypeError {
  return new TypeError(
    `${use.what} must be ${
      use.kind === "layout"
        ? "a number, a static field, a position, d.space, or a calc"
        : use.kind === "position"
          ? "a position: a number, a read-only field, d.offset(member) or d.end(member), d.space, or a calc"
          : "a value, a field, a position, d.space, a calc, or a span"
    }`,
  )
}

/**
 * A value, checked for its use: a constant, a field, a param, a position, `d.space`, a calc, or for
 * a constraint, a span. Views work it out (`evaluator`, `live`); a definition folds it where it is
 * fixed (`constOf`) and describes it (`valueInfo`).
 */
type Expr =
  | { readonly kind: "number"; readonly value: unknown }
  | {
      readonly kind: "field"
      readonly entry: Entry
      readonly handle: object
      /** From a view of the value's struct: the field's names from it, if it is in it */
      readonly names: readonly string[] | undefined
    }
  | { readonly kind: "where"; readonly entry: Entry; readonly side: "offset" | "end" }
  | { readonly kind: "space"; readonly sp: StructPlan }
  | { readonly kind: "param"; readonly handle: object; readonly name: string }
  | {
      readonly kind: "calc"
      readonly inputs: readonly Expr[]
      readonly fn: (...values: unknown[]) => unknown
    }
  | { readonly kind: "span"; readonly range: (view: View) => readonly [number, number] }

/** What a struct in a definition is: its members, where they go, and its class */
interface StructPlan {
  readonly handle: object
  readonly union: boolean
  readonly entries: Entry[]
  readonly byName: Map<string, Entry>
  /** Its place in the walk of the definition */
  readonly order: number
  /** The place in the walk of its last member, or of what that member holds */
  endOrder: number
  /** The arrays' items it is in, outermost first, itself included if it is one */
  readonly items: readonly StructPlan[]
  /** Its members' paths start with this, such as `"format."` */
  readonly path: string
  /** The member names from the outermost struct to it */
  readonly segments: readonly string[]
  readonly parent: StructPlan | undefined
  /** Its size, from its definition's `byteLength`, and where in its members that can be worked out */
  byteLengthInput: Input
  byteLengthExpr: Expr | undefined
  byteLength: Evaluator | undefined
  byteLengthAt: number
  /** Whether something reads `d.space` of it */
  readsSpace: boolean
  /** Whether its size is its space: it reads it, or has a member that takes the rest */
  spaceSized: boolean
  /**
   * Whether its layout depends on its space: its size is its space, or an optional member is there
   * if the space covers it
   */
  fitsSpace: boolean
  /** The outermost struct's params, as its definition lists them */
  params: ParamSpec[]
  /** The name of the param that is its space, if one is */
  spaceParam: string | undefined
  /** Members whose own params `alloc` takes, under the member's name: layouts, and structs in it */
  nested: Entry[]
  /** Whether `alloc` takes params for it as a member: its fields among its params, or nested ones */
  takesParams: boolean
  fixedSize: number | undefined
  minSize: number
  /** Whether its views need a frame: anything about them that a view works out */
  needsState: boolean
  /** Whether its constraints read values worked out when the view was made */
  needsValues: boolean
  /** Its constraints, in order */
  constraints: Entry[]
  /**
   * What its views are instances of. Private: a view is made by `Maker`, one per struct so that V8
   * knows the shape and accessors of the views in code that handles one struct
   * (docs/performance.md)
   */
  Class: abstract new (...args: never[]) => Struct
  Maker: ViewMaker<View>
  info: StructInfo
}

/** A param a definition lists: `d.param()`, a read-only field, or the outermost struct's space */
interface ParamSpec {
  readonly name: string
  readonly kind: "context" | "field" | "space"
  /** The node's object: what the param's value is kept under while a layout is resolved */
  readonly handle: object
  /** For a field: its entry */
  readonly entry: Entry | undefined
}

/**
 * What reads a member's bytes: a scalar type; bytes; an array; a codec, over a region; or a struct,
 * over its own size or a region (a scope's struct, a layout, a struct class, or a fence holding
 * one)
 */
type EntryKind = "scalar" | "bytes" | "array" | "codec" | "struct"

/** A member of a struct, placed */
interface Entry {
  readonly name: string
  readonly index: number
  readonly order: number
  /** Its path from the outermost struct, such as `"format.block_align"` */
  readonly path: string
  readonly segments: readonly string[]
  readonly sp: StructPlan
  /** The member as given, for its layout information: a type, a template, or a handle */
  readonly type: object
  /** The member's node, for a handle or a template */
  readonly node: Node | undefined
  /** The object the node is under: a handle (whose identity counts) or a template */
  readonly object: object
  readonly kind: EntryKind
  readonly role: FieldRole | undefined
  readonly scalar: ScalarType<unknown> | undefined
  readonly optional: boolean
  readonly placement: Placement
  /** The offset as given: added to where the member before ends, or where it starts or ends */
  readonly offsetInput: Input
  /** The offset, checked */
  offsetExpr: Expr | undefined
  /** Where it starts, or for `"end"`, ends, in a view: always there, but `constOffset` comes first */
  offset: Evaluator | undefined
  /** Where it starts in every view, if it does */
  constOffset: number | undefined
  /** Where it ends in every view, if it does */
  constEnd: number | undefined
  /**
   * For a struct member, its plan, if it is from a combinator; for an array of structs a scope
   * made, its items' plan
   */
  child: StructPlan | undefined
  /** Whether `child` is another definition's: a layout */
  separate: boolean
  /** For a struct member: makes its views */
  Maker: ViewMaker<View> | undefined
  /** Whether a region (a fence's) gives its size, which a struct must fill unless `prefix` */
  region: boolean
  /** For a fence of a codec: the codec */
  codec: Codec<unknown> | undefined
  /** Whether a fence's contents may leave some of its region unused */
  prefix: boolean
  /** Its size in every view, if it is the same */
  fixedSize: number | undefined
  /** Its size in every view, at least */
  minSize: number
  /** Whether it takes the rest of the space: it has no size of its own */
  rest: boolean
  /**
   * The size as given, checked as `sizeExpr`: for bytes and fences, in bytes; for an array, items,
   * or bytes if `array.inBytes`. No size is the rest of the space.
   */
  sizeInput: Input
  sizeExpr: Expr | undefined
  size: Evaluator | undefined
  /** For an array: its items and stride */
  array: ArrayPlan | undefined
  /** For a class from defineStruct, as a member or a fence's contents: its layout information */
  legacy: StructInfo | undefined
  /**
   * For a layout, as a member or an array's items: the values of the params it takes from where it
   * is used (`d.bind`), by the param's handle, as given, then checked
   */
  bindings: (readonly [handle: object, name: string, input: Input])[]
  binds: (readonly [handle: object, run: Evaluator])[]
  /** Whether a size or a position reads it */
  setsLayout: boolean
  /** Whether a view keeps the value it had when made, for a constraint outside its struct */
  records: boolean
  /** Constraints */
  expected: Live | undefined
  /** Where the spans a constraint reads start and end, if it reads any */
  spans: ((view: View) => readonly [number, number])[]
}

/** What an array member has besides an entry's: its items, and how far apart they are */
interface ArrayPlan {
  /** Whether its size is in bytes (`byteLength`), not items (`length`) */
  readonly inBytes: boolean
  /** The stride as given, checked as `strideExpr`; a number is `strideConst` */
  readonly strideInput: Input
  strideExpr: Expr | undefined
  stride: Evaluator | undefined
  strideConst: number | undefined
  /** The item type, for the array class: a scalar type or a struct class */
  itemKey: object | undefined
  /** The items' size, if it is the same in every view */
  itemSize: number | undefined
  /** The stride, if the array class is the same in every view */
  fixedStride: number | undefined
  /** The array class, if it is the same in every view */
  constMaker: ViewMaker<unknown> | undefined
}

/** The plan of each layout, by the value a combinator gave for it */
const layoutPlans = new WeakMap<object, StructPlan>()
/** Plans of every struct from a combinator, by the prototype of its views */
const viewPlans = new WeakMap<object, StructPlan>()

/** The plan of a layout, or `undefined` for anything else */
function planOf(type: unknown): StructPlan | undefined {
  return typeof type === "object" && type !== null ? layoutPlans.get(type) : undefined
}

/** The plan of the struct a view is a view of */
function viewPlanOf(view: unknown): StructPlan | undefined {
  if (typeof view !== "object" || view === null) return undefined
  return viewPlans.get(Object.getPrototypeOf(view) as object)
}

/** Whether a name is like an array index, which JavaScript lists before the other keys */
function isIndexLike(name: string): boolean {
  return /^(?:0|[1-9]\d*)$/.test(name)
}

/**
 * The layout of a definition: walk it, check it, and plan it
 *
 * @param union Whether the outermost struct is a union
 * @param obj Whether `arg` is an obj's function, which returns a definition, not members
 */
export function structLayout(
  arg: unknown,
  union: boolean,
  scalars: ScalarSet,
  obj: boolean,
): object {
  const root: Root = {}
  return new Definition(root).finish(structNode(root, arg, union, scalars, obj))
}

/** A definition being planned, from its outermost struct */
class Definition {
  readonly root: Root
  /** Every struct, in the order of the walk */
  readonly plans: StructPlan[] = []
  readonly structs = new Map<object, StructPlan>()
  /** Every placed field, by its handle */
  readonly fields = new Map<object, Entry>()
  /** Every handle placed */
  readonly placed = new Set<object>()
  /** Every handle that stands for a member, wrappers included: for positions and spans */
  readonly handles = new Map<object, Entry>()
  /** Handles that wrap a member, for their layout information */
  readonly wrappers: [object, Entry][] = []
  /** Bytes regions of fences, for their layout information */
  readonly regions: [object, Entry][] = []
  /** Layouts with their params bound, for their layout information */
  readonly binds: [object, StructPlan][] = []
  /** The names of the params listed, by `d.param()` handle */
  readonly paramNames = new Map<object, string>()
  /** The fields listed as params */
  readonly listed = new Set<object>()
  counter = 0

  constructor(root: Root) {
    this.root = root
  }

  finish(handle: object): object {
    const data = nodes.get(handle) as StructNode
    const root = this.place(handle, data, undefined, "", [], [], false)
    for (const sp of this.plans) this.readParams(sp, (nodes.get(sp.handle) as StructNode).params)
    for (const sp of this.plans) this.readLayout(sp)
    for (const sp of this.plans) this.readConstraints(sp)
    for (const sp of this.plans.toReversed()) this.shape(sp)
    for (const sp of this.plans) this.checkParams(sp)
    for (const sp of this.plans.toReversed()) this.build(sp)
    this.describeHandles()
    // A value of its own, not the handle: a layout can be placed in any struct, any number of times
    const type = Object.freeze({ [layout]: root.info })
    layoutPlans.set(type, root)
    return type
  }

  claim(value: unknown, where: string): void {
    const node = nodeOf(value)
    if (node?.root === undefined) return
    if (node.root !== this.root) {
      throw new TypeError(`${where} is a member from another struct's scope`)
    }
    if (this.placed.has(value as object)) {
      throw new TypeError(`${where} is a member placed twice: a scope's member is placed once`)
    }
    this.placed.add(value as object)
  }

  /** Place the members of a struct node, and of the structs in it */
  place(
    handle: object,
    data: StructNode,
    parent: StructPlan | undefined,
    path: string,
    segments: readonly string[],
    items: readonly StructPlan[],
    item: boolean,
  ): StructPlan {
    const sp = {
      handle,
      union: data.union,
      entries: [],
      byName: new Map(),
      order: this.counter++,
      endOrder: 0,
      items: [] as StructPlan[],
      path,
      segments,
      parent,
      byteLengthInput: data.byteLength,
      byteLengthExpr: undefined,
      byteLength: undefined,
      byteLengthAt: 0,
      readsSpace: false,
      spaceSized: false,
      fitsSpace: false,
      params: [],
      spaceParam: undefined,
      nested: [],
      takesParams: false,
      fixedSize: undefined,
      minSize: 0,
      needsState: false,
      needsValues: false,
      constraints: [],
    } as unknown as StructPlan
    ;(sp as { items: readonly StructPlan[] }).items = item ? [...items, sp] : items
    this.plans.push(sp)
    this.structs.set(handle, sp)
    const members = data.members as Members0
    for (const name of Object.keys(members)) {
      if (isIndexLike(name)) {
        throw new TypeError(
          `Member ${name} has a name like an array index, whose place in the object is not where it was written`,
        )
      }
      const entry = this.entry(sp, name, members[name])
      sp.entries.push(entry)
      sp.byName.set(name, entry)
    }
    sp.endOrder = this.counter - 1
    return sp
  }

  /** The entry of a member */
  entry(sp: StructPlan, name: string, given: unknown): Entry {
    const where = `Member ${sp.path}${name}`
    let value = given
    let type = given as object
    let optional = false
    let position: PositionNode | undefined
    const wrappers: object[] = []
    const chain: object[] = []
    for (;;) {
      if (typeof value === "function" && SCALAR_OF in value) {
        value = newNode({
          kind: "scalar",
          root: this.root,
          role: "field",
          scalar: scalarOf(value, "The type"),
          value: undefined,
          expected: undefined,
        })
        if (!optional) type = value as object
      }
      this.claim(value, where)
      if (typeof value === "object" && value !== null) chain.push(value)
      const node = nodeOf(value)
      if (node?.kind === "position") {
        if (position !== undefined || optional) {
          throw new TypeError(`${where}: give a member one position, outside optional(...)`)
        }
        position = node
        wrappers.push(value as object)
        value = node.of
        type = value as object
        continue
      }
      if (node?.kind === "optional") {
        if (optional) throw new TypeError("A member is optional or not: optional(optional(...))")
        optional = true
        value = node.of
        continue
      }
      break
    }
    const node = nodeOf(value)
    const path = sp.path + name
    const segments = [...sp.segments, name]
    const base = {
      name,
      index: sp.entries.length,
      order: this.counter++,
      path,
      segments,
      sp,
      type,
      node,
      object: value as object,
      role: undefined,
      scalar: undefined,
      optional,
      placement: position?.placement ?? "after",
      offsetInput: position?.offset,
      offset: undefined,
      constOffset: undefined,
      constEnd: undefined,
      child: undefined,
      separate: false,
      Maker: undefined,
      region: false,
      codec: undefined,
      prefix: false,
      fixedSize: undefined,
      minSize: 0,
      rest: false,
      sizeInput: undefined,
      size: undefined,
      array: undefined,
      legacy: undefined,
      bindings: [],
      binds: [],
      setsLayout: false,
      records: false,
      offsetExpr: undefined,
      sizeExpr: undefined,
      expected: undefined,
      spans: [],
    }
    let entry: Entry
    if (node === undefined) {
      if (isStructType(value)) {
        entry = { ...base, kind: "struct" } as Entry
        this.structMember(entry, value, undefined, undefined)
      } else if (isScalarType(value)) {
        entry = { ...base, kind: "scalar", role: "field", scalar: value } as Entry
        entry.fixedSize = checkInteger(value.BYTE_LENGTH, "BYTE_LENGTH", 1)
      } else {
        throw new TypeError(`${where} must be a type, such as le.u16, le.bytes(...), or a struct`)
      }
    } else {
      switch (node.kind) {
        case "scalar":
          entry = { ...base, kind: "scalar", role: node.role, scalar: node.scalar } as Entry
          entry.fixedSize = checkInteger(node.scalar.BYTE_LENGTH, "BYTE_LENGTH", 1)
          if (node.root !== undefined) this.fields.set(value as object, entry)
          break
        case "bytes":
          entry = { ...base, kind: "bytes", sizeInput: node.length } as Entry
          break
        case "array": {
          const inBytes = node.length === undefined && node.byteLength !== undefined
          const array: ArrayPlan = {
            inBytes,
            strideInput: node.byteStride,
            strideExpr: undefined,
            stride: undefined,
            strideConst: undefined,
            itemKey: undefined,
            itemSize: undefined,
            fixedStride: undefined,
            constMaker: undefined,
          }
          const sizeInput = inBytes ? node.byteLength : node.length
          entry = { ...base, kind: "array", sizeInput, array } as Entry
          const of = node.of
          const ofNode = nodeOf(of)
          if (ofNode?.kind === "struct") {
            this.claim(of, `The items of ${where}`)
            entry.child = this.place(
              of as object,
              ofNode,
              sp,
              `${path}[].`,
              segments,
              sp.items,
              true,
            )
          } else if (ofNode?.kind === "bind" || planOf(of) !== undefined) {
            // Items of a layout: its plan, for a frame its items share
            const bind = ofNode?.kind === "bind" ? ofNode : undefined
            if (bind !== undefined) this.claim(of, `The items of ${where}`)
            const plan = planOf(bind === undefined ? of : bind.type)!
            if (plan.fitsSpace || plan.params.some((p) => p.kind !== "context")) {
              throw new TypeError(
                `The items of ${where} must have a fixed size: this struct's size depends on its bytes or its space`,
              )
            }
            entry.child = plan
            entry.separate = true
            this.bindParams(entry, plan, of as object, bind?.params)
          } else if (isStructClass(of)) {
            const size = classInfo(of).byteLength
            if (size === undefined) {
              throw new TypeError(
                `The items of ${where} must have a fixed size: this struct's size depends on its bytes`,
              )
            }
            array.itemKey = of
            array.itemSize = size
          } else {
            const scalar = scalarOf(of, `The items of ${where}`)
            array.itemKey = scalar
            array.itemSize = checkInteger(scalar.BYTE_LENGTH, "BYTE_LENGTH", 1)
          }
          break
        }
        case "fence": {
          const holdsStruct = isStructType(node.contents)
          entry = { ...base, kind: holdsStruct ? "struct" : "codec", prefix: node.prefix } as Entry
          this.claim(node.region, `The region of ${where}`)
          entry.region = true
          entry.sizeInput = (nodes.get(node.region) as BytesNode).length
          this.regions.push([node.region, entry])
          if (holdsStruct) this.structMember(entry, node.contents as object, undefined, undefined)
          else entry.codec = node.contents as Codec<unknown>
          break
        }
        case "struct":
          entry = { ...base, kind: "struct" } as Entry
          entry.child = this.place(value as object, node, sp, `${path}.`, segments, sp.items, false)
          break
        case "bind":
          entry = { ...base, kind: "struct" } as Entry
          this.structMember(entry, node.type, value as object, node.params)
          break
        default:
          throw new TypeError(`${where} is a ${node.kind}, not a member`)
      }
    }
    // Wrappers of this member get its layout information
    for (const wrapper of wrappers) this.wrappers.push([wrapper, entry])
    for (const handle of chain) this.handles.set(handle, entry)
    return entry
  }

  /**
   * A layout or a struct class as a member, or as a fence's contents
   *
   * @param bound What `d.bind` gives its params, if it is bound, and the bind's handle
   */
  structMember(
    entry: Entry,
    type: object,
    handle: object | undefined,
    bound: { readonly [name: string]: Input } | undefined,
  ): void {
    const plan = planOf(type)
    if (plan !== undefined) {
      entry.Maker = plan.Maker
      entry.child = plan
      entry.separate = true
      if (entry.region && plan.params.some((p) => p.kind === "context")) {
        throw new TypeError(`${entry.path}: a fence's contents take no params from where it is`)
      }
      this.bindParams(entry, plan, handle, bound)
      return
    }
    // A class from defineStruct, or with a static BYTE_LENGTH: of a fixed size, or the rest
    entry.Maker = viewMaker<View>(type as { readonly prototype: unknown })
    entry.legacy = classInfo(type)
  }

  /**
   * Check that a layout's params from where it is used (`d.param()`) are given, by `d.bind`: every
   * one, and nothing else. Its fields among its params are read from its bytes, and `alloc` takes
   * them under the member's name; its space is where it is placed.
   */
  bindParams(
    e: Entry,
    plan: StructPlan,
    handle: object | undefined,
    bound: { readonly [name: string]: Input } | undefined,
  ): void {
    const names = plan.params.filter((p) => p.kind === "context").map((p) => p.name)
    if (bound === undefined) {
      if (names.length === 0) return
      throw new TypeError(
        `${e.path} takes params where it is used (${names.join(", ")}): place it with d.bind(type, { ${names.join(", ")} })`,
      )
    }
    if (handle !== undefined) this.binds.push([handle, plan])
    for (const name of Object.keys(bound)) {
      if (!names.includes(name)) {
        throw new TypeError(`${e.path}: d.bind gives ${name}, which is not a param it takes`)
      }
    }
    for (const p of plan.params) {
      if (p.kind !== "context") continue
      if (bound[p.name] === undefined) {
        throw new TypeError(`${e.path}: d.bind gives no value for its param ${p.name}`)
      }
      e.bindings.push([p.handle, p.name, bound[p.name]])
    }
  }

  /**
   * A struct's params, as its definition lists them: for the outermost, `d.param()` handles,
   * read-only fields, and its `d.space`; for an obj in a scope, read-only fields in it
   */
  readParams(sp: StructPlan, given: unknown): void {
    if (given === undefined) return
    const outermost = sp.parent === undefined
    const params = given as { readonly [name: string]: unknown }
    for (const name of Object.keys(params)) {
      const value = params[name]
      const what = `The param ${name}`
      const node = nodeOf(value)
      const twice = () => new TypeError(`${what} is listed twice, under another name too`)
      if (node?.root !== this.root) {
        throw new TypeError(
          `${what} must be d.param(), a read-only field, or d.space, of this definition`,
        )
      }
      if (!outermost && node.kind !== "scalar") {
        throw new TypeError(
          `${what}: an obj in a scope lists only fields in it as params. ${node.kind === "space" ? "Its place gives its space." : "The outermost obj lists d.param()."}`,
        )
      }
      switch (node.kind) {
        case "param":
          if (this.paramNames.has(value as object)) throw twice()
          this.paramNames.set(value as object, name)
          sp.params.push({ name, kind: "context", handle: value as object, entry: undefined })
          break
        case "scalar": {
          const e = this.fieldEntry(value as object, what)
          if (node.role === "field" || node.role === "const") {
            throw new TypeError(
              `${what} is ${e.path}, ${node.role === "field" ? "a writable field" : "a constant"}: a param is d.param(), a read-only field such as d.static(d.u8), or d.space`,
            )
          }
          if (e.sp.items.length > 0) {
            throw new TypeError(`${what} is ${e.path}, a field in an array's item`)
          }
          if (!sp.segments.every((s, i) => e.segments[i] === s)) {
            throw new TypeError(`${what} is ${e.path}, which is not in ${sp.path.slice(0, -1)}`)
          }
          if (this.listed.has(value as object)) throw twice()
          this.listed.add(value as object)
          sp.params.push({ name, kind: "field", handle: value as object, entry: e })
          break
        }
        case "space":
          if (node.struct !== sp.handle) {
            throw new TypeError(
              `${what} is the space of a struct in the definition: its place gives it. Only the outermost struct's space is a param.`,
            )
          }
          if (sp.spaceParam !== undefined) throw twice()
          sp.spaceParam = name
          sp.params.push({ name, kind: "space", handle: value as object, entry: undefined })
          break
        default:
          throw new TypeError(`${what} must be d.param(), a read-only field, or d.space`)
      }
    }
  }

  /**
   * Check a struct's params, once its layout is known: an outermost struct whose layout depends on
   * its space lists it, and a param is not named as a member whose params `alloc` takes
   */
  checkParams(sp: StructPlan): void {
    if (sp.parent === undefined && sp.fitsSpace && sp.spaceParam === undefined) {
      throw new TypeError(
        "The struct's layout depends on the space it is given: it has a member that takes the rest, an optional member, or reads d.space. Make it with obj and list its space in its params: obj((d) => ({ params: { size: d.space }, fields }))",
      )
    }
    for (const e of sp.nested) {
      if (sp.params.some((p) => p.name === e.name)) {
        throw new TypeError(
          `The param ${e.name} has the name of a member whose params alloc takes under that name`,
        )
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Values: what sizes, positions and constraints read

  /**
   * Check what a value reads. Every value is checked here, whatever its use: a number, a field, a
   * position (`d.offset`, `d.end`), `d.space`, a calc of values, or for a constraint, a span. The
   * use says which of those it may read, and when it is worked out:
   *
   * - `layout`: a size or a position, while a view's layout is resolved, from read-only fields and
   *   the positions of members placed before it
   * - `position`: a span's end, from a view: what the layout gives, so no writable field or span
   * - `constraint`: from a view: its fields, the read-only fields around it, positions, and spans
   *
   * @param inCalc Whether the value is a calc's input, which may be any value
   */
  value(input: Input, use: Use, inCalc = false): Expr {
    const { what, sp } = use
    if (typeof input !== "object" || input === null) {
      if (!inCalc && use.kind !== "constraint") checkInteger(input, what, 0)
      return { kind: "number", value: input }
    }
    const node = nodeOf(input)
    if (node === undefined || node.root === undefined) throw notAValue(use)
    if (node.root !== this.root) {
      throw new TypeError(`${what} reads a field from another struct's scope`)
    }
    switch (node.kind) {
      case "scalar":
        return this.fieldValue(input as object, node, use)
      case "calc": {
        const inputs = node.inputs.map((x, i) =>
          this.value(x, { ...use, what: `${what} (input ${i} of a calc)` }, true),
        )
        return { kind: "calc", inputs, fn: node.fn }
      }
      case "where": {
        const e = this.positionEntry(node, sp, what)
        if (use.kind === "layout") {
          if (e.order >= use.order) {
            throw new TypeError(`${what} reads where ${e.path} is, so it must be placed earlier`)
          }
          use.reads.push(e)
        }
        return { kind: "where", entry: e, side: node.side }
      }
      case "space":
        return { kind: "space", sp: this.spaceOf(node, use) }
      case "param": {
        const name = this.paramNames.get(input as object)
        if (name === undefined) {
          throw new TypeError(
            `${what} reads a d.param() that the outermost obj's params do not list`,
          )
        }
        // From a view: the value its layout was resolved with, kept in its frame
        if (use.kind !== "layout") sp.needsValues = true
        return { kind: "param", handle: input as object, name }
      }
      case "span": {
        if (use.kind !== "constraint") {
          throw new TypeError(
            `${what} reads a span: ${use.kind === "layout" ? "sizes and offsets cannot read bytes" : "a span's ends are positions"}`,
          )
        }
        const range = this.spanRange(node, sp, what)
        use.spans.push(range)
        return { kind: "span", range }
      }
      default:
        throw notAValue(use)
    }
  }

  /** A field, as a value */
  fieldValue(handle: object, node: ScalarNode, use: Use): Expr {
    const { what, sp } = use
    const e = this.fieldEntry(handle, what)
    if (node.role === "field" && use.kind !== "constraint") {
      throw new TypeError(
        `${what} reads ${e.path}, a writable field: ${use.kind === "layout" ? "sizes and offsets read only read-only fields, such as d.static(d.u8)" : "a span's ends are positions the layout gives"}`,
      )
    }
    if (use.kind === "layout") {
      if (e.order >= use.order)
        throw new TypeError(`${what} reads ${e.path}, which must be placed earlier`)
      const inItem = e.sp.items.at(-1)
      if (inItem !== undefined) {
        throw new TypeError(
          sp.items.includes(inItem)
            ? `${what} reads ${e.path}, a field in an array's item: the items of an array must have a fixed size, which does not depend on their bytes`
            : `${what} reads ${e.path}, a field in an array's item, outside that item`,
        )
      }
      if (node.role !== "const" && !this.listed.has(handle)) {
        throw new TypeError(
          `${what} reads ${e.path}, which the outermost obj's params do not list: a field that a layout value reads is a param`,
        )
      }
      e.setsLayout = true
      // A static field is read when a view is made; another read-only one, when the layout reads it
      if (node.role !== "static") e.records = true
      use.reads.push(e)
      return { kind: "field", entry: e, handle, names: undefined }
    }
    // From a view: a field of its struct from the view, another as the view's layout read it
    const inside =
      e.sp.items.length === sp.items.length &&
      sp.segments.every((name, i) => e.segments[i] === name)
    if (inside) {
      return { kind: "field", entry: e, handle, names: e.segments.slice(sp.segments.length) }
    }
    if (node.role === "field" || e.sp.items.length > 0) {
      throw new TypeError(
        `${what} reads ${e.path}: a constraint reads the fields of its struct, and read-only fields outside it`,
      )
    }
    e.records = true
    sp.needsValues = true
    return { kind: "field", entry: e, handle, names: undefined }
  }

  /** The struct whose space `d.space` is */
  spaceOf(node: SpaceNode, use: Use): StructPlan {
    const { what, sp } = use
    const of = this.structs.get(node.struct)
    if (use.kind !== "layout") {
      if (of !== sp) throw new TypeError(`${what} reads d.space of another struct`)
      sp.needsValues = true
      return sp
    }
    let s: StructPlan | undefined = sp
    while (s !== undefined && s !== of) s = s.parent
    if (of === undefined || s === undefined) {
      throw new TypeError(`${what} reads d.space of a struct it is not in`)
    }
    if (of.items.length > 0) {
      throw new TypeError(
        `${what} reads d.space in an array's item: the items of an array must have a fixed size`,
      )
    }
    of.readsSpace = true
    return of
  }

  /** The member whose position `node` is: one of `sp`'s */
  positionEntry(node: WhereNode, sp: StructPlan, what: string): Entry {
    const e = this.handles.get(node.of as object)
    if (e === undefined) {
      throw new TypeError(`${what} reads where a member is, but it is not placed in the struct`)
    }
    if (e.sp !== sp) {
      throw new TypeError(
        `${what} reads where ${e.path} is: a position is read in the member's own struct`,
      )
    }
    return e
  }

  fieldEntry(handle: object, what: string): Entry {
    const e = this.fields.get(handle)
    if (e === undefined) {
      throw new TypeError(`${what} reads a field that is not placed in the struct`)
    }
    return e
  }

  /** Check what the sizes and offsets of a struct's members read */
  readLayout(sp: StructPlan): void {
    const layoutUse = (what: string, order: number): LayoutUse => ({
      kind: "layout",
      what,
      sp,
      order,
      reads: [],
    })
    for (const e of sp.entries) {
      this.readOffset(e, sp)
      if (e.sizeInput !== undefined) {
        e.sizeExpr = this.value(e.sizeInput, layoutUse(`The size of ${e.path}`, e.order))
        e.size = evaluator(e.sizeExpr)
      }
      e.binds = e.bindings.map(([handle, name, input]) => {
        const use = layoutUse(`The param ${name} of ${e.path}`, e.order)
        return [handle, evaluator(this.value(input, use))] as const
      })
      const a = e.array
      if (a !== undefined && a.strideInput !== undefined) {
        const what = `The byteStride of ${e.path}`
        if (typeof a.strideInput === "number") {
          a.strideConst = checkInteger(a.strideInput, what, 1)
        } else {
          a.strideExpr = this.value(a.strideInput, layoutUse(what, e.order))
          a.stride = evaluator(a.strideExpr)
        }
      }
    }
    if (sp.byteLengthInput !== undefined) {
      // Its size is read once every member is placed
      const use = layoutUse(
        `The size of ${sp.path ? sp.path.slice(0, -1) : "the struct"}`,
        sp.endOrder + 0.5,
      )
      sp.byteLengthExpr = this.value(sp.byteLengthInput, use)
      sp.byteLength = evaluator(sp.byteLengthExpr)
      const last = Math.max(-1, ...use.reads.map((e) => e.order))
      const at = sp.entries.findIndex((e) => e.order > last)
      sp.byteLengthAt = at < 0 ? sp.entries.length : at
    }
  }

  /**
   * Make the evaluator of where a member goes: where the member before it ends (or 0, in a union)
   * plus its offset; or where it starts or ends, as given
   */
  readOffset(e: Entry, sp: StructPlan): void {
    let given: Evaluator = () => 0
    if (e.offsetInput !== undefined) {
      const what = `The ${e.placement === "end" ? "end" : "offset"} of ${e.path}`
      e.offsetExpr = this.value(e.offsetInput, {
        kind: "layout",
        what,
        sp,
        order: e.order,
        reads: [],
      })
      const read = evaluator(e.offsetExpr)
      const path = e.path
      given = (ctx, frame) => position(read(ctx, frame), path)
    }
    const before = e.placement === "after" && !sp.union ? sp.entries[e.index - 1] : undefined
    if (before === undefined) {
      e.offset = given
    } else {
      const end = endIn(before.index)
      e.offset = (ctx, frame) => end(ctx, frame) + (given(ctx, frame) as number)
    }
  }

  // -------------------------------------------------------------------------------------------
  // What constraints read

  readConstraints(sp: StructPlan): void {
    for (const e of sp.entries) {
      if (e.kind !== "scalar" || e.node?.kind !== "scalar") continue
      const node = e.node
      if (node.role === "const") {
        const value = node.value
        e.expected = () => value
        sp.constraints.push(e)
      } else if (node.role === "expect") {
        const what = `The value of ${e.path}`
        const spans: ((view: View) => readonly [number, number])[] = []
        const value = this.value(node.expected, { kind: "constraint", what, sp, spans })
        e.expected = live(value)
        e.spans = spans
        sp.constraints.push(e)
      }
    }
  }

  /** Where a span starts and ends in a view of `sp` */
  spanRange(
    node: SpanNode,
    sp: StructPlan,
    what: string,
  ): (view: View) => readonly [number, number] {
    // Each end is a position the layout gives: a value, not a member
    const end = (value: unknown, side: string) =>
      live(this.value(value, { kind: "position", what: `The ${side} of the span of ${what}`, sp }))
    const from = end(node.from, "start")
    const to = end(node.to, "end")
    return (view) => {
      const start = sizeValue(from(view), `The start of the span of ${what}`)
      const stop = sizeValue(to(view), `The end of the span of ${what}`)
      if (stop < start) {
        throw new RangeError(`The span of ${what} runs from ${start} back to ${stop}`)
      }
      const size = byteLengthOf(view)
      if (stop > size) {
        throw new RangeError(`The span of ${what} ends at ${stop}, past the struct's ${size} bytes`)
      }
      return [start, stop] as const
    }
  }

  // -------------------------------------------------------------------------------------------
  // Sizes and offsets that do not depend on the bytes

  /**
   * Work out what a struct's sizes and offsets are in every view, and check the order of its
   * members
   */
  shape(sp: StructPlan): void {
    const inItem = sp.items.length > 0

    let extent: number | undefined = 0
    let minSize = 0
    let variable = false
    let hasRest = false
    // Whether a member's layout depends on the room it is given
    let fits = false
    // Where the member before ends, at least
    let lastMinEnd = 0
    for (const e of sp.entries) {
      // Members come in order, so the positions a member reads are worked out already
      this.shapeEntry(e)
      const before = e.placement === "after" && !sp.union ? sp.entries[e.index - 1] : undefined
      if (before?.rest) {
        throw new TypeError(
          `${before.path} takes the rest of the space it is given, so it must be the last member: place ${e.path} with d.abs`,
        )
      }
      if (before?.optional && !e.optional) {
        throw new TypeError(
          `${e.path} follows the optional member ${before.path}, so it must be optional too`,
        )
      }
      if (e.rest) hasRest = true
      if (
        e.rest ||
        e.optional ||
        (e.kind === "struct" && !e.region && e.child?.fitsSpace === true)
      ) {
        fits = true
      }
      if ((e.rest || e.optional) && e.index < sp.byteLengthAt) {
        throw new TypeError(
          `${e.path} ${e.rest ? "takes the rest of" : "is optional in"} a struct whose size reads a field placed after it`,
        )
      }
      if (e.rest && e.optional) {
        throw new TypeError(
          `${e.path} is optional and takes the rest of the space: a rest member that is absent is empty`,
        )
      }
      if (inItem && (e.rest || e.optional)) {
        throw new TypeError(
          `${e.path}: the items of an array must have a fixed size, so they have no member that takes the rest, and no optional member`,
        )
      }
      const given = e.offsetExpr === undefined ? 0 : constOf(e.offsetExpr)
      const fixed = e.fixedSize !== undefined && !e.optional ? e.fixedSize : undefined
      let minStart: number
      if (e.placement === "end") {
        if (e.rest || e.optional || (e.fixedSize === undefined && e.sizeExpr === undefined)) {
          throw new TypeError(
            `${e.path} is placed by where it ends, so its size must not depend on its own bytes or space, and it must not be optional`,
          )
        }
        if (given !== undefined && fixed !== undefined && given < fixed) {
          throw new RangeError(`${e.path} ends at ${given}, but it is ${fixed} bytes`)
        }
        e.constOffset = given !== undefined && fixed !== undefined ? given - fixed : undefined
        minStart = Math.max((given ?? 0) - e.minSize, 0)
      } else if (before === undefined) {
        e.constOffset = given
        minStart = given ?? 0
      } else {
        e.constOffset =
          before.constEnd !== undefined && given !== undefined ? before.constEnd + given : undefined
        minStart = lastMinEnd + (given ?? 0)
      }
      const minEnd = e.placement === "end" ? (given ?? e.minSize) : minStart + e.minSize
      if (!e.optional) minSize = Math.max(minSize, minEnd)
      lastMinEnd = e.optional ? minStart : minEnd
      e.constEnd =
        e.placement === "end"
          ? given
          : e.constOffset !== undefined && fixed !== undefined
            ? e.constOffset + fixed
            : undefined
      if (e.constOffset === undefined || fixed === undefined) variable = true
      if (extent !== undefined) {
        extent =
          e.constOffset !== undefined && fixed !== undefined
            ? Math.max(extent, e.constOffset + fixed)
            : undefined
      }
    }
    sp.minSize = minSize
    sp.spaceSized = sp.byteLengthInput === undefined && (sp.readsSpace || hasRest)
    sp.fitsSpace = sp.byteLengthInput === undefined && (sp.readsSpace || fits)
    // Members whose params alloc takes: layouts and structs in it, not arrays' items
    sp.nested = sp.entries.filter(
      (e) => e.kind === "struct" && e.child !== undefined && e.child.takesParams,
    )
    sp.takesParams = sp.nested.length > 0 || sp.params.some((p) => p.kind === "field")
    if (inItem && sp.spaceSized) {
      throw new TypeError(
        `${sp.path}: the items of an array must have a fixed size, which does not depend on their space`,
      )
    }
    if (typeof sp.byteLengthInput === "number") {
      const size = sp.byteLengthInput
      const least = extent ?? sp.minSize
      if (least > size) {
        throw new TypeError(`The struct's members need ${least} bytes, but its size is ${size}`)
      }
      sp.fixedSize = variable ? undefined : size
      sp.minSize = size
    } else if (sp.byteLengthInput !== undefined || sp.spaceSized || variable) {
      sp.fixedSize = undefined
    } else {
      sp.fixedSize = extent
    }
    sp.needsState =
      sp.fixedSize === undefined ||
      sp.needsValues ||
      sp.entries.some(
        (e) =>
          (e.role === "static" && !inItem) ||
          e.records ||
          e.child?.needsState === true ||
          (e.array !== undefined && e.array.fixedStride === undefined),
      )
  }

  /** Work out what a member's size is in every view, if it is the same */
  shapeEntry(e: Entry): void {
    switch (e.kind) {
      case "scalar":
        e.minSize = e.fixedSize!
        return
      case "bytes":
        e.fixedSize = constOf(e.sizeExpr)
        e.rest = e.sizeExpr === undefined
        e.minSize = e.fixedSize ?? 0
        return
      case "codec":
        e.fixedSize = constOf(e.sizeExpr)
        e.rest = e.sizeExpr === undefined
        e.minSize = e.fixedSize ?? 0
        return
      case "struct": {
        // Its own size: its plan's, or a defineStruct class's
        const plan = e.child
        const ownSize = plan === undefined ? e.legacy!.byteLength : plan.fixedSize
        const ownMin = plan === undefined ? e.legacy!.minByteLength : plan.minSize
        if (e.region) {
          e.fixedSize = constOf(e.sizeExpr)
          e.rest = e.sizeExpr === undefined
          if (ownSize !== undefined && e.fixedSize !== undefined) {
            checkFits(ownSize, e.fixedSize, e.prefix || plan === undefined)
          }
          e.minSize = Math.max(e.fixedSize ?? 0, ownMin)
        } else {
          e.fixedSize = ownSize
          e.minSize = ownMin
          e.rest = plan === undefined ? ownSize === undefined : plan.spaceSized
        }
        // A struct that reads its own bytes for its layout cannot share an array item's frame
        if (e.sp.items.length > 0 && e.fixedSize === undefined && (e.separate || !plan)) {
          throw new TypeError(
            `${e.path}: the items of an array must have a fixed size; this struct's depends on its bytes`,
          )
        }
        return
      }
      case "array": {
        const a = e.array!
        const child = e.child
        const itemSize =
          child === undefined ? a.itemSize : child.needsState ? undefined : child.fixedSize
        if (child !== undefined) a.itemSize = itemSize
        const stride = a.strideConst ?? (a.stride === undefined ? itemSize : undefined)
        if (stride !== undefined && itemSize !== undefined && stride < itemSize) {
          throw new RangeError(
            `The byteStride of ${e.path} must be at least its items' size, ${itemSize}`,
          )
        }
        if (stride === 0) {
          throw new TypeError(`The items of ${e.path} take no bytes: give it a byteStride`)
        }
        const n = constOf(e.sizeExpr)
        if (n !== undefined && stride !== undefined) {
          if (a.inBytes && n % stride !== 0) {
            throw new RangeError(
              `The size of ${e.path}, ${n} bytes, is not a whole number of strides of ${stride}`,
            )
          }
          e.fixedSize = a.inBytes ? n : n * stride
        }
        e.rest = e.sizeExpr === undefined
        e.minSize = e.fixedSize ?? 0
        // The array class, if it is the same in every view
        if (stride !== undefined && itemSize !== undefined) {
          a.fixedStride = stride
          if (child === undefined) a.constMaker = arrayMaker(a.itemKey, stride, e)
        }
        return
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // How views are made, and layout information

  build(sp: StructPlan): void {
    const Class = class extends Struct {}
    sp.Class = Class
    sp.Maker = viewMaker<View>(Class)
    for (const e of sp.entries) {
      const a = e.array
      if (a !== undefined && e.child !== undefined) {
        a.itemKey = e.child.Class
        if (a.fixedStride !== undefined) a.constMaker = arrayMaker(a.itemKey, a.fixedStride, e)
      }
      if (e.kind === "struct" && e.child !== undefined && !e.separate) e.Maker = e.child.Maker
    }
    for (const e of sp.entries) {
      Object.defineProperty(Class.prototype, e.name, {
        ...descriptorOf(e),
        enumerable: true,
        configurable: true,
      })
    }
    const params: Record<string, SizeInfo> = {}
    for (const p of sp.params) {
      params[p.name] =
        p.kind === "context"
          ? paramInfo(p.name)
          : p.kind === "field"
            ? p.entry!.path
            : Object.freeze({ kind: "space", of: "" })
    }
    sp.info = Object.freeze({
      kind: sp.union ? "union" : "struct",
      rules: "binary",
      members: Object.freeze(sp.entries.map((e) => this.memberInfo(e))),
      params: Object.freeze(params),
      byteLength: sp.fixedSize,
      minByteLength: sp.minSize,
      alignment: 1,
    })
    viewPlans.set(Class.prototype, sp)
  }

  memberInfo(e: Entry): MemberInfo {
    const readOnly = e.kind === "scalar" ? e.role !== "field" : e.kind !== "codec"
    const info: MemberInfo = {
      name: e.name,
      type: (e.kind === "scalar" && !e.optional ? e.scalar : e.type) as AnyMember,
      byteOffset: e.constOffset,
      readOnly,
      setsLayout: e.setsLayout,
    }
    if (e.offsetExpr !== undefined) {
      const key = e.placement === "after" ? "rel" : e.placement === "start" ? "abs" : "end"
      Object.assign(info, { [key]: valueInfo(e.offsetExpr) })
    }
    return Object.freeze(info)
  }

  /** Give each handle placed its layout information, and freeze it */
  describeHandles(): void {
    const describe = (handle: object, info: TypeInfo) => {
      if (!Object.isFrozen(handle)) {
        Object.defineProperty(handle, layout, { value: info })
        Object.freeze(handle)
      }
    }
    for (const sp of this.plans) describe(sp.handle, sp.info)
    for (const [region, e] of this.regions) {
      describe(region, this.bytesInfo(e))
    }
    for (const sp of this.plans) {
      for (const e of sp.entries) {
        const handle = e.object
        if (nodeOf(handle)?.root === undefined) continue
        let info: TypeInfo | undefined
        switch (e.kind) {
          case "scalar":
            info = layoutOf(e.scalar as AnyMember)
            break
          case "bytes":
            info = this.bytesInfo(e)
            break
          case "array":
            info = this.arrayInfo(e)
            break
          case "codec":
          case "struct": {
            if (!e.region) break
            const region = nodes.get(e.object) as FenceNode
            info = Object.freeze({
              kind: "fence",
              region: region.region as AnyMember,
              contents: region.contents as FenceInfo["contents"],
              prefix: e.prefix,
              byteLength: e.fixedSize,
              minByteLength: e.minSize,
              ...one,
            })
            break
          }
          default:
            break
        }
        if (info !== undefined) describe(handle, info)
        if (e.optional && e.type !== handle && nodeOf(e.type)?.root !== undefined) {
          const optionalInfo: OptionalInfo = Object.freeze({
            kind: "optional",
            of: handle as AnyMember,
            byteLength: e.fixedSize,
            minByteLength: 0,
            ...one,
          })
          describe(e.type, optionalInfo)
        }
      }
    }
    for (const [handle, plan] of this.binds) describe(handle, plan.info)
    for (const [wrapper, e] of this.wrappers) {
      const info = Reflect.get(e.object, layout) as TypeInfo | undefined
      if (info !== undefined) describe(wrapper, info)
    }
  }

  bytesInfo(e: Entry): BytesInfo {
    return Object.freeze({
      kind: "bytes",
      length: e.sizeExpr === undefined ? undefined : valueInfo(e.sizeExpr),
      byteLength: e.fixedSize,
      minByteLength: e.fixedSize ?? 0,
      ...one,
    })
  }

  arrayInfo(e: Entry): ArrayInfo {
    const node = e.node as ArrayNode
    // A scope's scalar type, `d.u16`, as the type it stands for, `le.u16`
    const item =
      typeof node.of === "function" && SCALAR_OF in node.of ? scalarOf(node.of, "of") : node.of
    const of = (e.child === undefined || e.separate ? item : e.child.handle) as AnyMember
    const a = e.array!
    const stride =
      a.strideInput === undefined
        ? (a.itemSize ?? e.child?.fixedSize)
        : (a.strideConst ?? valueInfo(a.strideExpr!))
    return Object.freeze({
      kind: "array",
      of,
      length: a.inBytes || e.sizeExpr === undefined ? undefined : valueInfo(e.sizeExpr),
      byteLength:
        e.fixedSize ?? (a.inBytes && e.sizeExpr !== undefined ? valueInfo(e.sizeExpr) : undefined),
      byteStride: stride as SizeInfo,
      minByteLength: e.minSize,
      ...one,
    })
  }
}

// ---------------------------------------------------------------------------------------------
// Array classes

/** Array classes of scalars and struct classes, by item type and stride */
const arrayMakers = new WeakMap<object, Map<number, ViewMaker<unknown>>>()

/** Makes arrays of items of `key` (a scalar type or a struct class), `stride` bytes apart */
function arrayMaker(key: object | undefined, stride: number, e: Entry): ViewMaker<unknown> {
  if (key === undefined) throw new TypeError(`${e.path}: no item type`)
  let byStride = arrayMakers.get(key)
  if (byStride === undefined) {
    byStride = new Map()
    arrayMakers.set(key, byStride)
  }
  let maker = byStride.get(stride)
  if (maker === undefined) {
    const ArrayClass = defineArray({ of: key, byteStride: stride } as never)
    maker = viewMaker<unknown>(ArrayClass as { readonly prototype: unknown })
    byStride.set(stride, maker)
  }
  return maker
}

/** What an array of structs whose layout a view works out keeps in the view's frame */
interface ItemSlot {
  readonly frame: Frame
  readonly stride: number
}

/** Makes arrays of the items of `sp`, each with `frame`, `stride` bytes apart */
function itemArrayMaker(sp: StructPlan, slot: ItemSlot): ViewMaker<unknown> {
  const Maker = frameMaker(sp.Class.prototype, slot.frame, DATAVIEW, OFFSET, LENGTH, STATE)
  return viewMaker<unknown>(structArrayClassOf(sp.Class, Maker, slot.stride))
}

/**
 * A constructor of views of a struct with a frame, `frame`: the items of an array, which share one.
 * Its keys are parameters, for the reason in `newMaker` (internals.ts).
 */
function frameMaker(
  prototype: object,
  frame: Frame,
  DATAVIEW: typeof importedDATAVIEW,
  OFFSET: typeof importedOFFSET,
  LENGTH: typeof importedLENGTH,
  STATE: typeof importedSTATE,
): ViewMaker<View> {
  const Maker = function (this: View, dataView: DataView, offset: number, length: number) {
    this[DATAVIEW] = dataView
    this[OFFSET] = offset
    this[LENGTH] = length
    this[STATE] = frame
  } as unknown as ViewMaker<View>
  Maker.prototype = prototype as View
  return Maker
}

// ---------------------------------------------------------------------------------------------
// Values

/** What works out a layout value while a view's layout is resolved */
function evaluator(x: Expr): Evaluator {
  switch (x.kind) {
    case "number": {
      const { value } = x
      return () => value
    }
    case "field": {
      const { handle } = x
      return (ctx) => ctx.values.get(handle)
    }
    case "where":
      return x.side === "offset" ? startIn(x.entry.index) : endIn(x.entry.index)
    case "space": {
      const of = x.sp
      return (ctx) => ctx.spaces.get(of)
    }
    case "param": {
      const { handle } = x
      return (ctx) => ctx.values.get(handle)
    }
    case "calc": {
      const inputs = x.inputs.map(evaluator)
      const { fn } = x
      return (ctx, frame) => fn(...inputs.map((input) => input(ctx, frame)))
    }
    case "span":
      throw new TypeError("A layout value reads no span")
  }
}

/** What works out a value from a view of its struct, for a constraint or a span's end */
function live(x: Expr): Live {
  switch (x.kind) {
    case "number": {
      const { value } = x
      return () => value
    }
    case "field": {
      const { names, handle } = x
      if (names === undefined) return (view) => view[STATE]!.values.get(handle)
      return (view) => {
        let value: unknown = view
        for (const name of names) value = (value as Record<string, unknown>)[name]
        return value
      }
    }
    case "where":
      return x.side === "offset" ? liveStart(x.entry) : liveEnd(x.entry)
    case "space":
      return (view) => view[STATE]!.space
    case "param": {
      const { handle } = x
      return (view) => view[STATE]!.values.get(handle)
    }
    case "calc": {
      const inputs = x.inputs.map(live)
      const { fn } = x
      return (view) => fn(...inputs.map((input) => input(view)))
    }
    case "span": {
      const { range } = x
      return (view) => {
        const [start, end] = range(view)
        return new Uint8Array(view[DATAVIEW].buffer, view[OFFSET] + start, end - start)
      }
    }
  }
}

/**
 * A layout value's value in every view, if it is the same: a number, or a position that is fixed. A
 * calc's function is opaque, so it is worked out in each view.
 */
function constOf(x: Expr | undefined): number | undefined {
  if (x?.kind === "number") return x.value as number
  if (x?.kind === "where") return x.side === "offset" ? x.entry.constOffset : x.entry.constEnd
  return undefined
}

/** Where a size or an offset comes from, for layout information */
function valueInfo(x: Expr): SizeInfo {
  switch (x.kind) {
    case "number":
      return x.value as number
    case "field":
      return x.entry.path
    case "where":
      return positionInfo(x.entry, x.side)
    case "space":
      return Object.freeze({ kind: "space", of: x.sp.path.slice(0, -1) })
    case "param":
      return paramInfo(x.name)
    default: {
      const reads: (string | PositionInfo | ParamInfo)[] = []
      const flags = { space: false }
      collectReads(x, reads, flags)
      const info: CalcInfo = { kind: "calc", reads: Object.freeze(reads), readsSpace: flags.space }
      return Object.freeze(info)
    }
  }
}

function positionInfo(e: Entry, side: "offset" | "end"): PositionInfo {
  return Object.freeze({ kind: side, of: e.path })
}

function paramInfo(name: string): ParamInfo {
  return Object.freeze({ kind: "param", name })
}

/** The fields, positions, and params a calc reads in the end, through other calcs too */
function collectReads(
  x: Expr,
  reads: (string | PositionInfo | ParamInfo)[],
  flags: { space: boolean },
): void {
  switch (x.kind) {
    case "param":
      if (!reads.some((r) => typeof r === "object" && r.kind === "param" && r.name === x.name)) {
        reads.push(paramInfo(x.name))
      }
      break
    case "field":
      if (!reads.includes(x.entry.path)) reads.push(x.entry.path)
      break
    case "where": {
      const seen = reads.some(
        (r) => typeof r === "object" && r.kind === x.side && "of" in r && r.of === x.entry.path,
      )
      if (!seen) reads.push(positionInfo(x.entry, x.side))
      break
    }
    case "space":
      flags.space = true
      break
    case "calc":
      for (const input of x.inputs) collectReads(input, reads, flags)
      break
    default:
      break
  }
}

// Params

/**
 * Take the params of a view, or of `alloc`, from `given`: those it takes where it is used
 * (`d.param()`), and for `alloc`, its fields among them and its space. They are kept by handle in
 * `ctx`, which resolving its layout reads. Returns its space for `alloc`: the param that is its
 * space, else an open one (`Infinity`).
 *
 * @param member For a layout placed in another: the values its params are bound to, which its
 *   params from where it is used come from, and its place gives its space
 */
function takeParams(
  sp: StructPlan,
  ctx: Ctx,
  given: unknown,
  alloc: boolean,
  member: readonly (readonly [object, unknown])[] | undefined,
  where: string,
): number {
  const params = paramsObject(given, alloc ? "alloc" : "A view", where)
  let space = Infinity
  for (const p of sp.params) {
    const value = params?.[p.name]
    if (member !== undefined && p.kind !== "field") continue
    if (p.kind === "context" || alloc) {
      if (value === undefined) throw new TypeError(`${needs(alloc)} the param ${where}${p.name}`)
      if (p.kind === "space") space = sizeValue(value, `The param ${p.name}, the struct's space,`)
      else ctx.values.set(p.handle, p.kind === "field" ? fieldParam(p, value) : value)
    } else if (value !== undefined) {
      throw new TypeError(
        `The param ${p.name} is read from the ${p.kind === "space" ? "size of the bytes" : "bytes"}: only alloc takes it`,
      )
    }
  }
  if (member !== undefined) for (const [handle, value] of member) ctx.values.set(handle, value)
  checkParamNames(sp, params, alloc, member !== undefined, where)
  return space
}

/** What a struct's params are given as: an object of them by name, or nothing */
function paramsObject(
  given: unknown,
  what: string,
  where: string,
): { readonly [name: string]: unknown } | undefined {
  if (given === undefined) return undefined
  if (typeof given !== "object" || given === null) {
    throw new TypeError(
      `${what} takes an object of params, by name${where ? `, for ${where.slice(0, -1)}` : ""}`,
    )
  }
  return given as { readonly [name: string]: unknown }
}

function needs(alloc: boolean): string {
  return alloc ? "alloc needs" : "The struct needs"
}

/** Check that every param given is one a struct takes */
function checkParamNames(
  sp: StructPlan,
  params: { readonly [name: string]: unknown } | undefined,
  alloc: boolean,
  member: boolean,
  where: string,
): void {
  if (params === undefined) return
  for (const name of Object.keys(params)) {
    const own = sp.params.find((p) => p.name === name)
    const ok =
      own !== undefined
        ? !member || own.kind === "field"
        : alloc && sp.nested.some((e) => e.name === name)
    if (!ok)
      throw new TypeError(`${where}${name} is not a param ${alloc ? "alloc" : "a view"} takes`)
  }
}

/** A field's value as a param of `alloc`: one the field holds */
function fieldParam(p: ParamSpec, value: unknown): unknown {
  if (!fits(p.entry!.scalar!, value)) {
    throw new RangeError(
      `The param ${p.name} is ${String(value)}, which ${p.entry!.path} cannot hold`,
    )
  }
  return value
}

/** Whether a scalar type holds a value as it is */
function fits(type: ScalarType<unknown>, value: unknown): boolean {
  const dv = new DataView(new ArrayBuffer(type.BYTE_LENGTH))
  try {
    type.encode(dv, 0, value)
  } catch {
    return false
  }
  return Object.is(type.decode(dv, 0), value)
}

/** The params of a view made in a new buffer for `alloc`: those it takes where it is used */
function viewParams(sp: StructPlan, params: unknown): unknown {
  const given = params as { readonly [name: string]: unknown } | undefined
  const context = sp.params.filter((p) => p.kind === "context")
  if (context.length === 0) return undefined
  return Object.fromEntries(context.map((p) => [p.name, given?.[p.name]]))
}

// ---------------------------------------------------------------------------------------------
// Resolving a layout

/** Where member `index` of the struct being resolved starts */
function startIn(index: number): (ctx: Ctx, frame: Frame) => number {
  return (_ctx, frame) => frame.offsets[index]!
}

/**
 * Where member `index` of the struct being resolved ends: an absent optional member, where it would
 * start
 */
function endIn(index: number): (ctx: Ctx, frame: Frame) => number {
  return (_ctx, frame) => frame.offsets[index]! + Math.max(frame.sizes[index]!, 0)
}

/** What a view worked out about each struct in it when it was made */
interface Frame {
  /** Where each member starts, from the start of the struct */
  readonly offsets: number[]
  /** Each member's size, or -1 if it is an optional member that is absent */
  readonly sizes: number[]
  /** Per member: a static field's value, a view made of a struct member, an array's class */
  readonly slots: unknown[]
  /** Per member: the frame of a struct in it */
  readonly children: (Frame | undefined)[]
  /** Values of the fields read when the view was made, by handle */
  readonly values: Map<object, unknown>
  /** The space the struct was given */
  readonly space: number
  /** The struct's size */
  size: number
  /** Whether the frame is the items' of an array, which share it */
  readonly shared: boolean
}

/** What a walk over a definition keeps */
interface Ctx {
  /** The bytes a view reads its fields from: `undefined` for `alloc`, which has its params */
  readonly dv: DataView | undefined
  /** For `measure`, where the bytes there are end in the DataView; otherwise `Infinity` */
  readonly end: number
  /** The values of the params, and of the fields read, by handle */
  readonly values: Map<object, unknown>
  readonly spaces: Map<StructPlan, number>
  /** In an array's item, whose static fields are not read */
  readonly item: boolean
}

/** Params, by name: for a struct, and under a member's name, for the member */
type Params = { readonly [name: string]: unknown }

type View = StructInternals & { [STATE]?: Frame }

function newCtx(dv: DataView | undefined, end = Infinity): Ctx {
  return { dv, end, values: new Map(), spaces: new Map(), item: false }
}

/**
 * Work out where every member of a struct is: the first stage of making a view, or of `alloc`. Both
 * are the same walk: a view reads its fields from bytes and has a space, its byte length; `alloc`
 * has the values of its params already, and its space is open (`Infinity`) unless one is its
 * space.
 *
 * @param start Where the struct starts in the DataView
 * @param space The space it is given: `Infinity` for an open space
 * @param exact Whether the struct must fill its space
 * @param params For `alloc`, the params given for this struct, which hold its members' params
 */
function resolve(
  sp: StructPlan,
  ctx: Ctx,
  start: number,
  space: number,
  exact: boolean,
  params: Params | undefined,
): Frame {
  const { entries } = sp
  const n = entries.length
  const frame: Frame = {
    offsets: Array.from({ length: n }, () => 0),
    sizes: Array.from({ length: n }, () => 0),
    slots: Array.from({ length: n }, () => undefined),
    children: Array.from({ length: n }, () => undefined),
    values: ctx.values,
    space,
    size: 0,
    shared: ctx.item,
  }
  if (sp.readsSpace) ctx.spaces.set(sp, space)
  let size = -1
  let extent = 0
  for (let i = 0; i < n; i++) {
    const e = entries[i]!
    if (size < 0 && i === sp.byteLengthAt && sp.byteLength !== undefined) {
      size = structSize(sp, ctx, frame, space)
    }
    let offset = e.constOffset
    if (offset === undefined) {
      const at = e.offset!(ctx, frame) as number
      offset = e.placement === "end" ? startFromEnd(e, frame, ctx, at) : at
    }
    const room = (size >= 0 ? size : space) - offset
    if (e.optional && !(room >= e.minSize)) {
      frame.offsets[i] = offset
      frame.sizes[i] = -1
      continue
    }
    const s = memberSize(e, frame, ctx, start + offset, room, params)
    if (s > room) throwTooShort(e.path, s, Math.max(room, 0))
    if ((e.role === "static" && !ctx.item) || e.records) {
      const value = fieldValue(e, ctx, start + offset)
      ctx.values.set(e.object, value)
      frame.slots[i] = value
    }
    frame.offsets[i] = offset
    frame.sizes[i] = s
    if (offset + s > extent) extent = offset + s
  }
  if (sp.byteLength !== undefined) {
    if (size < 0) size = structSize(sp, ctx, frame, space)
    if (extent > size) {
      throw new RangeError(`The struct's members need ${extent} bytes, but its size is ${size}`)
    }
  } else if (sp.spaceSized) {
    size = space
  } else {
    size = extent
  }
  if (exact && size !== space) throwLeftOver(size, space)
  frame.size = size
  return frame
}

/** The struct's size, from its definition's `byteLength` */
function structSize(sp: StructPlan, ctx: Ctx, frame: Frame, space: number): number {
  const size = sizeValue(sp.byteLength!(ctx, frame), "The struct's size")
  if (size > space) throwTooShort("The struct", size, space)
  return size
}

/** The size of a member in a view, and what the view keeps of it */
function memberSize(
  e: Entry,
  frame: Frame,
  ctx: Ctx,
  at: number,
  room: number,
  params: Params | undefined,
): number {
  const i = e.index
  switch (e.kind) {
    case "scalar":
      return e.fixedSize!
    case "bytes":
      return e.fixedSize ?? sizedBy(e, ctx, frame, room)
    case "codec":
      return e.fixedSize ?? sizedBy(e, ctx, frame, room)
    case "struct": {
      const size = e.region ? (e.fixedSize ?? sizedBy(e, ctx, frame, room)) : undefined
      const plan = e.child
      if (plan === undefined) {
        // A class from defineStruct: of its own size, or the rest
        if (size === undefined) return e.fixedSize ?? restSize(e, room)
        const least = e.legacy!.minByteLength
        if (least > size) throwTooShort(e.path, least, size)
        return size
      }
      const exact = e.region && !e.prefix
      const own = memberParams(e, plan, ctx, params)
      const child = e.separate
        ? resolveMember(plan, e, ctx, frame, at, size ?? room, exact, own)
        : resolve(plan, ctx, at, size ?? room, exact, own)
      frame.children[i] = child
      return size ?? child?.size ?? plan.fixedSize!
    }
    case "array":
      return arraySize(e, frame, ctx, room)
  }
}

/** For `alloc`, the params of a struct member, given under its name */
function memberParams(
  e: Entry,
  plan: StructPlan,
  ctx: Ctx,
  params: Params | undefined,
): Params | undefined {
  if (ctx.dv !== undefined || !plan.takesParams) return undefined
  const own = paramsObject(params?.[e.name], "alloc", `${e.path}.`)
  if (own === undefined) throw new TypeError(`alloc needs the params of ${e.path}`)
  // A struct in a scope: its fields among its params, in the walk's values; a class takes its own
  if (!e.separate) takeParams(plan, ctx, own, true, [], `${e.path}.`)
  return own
}

/**
 * Where a member placed by its end starts: its size comes first, which does not depend on its bytes
 * (a definition checks)
 */
function startFromEnd(e: Entry, frame: Frame, ctx: Ctx, end: number): number {
  const size = endSize(e, frame, ctx)
  if (size > end) throw new RangeError(`${e.path} ends at ${end}, but it is ${size} bytes`)
  return end - size
}

/** The size of a member placed by its end, which it gives */
function endSize(e: Entry, frame: Frame, ctx: Ctx): number {
  if (e.fixedSize !== undefined) return e.fixedSize
  return e.kind === "array" ? arraySize(e, frame, ctx, Infinity) : sizedBy(e, ctx, frame, Infinity)
}

/** The size of a bytes member or a fence's region from its length, or the rest */
function sizedBy(e: Entry, ctx: Ctx, frame: Frame, room: number): number {
  if (e.size === undefined) return restSize(e, room)
  return sizeValue(e.size(ctx, frame), `The size of ${e.path}`)
}

/**
 * The size of a member that takes the rest: the room left in its struct. A struct whose layout
 * depends on its space has it as a param, so `alloc` gives it one too.
 */
function restSize(e: Entry, room: number): number {
  if (room === Infinity) throw new TypeError(`${e.path} takes the rest of a space that has no size`)
  if (room < 0) throw new RangeError(`${e.path} starts ${-room} bytes past the end of its struct`)
  return room
}

/**
 * The frame of a layout's view, as a member or a fence's contents, or `undefined` for one of a
 * fixed layout and no frame. Its params come from where it is: those from where it is used are
 * bound (`d.bind`), and for `alloc`, its fields among them are given under the member's name.
 */
function resolveMember(
  plan: StructPlan,
  e: Entry,
  ctx: Ctx,
  frame: Frame,
  at: number,
  space: number,
  exact: boolean,
  own: Params | undefined,
): Frame | undefined {
  if (!plan.needsState) {
    const size = plan.fixedSize!
    if (size > space) throwTooShort("The struct", size, space)
    if (exact && size !== space) throwLeftOver(size, space)
    return undefined
  }
  const child = memberCtx(plan, e, ctx, frame, own, false)
  return resolve(plan, child, at, space, exact, own)
}

/** The walk of a layout placed in another: its own, with its params */
function memberCtx(
  plan: StructPlan,
  e: Entry,
  ctx: Ctx,
  frame: Frame,
  own: Params | undefined,
  item: boolean,
): Ctx {
  const child: Ctx = { ...newCtx(ctx.dv, ctx.end), item }
  const bound = e.binds.map(([handle, run]) => [handle, run(ctx, frame)] as const)
  takeParams(plan, child, own, ctx.dv === undefined, bound, `${e.path}.`)
  return child
}

/** The size of an array member, and what the view keeps of it: its class, or its items' frame */
function arraySize(e: Entry, frame: Frame, ctx: Ctx, room: number): number {
  const a = e.array!
  let itemSize = a.itemSize
  let itemFrame: Frame | undefined
  const child = e.child
  if (child !== undefined && child.needsState) {
    const itemCtx = e.separate
      ? memberCtx(child, e, ctx, frame, undefined, true)
      : { ...ctx, item: true }
    itemFrame = resolve(child, itemCtx, Number.NaN, Infinity, false, undefined)
    itemSize = itemFrame.size
  }
  const stride =
    a.strideConst ??
    (a.stride === undefined
      ? itemSize!
      : sizeValue(a.stride(ctx, frame), `The byteStride of ${e.path}`))
  if (stride < itemSize!) {
    throw new RangeError(
      `The byteStride of ${e.path}, ${stride}, is less than its items' size, ${itemSize}`,
    )
  }
  if (stride < 1)
    throw new RangeError(`The byteStride of ${e.path} must be positive, not ${stride}`)
  let size: number
  if (e.size === undefined) {
    size = restSize(e, room)
  } else {
    const n = sizeValue(e.size(ctx, frame), `The size of ${e.path}`)
    if (a.inBytes) {
      if (n % stride !== 0) {
        throw new RangeError(
          `${e.path} is ${n} bytes, which is not a whole number of items of ${stride} bytes`,
        )
      }
      size = n
    } else {
      size = n * stride
    }
  }
  if (a.constMaker === undefined) {
    frame.slots[e.index] =
      itemFrame === undefined ? arrayMaker(a.itemKey, stride, e) : { frame: itemFrame, stride }
  }
  return size
}

/**
 * A static or recorded field's value: read from the bytes, or for `alloc`, a constant's, or a
 * param's
 */
function fieldValue(e: Entry, ctx: Ctx, at: number): unknown {
  if (ctx.dv !== undefined) {
    const end = at + e.fixedSize!
    if (ctx.end < end) throw new MissingBytes(end)
    return e.scalar!.decode(ctx.dv, at)
  }
  return e.role === "const" ? (e.node as ScalarNode).value : ctx.values.get(e.object)
}

/** A size read from fields: a non-negative integer */
function sizeValue(value: unknown, what: string): number {
  const n = typeof value === "bigint" && value <= Number.MAX_SAFE_INTEGER ? Number(value) : value
  if (typeof n === "number" && Number.isSafeInteger(n) && n >= 0) return n
  throw new RangeError(
    `${what} is ${String(value)}, which is not a size: not a non-negative integer`,
  )
}

function position(value: unknown, path: string): number {
  return sizeValue(value, `The offset of ${path}`)
}

function throwTooShort(what: string, needed: number, available: number): never {
  throw new RangeError(`${what} needs ${needed} bytes, but only ${available} are left`)
}

function throwLeftOver(size: number, space: number): never {
  throw new RangeError(
    `The struct is ${size} bytes, but it is given ${space}: ${space - size} are left over. Use viewPrefix to view the start of the bytes.`,
  )
}

// ---------------------------------------------------------------------------------------------
// Views

/** The `{ buffer, byteOffset, byteLength }` of a struct's source, for the `Struct` constructor */
function regionOf(source: StructSource): {
  readonly buffer: ArrayBufferLike
  readonly byteOffset?: number
  readonly byteLength?: number
} {
  if (typeof source !== "object" || source === null) {
    throw new TypeError("Expected a buffer, or a region of one such as a Uint8Array")
  }
  return "buffer" in source ? source : { buffer: source }
}

/**
 * A view of a struct, its layout resolved from its bytes
 *
 * @param exact Whether the struct must fill `source`
 * @param params The params it takes where it is used, by name
 */
function makeView(sp: StructPlan, source: StructSource, exact: boolean, params: unknown): View {
  const region = new Struct(regionOf(source)) as unknown as View
  const dv = region[DATAVIEW]
  const start = region[OFFSET]
  const space = byteLengthOf(region)
  if (!sp.needsState) {
    if (params !== undefined || sp.params.length > 0) {
      takeParams(sp, newCtx(undefined), params, false, undefined, "")
    }
    const size = sp.fixedSize!
    if (size > space) throwTooShort("The struct", size, space)
    if (exact && size !== space) throwLeftOver(size, space)
    return new sp.Maker(dv, start, size)
  }
  const ctx = newCtx(dv)
  if (params !== undefined || sp.params.length > 0) {
    takeParams(sp, ctx, params, false, undefined, "")
  }
  const frame = resolve(sp, ctx, start, space, exact, undefined)
  const made = new sp.Maker(dv, start, frame.size)
  made[STATE] = frame
  return made
}

/** The plan of the layout of a struct, for `alloc` and the like */
function structPlanOf(type: unknown): StructPlan {
  const plan = planOf(type)
  if (plan === undefined) {
    throw new TypeError(
      isStructClass(type)
        ? "Expected a layout, such as one from le.struct: a struct class makes its own views, with new"
        : "Expected a layout of a struct, such as one from le.struct or le.obj",
    )
  }
  return plan
}

/** The member that a layout of bytes that are all one array is planned as */
const ITEMS = "items"
/** For an array's layout, a struct that holds it alone */
const arrayPlans = new WeakMap<object, StructPlan>()

/** The plan of a struct that holds only an array, for a view of the array */
function arrayPlanOf(type: unknown): StructPlan | undefined {
  const node = nodeOf(type)
  if (node?.kind !== "array" || node.root !== undefined) return undefined
  let plan = arrayPlans.get(type as object)
  if (plan === undefined) {
    // Without a length, it takes the rest of the space, so the struct's size is its space
    const holder = (d: { readonly space: unknown }) => ({
      params: { size: d.space },
      fields: { [ITEMS]: type },
    })
    plan = structPlanOf(structLayout(holder, false, {}, true))
    arrayPlans.set(type as object, plan)
  }
  return plan
}

function viewOf(type: unknown, source: StructSource, exact: boolean, params: unknown): unknown {
  const array = arrayPlanOf(type)
  if (array === undefined) return makeView(structPlanOf(type), source, exact, params)
  const holder = makeView(array, source, exact, params)
  const items = (holder as unknown as { readonly [ITEMS]: Struct })[ITEMS]
  const { byteStride } = layoutOf(type as AnyMember) as ArrayInfo
  const left = byteLengthOf(items as unknown as StructInternals) % (byteStride as number)
  if (exact && left !== 0) {
    throw new RangeError(
      `The bytes are not a whole number of items of ${byteStride as number} bytes: ${left} are left over`,
    )
  }
  return items
}

/**
 * A live view of a struct over `source`: a buffer, or a region of one such as a `Uint8Array`. Its
 * layout is resolved now, and fixed from then on. The struct must fill the source exactly: use
 * `viewPrefix` to view the start of a longer one. An array's layout views bytes that are all
 * items.
 *
 * @example
 *   const Point = le.struct({ x: le.f32, y: le.f32 })
 *   const p = view(Point, buffer)
 *   p.x += 1
 *   const points = view(le.array(Point), manyPoints)
 *
 * @param type The layout, such as one from `le.struct` or `le.obj`
 * @param params The params the struct takes where it is used (`d.param()`), by name
 * @throws {RangeError} If the source is too short for the struct or longer than it, or a size or an
 *   offset read from it is not a non-negative integer
 */
export function view<L extends StructLayout | ArrayLayout>(
  type: L,
  source: StructSource,
  ...params: ParamArguments<ViewParams<L>>
): ViewOf<L>
export function view(type: unknown, source: StructSource, params?: unknown): unknown {
  return viewOf(type, source, true, params)
}

/**
 * A live view of the struct at the start of `source`, which may hold more: the bytes past the
 * struct are not part of it, and `structByteLength(view)` is where they start. For records one
 * after another, and a struct followed by padding.
 *
 * @throws {RangeError} If the source is too short for the struct, or a size or an offset read from
 *   it is not a non-negative integer
 */
export function viewPrefix<L extends StructLayout | ArrayLayout>(
  type: L,
  source: StructSource,
  ...params: ParamArguments<ViewParams<L>>
): ViewOf<L>
export function viewPrefix(type: unknown, source: StructSource, params?: unknown): unknown {
  return viewOf(type, source, false, params)
}

/**
 * A view of a struct in a new buffer, of the layout its params give: every param, whether it is
 * taken from where the struct is used (`d.param()`), a field (written), or its space, and under the
 * name of a member that takes params, that member's. Constants (`d.const`) are written too; fields
 * whose value follows from others (`d.expect`, `d.checksum`) are not: `update(view)` writes them
 * once the rest is filled in. Every other member is zero, to be set on the view.
 *
 * @throws {TypeError} If a param is missing, or is not one the struct takes
 * @throws {RangeError} If a field cannot hold the value of its param, or the layout does not fit
 *   the space given
 */
export function alloc<L extends StructLayout>(
  type: L,
  ...params: ParamArguments<AllocParams<L>>
): ViewOf<L>
export function alloc(type: unknown, params?: unknown): unknown {
  const sp = structPlanOf(type)
  const ctx = newCtx(undefined)
  const space = takeParams(sp, ctx, params, true, undefined, "")
  const frame = resolve(sp, ctx, 0, space, space !== Infinity, params as Params | undefined)
  const buffer = new ArrayBuffer(frame.size)
  writeLayout(sp, frame, new DataView(buffer), 0)
  const made = makeView(sp, buffer, true, viewParams(sp, params))
  if (hasConstants(sp)) writeConstants(made, sp)
  return made
}

/** `measure` reading a field that is not there yet */
class MissingBytes extends Error {
  /** Where the field ends in the DataView */
  readonly end: number
  constructor(end: number) {
    super("The field is past the end of the bytes")
    this.end = end
  }
}

/** Whether a struct's layout reads its space, which where it is placed gives it */
function readsItsSpace(sp: StructPlan): boolean {
  if (sp.fitsSpace || sp.readsSpace || sp.spaceParam !== undefined) return true
  // In a struct that gives its own size, that size bounds the space of the structs in it
  if (sp.byteLengthInput !== undefined) return false
  return sp.entries.some(
    (e) => e.kind === "struct" && !e.region && e.child !== undefined && readsItsSpace(e.child),
  )
}

/**
 * How many bytes the struct at the start of `source` takes, as far as the bytes there tell: for
 * reading a stream, where the struct may not all be there yet. If it is more than `source` holds,
 * the struct needs at least that many: read more, and measure again. Otherwise it is the struct's
 * size, and `viewPrefix` or `decode` can read it.
 *
 * A length read from the bytes can be anything, so compare the result with the longest struct you
 * accept before you wait for that many.
 *
 * @example
 *   let n: number
 *   while (bytes.length < (n = measure(Packet, bytes))) {
 *     if (MAX_PACKET < n) throw new Error("Packet too long")
 *     bytes = await readMore(bytes)
 *   }
 *   const packet = view(Packet, bytes.subarray(0, n))
 *
 * @throws {TypeError} If the struct's layout reads its space (`d.space`): its size is where it is
 *   placed, not in its bytes
 * @throws {RangeError} If a size or an offset read from the bytes is not a non-negative integer
 */
export function measure<L extends StructLayout<object, any, any, any, false>>(
  type: L,
  source: StructSource,
  ...params: ParamArguments<ViewParams<L>>
): number
export function measure(type: unknown, source: StructSource, params?: unknown): number {
  const sp = structPlanOf(type)
  if (readsItsSpace(sp)) {
    throw new TypeError(
      "The struct's size is the space it is given, so its bytes do not tell it: it lists d.space, or a struct in it reads its own",
    )
  }
  const region = new Struct(regionOf(source)) as unknown as View
  const start = region[OFFSET]
  const ctx = newCtx(region[DATAVIEW], start + byteLengthOf(region))
  takeParams(sp, ctx, params, false, undefined, "")
  if (sp.fixedSize !== undefined) return sp.fixedSize
  try {
    return resolve(sp, ctx, start, Infinity, false, undefined).size
  } catch (error) {
    if (error instanceof MissingBytes) return Math.max(error.end - start, sp.minSize)
    throw error
  }
}

/**
 * The values of a struct, copied out of its bytes: a plain object, whose structs are plain objects,
 * whose arrays are JavaScript arrays, and whose bytes are its own. It stays as it is whatever
 * happens to `source`. It takes the same arguments as `view`, and the struct must fill `source`.
 *
 * @example
 *   const Point = le.struct({ x: le.f32, y: le.f32 })
 *   decode(le.struct({ id: le.u8, at: Point }), bytes) // { id: 1, at: { x: 0.5, y: 2 } }
 */
export function decode<L extends StructLayout | ArrayLayout>(
  type: L,
  source: StructSource,
  ...params: ParamArguments<ViewParams<L>>
): Plain<L>
export function decode(type: unknown, source: StructSource, params?: unknown): unknown {
  return plainValue(viewOf(type, source, true, params))
}

/** A member's value, copied out of the bytes if it is a view of them */
function plainValue(value: unknown): unknown {
  if (ArrayBuffer.isView(value)) return copyOf(value)
  if (!(value instanceof Struct)) return value
  if (isArrayView(value)) return Array.from(value as Struct & Iterable<unknown>, plainValue)
  // A struct's properties are accessors on its prototypes: a view's are on one, and a class that
  // extends one from defineStruct can add its own
  const prototypes: object[] = []
  let p = Object.getPrototypeOf(value) as object | null
  for (; p !== null && p !== Struct.prototype; p = Object.getPrototypeOf(p)) prototypes.unshift(p)
  const names = new Set<string>()
  for (const prototype of prototypes) {
    for (const name of Object.getOwnPropertyNames(prototype)) {
      if ("get" in Object.getOwnPropertyDescriptor(prototype, name)!) names.add(name)
    }
  }
  const fields = value as unknown as Record<string, unknown>
  return Object.fromEntries(Array.from(names, (name) => [name, plainValue(fields[name])]))
}

/** A copy of a typed array or DataView, over a buffer of its own */
function copyOf(value: ArrayBufferView): ArrayBufferView {
  if (value instanceof DataView) {
    const bytes = new Uint8Array(value.buffer, value.byteOffset, value.byteLength)
    return new DataView(bytes.slice().buffer)
  }
  return (value as Uint8Array).slice()
}

/** Write a new struct's static fields and constants, as `alloc` worked them out */
function writeLayout(sp: StructPlan, frame: Frame, dv: DataView, base: number): void {
  for (const e of sp.entries) {
    const i = e.index
    if (frame.sizes[i]! < 0) continue
    const at = base + frame.offsets[i]!
    if (e.kind === "scalar") {
      if (e.role === "const") e.scalar!.encode(dv, at, (e.node as ScalarNode).value)
      else if (e.role !== "field") {
        // A field among the params
        const value = frame.values.get(e.object)
        if (value !== undefined) e.scalar!.encode(dv, at, value)
      }
      continue
    }
    const child = frame.children[i]
    if (child !== undefined && e.kind === "struct") writeLayout(e.child!, child, dv, at)
  }
}

/** Whether a struct has constants, or structs in it do */
function hasConstants(sp: StructPlan): boolean {
  let has = constantPlans.get(sp)
  if (has === undefined) {
    has = sp.entries.some((e) => {
      if (e.role === "const") return true
      const plan = e.kind === "array" ? itemPlanOf(e) : e.child
      return plan !== undefined && hasConstants(plan)
    })
    constantPlans.set(sp, has)
  }
  return has
}

const constantPlans = new WeakMap<StructPlan, boolean>()

/**
 * Write a new struct's constants, those in arrays' items too: `writeLayout` wrote the others
 * already, but not those, since it works from the frame, not from views
 */
function writeConstants(view: View, sp: StructPlan): void {
  for (const e of sp.entries) {
    if (!isPresent(view, e)) continue
    if (e.role === "const") write(view, e)
    else {
      for (const [, v, plan] of inside(view, e)) {
        if (!hasConstants(plan)) break
        writeConstants(v, plan)
      }
    }
  }
}

/** An array, as `check` and `update` use one */
interface Items {
  readonly length: number
  item(index: number): unknown
}

// ---------------------------------------------------------------------------------------------
// Accessors

type Descriptor = {
  readonly get: (this: View) => unknown
  readonly set?: (this: View, value: unknown) => void
}

/** Where a member starts in its view's DataView */
function startOf(e: Entry): (view: View) => number {
  const { constOffset, index } = e
  return constOffset === undefined
    ? (view) => view[OFFSET] + view[STATE]!.offsets[index]!
    : (view) => view[OFFSET] + constOffset
}

/** A member's size in a view */
function sizeOf(e: Entry): (view: View) => number {
  const { index } = e
  const fixed = e.optional ? undefined : e.fixedSize
  return fixed === undefined ? (view) => view[STATE]!.sizes[index]! : () => fixed
}

/** The property descriptor of a member */
function descriptorOf(e: Entry): Descriptor {
  const descriptor = baseDescriptorOf(e)
  if (!e.optional) return descriptor
  // An optional member is there if its view gave it a size
  const { index, path } = e
  const { get, set } = descriptor
  return {
    get() {
      return this[STATE]!.sizes[index]! >= 0 ? get.call(this) : undefined
    },
    ...(set && {
      set(value: unknown) {
        if (this[STATE]!.sizes[index]! < 0) {
          throw new RangeError(`${path} is not in this struct: its space is too short to hold it`)
        }
        set.call(this, value)
      },
    }),
  }
}

function baseDescriptorOf(e: Entry): Descriptor {
  const start = startOf(e)
  const size = sizeOf(e)
  const index = e.index
  switch (e.kind) {
    case "scalar": {
      const accessors = scalarDescriptor(e.scalar!, e.constOffset, start, DATAVIEW, OFFSET)
      if (e.role === "field") return accessors
      if (e.role === "static") {
        const { get } = accessors
        return {
          get() {
            const frame = this[STATE]
            return frame === undefined || frame.shared ? get.call(this) : frame.slots[index]
          },
        }
      }
      return { get: accessors.get }
    }
    case "bytes":
      return {
        get() {
          return new Uint8Array(this[DATAVIEW].buffer, start(this), size(this))
        },
      }
    case "array": {
      const constMaker = e.array!.constMaker
      if (constMaker !== undefined) {
        return {
          get() {
            return new constMaker(this[DATAVIEW], start(this), size(this))
          },
        }
      }
      const child = e.child
      return {
        get() {
          const frame = this[STATE]!
          let Maker = frame.slots[index]
          if (typeof Maker !== "function") {
            Maker = itemArrayMaker(child!, Maker as ItemSlot)
            frame.slots[index] = Maker
          }
          return new (Maker as ViewMaker<unknown>)(this[DATAVIEW], start(this), size(this))
        },
      }
    }
    case "codec":
      return codecDescriptor(e.codec!, start, size)
    case "struct":
      return viewDescriptor(e.Maker!, index, start, size)
  }
}

/**
 * The getter of a struct member: a view with the frame its view worked out, kept for the next read
 * unless the frame is shared
 */
function viewDescriptor(
  Maker: ViewMaker<View>,
  index: number,
  start: (view: View) => number,
  size: (view: View) => number,
): Descriptor {
  return {
    get() {
      const frame = this[STATE]
      if (frame === undefined) return new Maker(this[DATAVIEW], start(this), size(this))
      const kept = frame.slots[index]
      if (kept !== undefined) return kept
      const view = new Maker(this[DATAVIEW], start(this), size(this))
      const child = frame.children[index]
      if (child !== undefined) view[STATE] = child
      if (!frame.shared) frame.slots[index] = view
      return view
    },
  }
}

/**
 * The accessors of a scalar member. One that always starts at the same place reads from there
 * directly; what they use comes in as parameters, for the reason in `newMaker` (internals.ts).
 */
function scalarDescriptor(
  type: ScalarType<unknown>,
  constOffset: number | undefined,
  start: (view: View) => number,
  DATAVIEW: typeof importedDATAVIEW,
  OFFSET: typeof importedOFFSET,
): Descriptor & { readonly set: (this: View, value: unknown) => void } {
  if (constOffset !== undefined) {
    return {
      get() {
        return type.decode(this[DATAVIEW], this[OFFSET] + constOffset)
      },
      set(value) {
        type.encode(this[DATAVIEW], this[OFFSET] + constOffset, value)
      },
    }
  }
  return {
    get() {
      return type.decode(this[DATAVIEW], start(this))
    },
    set(value) {
      type.encode(this[DATAVIEW], start(this), value)
    },
  }
}

function codecDescriptor(
  codec: Codec<unknown>,
  start: (view: View) => number,
  size: (view: View) => number,
): Descriptor {
  return {
    get() {
      return codec.decode(new Uint8Array(this[DATAVIEW].buffer, start(this), size(this)))
    },
    set(value) {
      codec.encode(value, new Uint8Array(this[DATAVIEW].buffer, start(this), size(this)))
    },
  }
}

// ---------------------------------------------------------------------------------------------
// Layout information of other types

/** Layout information of each class from `defineStruct`, and others with a `BYTE_LENGTH` */
const legacyInfos = new WeakMap<object, StructInfo>()
/** The params of a struct that takes none */
const noParams: StructInfo["params"] = Object.freeze({})
/** What `defineStruct` registered, by class */
const registeredLegacy = new WeakMap<object, StructInfo>()

/** The registered information of a class from defineStruct, or of a class it extends */
function registeredInfoOf(type: object): StructInfo | undefined {
  for (let t: unknown = type; typeof t === "function"; t = Object.getPrototypeOf(t)) {
    const info = registeredLegacy.get(t)
    if (info) return info
  }
  return undefined
}

/** A class's static `BYTE_LENGTH`, if it declares one */
function staticByteLength(type: object): number | undefined {
  const size = Reflect.get(type, "BYTE_LENGTH") as unknown
  if (size === undefined) return undefined
  return checkInteger(size, "BYTE_LENGTH", 0)
}

/**
 * The layout information of a struct class: for one from `defineStruct`, its registered information
 * with the size `BYTE_LENGTH` gives if it declares one
 *
 * @throws {TypeError} If it is neither, and declares no `BYTE_LENGTH`
 */
function classInfo(type: object): StructInfo {
  let info = legacyInfos.get(type)
  if (info === undefined) {
    const base = registeredInfoOf(type)
    const declared = staticByteLength(type)
    if (base === undefined && declared === undefined) {
      throw new TypeError(
        "A struct class as a member must be from defineStruct, or have a static BYTE_LENGTH",
      )
    }
    const byteLength = declared ?? base?.byteLength
    info = Object.freeze({
      kind: "struct",
      rules: "defineStruct",
      members: base?.members ?? Object.freeze([]),
      params: noParams,
      byteLength,
      minByteLength: byteLength ?? base?.minByteLength ?? 0,
      alignment: 1,
    })
    legacyInfos.set(type, info)
  }
  return info
}

/** The layout information of a struct that can be a member: a layout, or a struct class */
function structInfo(type: object): StructInfo {
  return planOf(type)?.info ?? classInfo(type)
}

/**
 * The size of a struct class as a member, if it has a fixed one
 *
 * @throws {TypeError} If it is not a struct class a struct can hold
 */
export function classFixedSize(type: unknown): number | undefined {
  if (!isStructClass(type)) throw new TypeError("Expected a struct class")
  return classInfo(type).byteLength
}

/** A field of a class from `defineStruct`, as its field factory describes it */
export interface LegacyField {
  readonly name: string
  readonly byteOffset: number
  readonly type: AnyMember
  /** Whether the class's property for it is read-only */
  readonly readOnly: boolean
}

/**
 * Register the layout of a class from `defineStruct`: where each field is, as its field factory
 * describes it. The class keeps its own constructor and accessors, and its fields keep reading
 * their positions and sizes from the bytes each time; this gives it layout information
 * (`Class[layout]`), and lets it be a member of a struct from a combinator.
 */
export function registerLegacyStruct(
  type: abstract new (...args: never[]) => Struct,
  fields: readonly LegacyField[],
): void {
  const infos = fields.map((field) => layoutOf(field.type))
  const sizeSources = new Set(
    infos.map((info) => (info.kind === "array" || info.kind === "bytes" ? info.length : undefined)),
  )
  let fixedSize: number | undefined = 0
  let minSize = 0
  for (const [i, field] of fields.entries()) {
    const info = infos[i]!
    const fixed = fixedSizeOf(info)
    minSize = Math.max(minSize, field.byteOffset + info.minByteLength)
    fixedSize =
      fixedSize === undefined || fixed === undefined
        ? undefined
        : Math.max(fixedSize, field.byteOffset + fixed)
  }
  const info: StructInfo = Object.freeze({
    kind: "struct",
    rules: "defineStruct",
    params: noParams,
    members: Object.freeze(
      fields.map((field) =>
        Object.freeze({
          name: field.name,
          type: field.type,
          byteOffset: field.byteOffset,
          readOnly: field.readOnly,
          setsLayout: sizeSources.has(field.name),
        }),
      ),
    ),
    byteLength: fixedSize,
    minByteLength: minSize,
    alignment: 1,
  })
  registeredLegacy.set(type, info)
  // A getter, so that a subclass's static BYTE_LENGTH sets its size
  Object.defineProperty(type, layout, {
    get(this: object) {
      return classInfo(this)
    },
  })
}

/** Information about a scalar type that has none of its own, such as `u16` from fields.ts */
function scalarInfo(type: ScalarType<unknown>): ScalarInfo {
  const name = Reflect.get(type, "name")
  return Object.freeze({
    kind: "scalar",
    name: typeof name === "string" ? name : "",
    endian: undefined,
    byteLength: type.BYTE_LENGTH,
    minByteLength: type.BYTE_LENGTH,
    alignment: 1,
  })
}

/**
 * The layout information of any type that can be a member: `type[layout]` where it has one, and for
 * a scalar type with none of its own (such as `u16` from the field factories, or one of your own),
 * its size and name. A struct class from `defineStruct` gives the size its static `BYTE_LENGTH`
 * says, if it declares one.
 *
 * @example
 *   for (const member of Packet[layout].members) {
 *     console.log(member.name, member.byteOffset, layoutOf(member.type).byteLength)
 *   }
 *
 * @throws {TypeError} If `type` cannot be a member
 */
export function layoutOf(type: AnyMember): TypeInfo {
  if (isStructClass(type)) return classInfo(type)
  if ((typeof type === "object" || typeof type === "function") && type !== null) {
    const own = Reflect.get(type, layout) as TypeInfo | undefined
    if (own !== undefined) return own
    if (isScalarType(type)) return scalarInfo(type)
  }
  throw new TypeError(
    "Expected a type, such as le.u16, le.bytes(...), or a struct; a scope's member has layout information once its struct is made",
  )
}

// ---------------------------------------------------------------------------------------------
// check and update

/** The names of a struct's members, for `check` and `update` */
type MemberName<V> = Extract<Exclude<keyof V, keyof Struct>, string>

function constraintOf(view: object, name: string): { sp: StructPlan; e: Entry } {
  const sp = viewPlanOf(view)
  if (sp === undefined) throw new TypeError("Expected a view of a struct from a combinator")
  const e = sp.byName.get(name)
  if (e === undefined) throw new TypeError(`${name} is not a member of this struct`)
  if (e.expected === undefined) {
    throw new TypeError(`${name} is not a constraint: d.const, d.expect, or d.checksum`)
  }
  return { sp, e }
}

/** Where a member starts in a view */
function offsetIn(view: View, e: Entry): number {
  return e.constOffset ?? view[STATE]!.offsets[e.index]!
}

/**
 * Where a member starts in a view, from the start of its struct. Reads what `shape` works out when
 * called, not when made.
 */
function liveStart(e: Entry): (view: View) => number {
  return (view) => offsetIn(view, e)
}

/** Where a member ends in a view: an absent optional member ends where it would start */
function liveEnd(e: Entry): (view: View) => number {
  const { index } = e
  return (view) =>
    offsetIn(view, e) +
    (e.optional || e.fixedSize === undefined
      ? Math.max(view[STATE]!.sizes[index]!, 0)
      : e.fixedSize)
}

function isPresent(view: View, e: Entry): boolean {
  return !e.optional || view[STATE]!.sizes[e.index]! >= 0
}

/** The plan of an array's items, if they are structs from a combinator */
function itemPlanOf(e: Entry): StructPlan | undefined {
  return e.child
}

/**
 * The views of the structs in a member of a view that is there, with their names and plans: a
 * nested struct, or each item of an array of structs (named `"items.2"`)
 */
function* inside(view: View, e: Entry): Generator<readonly [string, View, StructPlan]> {
  const target = view as unknown as Record<string, unknown>
  if (e.kind === "array") {
    const plan = itemPlanOf(e)
    if (plan === undefined) return
    const items = target[e.name] as Items
    for (let i = 0; i < items.length; i++) yield [`${e.name}.${i}`, items.item(i) as View, plan]
    return
  }
  if (e.kind === "struct" && e.child !== undefined) yield [e.name, target[e.name] as View, e.child]
}

function failing(view: View, sp: StructPlan, prefix: string, found: string[]): void {
  for (const e of sp.entries) {
    if (!isPresent(view, e)) continue
    if (e.expected !== undefined) {
      const actual = (view as unknown as Record<string, unknown>)[e.name]
      if (actual !== e.expected(view)) found.push(prefix + e.name)
    } else {
      for (const [name, v, plan] of inside(view, e)) failing(v, plan, `${prefix}${name}.`, found)
    }
  }
}

/**
 * Check a view's constraints (`d.const`, `d.expect`, `d.checksum`): with a name, compare that one
 * with what it should be; without, list the ones that differ, those of nested structs too (as
 * `"header.sum"`), in order. Never throws for a mismatch: what to do about one is the caller's
 * decision.
 *
 * @throws {TypeError} If `name` is not a constraint of `view`'s struct
 */
export function check<V extends Struct>(view: V): string[]
export function check<V extends Struct, K extends MemberName<V>>(
  view: V,
  name: K,
): CheckResult<V[K]>
export function check(view: Struct, name?: string): unknown {
  if (name === undefined) {
    const sp = viewPlanOf(view)
    if (sp === undefined) throw new TypeError("Expected a view of a struct from a combinator")
    const found: string[] = []
    failing(view as unknown as View, sp, "", found)
    return found
  }
  const { e } = constraintOf(view, name)
  const actual = (view as unknown as Record<string, unknown>)[name]
  const expected = e.expected!(view as unknown as View)
  return Object.freeze({ actual, expected, ok: actual === expected })
}

function write(view: View, e: Entry): unknown {
  const value = e.expected!(view)
  e.scalar!.encode(view[DATAVIEW], view[OFFSET] + offsetIn(view, e), value)
  return value
}

function updateAll(view: View, sp: StructPlan): void {
  for (const e of sp.entries) {
    if (isPresent(view, e)) for (const [, v, plan] of inside(view, e)) updateAll(v, plan)
  }
  const present = sp.constraints.filter((e) => isPresent(view, e))
  for (const e of present) if (e.spans.length === 0) write(view, e)
  // A constraint whose span covers another's bytes is written after it
  const pending = present.filter((e) => e.spans.length > 0)
  const where = new Map(
    pending.map((e) => {
      const start = offsetIn(view, e)
      return [e, [start, start + e.fixedSize!] as const]
    }),
  )
  while (pending.length > 0) {
    const covers = (e: Entry, other: Entry) => {
      const [start, end] = where.get(other)!
      return e.spans.some((span) => {
        const [from, to] = span(view)
        return from < end && start < to
      })
    }
    let i = pending.findIndex((e) => !pending.some((other) => other !== e && covers(e, other)))
    if (i < 0) i = 0
    write(view, pending[i]!)
    pending.splice(i, 1)
  }
}

/**
 * Write a view's constraints (`d.const`, `d.expect`, `d.checksum`): with a name, that one, and
 * return its value; without, every one, those of nested structs first and those whose span covers
 * others after them, and return the view. Nothing writes them on their own: call this once the rest
 * is filled in.
 *
 * @throws {TypeError} If `name` is not a constraint of `view`'s struct
 */
export function update<V extends Struct>(view: V): V
export function update<V extends Struct, K extends MemberName<V>>(view: V, name: K): V[K]
export function update(view: Struct, name?: string): unknown {
  if (name === undefined) {
    const sp = viewPlanOf(view)
    if (sp === undefined) throw new TypeError("Expected a view of a struct from a combinator")
    updateAll(view as unknown as View, sp)
    return view
  }
  const { e } = constraintOf(view, name)
  return write(view as unknown as View, e)
}
