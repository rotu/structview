/**
 * @file Making a struct, and what its fields should hold: `allocate` gives the bytes of a new one
 *   from its params; `check` says which fields do not hold what they should, and `update` writes
 *   those whose value is fixed, or given by a struct's `onFinish` hook.
 */

import type { Struct } from "./core.ts"
import {
  callerScope,
  frameOf,
  itemSpace,
  itemStart,
  memberFrame,
  SPACE,
  sizeIn,
  sizeOf,
  startIn,
  type BasicPlan,
  type Draft,
  type Entry,
  type Frame,
  type Scope,
  type StructPlan,
  type Write,
} from "./library-plan.ts"
import type { Allocated } from "./library-interpret.ts"
import { frameOfView, viewOfFrame } from "./library-shapes.ts"
import { encodeExactly, encodeValue, sameBytes } from "./library-values.ts"

/** The bytes of a new struct, with what it is made from and fixed values written, and the rest 0 */
export function allocate(plan: StructPlan, params: object = {}): Allocated {
  const own: Record<string, unknown> = { ...params }
  /** What a struct around it would give */
  const vars: Record<string, unknown> = {}
  let space = Infinity
  for (const { name, from } of plan.vars) {
    if (from === "space") {
      if (own[name] === undefined) throw new TypeError(`${plan.path} needs ${name}`)
      space = sizeOf(own[name], `The ${name} of ${plan.path}`)
      delete own[name]
    } else if (from === "context" && own[name] !== undefined) {
      vars[name] = own[name]
      delete own[name]
    }
  }
  const outer = callerScope(plan, vars)
  const { byteLength, writes } = layOut(plan, own, space, outer)
  if (space !== Infinity && byteLength !== space) {
    throw new RangeError(`${plan.path} is ${byteLength} bytes, but its ${SPACE} is ${space}`)
  }
  const bytes = new Uint8Array(byteLength)
  for (const { entry, type, start, size, value } of writes) {
    bytes.set(encodeExactly(type, value, size, entry.path), start)
  }
  if (plan.expects) {
    complete(frameOf(plan, new DataView(bytes.buffer), 0, byteLength, outer), "", false)
  }
  return { bytes, vars }
}

/** What is placed the first time round, before anything is */
const NOTHING: Pick<Draft, "writes" | "end"> = { writes: [], end: 0 }

/** Zeros after what is placed, for a hook to read what it has found the place of, but not yet put */
const SPARE = 1 << 16

/**
 * Work out where everything in a new struct is: the same walk as for reading, but with what is
 * given in place of bytes that are not there yet.
 *
 * An `onLayout` hook can read those, so it may take a few rounds. In each, hooks read what the
 * round before placed, and 0 for the rest. A hook that knows where one part is finds its length
 * there in the next round, and so where the part after it is, until everything stays where it was.
 */
function layOut(
  plan: StructPlan,
  params: object,
  space: number,
  outer: Scope,
): { readonly byteLength: number; readonly writes: readonly Write[] } {
  let before = NOTHING
  for (let round = 1; ; round++) {
    let known: DataView | undefined
    const last = before
    const draft: Draft = {
      writes: [],
      end: 0,
      known: () => (known ??= bytesOf(last, space)),
    }
    let byteLength: number | undefined
    let error: unknown
    try {
      ;({ byteLength } = frameOf(plan, EMPTY, 0, space, outer, { params, draft }))
    } catch (e) {
      // Perhaps only since a hook read what was not in its place yet: see if the next one differs
      error = e
    }
    // No hook read anything, or they would read the same again
    if (known === undefined || isSameDraft(before, draft)) {
      if (byteLength === undefined) throw error
      return { byteLength, writes: draft.writes }
    }
    // Each round finds the place of one more part, at least
    if (draft.writes.length + 2 < round) {
      throw new TypeError(
        `The layout of ${plan.path} depends on itself: its hooks read what they give the place of`,
        { cause: error },
      )
    }
    before = draft
  }
}

const EMPTY = new DataView(new ArrayBuffer(0))

/** The bytes of a struct that is being made, as far as they are known */
function bytesOf({ writes, end }: Pick<Draft, "writes" | "end">, space: number): DataView {
  const bytes = new Uint8Array(space === Infinity ? end + SPARE : space)
  for (const { entry, type, start, size, value } of writes) {
    if (bytes.length < start + size) continue
    try {
      bytes.set(encodeExactly(type, value, size, entry.path), start)
    } catch (e) {
      // Its place may not have its size yet
      if (entry.constSize !== undefined) throw e
    }
  }
  return new DataView(bytes.buffer)
}

