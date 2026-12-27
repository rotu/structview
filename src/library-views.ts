/**
 * @file Types that there is a view of, whose members or items are read from the bytes when asked
 *   for; and what goes through all of one: making it (`allocate`), and what its fields should hold
 *   (`check` and `update`)
 */

import { assign } from "./copy.ts"
import { Struct } from "./core.ts"
import {
  DATAVIEW as importedDATAVIEW,
  LENGTH as importedLENGTH,
  OFFSET as importedOFFSET,
} from "./internals.ts"
import {
  FITTING,
  nameOf,
  NeedsBytes,
  Plan,
  type Expected,
  type Filling,
  type Frame,
  type Part,
  type Region,
  type Shape,
} from "./library-plan.ts"

// Module-local aliases on purpose; see the note in fields.ts
const DATAVIEW: typeof importedDATAVIEW = importedDATAVIEW
const OFFSET: typeof importedOFFSET = importedOFFSET
const LENGTH: typeof importedLENGTH = importedLENGTH
export const FRAME: unique symbol = Symbol("structview.frame")

/** A view, seen from inside: a `Struct`, so that what takes one takes this too */
export interface Framed<F extends Frame = Frame> {
  [DATAVIEW]: DataView
  [OFFSET]: number
  [LENGTH]: number
  [FRAME]: F
}

/**
 * What makes instances of a class from frames: a plain function, one for each class, for the
 * reasons in docs/performance.md. Its keys are parameters, for the one in `newMaker`
 * (internals.ts).
 */
export function framedMaker(
  prototype: object,
  DATAVIEW: typeof importedDATAVIEW = importedDATAVIEW,
  OFFSET: typeof importedOFFSET = importedOFFSET,
  LENGTH: typeof importedLENGTH = importedLENGTH,
  FRAME_KEY: typeof FRAME = FRAME,
): new (frame: Frame) => Struct {
  const Maker = function (this: Framed, frame: Frame) {
    this[DATAVIEW] = frame.dataView
    this[OFFSET] = frame.byteOffset
    this[LENGTH] = frame.byteLength
    this[FRAME_KEY] = frame
  } as unknown as new (frame: Frame) => Struct
  Maker.prototype = prototype
  return Maker
}

/** Make an instance of a class that extends that of a struct type a view of what is at a frame */
export function initialize(instance: object, frame: Frame): void {
  const view = instance as Framed
  view[DATAVIEW] = frame.dataView
  view[OFFSET] = frame.byteOffset
  view[LENGTH] = frame.byteLength
  view[FRAME] = frame
}

/** Makes a view of what is at a frame, and what those have */
export interface ViewType {
  readonly prototype: object
  readonly make: (frame: Frame) => Struct
}

/** A type that there is a view of: a struct, or a list */
export abstract class ViewedPlan extends Plan {
  /** The views of a type: made once for each, whatever more is said of it */
  declare readonly id: { name?: string; views?: ViewType }
  readonly isSettable = false

  /** Where everything in it is */
  protected abstract frame(
    dataView: DataView,
    byteOffset: number,
    most: number,
    shape: Shape,
    filling?: Filling,
  ): Frame
  protected abstract makeViews(): ViewType
  /** @param frame One that `frame` gave */
  abstract expectedIn(frame: Frame, prefix: string): Iterable<Expected>

  get views(): ViewType {
    return (this.id.views ??= this.makeViews())
  }

  place(
    { dataView, byteOffset }: Region,
    at: number,
    most: number,
    shape: Shape,
    filling?: Filling,
  ): Part & { readonly frame: Frame } {
    const frame = this.frame(dataView, byteOffset + at, most, shape, filling)
    const { byteLength: size } = frame
    return { at, size, end: at + size, frame }
  }
  private frameOf({ dataView, byteOffset }: Region, { at, size, frame }: Part): Frame {
    return frame ?? this.frame(dataView, byteOffset + at, size, this.shape())
  }
  get(region: Region, part: Part): Struct {
    return this.views.make(this.frameOf(region, part))
  }
  /** It is changed in place, as `assign` does for one that cannot be set */
  set(region: Region, part: Part, value: unknown): void {
    assign(this.get(region, part), value as object)
  }
  *expected(region: Region, part: Part, path: string): Generator<Expected> {
    if (this.expects) yield* this.expectedIn(this.frameOf(region, part), path && `${path}.`)
  }
}

/** @throws {TypeError} If it is not a view of one of these types */
export function frameOfView(view: Struct): Frame {
  const frame = (view as unknown as Partial<Framed>)[FRAME]
  if (frame === undefined) throw new TypeError("Expected a view of a declared type")
  return frame
}

/** Everything that a view, or something in it, should hold */
const expectedOf = (frame: Frame): Iterable<Expected> =>
  frame.plan.expected(frame, { at: 0, size: frame.byteLength, end: frame.byteLength, frame }, "")

/**
 * The bytes of a new struct or list that holds `values`, and constants. What they leave out is 0.
 *
 * @param size Its size, for one that does not say where it ends
 * @param isWhole Whether to write what each `finish` gives too, and to make one that does not say
 *   its size as large as `values`
 */
export function allocate(
  plan: ViewedPlan,
  values: unknown,
  size: number | undefined,
  isWhole: boolean,
): Uint8Array<ArrayBuffer> {
  const filling: Filling = { values, path: "" }
  const shape = plan.shape(size ?? (isWhole ? FITTING : undefined), filling)
  // There is no telling how many bytes it takes before it is made, so it starts again with more
  for (let count = size ?? 256; ;) {
    const bytes = new Uint8Array(count)
    try {
      const region = { dataView: new DataView(bytes.buffer), byteOffset: 0 }
      const { frame } = plan.place(region, 0, size ?? Infinity, shape, filling)
      const { byteLength } = frame
      if (byteLength !== (size ?? byteLength)) {
        throw new RangeError(`${nameOf(plan)} is ${byteLength} bytes, not ${size}`)
      }
      if (count < byteLength) throw new NeedsBytes(byteLength)
      if (isWhole) for (const { write } of expectedOf(frame)) write()
      return bytes.slice(0, byteLength)
    } catch (error) {
      if (!(error instanceof NeedsBytes)) throw error
      count = Math.max(error.count, 2 * count)
    }
  }
}

/**
 * Which fields do not hold what they should, by path: `["points.0.kind", "sum"]`
 *
 * @throws {TypeError} If `view` is not one of a declared type
 */
export function check(view: Struct): string[] {
  const failing: string[] = []
  for (const { path, isMet } of expectedOf(frameOfView(view))) if (!isMet()) failing.push(path)
  return failing
}

/**
 * Write every field whose value is fixed, or given by the `finish` of the struct it is in: that of
 * a struct in another first. It sees the struct as it is before anything it gives is written. If
 * what it writes says where other fields are, `view` still has them where they were: view the bytes
 * again.
 *
 * @returns `view`
 * @throws {TypeError} As `check` does, or if `finish` gives what is not a field
 */
export function update<V extends Struct>(view: V): V {
  for (const { write } of expectedOf(frameOfView(view))) write()
  return view
}
