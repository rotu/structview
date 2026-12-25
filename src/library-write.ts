/**
 * @file Making a struct, and what its fields should hold: `allocate` gives the bytes of a new one
 *   from what its fields hold; `check` says which fields do not hold what they should, and `update`
 *   writes those whose value is fixed, or given by a struct's `onFinish` hook.
 */

import { structBytes, type Struct } from "./core.ts"
import {
  atMost,
  exactly,
  fieldFrame,
  frameOf,
  isList,
  itemsIn,
  NeedsBytes,
  placeIn,
  type Filling,
  type Frame,
  type Part,
} from "./library-frame.ts"
import {
  arranged,
  expectsSomething,
  type BasicPlan,
  type Entry,
  type ListPlan,
  type Plan,
  type StructPlan,
} from "./library-plan.ts"
import { frameOfView, viewsOf } from "./library-shapes.ts"
import { endOf, itemsOf } from "./library-step.ts"
import { holds, readValue, writeValue } from "./library-values.ts"

/**
 * The bytes of a new struct, array or sequence that holds `values`, and fixed values. What they
 * leave out is 0. It is the same walk as reading, so it reads what the layout depends on from the
 * bytes that it is making.
 *
 * @param size Its size, which one that takes the space it is given needs
 */
export function allocate(
  plan: StructPlan | ListPlan,
  values: unknown,
  size?: number,
): Uint8Array<ArrayBuffer> {
  const filling: Filling = { values, path: "", items: new Map() }
  const space = size === undefined ? atMost(Infinity) : exactly(size)
  // There is no telling how many bytes it takes before it is made, so it starts again with more
  for (let count = size ?? 256; ;) {
    const bytes = new Uint8Array(count)
    try {
      const { byteLength } = frameOf(plan, new DataView(bytes.buffer), 0, space, filling)
      if (size !== undefined && byteLength !== size) {
        throw new RangeError(`${plan.path} is ${byteLength} bytes, not ${size}`)
      }
      if (byteLength <= count) return bytes.slice(0, byteLength)
      const all = new Uint8Array(byteLength)
      all.set(bytes)
      return all
    } catch (error) {
      if (!(error instanceof NeedsBytes)) throw error
      count = Math.max(error.count, 2 * count)
    }
  }
}

/** As `allocate`, with what `onFinish` hooks give too */
export function encodeAll(
  plan: StructPlan | ListPlan,
  values: unknown,
  size?: number,
): Uint8Array<ArrayBuffer> {
  let given = values
  let sized = plan
  if (plan.kind !== "struct" && size === undefined) {
    // It is as long as what it is made from, if nothing else says how long it is
    const isOpen = plan.length === undefined && !(plan.kind === "sequence" && plan.onNext)
    given = itemsIn({ values, path: "", items: new Map() })
    if (isOpen) sized = arranged(plan, { length: (given as unknown[]).length })
  }
  const bytes = allocate(sized, given, size)
  complete(frameOf(sized, new DataView(bytes.buffer), 0, exactly(bytes.length)), "")
  return bytes
}

/** The value of what is at a frame, which nothing that happens to its bytes changes */
export function readAll(frame: Frame): unknown {
  const { dataView, byteOffset } = frame
  const valueOf = (plan: Plan, { at, size, frame: inner }: Part) =>
    plan.kind === "basic" ? readValue(plan.type, dataView, byteOffset + at, size) : readAll(inner!)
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
 * written. If what it writes changes the layout, that of `view` stays: view the bytes again.
 *
 * @returns `view`
 * @throws {TypeError} As `check` does, or if a hook gives what is not a field
 */
export function update<V extends Struct>(view: V): V {
  complete(frameOfView(view), "")
  return view
}

/** A field, or an item, with its value in the bytes */
interface Place {
  readonly plan: BasicPlan
  /** The field, if it is one */
  readonly entry: Entry | undefined
  readonly path: string
  readonly place: DataView
}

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
        const at = placeIn(frame.dataView, frame.byteOffset + part.at, part.size)
        place({ plan: item, entry: undefined, path, place: at })
      }
    }
    return
  }
  for (const entry of frame.plan.entries) {
    const part = frame.parts[entry.index]
    const path = prefix + entry.name
    if (part === undefined) continue
    if (entry.plan.kind === "basic") {
      const at = placeIn(frame.dataView, frame.byteOffset + part.at, part.size)
      place({ plan: entry.plan, entry, path, place: at })
    } else if (entry.plan.expects) inner(fieldFrame(frame, entry, part), `${path}.`)
  }
}

function checkFrame(frame: Frame, prefix: string, failing: string[]): void {
  const finished = finishedBy(frame)
  const place = (p: Place) => {
    const { type, fixed } = p.plan
    const isIn = (value: unknown) => value !== undefined && holds(type, p.place, value, p.path)
    // Nothing is right for one that a hook gives `undefined` for
    const isFinished = !finished.has(p.entry) || isIn(finished.get(p.entry))
    if (!((fixed === undefined || isIn(fixed)) && isFinished)) failing.push(p.path)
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

/** Write the fixed values, and what `onFinish` hooks give */
function complete(frame: Frame, prefix: string): void {
  const fields: Place[] = []
  const place = (p: Place) => {
    const { type, fixed } = p.plan
    if (fixed !== undefined) writeValue(type, p.place, fixed, p.path)
    else if (p.entry !== undefined) fields.push(p)
  }
  // What is in a struct of its own comes first: it cannot depend on what is outside
  eachPlace(frame, prefix, place, (f, path) => complete(f, path))
  const finished = finishedBy(frame)
  for (const { entry, plan, path, place: at } of fields) {
    const value = finished.get(entry)
    if (value === undefined) continue
    writeValue(plan.type, at, value, path)
  }
}

/** What a struct's `onFinish` hook says that fields should hold */
function finishedBy(frame: Frame): ReadonlyMap<Entry | undefined, unknown> {
  const finished = new Map<Entry | undefined, unknown>()
  const { plan } = frame
  if (plan.kind !== "struct" || plan.onFinish === undefined) return finished
  const { name, run } = plan.onFinish
  const view = viewsOf(plan).make(frame)
  const values = run(view, structBytes(view))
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
