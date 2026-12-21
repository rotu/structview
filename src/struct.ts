/**
 * @file Struct classes from combinators, such as `binary({ endian: "little" }).struct(...)`: the
 *   members a scope makes, how a definition is checked and planned when its outermost struct is
 *   made, how a view resolves its layout from its bytes, `alloc`, `check` and `update`, and
 *   `layoutOf`. See docs/design/combinators.md. A definition is a tree of nodes: members, values
 *   (`d.linear` and positions), spans. The members a scope makes (`d.u8()`, `d.bytes(...)`,
 *   `d.struct(...)`) have identity: each is placed once, where a struct's members name it, and the
 *   rest of the definition can read it. The members a namespace makes (`le.u8`, `le.bytes(...)`)
 *   are templates, placed as often as they are named. When the outermost struct is made, its tree
 *   is walked once, in order, which places every member, checks what each size, offset, and
 *   constraint reads, and makes a plan, a class, and layout information for each struct in it.
 *   Making a view resolves its layout: one walk over the plan, in order, reads each static field,
 *   works out each member's offset and size, and keeps them in the view's frame (`STATE`), one for
 *   each struct in it. An array's items share one frame: their layout depends only on fields
 *   outside them. `alloc` is the same walk over the values given, in an open space: a member that
 *   takes the rest is as large as its value, and a size or a position that reads a static field not
 *   given is solved for that field (`solveFor`).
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
import { defineArray, structArrayClassOf } from "./arrays.ts"
import {
  layout,
  type AnyMember,
  type ArrayInfo,
  type BytesInfo,
  type CheckResult,
  type Codec,
  type FenceInfo,
  type MemberInfo,
  type Members,
  type OptionalInfo,
  type ScalarInfo,
  type SizeInfo,
  type StructInfo,
  type StructOf,
  type StructSource,
  type TypeInfo,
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
 * `d.space`, or d.linear of them)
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
  /** The struct's `d.space` */
  space: object
}
/**
 * `d.linear(modulus, coefficients, values)`: the sum of each coefficient times its value, and with
 * a modulus, its remainder from 0 up to the modulus. Coefficients are known when it is worked out,
 * so it is linear in its values, and `alloc` can solve it for a field it was not given.
 */
interface LinearNode {
  readonly kind: "linear"
  readonly root: Root
  readonly modulus: number | undefined
  readonly coefficients: readonly Input[]
  readonly values: readonly Input[]
}
/** A checksum's value: `algorithm` of the bytes of `span` */
interface ChecksumNode {
  readonly kind: "checksum"
  readonly root: Root
  readonly span: object
  readonly algorithm: (bytes: Uint8Array) => unknown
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
  | LinearNode
  | ChecksumNode
  | SpanNode
  | SpaceNode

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

function isStructClass(type: unknown): type is abstract new (...args: never[]) => Struct {
  return typeof type === "function" && type.prototype instanceof Struct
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
      `${name} must be a number here; a size from a field or d.linear is for a scope's members, such as d.bytes(...)`,
    )
  }
  return checkInteger(value, name, min)
}

/** The size of an array's items, if they have a fixed one */
function fixedItemSize(of: unknown): number | undefined {
  if (isStructClass(of)) {
    const info = classInfo(of)
    return info.byteLength
  }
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
  if (isStructClass(of) || isScalarType(of)) return
  if (typeof of === "function" && SCALAR_OF in of) return
  const node = nodeOf(of)
  if (node?.kind === "struct") return
  throw new TypeError("An array's items must be a scalar type, a struct class, or a struct")
}

