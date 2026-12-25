/**
 * @file Making a struct, and what its fields should hold: `allocate` gives the bytes of a new one
 *   from its params; `check` says which fields do not hold what they should, and `update` writes
 *   those whose value is fixed, or given by a struct's `onFinish` hook.
 */

import type { Struct } from "./core.ts"
import {
  exactly,
  fieldFrame,
  frameOf,
  isList,
  type Filling,
  type Frame,
  type Part,
} from "./library-frame.ts"
import {
  arranged,
  expectsSomething,
  takesParams,
  type BasicPlan,
  type Entry,
  type ListPlan,
  type Plan,
  type StructPlan,
} from "./library-plan.ts"
import { frameOfView, viewsOf } from "./library-shapes.ts"
import { endOf, itemsOf } from "./library-step.ts"
import { encodeValue, sameBytes } from "./library-values.ts"

/**
 * The bytes of a new struct, with what it is made from and fixed values written, and the rest 0
 *
 * @param size Its size, which one that takes the space it is given needs
 */
export function allocate(
  plan: StructPlan | ListPlan,
  params: unknown = {},
  size = Infinity,
): Uint8Array<ArrayBuffer> {
  const writes: Filling["writes"] = []
  const space = { size, exact: size !== Infinity }
  const { byteLength } = frameOf(plan, NO_BYTES, 0, space, { params, writes })
  if (size !== Infinity && byteLength !== size) {
    throw new RangeError(`${plan.path} is ${byteLength} bytes, not ${size}`)
  }
  const bytes = new Uint8Array(byteLength)
  for (const write of writes) bytes.set(write.bytes, write.start)
  if (plan.expects) {
    complete(frameOf(plan, new DataView(bytes.buffer), 0, exactly(byteLength)), "", false)
  }
  return bytes
}

/**
 * The bytes of a new struct, array or sequence that holds `values`, and what `update` writes. What
 * they leave out is 0.
 */
export function encodeAll(
  plan: StructPlan | ListPlan,
  values: unknown,
  size?: number,
): Uint8Array<ArrayBuffer> {
  const params = paramsOf(plan, values, "")
  let sized = plan
  if (plan.kind !== "struct" && size === undefined) {
    // It is as long as what it is made from, if nothing else says how long it is
    const isOpen = plan.length === undefined && !(plan.kind === "sequence" && plan.onNext)
    if (isOpen) sized = arranged(plan, { length: [...(values as Iterable<unknown>)].length })
  }
  const bytes = allocate(sized, params, size)
  const frame = frameOf(sized, new DataView(bytes.buffer), 0, exactly(bytes.length))
  writeAll(frame, values, "")
  complete(frame, "", true)
  return bytes
}

const whatIs = (path: string) => (path === "" ? "The value" : path)

function membersOf(values: unknown, path: string): { readonly [name: string]: unknown } {
  if (typeof values === "object" && values !== null) return values as { [name: string]: unknown }
  throw new TypeError(`${whatIs(path)} must be an object`)
}
function itemsIn(values: unknown, path: string): unknown[] {
  if (typeof (values as Partial<Iterable<unknown>>)?.[Symbol.iterator] === "function") {
    if (typeof values !== "string") return [...(values as Iterable<unknown>)]
  }
  throw new TypeError(`${whatIs(path)} must be an array`)
}
const inside = (path: string, key: string | number) => (path === "" ? `${key}` : `${path}.${key}`)

/** What `allocate` takes of the values that something is to hold: those that its layout needs */
function paramsOf(plan: Plan, values: unknown, path: string): unknown {
  if (plan.kind === "basic") return values
  if (plan.kind !== "struct") {
    return itemsIn(values, path).map((value, i) => paramsOf(plan.item, value, inside(path, i)))
  }
  const members = membersOf(values, path)
  const params: [string, unknown][] = []
  for (const entry of plan.entries) {
    const value = members[entry.name]
    if (value === undefined || !takesParams(entry)) continue
    params.push([entry.name, paramsOf(entry.plan, value, inside(path, entry.name))])
  }
  return Object.fromEntries(params)
}

