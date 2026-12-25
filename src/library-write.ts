/**
 * @file Making a struct, and what its fields should hold: `allocate` gives the bytes of a new one
 *   from its params; `check` says which fields do not hold what they should, and `update` writes
 *   those whose value is fixed, or given by a struct's `onFinish` hook.
 */

import type { Struct } from "./core.ts"
import {
  countOf,
  exactly,
  fieldFrame,
  frameOf,
  itemFrame,
  itemStart,
  type Filling,
  type ArrayFrame,
  type Frame,
  type ListFrame,
} from "./library-frame.ts"
import type { BasicPlan, Entry, StructPlan } from "./library-plan.ts"
import { frameOfView, viewsOf } from "./library-shapes.ts"
import { encodeValue, sameBytes } from "./library-values.ts"

/**
 * The bytes of a new struct, with what it is made from and fixed values written, and the rest 0
 *
 * @param size Its size, which one that takes the space it is given needs
 */
export function allocate(
  plan: StructPlan,
  params: object = {},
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
 * that of a struct in another first. A hook runs until what it gives stays the same, so one of the
 * fields it gives can depend on another. One that is read-only is left as it is, for `check` to
 * report.
 *
 * @returns `view`
 * @throws {TypeError} As `check` does, or if what a hook gives depends on itself, or is for what is
 *   not a field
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
    const { item, expects } = frame.plan
    for (let i = 0; expects && i < countOf(frame); i++) {
      const path = `${prefix}${i}`
      if (item.kind !== "basic") inner(itemFrame(frame, i), `${path}.`)
      else {
        const bytes = bytesAt(frame, itemStart(frame as ArrayFrame, i), item.fixedSize!)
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

const isList = (frame: Frame): frame is ListFrame => frame.plan.kind !== "struct"

function checkFrame(frame: Frame, prefix: string, failing: string[]): void {
  const finished = finishedBy(frame)
  const place = (p: Place) => {
    const { fixed } = p.plan
    const isFixed = fixed === undefined || sameBytes(fixed, p.bytes)
    const isFinished = !finished.has(p.entry) || holds(p, finished.get(p.entry))
    if (!(isFixed && isFinished)) failing.push(p.path)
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
  for (let round = 0; ; round++) {
    const finished = finishedBy(frame)
    // Not one that was decided when the struct was made
    const wrong = fields
      .filter(({ entry }) => !entry!.isStatic && finished.has(entry))
      .filter((p) => finished.get(p.entry) !== undefined && !holds(p, finished.get(p.entry)))
    if (wrong.length === 0) return
    // Each round settles one more of those that depend on one another, at least
    if (finished.size <= round) {
      const { onFinish } = frame.plan as StructPlan
      throw new TypeError(
        `The hook ${onFinish!.name} gives another value for ${wrong[0]!.path} each time, so that depends on itself`,
      )
    }
    for (const p of wrong) {
      p.bytes.set(encodeValue(p.plan.type, finished.get(p.entry), p.bytes.length, p.path))
    }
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