function isSameDraft(a: Pick<Draft, "writes" | "end">, b: Draft): boolean {
  return (
    a.end === b.end &&
    a.writes.length === b.writes.length &&
    a.writes.every(({ entry, start, size }, i) => {
      const other = b.writes[i]!
      return entry === other.entry && start === other.start && size === other.size
    })
  )
}

/**
 * Which fields do not hold what they should, by path: `["points.0.kind", "sum"]`
 *
 * @throws {TypeError} If `view` is not one that `bind` makes, or is a struct written in place in
 *   another, whose fields can depend on that one's
 */
export function check(view: Struct): string[] {
  const failing: string[] = []
  checkFrame(rootOf(view), "", failing)
  return failing
}

/**
 * Write every field whose value is fixed, or given by the `onFinish` hook of the struct it is in:
 * that of a struct in another first. A hook runs until what it gives stays the same, so one of the
 * fields it gives can depend on another. One that the layout reads is left as it is, for `check` to
 * report.
 *
 * @returns `view`
 * @throws {TypeError} As `check` does, or if what a hook gives depends on itself, or is for what is
 *   not a field
 */
export function update<V extends Struct>(view: V): V {
  complete(rootOf(view), "", true)
  return view
}

function rootOf(view: Struct): Frame {
  const frame = frameOfView(view)
  if (frame.plan.kind === "struct" && !frame.plan.root) {
    throw new TypeError(`${frame.plan.path} is a part of a struct: use the whole of that`)
  }
  return frame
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
 * @param place Is given each field and item of a basic type, those of structs written in place too
 * @param inner Is given each struct and array that has a scope of its own, or items, if something
 *   in it should hold some value
 */
function eachPlace(
  frame: Frame,
  prefix: string,
  place: (place: Place) => void,
  inner: (frame: Frame, prefix: string) => void,
): void {
  const { plan, dataView } = frame
  if (plan.kind === "array") {
    const { item } = plan
    if (!plan.expects) return
    for (let i = 0; i < frame.count; i++) {
      const path = `${prefix}${i}`
      const start = itemStart(frame, i)
      if (item.kind === "basic") {
        const bytes = bytesAt(frame, start, item.fixedSize!)
        place({ plan: item, entry: undefined, path, bytes })
      } else {
        inner(frameOf(item, dataView, start, itemSpace(frame, i), frame.scope), `${path}.`)
      }
    }
    return
  }
  for (const entry of plan.entries) {
    const size = sizeIn(frame, entry)
    const path = prefix + entry.name
    if (size < 0) continue
    if (entry.plan.kind === "basic") {
      place({ plan: entry.plan, entry, path, bytes: bytesAt(frame, startIn(frame, entry), size) })
    } else if (entry.plan.kind === "struct" && !entry.plan.root) {
      eachPlace(memberFrame(frame, entry), `${path}.`, place, inner)
    } else if (entry.plan.expects) {
      inner(memberFrame(frame, entry), `${path}.`)
    }
  }
}

/** The bytes of the value that a place always has, if it has one */
function fixedBytes({ plan: { type, fixed }, path, bytes }: Place): Uint8Array | undefined {
  return fixed && (fixed.bytes ?? encodeExactly(type, fixed.value, bytes.length, path))
}

function checkFrame(frame: Frame, prefix: string, failing: string[]): void {
  const finished = finishedBy(frame)
  const place = (p: Place) => {
    const fixed = fixedBytes(p)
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
    const fixed = fixedBytes(p)
    if (fixed !== undefined) p.bytes.set(fixed)
    else if (p.entry !== undefined) fields.push(p)
  }
  // What is in a struct of its own comes first: it cannot depend on what is outside
  eachPlace(frame, prefix, place, (f, path) => complete(f, path, all))
  if (!all) return
  for (let round = 0; ; round++) {
    const finished = finishedBy(frame)
    // Not one that the layout reads: that is settled
    const wrong = fields
      .filter(({ entry }) => entry!.holds === undefined && finished.has(entry))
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
  const add = ({ entries, path }: StructPlan, values: unknown) => {
    if (typeof values !== "object" || values === null) {
      throw new TypeError(`The hook ${name} must give an object for ${path}, not ${String(values)}`)
    }
    for (const [key, value] of Object.entries(values)) {
      const entry = entries.find((e) => e.name === key)
      if (entry?.plan.kind === "basic") finished.set(entry, value)
      else if (entry?.plan.kind === "struct" && !entry.plan.root) add(entry.plan, value)
      else {
        throw new TypeError(`The hook ${name} gives ${key}, which is not a value in ${path}`)
      }
    }
  }
  add(plan, run(viewOfFrame(frame), bytesAt(frame, frame.byteOffset, frame.byteLength)))
  return finished
}