/** Write what is not written yet: neither what the layout needs, nor fixed values */
function writeAll(frame: Frame, values: unknown, path: string): void {
  const put = (plan: Plan, { at, size, frame: inner }: Part, value: unknown, where: string) => {
    if (plan.kind !== "basic") writeAll(inner!, value, where)
    else if (plan.fixed === undefined) {
      bytesAt(frame, frame.byteOffset + at, size).set(encodeValue(plan.type, value, size, where))
    }
  }
  if (isList(frame)) {
    const items = itemsIn(values, path)
    const parts = [...itemsOf(frame)]
    if (parts.length !== items.length) {
      throw new RangeError(
        `${whatIs(path)} has ${items.length} items, but there are ${parts.length} in its place`,
      )
    }
    for (const [i, part] of parts.entries()) put(frame.plan.item, part, items[i], inside(path, i))
    return
  }
  const { entries } = frame.plan
  const members = membersOf(values, path)
  for (const name of Object.keys(members)) {
    if (entries.some((e) => e.name === name)) continue
    throw new TypeError(`${inside(path, name)} is not a member of the struct`)
  }
  for (const entry of entries) {
    const value = members[entry.name]
    if (value === undefined || entry.isStatic) continue
    const where = inside(path, entry.name)
    const part = frame.parts[entry.index]
    if (part === undefined) throw new RangeError(`${where} is not in this struct`)
    const { at, size } = part
    const inner = entry.plan.kind === "basic" ? undefined : fieldFrame(frame, entry, part)
    put(entry.plan, { at, size, frame: inner }, value, where)
  }
}

/** The value of what is at a frame, which nothing that happens to its bytes changes */
export function readAll(frame: Frame): unknown {
  const { dataView, byteOffset } = frame
  const valueOf = (plan: Plan, { at, size, frame: inner }: Part) =>
    plan.kind === "basic" ? plan.type.read!(dataView, byteOffset + at, size) : readAll(inner!)
  if (isList(frame)) return Array.from(itemsOf(frame), (part) => valueOf(frame.plan.item, part))
  return Object.fromEntries(
    frame.plan.entries.map((entry) => {
      const part = frame.parts[entry.index]
      if (part === undefined) return [entry.name, undefined]
      if (entry.plan.kind === "basic") return [entry.name, valueOf(entry.plan, part)]
      return [entry.name, readAll(fieldFrame(frame, entry, part))]
    }),
  )
}

/** What a struct that is being made has: everything is read from what it is made from */
const NO_BYTES = new DataView(new ArrayBuffer(0))

/**
 * Which fields do not hold what they should, by path: `["points.0.kind", "sum"]`
 *
 * @throws {TypeError} If `view` is not one that `bind` makes
 */
export function check(view: Struct): string[] {
  const failing: string[] = []
  checkFrame(frameOfView(view), "", failing)
  return failing
}

/**
 * Write every field whose value is fixed, or given by the `onFinish` hook of the struct it is in:
 * that of a struct in another first. A hook sees the struct as it is before anything it gives is
 * written. A field that is read-only is left as it is, for `check` to report.
 *
 * @returns `view`
 * @throws {TypeError} As `check` does, or if a hook gives what is not a field
 */
export function update<V extends Struct>(view: V): V {
  complete(frameOfView(view), "", true)
  return view
}

/** A field, or an item, with its value in the bytes */
interface Place {
  readonly plan: BasicPlan
  /** The field, if it is one */
  readonly entry: Entry | undefined
  readonly path: string
  readonly bytes: Uint8Array
}

const bytesAt = ({ dataView }: Frame, start: number, size: number) =>
  new Uint8Array(dataView.buffer, dataView.byteOffset + start, size)

/**
 * Go through what is in a struct or an array, in order
 *
 * @param place Is given each field and item of a basic type
 * @param inner Is given each struct and array, if something in it should hold some value
 */
