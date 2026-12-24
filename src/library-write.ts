/**
 * @file Making a struct, and what its fields should hold: `allocate` gives the bytes of a new one
 *   from its params; `check` says which fields do not hold what they should, and `update` writes
 *   those whose value is fixed or worked out.
 */

import type { Struct } from "./core.ts"
import {
  frameOf,
  itemSpace,
  itemStart,
  memberFrame,
  sizeIn,
  sizeOf,
  startIn,
  type ArrayPlan,
  type BasicPlan,
  type Entry,
  type Frame,
  type StructPlan,
  type Write,
} from "./library-plan.ts"
import { frameOfView } from "./library-shapes.ts"
import { encodeExactly, encodeValue, sameBytes } from "./library-values.ts"

const NOTHING = new DataView(new ArrayBuffer(0))

/** The bytes of a new struct, with what it is made from and fixed values written, and the rest 0 */
export function allocate(plan: StructPlan, params: object = {}): Uint8Array<ArrayBuffer> {
  const own: Record<string, unknown> = { ...params }
  const spaceName = plan.vars.find((v) => v.from === "space")?.path
  let space = Infinity
  if (spaceName !== undefined) {
    if (own[spaceName] === undefined) throw new TypeError(`${plan.path} needs ${spaceName}`)
    space = sizeOf(own[spaceName], `The ${spaceName} of ${plan.path}`)
    delete own[spaceName]
  }
  // The same walk as for reading, but with what is given in place of bytes that are not there yet
  const writes: Write[] = []
  const filling = { params: own, writes }
  const { byteLength } = frameOf(plan, NOTHING, 0, space, [], filling)
  if (spaceName !== undefined && byteLength !== space) {
    throw new RangeError(`${plan.path} is ${byteLength} bytes, but it is given ${space}`)
  }
  const bytes = new Uint8Array(byteLength)
  for (const { entry, type, start, size, value } of writes) {
    bytes.set(encodeExactly(type, value, size, entry.path), start)
  }
  if (plan.expects) {
    complete(frameOf(plan, new DataView(bytes.buffer), 0, byteLength, []), "", false)
  }
  return bytes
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
 * Write every field whose value is fixed or worked out from others, once those are written: a
 * checksum of a checksum comes after it
 *
 * @returns `view`
 * @throws {TypeError} As `check` does, or if a field's value is worked out from itself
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

/** A field, or an item, that should hold something */
interface Place {
  readonly plan: BasicPlan
  /** The field, if it is one */
  readonly entry: Entry | undefined
  readonly root: Frame
  readonly path: string
  readonly start: number
  readonly size: number
}

/**
 * Go through what should hold something, in order
 *
 * @param place Is given each field and item of a basic type, those of structs written in place too
 * @param inner Is given each struct and array that has a scope of its own, or items
 */
function eachPlace(
  frame: Frame,
  root: Frame,
  prefix: string,
  place: (place: Place) => void,
  inner: (frame: Frame, prefix: string) => void,
): void {
  const { plan, dataView } = frame
  if (!plan.expects) return
  if (plan.kind === "array") {
    const { item } = plan
    for (let i = 0; i < frame.count; i++) {
      const path = `${prefix}${i}`
      const start = itemStart(frame, i)
      if (item.kind === "basic") {
        place({ plan: item, entry: undefined, root, path, start, size: item.fixedSize! })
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
      if (entry.plan.expects.length === 0) continue
      place({ plan: entry.plan, entry, root, path, start: startIn(frame, entry), size })
    } else if (entry.plan.expects) {
      const member = memberFrame(frame, entry)
      if (hasOwnRoot(entry.plan)) inner(member, `${path}.`)
      else eachPlace(member, root, `${path}.`, place, inner)
    }
  }
}

const hasOwnRoot = (plan: StructPlan | ArrayPlan) => plan.kind === "array" || plan.root

const bytesAt = ({ dataView }: Frame, start: number, size: number) =>
  new Uint8Array(dataView.buffer, dataView.byteOffset + start, size)

/** The bytes a place should hold, if its type gives them */
function expectedBytes({ plan, entry, root, path, size }: Place): Uint8Array | undefined {
  for (const { fixed, value } of plan.expects) {
    if (fixed !== undefined) return fixed.bytes ?? encodeExactly(plan.type, fixed.value, size, path)
    if (value !== undefined) {
      const args = (entry?.given ?? []).map((g) => g.get(root))
      return encodeValue(plan.type, value(...args), size, path)
    }
  }
  return undefined
}

function checkFrame(frame: Frame, prefix: string, failing: string[]): void {
  const place = (p: Place) => {
    const { plan, root, path, start, size } = p
    const expected = expectedBytes(p)
    const isExpected = expected === undefined || sameBytes(expected, bytesAt(root, start, size))
    const isAccepted = plan.expects.every(
      ({ accepts }) => accepts === undefined || accepts(plan.type.read(root.dataView, start, size)),
    )
    if (!(isExpected && isAccepted)) failing.push(path)
  }
  eachPlace(frame, frame, prefix, place, (f, path) => checkFrame(f, path, failing))
}

/** @param all Whether to write the values that are worked out, or only the fixed ones */
function complete(frame: Frame, prefix: string, all: boolean): void {
  const workedOut: Place[] = []
  // What is in a struct or an array of its own comes first: it cannot depend on what is outside
  const place = (p: Place) => {
    if (p.plan.expects.some((x) => x.fixed !== undefined)) write(p)
    else if (all && p.plan.expects.some((x) => x.value !== undefined)) workedOut.push(p)
  }
  eachPlace(frame, frame, prefix, place, (f, path) => complete(f, path, all))

  const state = new Map<Place, "open" | "done">()
  const visit = (p: Place) => {
    if (state.get(p) === "done") return
    if (state.get(p) === "open") throw new TypeError(`${p.path} is worked out from itself`)
    state.set(p, "open")
    for (const { reads, span } of p.entry?.given ?? []) {
      const range = span?.(p.root)
      for (const other of workedOut) {
        const isCovered =
          range !== undefined && other.start < range[1] && range[0] < other.start + other.size
        if (isCovered || (other.entry !== undefined && reads.includes(other.entry))) visit(other)
      }
    }
    write(p)
    state.set(p, "done")
  }
  for (const p of workedOut) visit(p)
}

function write(place: Place): void {
  const bytes = expectedBytes(place)
  if (bytes !== undefined) bytesAt(place.root, place.start, place.size).set(bytes)
}