function checkContents(contents: unknown): void {
  if (isStructClass(contents)) {
    classInfo(contents)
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
  throw new TypeError("A fence's contents must be a struct class or a codec, such as binary.utf8")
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
  const contentsSize = isStructClass(contents) ? classInfo(contents) : undefined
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

/** A struct node: its members, from an object or from a callback given a scope */
function structNode(root: Root, arg: unknown, union: boolean, scalars: ScalarSet): object {
  const data: StructNode = {
    kind: "struct",
    root,
    union,
    members: {},
    byteLength: undefined,
    space: {},
  }
  const handle = newNode(data)
  data.space = newNode({ kind: "space", root, struct: handle })
  const members =
    typeof arg === "function" ? (arg as (d: unknown) => unknown)(scope(root, data, scalars)) : arg
  if (typeof members !== "object" || members === null || Array.isArray(members)) {
    throw new TypeError(
      "Expected an object of members, such as { length: le.u16 }, or a function that returns one",
    )
  }
  data.members = members
  return handle
}

/** The scope of a struct node: `d` in `le.struct((d) => members)` */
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
        const expected = newNode({
          kind: "checksum",
          root,
          span: span as object,
          algorithm: algorithm as (bytes: Uint8Array) => unknown,
        })
        return field("expect", type, { expected })
      },
      linear(modulus: unknown, coefficients: unknown, values: unknown) {
        if (modulus !== undefined) checkInteger(modulus, "The modulus of d.linear", 1)
        if (!Array.isArray(coefficients) || !Array.isArray(values)) {
          throw new TypeError("d.linear takes an array of coefficients and an array of values")
        }
        if (coefficients.length !== values.length) {
          throw new TypeError(
            `d.linear takes a coefficient for each value: ${coefficients.length} coefficients, ${values.length} values`,
          )
        }
        return newNode({
          kind: "linear",
          root,
          modulus: modulus as number | undefined,
          coefficients: [...(coefficients as unknown[])],
          values: [...(values as unknown[])],
        })
      },
      span: (from: unknown, to: unknown) => newNode({ kind: "span", root, from, to }),
      space: data.space,
      byteLength(value: unknown) {
        if (data.byteLength !== undefined) throw new TypeError("A struct's size is set once")
        data.byteLength = value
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
      struct: (arg: unknown) => structNode(root, arg, false, scalars),
      union: (arg: unknown) => structNode(root, arg, true, scalars),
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

interface ViewUse {
  readonly kind: "position" | "constraint"
  readonly what: string
  readonly sp: StructPlan
}

function notAValue(use: Use): TypeError {
  return new TypeError(
    `${use.what} must be ${
      use.kind === "layout"
        ? "a number, a static field, a position, d.space, or d.linear of them"
        : use.kind === "position"
          ? "a position: a number, a read-only field, d.offset(member) or d.end(member), d.space, or d.linear of them"
          : "a value, a field, a position, d.space, or d.linear of them"
    }`,
  )
}

/**
 * A value, checked for its use: a constant, a field, a position, `d.space`, or `d.linear` of them.
 * Views work it out (`evaluator`, `live`); a definition folds it where it is fixed (`constOf`) and
 * describes it (`valueInfo`); and `alloc` solves it for a field it was not given (`solveFor`).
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
  | {
      readonly kind: "linear"
      readonly modulus: number | undefined
      readonly coefficients: readonly Expr[]
      readonly values: readonly Expr[]
      readonly what: string
    }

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
  /** Its size, from `d.byteLength`, and where in its members that can be worked out */
  byteLengthInput: Input
  byteLengthExpr: Expr | undefined
  byteLength: Evaluator | undefined
  byteLengthAt: number
  /** Whether something reads `d.space` of it */
  readsSpace: boolean
  /** Whether its size is its space: it reads it, or has a member that takes the rest */
  spaceSized: boolean
  fixedSize: number | undefined
  minSize: number
  /** Whether its views need a frame: anything about them that a view works out */
  needsState: boolean
  /** Whether its constraints read values worked out when the view was made */
  needsValues: boolean
  /** Its constraints, in order */
  constraints: Entry[]
  Class: abstract new (...args: never[]) => Struct
  Maker: ViewMaker<View>
  info: StructInfo
}

/**
 * What reads a member's bytes: a scalar type; bytes; an array; a codec, over a region; or a struct,
 * over its own size or a region (a scope's struct, a struct class, or a fence holding one)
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
  /** Whether `child` is another definition's: a struct class from a combinator */
  separate: boolean
  /** For a struct member: makes its views */
  Maker: ViewMaker<View> | undefined
  /** Whether a region (a fence's) gives its size, which a struct must fill unless `prefix` */
  region: boolean
  codec: Codec<unknown> | undefined
  prefix: boolean
  fixedSize: number | undefined
  minSize: number
  /** Whether it takes the rest of the space */
  rest: boolean
  /** Bytes and fences: the size; arrays: the number of items, or the size in bytes */
  sizeInput: Input
  sizeExpr: Expr | undefined
  size: Evaluator | undefined
  /** Arrays: whether `sizeInput` is in bytes */
  inBytes: boolean
  strideInput: Input
  strideExpr: Expr | undefined
  stride: Evaluator | undefined
  strideConst: number | undefined
  /** Arrays: the item type, for the array class */
  itemKey: object | undefined
  itemSize: number | undefined
  /** Arrays whose class is the same in every view: its stride, and its class */
  constArray: boolean
  fixedStride: number | undefined
  constMaker: ViewMaker<unknown> | undefined
  /** A class from defineStruct, as a member or a fence's contents: its size, if fixed */
  legacySize: number | undefined
  legacyMin: number
  /** Whether a size or a position reads it */
  setsLayout: boolean
  /** Whether a view keeps the value it had when made, for a constraint outside its struct */
  records: boolean
  /** Constraints */
  expected: Live | undefined
  spans: ((view: View) => readonly [number, number])[]
  hasSpan: boolean
}

/** Plans of struct classes from a combinator, by class */
const classPlans = new WeakMap<object, StructPlan>()
/** Plans of every struct from a combinator, by the prototype of its views */
const viewPlans = new WeakMap<object, StructPlan>()

/** The plan of a struct class from a combinator, or of a class that extends one */
function classPlanOf(type: unknown): StructPlan | undefined {
  for (let t = type; typeof t === "function"; t = Object.getPrototypeOf(t)) {
    const plan = classPlans.get(t)
    if (plan) return plan
  }
  return undefined
}

/** The plan of the struct a view is a view of */
function viewPlanOf(view: unknown): StructPlan | undefined {
  if (typeof view !== "object" || view === null) return undefined
  for (let p = Object.getPrototypeOf(view) as object | null; p; p = Object.getPrototypeOf(p)) {
    const plan = viewPlans.get(p)
    if (plan) return plan
  }
  return undefined
}

/** Whether a name is like an array index, which JavaScript lists before the other keys */
function isIndexLike(name: string): boolean {
  return /^(?:0|[1-9]\d*)$/.test(name)
}

/**
 * The struct class of a definition: walk it, check it, and plan it
 *
 * @param union Whether the outermost struct is a union
 */