function eachPlace(
  frame: Frame,
  prefix: string,
  place: (place: Place) => void,
  inner: (frame: Frame, prefix: string) => void,
): void {
  if (isList(frame)) {
    const { item } = frame.plan
    if (!expectsSomething(item)) return
    let i = 0
    for (const part of itemsOf(frame)) {
      const path = `${prefix}${i++}`
      if (item.kind !== "basic") inner(part.frame!, `${path}.`)
      else {
        const bytes = bytesAt(frame, frame.byteOffset + part.at, part.size)
        place({ plan: item, entry: undefined, path, bytes })
      }
    }
    return
  }
  for (const entry of frame.plan.entries) {
    const part = frame.parts[entry.index]
    const path = prefix + entry.name
    if (part === undefined) continue
    if (entry.plan.kind === "basic") {
      const bytes = bytesAt(frame, frame.byteOffset + part.at, part.size)
      place({ plan: entry.plan, entry, path, bytes })
    } else if (entry.plan.expects) inner(fieldFrame(frame, entry, part), `${path}.`)
  }
}

function checkFrame(frame: Frame, prefix: string, failing: string[]): void {
  const finished = finishedBy(frame)
  const place = (p: Place) => {
    const { fixed } = p.plan
    const isFixed = fixed === undefined || sameBytes(fixed, p.bytes)
    const isFinished = !finished.has(p.entry) || holds(p, finished.get(p.entry))
    if (!(isFixed && isFinished)) failing.push(p.path)
  }
  // If its library says both how many items a sequence has and its size, those should agree. One
  // that its hook ends says itself what is not part of it.
  if (
    isList(frame) &&
    frame.plan.kind === "sequence" &&
    frame.plan.length !== undefined &&
    frame.plan.onNext === undefined
  ) {
    if (endOf(frame) !== frame.byteLength) failing.push(prefix.slice(0, -1))
  }
  eachPlace(frame, prefix, place, (f, path) => checkFrame(f, path, failing))
}

/** Whether a field holds what a hook gives for it: nothing is right if that is `undefined` */
function holds({ plan, path, bytes }: Place, value: unknown): boolean {
  return value !== undefined && sameBytes(encodeValue(plan.type, value, bytes.length, path), bytes)
}

/** @param all Whether to write what hooks give, or only the fixed values */
function complete(frame: Frame, prefix: string, all: boolean): void {
  const fields: Place[] = []
  const place = (p: Place) => {
    const { fixed } = p.plan
    if (fixed !== undefined) p.bytes.set(fixed)
    else if (p.entry !== undefined) fields.push(p)
  }
  // What is in a struct of its own comes first: it cannot depend on what is outside
  eachPlace(frame, prefix, place, (f, path) => complete(f, path, all))
  if (!all) return
  const finished = finishedBy(frame)
  for (const { entry, plan, path, bytes } of fields) {
    const value = finished.get(entry)
    // Not one that was decided when the struct was made
    if (value === undefined || entry!.isStatic) continue
    bytes.set(encodeValue(plan.type, value, bytes.length, path))
  }
}

/** What a struct's `onFinish` hook says that fields should hold */
function finishedBy(frame: Frame): ReadonlyMap<Entry | undefined, unknown> {
  const finished = new Map<Entry | undefined, unknown>()
  const { plan } = frame
  if (plan.kind !== "struct" || plan.onFinish === undefined) return finished
  const { name, run } = plan.onFinish
  const values = run(viewsOf(plan).make(frame), bytesAt(frame, frame.byteOffset, frame.byteLength))
  if (typeof values !== "object" || values === null) {
    throw new TypeError(
      `The hook ${name} must give an object for ${plan.path}, not ${String(values)}`,
    )
  }
  for (const [key, value] of Object.entries(values)) {
    const entry = plan.entries.find((e) => e.name === key)
    if (entry?.plan.kind !== "basic") {
      throw new TypeError(`The hook ${name} gives ${key}, which is not a value in ${plan.path}`)
    }
    finished.set(entry, value)
  }
  return finished
}