export function structClass(arg: unknown, union: boolean, scalars: ScalarSet): StructOf<Members> {
  const root: Root = {}
  const handle = structNode(root, arg, union, scalars)
  return new Definition(root).finish(handle) as unknown as StructOf<Members>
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
  counter = 0

  constructor(root: Root) {
    this.root = root
  }

  finish(handle: object): unknown {
    this.place(handle, nodes.get(handle) as StructNode, undefined, "", [], [], false)
    for (const sp of this.plans) this.readLayout(sp)
    for (const sp of this.plans) this.readConstraints(sp)
    for (const sp of this.plans.toReversed()) this.shape(sp)
    for (const sp of this.plans.toReversed()) this.build(sp, sp === this.plans[0])
    this.describeHandles()
    return this.plans[0]!.Class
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
      inBytes: false,
      strideInput: undefined,
      stride: undefined,
      strideConst: undefined,
      itemKey: undefined,
      itemSize: undefined,
      constArray: false,
      fixedStride: undefined,
      constMaker: undefined,
      legacySize: undefined,
      legacyMin: 0,
      setsLayout: false,
      records: false,
      offsetExpr: undefined,
      sizeExpr: undefined,
      strideExpr: undefined,
      expected: undefined,
      spans: [],
      hasSpan: false,
    }
    let entry: Entry
    if (node === undefined) {
      if (isStructClass(value)) {
        entry = { ...base, kind: "struct" } as Entry
        this.classMember(entry, value)
      } else if (isScalarType(value)) {
        entry = { ...base, kind: "scalar", role: "field", scalar: value } as Entry
        entry.fixedSize = checkInteger(value.BYTE_LENGTH, "BYTE_LENGTH", 1)
      } else {
        throw new TypeError(
          `${where} must be a type, such as le.u16, le.bytes(...), or a struct class`,
        )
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
          entry = { ...base, kind: "array", strideInput: node.byteStride } as Entry
          entry.inBytes = node.length === undefined && node.byteLength !== undefined
          entry.sizeInput = entry.inBytes ? node.byteLength : node.length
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
          } else if (isStructClass(of)) {
            const size = classInfo(of).byteLength
            if (size === undefined) {
              throw new TypeError(
                `The items of ${where} must have a fixed size: this struct's size depends on its bytes`,
              )
            }
            entry.itemKey = of
            entry.itemSize = size
          } else {
            const scalar = scalarOf(of, `The items of ${where}`)
            entry.itemKey = scalar
            entry.itemSize = checkInteger(scalar.BYTE_LENGTH, "BYTE_LENGTH", 1)
          }
          break
        }
        case "fence": {
          const holdsStruct = isStructClass(node.contents)
          entry = { ...base, kind: holdsStruct ? "struct" : "codec", prefix: node.prefix } as Entry
          this.claim(node.region, `The region of ${where}`)
          entry.region = true
          entry.sizeInput = (nodes.get(node.region) as BytesNode).length
          this.regions.push([node.region, entry])
          if (holdsStruct) this.classMember(entry, node.contents as object)
          else entry.codec = node.contents as Codec<unknown>
          break
        }
        case "struct":
          entry = { ...base, kind: "struct" } as Entry
          entry.child = this.place(value as object, node, sp, `${path}.`, segments, sp.items, false)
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

  /** A struct class as a member, or as a fence's contents */
  classMember(entry: Entry, type: object): void {
    const plan = classPlanOf(type)
    entry.Maker = viewMaker<View>(type as { readonly prototype: unknown })
    if (plan !== undefined) {
      entry.child = plan
      entry.separate = true
      return
    }
    // A class from defineStruct, or with a static BYTE_LENGTH: of a fixed size, or the rest
    const info = classInfo(type)
    entry.legacySize = info.byteLength
    entry.legacyMin = info.minByteLength
  }

  // -------------------------------------------------------------------------------------------
  // Values: what sizes, positions and constraints read

  /**
   * Check what a value reads. Every value is checked here, whatever its use: a number, a field, a
   * position (`d.offset`, `d.end`), `d.space`, or d.linear of them (`d.linear`). The use says which
   * of those it may read, and when it is worked out:
   *
   * - `layout`: a size or a position, while a view's layout is resolved, from read-only fields and
   *   the positions of members placed before it
   * - `position`: a span's end, from a view: what the layout gives, so no writable field
   * - `constraint`: from a view: its fields, the read-only fields around it, and positions
   *
   * @param inLinear Whether the value is part of `d.linear`, which takes numbers and bigints
   */
  value(input: Input, use: Use, inLinear = false): Expr {
    const { what, sp } = use
    if (typeof input !== "object" || input === null) {
      if (inLinear) {
        if (typeof input !== "bigint" && !(typeof input === "number" && Number.isFinite(input))) {
          throw new TypeError(`${what} must be a number, not ${String(input)}`)
        }
      } else if (use.kind !== "constraint") checkInteger(input, what, 0)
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
      case "linear": {
        const part = (x: Input, i: number, which: string) =>
          this.value(x, { ...use, what: `${what} (${which} ${i} of d.linear)` }, true)
        return {
          kind: "linear",
          modulus: node.modulus,
          coefficients: node.coefficients.map((x, i) => part(x, i, "coefficient")),
          values: node.values.map((x, i) => part(x, i, "value")),
          what,
        }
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
      case "span":
        throw new TypeError(`${what} reads a span: a span is the bytes a checksum covers`)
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
      if (e.kind === "array" && e.strideInput !== undefined) {
        const what = `The byteStride of ${e.path}`
        if (typeof e.strideInput === "number") {
          e.strideConst = checkInteger(e.strideInput, what, 1)
        } else {
          e.strideExpr = this.value(e.strideInput, layoutUse(what, e.order))
          e.stride = evaluator(e.strideExpr)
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
        const checksum = nodeOf(node.expected)
        if (checksum?.kind === "checksum") {
          const range = this.spanRange(nodes.get(checksum.span) as SpanNode, sp, what)
          const { algorithm } = checksum
          e.expected = (view) => {
            const [start, end] = range(view)
            return algorithm(
              new Uint8Array(view[DATAVIEW].buffer, view[OFFSET] + start, end - start),
            )
          }
          e.spans = [range]
          e.hasSpan = true
        } else {
          const value = this.value(node.expected, { kind: "constraint", what, sp })
          e.expected = live(value, typeof zeroOf(e.scalar!) === "bigint")
        }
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
      live(
        this.value(value, { kind: "position", what: `The ${side} of the span of ${what}`, sp }),
        false,
      )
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
        if (e.rest || e.optional || (e.fixedSize === undefined && e.sizeInput === undefined)) {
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
          (e.kind === "array" && !e.constArray),
      )
  }

  /** A size's or a position's value in every view, if it is the same: a number, or a fixed position */
  /** Work out what a member's size is in every view, if it is the same */
  shapeEntry(e: Entry): void {
    switch (e.kind) {
      case "scalar":
        e.minSize = e.fixedSize!
        return
      case "bytes":
        e.fixedSize = constOf(e.sizeExpr)
        e.rest = e.sizeInput === undefined
        e.minSize = e.fixedSize ?? 0
        return
      case "codec":
        e.fixedSize = constOf(e.sizeExpr)
        e.rest = e.sizeInput === undefined
        e.minSize = e.fixedSize ?? 0
        return
      case "struct": {
        // Its own size: its plan's, or a defineStruct class's
        const plan = e.child
        const ownSize = plan === undefined ? e.legacySize : plan.fixedSize
        const ownMin = plan === undefined ? e.legacyMin : plan.minSize
        if (e.region) {
          e.fixedSize = constOf(e.sizeExpr)
          e.rest = e.sizeInput === undefined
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
        const child = e.child
        const itemSize =
          child === undefined ? e.itemSize : child.needsState ? undefined : child.fixedSize
        if (child !== undefined) e.itemSize = itemSize
        const stride = e.strideConst ?? (e.stride === undefined ? itemSize : undefined)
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
          if (e.inBytes && n % stride !== 0) {
            throw new RangeError(
              `The size of ${e.path}, ${n} bytes, is not a whole number of strides of ${stride}`,
            )
          }
          e.fixedSize = e.inBytes ? n : n * stride
        }
        e.rest = e.sizeInput === undefined
        e.minSize = e.fixedSize ?? 0
        // The array class, if it is the same in every view
        e.constArray = stride !== undefined && itemSize !== undefined
        e.fixedStride = stride
        if (e.constArray && child === undefined) e.constMaker = arrayMaker(e.itemKey, stride!, e)
        return
      }
    }
  }

  // -------------------------------------------------------------------------------------------
  // Classes and layout information

  build(sp: StructPlan, outermost: boolean): void {
    const Class = outermost ? rootClass(sp) : class extends Struct {}
    sp.Class = Class
    sp.Maker = viewMaker<View>(Class)
    for (const e of sp.entries) {
      if (e.kind === "array" && e.child !== undefined) {
        e.itemKey = e.child.Class
        if (e.constArray) e.constMaker = arrayMaker(e.child.Class, e.fixedStride!, e)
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
    sp.info = Object.freeze({
      kind: sp.union ? "union" : "struct",
      rules: "binary",
      members: Object.freeze(sp.entries.map((e) => this.memberInfo(e))),
      byteLength: sp.fixedSize,
      minByteLength: sp.minSize,
      alignment: 1,
    })
    viewPlans.set(Class.prototype, sp)
    if (outermost) {
      Object.defineProperty(Class, layout, { value: sp.info })
      classPlans.set(Class, sp)
    }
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
    const of = (e.child === undefined ? node.of : e.child.handle) as AnyMember
    const stride =
      e.strideInput === undefined
        ? (e.itemSize ?? e.child?.fixedSize)
        : (e.strideConst ?? valueInfo(e.strideExpr!))
    return Object.freeze({
      kind: "array",
      of,
      length: e.inBytes || e.sizeExpr === undefined ? undefined : valueInfo(e.sizeExpr),
      byteLength:
        e.fixedSize ?? (e.inBytes && e.sizeExpr !== undefined ? valueInfo(e.sizeExpr) : undefined),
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
    case "linear": {
      const { modulus, what } = x
      const coefficients = x.coefficients.map(evaluator)
      const values = x.values.map(evaluator)
      return (ctx, frame) =>
        linear(
          modulus,
          coefficients.map((c) => c(ctx, frame)),
          values.map((v) => v(ctx, frame)),
          false,
          what,
        )
    }
  }
}

/**
 * What works out a value from a view of its struct, for a constraint or a span's end
 *
 * @param big Whether `d.linear` works in bigints, for a field of a bigint type
 */
function live(x: Expr, big: boolean): Live {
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
    case "linear": {
      const { modulus, what } = x
      const coefficients = x.coefficients.map((c) => live(c, big))
      const values = x.values.map((v) => live(v, big))
      return (view) =>
        linear(
          modulus,
          coefficients.map((c) => c(view)),
          values.map((v) => v(view)),
          big,
          what,
        )
    }
  }
}

/** `d.linear`: the sum of each coefficient times its value, and its remainder by the modulus */
function linear(
  modulus: number | undefined,
  coefficients: readonly unknown[],
  values: readonly unknown[],
  big: boolean,
  what: string,
): number | bigint {
  if (big) {
    let sum = 0n
    for (let i = 0; i < values.length; i++) {
      sum += bigOperand(coefficients[i], what) * bigOperand(values[i], what)
    }
    if (modulus === undefined) return sum
    const m = BigInt(modulus)
    return ((sum % m) + m) % m
  }
  let sum = 0
  for (let i = 0; i < values.length; i++) {
    sum += operand(coefficients[i], what) * operand(values[i], what)
  }
  return modulus === undefined ? sum : ((sum % modulus) + modulus) % modulus
}

function operand(value: unknown, what: string): number {
  if (typeof value === "number") return value
  if (
    typeof value === "bigint" &&
    value <= Number.MAX_SAFE_INTEGER &&
    value >= -Number.MAX_SAFE_INTEGER
  ) {
    return Number(value)
  }
  throw new RangeError(`${what} reads ${String(value)}, which is not a number it can work with`)
}

function bigOperand(value: unknown, what: string): bigint {
  if (typeof value === "bigint") return value
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value)
  throw new RangeError(`${what} reads ${String(value)}, which is not an integer`)
}

/** A layout value's value in every view, if it is the same: it reads no field and no space */
function constOf(x: Expr | undefined): number | undefined {
  if (x === undefined) return undefined
  switch (x.kind) {
    case "number":
      return x.value as number
    case "where":
      return x.side === "offset" ? x.entry.constOffset : x.entry.constEnd
    case "linear": {
      const coefficients = x.coefficients.map(constOf)
      const values = x.values.map(constOf)
      if (coefficients.includes(undefined) || values.includes(undefined)) return undefined
      return linear(x.modulus, coefficients, values, false, x.what) as number
    }
    default:
      return undefined
  }
}

/** Where a size or an offset comes from, for layout information */
function valueInfo(x: Expr): SizeInfo {
  switch (x.kind) {
    case "number":
      return x.value as number
    case "field":
      return x.entry.path
    case "where":
      return Object.freeze({ kind: x.side, of: x.entry.path })
    case "space":
      return Object.freeze({ kind: "space", of: x.sp.path.slice(0, -1) })
    case "linear":
      return Object.freeze({
        kind: "linear",
        modulus: x.modulus,
        coefficients: Object.freeze(x.coefficients.map(valueInfo)),
        values: Object.freeze(x.values.map(valueInfo)),
      })
  }
}

// ---------------------------------------------------------------------------------------------
// Solving a layout value, for alloc

/**
 * For `alloc`: make a layout value `natural`, what the values given make it (the size of a member's
 * value, the number of an array's items, the space its members take), by solving it for the field
 * it reads that was not given. Without a natural value, every field it reads is needed.
 */
function solveFor(
  x: Expr,
  ctx: Ctx,
  frame: Frame,
  natural: number | undefined,
  what: string,
): void {
  const unknown: Entry[] = []
  unknownsIn(x, ctx, unknown)
  if (unknown.length === 0) return
  const names = unknown.map((e) => e.path).join(", ")
  if (natural === undefined || unknown.length > 1) {
    throw new TypeError(
      unknown.length > 1 && natural !== undefined
        ? `alloc needs values for all but one of ${names}: ${what} reads them`
        : `alloc needs a value for ${names}: ${what} reads ${unknown.length > 1 ? "them" : "it"}`,
    )
  }
  solve(x, natural, 0, ctx, frame, what)
}

/** The fields a value reads that `alloc` has no value for yet */
function unknownsIn(x: Expr, ctx: Ctx, found: Entry[]): void {
  if (x.kind === "field") {
    if (ctx.values.get(x.handle) === undefined && !found.includes(x.entry)) found.push(x.entry)
  } else if (x.kind === "linear") {
    for (const c of x.coefficients) unknownsIn(c, ctx, found)
    for (const v of x.values) unknownsIn(v, ctx, found)
  }
}

/**
 * Give the one field `x` reads that has no value yet the value that makes `x` equal `target`, or
 * with a modulus `m`, equal it modulo `m`
 */
function solve(x: Expr, target: number, m: number, ctx: Ctx, frame: Frame, what: string): void {
  if (x.kind === "field") {
    ctx.values.set(x.handle, fieldSolution(x.entry, target, m, what))
    return
  }
  if (x.kind !== "linear") throw new TypeError(`alloc cannot solve ${what}`)
  const reads = (y: Expr) => {
    const found: Entry[] = []
    unknownsIn(y, ctx, found)
    return found.length > 0
  }
  if (x.coefficients.some(reads)) {
    throw new TypeError(`alloc needs a value for what a coefficient of ${what} reads`)
  }
  if (x.modulus !== undefined) {
    // Its value is a remainder, from 0 up to the modulus
    if (m === 0 || x.modulus <= m) {
      if (!(Number.isInteger(target) && target >= 0 && target < x.modulus)) noSolution(what, target)
    } else {
      throw new TypeError(
        `alloc cannot solve ${what}: it is a remainder by ${x.modulus}, known only modulo ${m}`,
      )
    }
    m = x.modulus
  }
  const at = x.values.findIndex(reads)
  if (x.values.findIndex((v, i) => i > at && reads(v)) >= 0) {
    throw new TypeError(
      `alloc cannot solve ${what}: it reads the field it solves for more than once`,
    )
  }
  const known = (y: Expr) => evaluator(y)(ctx, frame)
  let rest = target
  for (let i = 0; i < x.values.length; i++) {
    if (i !== at)
      rest -= operand(known(x.coefficients[i]!), what) * operand(known(x.values[i]!), what)
  }
  const c = operand(known(x.coefficients[at]!), what)
  if (m === 0) {
    if (c === 0) throw new TypeError(`alloc cannot solve ${what}: its value has coefficient 0`)
    const v = rest / c
    if (!Number.isInteger(v)) noSolution(what, target)
    solve(x.values[at]!, v, 0, ctx, frame, what)
    return
  }
  // c·v ≡ rest (mod m)
  if (!Number.isInteger(c) || !Number.isInteger(rest)) noSolution(what, target)
  const r = mod(rest, m)
  const g = gcd(mod(c, m), m)
  if (r % g !== 0) noSolution(what, target)
  const n = m / g
  solve(x.values[at]!, mod((r / g) * inverse(mod(c / g, n), n), n), n, ctx, frame, what)
}

/** The value of a field that `alloc` solves for, which must be `target`, or modulo `m` */
function fieldSolution(e: Entry, target: number, m: number, what: string): unknown {
  const type = e.scalar!
  const candidates = m === 0 ? [target] : [target, target - m]
  if (m !== 0 && 2 ** (8 * type.BYTE_LENGTH) > m) {
    throw new TypeError(`alloc needs a value for ${e.path}: ${what} gives it only modulo ${m}`)
  }
  for (const n of candidates) {
    if (!Number.isSafeInteger(n)) continue
    const value = typeof zeroOf(type) === "bigint" ? BigInt(n) : n
    if (fits(type, value)) return value
  }
  throw new RangeError(`alloc works out ${e.path} as ${target} for ${what}, which it cannot hold`)
}

/** Whether a scalar type holds a value as it is */
function fits(type: ScalarType<unknown>, value: unknown): boolean {
  const dv = new DataView(new ArrayBuffer(type.BYTE_LENGTH))
  type.encode(dv, 0, value)
  return Object.is(type.decode(dv, 0), value)
}

function noSolution(what: string, target: number): never {
  throw new RangeError(`alloc finds no values that make ${what} ${target}`)
}

function mod(a: number, m: number): number {
  return ((a % m) + m) % m
}

function gcd(a: number, b: number): number {
  while (b !== 0) [a, b] = [b, a % b]
  return a
}

/** The inverse of `a` modulo `m`, for `a` and `m` with no common factor */
function inverse(a: number, m: number): number {
  let [r0, r1, s0, s1] = [m, a, 0, 1]
  while (r1 !== 0) {
    const q = Math.floor(r0 / r1)
    ;[r0, r1] = [r1, r0 - q * r1]
    ;[s0, s1] = [s1, s0 - q * s1]
  }
  return mod(s0, m)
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
  /** The bytes a view reads its fields from: `undefined` for `alloc`, which reads them from values */
  readonly dv: DataView | undefined
  readonly values: Map<object, unknown>
  readonly spaces: Map<StructPlan, number>
  /** In an array's item, whose static fields are not read */
  readonly item: boolean
}

type Values = { readonly [name: string]: unknown }

type View = StructInternals & { [STATE]?: Frame }

function newCtx(dv: DataView | undefined): Ctx {
  return { dv, values: new Map(), spaces: new Map(), item: false }
}

/**
 * Work out where every member of a struct is: the first stage of making a view, or of `alloc`. Both
 * are the same walk: a view reads its fields from bytes and has a space, its byte length; `alloc`
 * reads them from the values given, and its space is open (`Infinity`), so a member that takes the
 * rest is as large as its value.
 *
 * @param start Where the struct starts in the DataView
 * @param space The space it is given: `Infinity` for an open space
 * @param exact Whether the struct must fill its space
 * @param values For `alloc`, the values given for this struct
 */
function resolve(
  sp: StructPlan,
  ctx: Ctx,
  start: number,
  space: number,
  exact: boolean,
  values: Values | undefined,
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
      size = structSize(sp, ctx, frame, space, undefined)
    }
    let offset = e.constOffset
    if (offset === undefined) {
      if (ctx.dv === undefined && e.offsetExpr !== undefined) {
        solveFor(e.offsetExpr, ctx, frame, naturalOffset(e, frame, ctx, values), e.path)
      }
      const at = e.offset!(ctx, frame) as number
      offset = e.placement === "end" ? startFromEnd(e, frame, ctx, values, at) : at
    }
    const room = (size >= 0 ? size : space) - offset
    if (e.optional && !(room >= e.minSize)) {
      frame.offsets[i] = offset
      frame.sizes[i] = -1
      continue
    }
    const s = memberSize(e, frame, ctx, start + offset, room, values)
    if (s > room) throwTooShort(e.path, s, Math.max(room, 0))
    if ((e.role === "static" && !ctx.item) || e.records) {
      const value = fieldValue(e, ctx, start + offset, values)
      ctx.values.set(e.object, value)
      frame.slots[i] = value
    }
    frame.offsets[i] = offset
    frame.sizes[i] = s
    if (offset + s > extent) extent = offset + s
  }
  if (sp.byteLength !== undefined) {
    if (size < 0) size = structSize(sp, ctx, frame, space, extent)
    if (extent > size) {
      throw new RangeError(`The struct's members need ${extent} bytes, but its size is ${size}`)
    }
  } else if (sp.spaceSized && space !== Infinity) {
    // An open space gives no size: the members' extent does
    size = space
  } else {
    size = extent
  }
  if (exact && size !== space) throwLeftOver(size, space)
  frame.size = size
  return frame
}

/**
 * The struct's size, from `d.byteLength`. For `alloc`, a size that reads a field not given waits
 * for `extent`, the space its members take, which it is solved for: until then, it is -1.
 */
function structSize(
  sp: StructPlan,
  ctx: Ctx,
  frame: Frame,
  space: number,
  extent: number | undefined,
): number {
  const x = sp.byteLengthExpr!
  const what = "The struct's size"
  if (ctx.dv === undefined) {
    if (extent === undefined) {
      const unknown: Entry[] = []
      unknownsIn(x, ctx, unknown)
      if (unknown.length > 0) return -1
    }
    solveFor(x, ctx, frame, extent, what)
  }
  const size = sizeValue(sp.byteLength!(ctx, frame), what)
  if (size > space) throwTooShort("The struct", size, space)
  return size
}

/**
 * For `alloc`, where a member goes if its position reads a field not given: after the member before
 * it (at 0 for the first, and in a union). It is the value of the position: the offset added for
 * `rel`, where it starts for `abs`, and where it ends for `abs({ end })`.
 */
function naturalOffset(e: Entry, frame: Frame, ctx: Ctx, values: Values | undefined): number {
  if (e.placement === "after") return 0
  const i = e.index - 1
  const after = i < 0 || e.sp.union ? 0 : frame.offsets[i]! + Math.max(frame.sizes[i]!, 0)
  return e.placement === "start" ? after : after + endSize(e, frame, ctx, values)
}

/** The size of a member in a view, and what the view keeps of it */
function memberSize(
  e: Entry,
  frame: Frame,
  ctx: Ctx,
  at: number,
  room: number,
  values: Values | undefined,
): number {
  const i = e.index
  switch (e.kind) {
    case "scalar":
      return e.fixedSize!
    case "bytes":
      return e.fixedSize ?? sizedBy(e, ctx, frame, room, values)
    case "codec":
      return e.fixedSize ?? sizedBy(e, ctx, frame, room, values)
    case "struct": {
      const size = e.region ? (e.fixedSize ?? sizedBy(e, ctx, frame, room, values)) : undefined
      const plan = e.child
      if (plan === undefined) {
        // A class from defineStruct: of its own size, or the rest
        if (size === undefined) return e.fixedSize ?? restSize(e, room, values, 1)
        if (e.legacyMin > size) throwTooShort(e.path, e.legacyMin, size)
        return size
      }
      const exact = e.region && !e.prefix
      const own = values?.[e.name]
      const child = e.separate
        ? resolveClass(plan, ctx, at, size ?? room, exact, own)
        : resolve(plan, ctx, at, size ?? room, exact, own as Values)
      frame.children[i] = child
      return size ?? child?.size ?? plan.fixedSize!
    }
    case "array":
      return arraySize(e, frame, ctx, room, values)
  }
}

/**
 * Where a member placed by its end starts: its size comes first, which does not depend on its bytes
 * (a definition checks)
 */
function startFromEnd(
  e: Entry,
  frame: Frame,
  ctx: Ctx,
  values: Values | undefined,
  end: number,
): number {
  const size = endSize(e, frame, ctx, values)
  if (size > end) throw new RangeError(`${e.path} ends at ${end}, but it is ${size} bytes`)
  return end - size
}

/** The size of a member placed by its end, which it gives */
function endSize(e: Entry, frame: Frame, ctx: Ctx, values: Values | undefined): number {
  if (e.fixedSize !== undefined) return e.fixedSize
  return e.kind === "array"
    ? arraySize(e, frame, ctx, Infinity, values)
    : sizedBy(e, ctx, frame, Infinity, values)
}

/** The size of a bytes member or a fence's region from its length, or the rest */
function sizedBy(
  e: Entry,
  ctx: Ctx,
  frame: Frame,
  room: number,
  values: Values | undefined,
): number {
  if (e.size === undefined) return restSize(e, room, values, 1)
  const natural = ctx.dv === undefined ? measure(e, values, 1) : undefined
  return layoutValue(e.sizeExpr!, e.size, ctx, frame, natural, `The size of ${e.path}`)
}

/**
 * A layout value: a size, a stride. For `alloc`, it is solved first for a field it reads that was
 * not given, to be `natural`, what the values given make it.
 */
function layoutValue(
  x: Expr,
  run: Evaluator,
  ctx: Ctx,
  frame: Frame,
  natural: number | undefined,
  what: string,
): number {
  if (ctx.dv === undefined) solveFor(x, ctx, frame, natural, what)
  return sizeValue(run(ctx, frame), what)
}

/**
 * The size of a member that takes the rest: the room left in its struct, or in an open space
 * (`alloc`'s), the size of the value given for it
 *
 * @param stride For an array, the space each item takes
 */
function restSize(e: Entry, room: number, values: Values | undefined, stride: number): number {
  return room !== Infinity ? room : (measure(e, values, stride) ?? 0)
}

/**
 * For `alloc`, the size of the value given for a member, if one is
 *
 * @param stride For an array, the space each item takes: 1 for the number of items
 */
function measure(e: Entry, values: Values | undefined, stride: number): number | undefined {
  const value = values?.[e.name]
  if (value === undefined) return undefined
  switch (e.kind) {
    case "bytes":
      return bytesValue(e.path, value).length
    case "array":
      return itemValues(e.path, value).length * stride
    case "codec": {
      const codec = e.codec!
      if (codec.byteLengthOf === undefined) {
        throw new TypeError(`alloc cannot size ${e.path}: its codec has no byteLengthOf`)
      }
      return codec.byteLengthOf(value)
    }
    default: {
      if (e.child === undefined) throw new TypeError(`alloc cannot size ${e.path} from a value`)
      const own = value as Values
      return resolve(e.child, newCtx(undefined), 0, Infinity, false, own).size
    }
  }
}

/**
 * The frame of a struct class's view, as a member or a fence's contents, or `undefined` for one of
 * a fixed layout and no frame
 */
function resolveClass(
  plan: StructPlan,
  ctx: Ctx,
  at: number,
  space: number,
  exact: boolean,
  values: unknown,
): Frame | undefined {
  if (!plan.needsState) {
    const size = plan.fixedSize!
    if (size > space) throwTooShort("The struct", size, space)
    if (exact && size !== space) throwLeftOver(size, space)
    return undefined
  }
  const own = values as Values | undefined
  return resolve(plan, newCtx(ctx.dv), at, space, exact, own)
}

/** The size of an array member, and what the view keeps of it: its class, or its items' frame */
function arraySize(
  e: Entry,
  frame: Frame,
  ctx: Ctx,
  room: number,
  values: Values | undefined,
): number {
  let itemSize = e.itemSize
  let itemFrame: Frame | undefined
  const child = e.child
  if (child !== undefined && child.needsState) {
    itemFrame = resolve(child, { ...ctx, item: true }, Number.NaN, Infinity, false, undefined)
    itemSize = itemFrame.size
  }
  // For alloc, a stride that reads a field not given is the items' size
  const stride =
    e.strideConst ??
    (e.stride === undefined
      ? itemSize!
      : layoutValue(e.strideExpr!, e.stride, ctx, frame, itemSize, `The byteStride of ${e.path}`))
  if (stride < itemSize!) {
    throw new RangeError(
      `The byteStride of ${e.path}, ${stride}, is less than its items' size, ${itemSize}`,
    )
  }
  if (stride < 1)
    throw new RangeError(`The byteStride of ${e.path} must be positive, not ${stride}`)
  let size: number
  if (e.sizeInput === undefined) {
    size = restSize(e, room, values, stride)
  } else {
    // For alloc, a length that reads a field not given is the number of items given, or their size
    const natural = ctx.dv === undefined ? measure(e, values, e.inBytes ? stride : 1) : undefined
    const n = layoutValue(e.sizeExpr!, e.size!, ctx, frame, natural, `The size of ${e.path}`)
    if (e.inBytes) {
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
  if (e.constMaker === undefined) {
    frame.slots[e.index] =
      itemFrame === undefined ? arrayMaker(e.itemKey, stride, e) : { frame: itemFrame, stride }
  }
  return size
}

/** A static or recorded field's value: read from the bytes, or for `alloc`, from the values */
function fieldValue(e: Entry, ctx: Ctx, at: number, values: Values | undefined): unknown {
  return ctx.dv === undefined ? givenValue(e, values) : e.scalar!.decode(ctx.dv, at)
}

/**
 * A static field's value for `alloc`: given, or `undefined`, for a layout value that reads it to
 * solve for
 */
function givenValue(e: Entry, values: Values | undefined): unknown {
  const role = e.role
  if (role === "const") return (e.node as ScalarNode).value
  if (role !== "static") return undefined
  return values?.[e.name]
}

/** Whether `alloc` was given an array's or a bytes member's items */
function isArrayLike(value: unknown): value is ArrayLike<unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as ArrayLike<unknown>).length === "number"
  )
}

/** What a scalar type reads from zero bytes */
function zeroOf(type: ScalarType<unknown>): unknown {
  return type.decode(new DataView(new ArrayBuffer(type.BYTE_LENGTH)), 0)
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
    `The struct is ${size} bytes, but it is given ${space}: ${space - size} are left over. Read it with prefix to view the start of the bytes.`,
  )
}

function itemValues(path: string, value: unknown): ArrayLike<unknown> {
  if (!isArrayLike(value)) {
    throw new TypeError(`alloc takes the items of ${path}, such as an Array or a typed array`)
  }
  return value
}

function bytesValue(path: string, value: unknown): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new TypeError(`alloc takes a Uint8Array for ${path}`)
  return value
}

// ---------------------------------------------------------------------------------------------
// Struct classes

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

/** Resolve the layout of a new view of the outermost struct, and keep it on the view */
function initView(sp: StructPlan, view: View, exact: boolean): void {
  const space = byteLengthOf(view)
  if (!sp.needsState) {
    const size = sp.fixedSize!
    if (size > space) throwTooShort("The struct", size, space)
    if (exact && size !== space) throwLeftOver(size, space)
    view[LENGTH] = size
    return
  }
  const frame = resolve(sp, newCtx(view[DATAVIEW]), view[OFFSET], space, exact, undefined)
  view[LENGTH] = frame.size
  view[STATE] = frame
}

/** The class of the outermost struct of a definition */
function rootClass(sp: StructPlan): abstract new (...args: never[]) => Struct {
  return class extends Struct {
    constructor(source: StructSource) {
      super(regionOf(source))
      initView(sp, this as unknown as View, true)
    }

    static prefix(source: StructSource): unknown {
      const region = new Struct(regionOf(source)) as unknown as View
      const view = new (viewMaker<View>(this))(region[DATAVIEW], region[OFFSET], region[LENGTH])
      initView(sp, view, false)
      return view
    }

    static override alloc(...args: unknown[]): never {
      const values = (args[0] ?? {}) as Values
      if (typeof values !== "object" || values === null) {
        throw new TypeError("alloc takes an object of values, by member name")
      }
      const frame = resolve(sp, newCtx(undefined), 0, Infinity, false, values)
      const buffer = new ArrayBuffer(frame.size)
      writeLayout(sp, frame, new DataView(buffer), 0)
      const view = new (this as unknown as new (source: StructSource) => object)(buffer)
      if (hasConstants(sp)) writeConstants(view as View, sp)
      assign(sp, view as View, values)
      return view as never
    }
  }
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
        // A static field given, or one alloc solved for; or a field it solved for a size that reads it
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

/**
 * Set the members `values` gives. Static fields are written with the layout, except those of
 * arrays' items, which are written here.
 */
function assign(sp: StructPlan, view: View, values: Values): void {
  for (const name of Object.keys(values)) {
    const e = sp.byName.get(name)
    if (e === undefined) throw new TypeError(`alloc: ${name} is not a member`)
    const value = values[name]
    if (value === undefined) continue
    if (e.role === "static") {
      // Written with the layout unless the view is an item's, or has no frame to keep it
      const frame = view[STATE]
      if (frame === undefined || frame.shared) {
        e.scalar!.encode(view[DATAVIEW], view[OFFSET] + offsetIn(view, e), value)
      }
      continue
    }
    const target = view as unknown as Record<string, unknown>
    switch (e.kind) {
      case "scalar":
        if (e.role !== "field") {
          throw new TypeError(
            `alloc takes no value for ${e.path}: ${e.role === "const" ? "alloc writes the constant" : "update writes it, once the rest is filled in"}`,
          )
        }
        target[name] = value
        break
      case "bytes": {
        const bytes = target[name] as Uint8Array
        const source = bytesValue(e.path, value)
        if (source.length !== bytes.length) {
          throw new RangeError(
            `${e.path} is ${bytes.length} bytes, but alloc was given ${source.length}`,
          )
        }
        bytes.set(source)
        break
      }
      case "codec":
        target[name] = value
        break
      case "struct": {
        if (typeof value !== "object" || value === null) {
          throw new TypeError(`alloc takes an object of values for ${e.path}`)
        }
        const nested = target[name] as View
        const plan = viewPlanOf(nested)
        if (plan !== undefined) assign(plan, nested, value as Values)
        else Object.assign(nested, value)
        break
      }
      case "array":
        assignItems(e, target[name] as Items, itemValues(e.path, value))
        break
    }
  }
}

/** An array, as `alloc`, `check`, and `update` use one */
interface Items {
  readonly length: number
  item(index: number): unknown
  set(source: ArrayLike<unknown>): undefined
}

/** Set an array's items to the values `alloc` was given: as many as it holds */
function assignItems(e: Entry, items: Items, values: ArrayLike<unknown>): void {
  if (values.length !== items.length) {
    throw new RangeError(
      `${e.path} has ${items.length} items, but alloc was given ${values.length}`,
    )
  }
  const plan = itemPlanOf(e)
  if (plan === undefined && !isStructClass(e.itemKey)) {
    items.set(Array.from(values))
    return
  }
  for (let i = 0; i < values.length; i++) {
    const value = values[i]
    if (value === undefined) continue
    if (typeof value !== "object" || value === null) {
      throw new TypeError(`alloc takes an object of values for each item of ${e.path}`)
    }
    const item = items.item(i) as View
    if (plan !== undefined) assign(plan, item, value as Values)
    else Object.assign(item, value)
  }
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
      const constMaker = e.constMaker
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
 * The layout information of a struct class: its own from a combinator; for a class from
 * `defineStruct`, its registered information with the size `BYTE_LENGTH` gives if it declares one
 *
 * @throws {TypeError} If it is neither, and declares no `BYTE_LENGTH`
 */
function classInfo(type: object): StructInfo {
  const plan = classPlanOf(type)
  if (plan !== undefined) return plan.info
  let info = legacyInfos.get(type)
  if (info === undefined) {
    const base = registeredInfoOf(type)
    const declared = staticByteLength(type)
    if (base === undefined && declared === undefined) {
      throw new TypeError(
        "A struct class as a member must be from a combinator or defineStruct, or have a static BYTE_LENGTH",
      )
    }
    const byteLength = declared ?? base?.byteLength
    info = Object.freeze({
      kind: "struct",
      rules: "defineStruct",
      members: base?.members ?? Object.freeze([]),
      byteLength,
      minByteLength: byteLength ?? base?.minByteLength ?? 0,
      alignment: 1,
    })
    legacyInfos.set(type, info)
  }
  return info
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
    "Expected a type, such as le.u16, le.bytes(...), or a struct class; a scope's member has layout information once its struct is made",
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
  return e.child ?? classPlanOf(e.itemKey)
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
  for (const e of present) if (!e.hasSpan) write(view, e)
  // A constraint whose span covers another's bytes is written after it
  const pending = present.filter((e) => e.hasSpan)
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
