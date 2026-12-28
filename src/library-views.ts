/**
 * @file Types that there is a view of, whose members or items are read from the bytes when asked
 *   for; and what goes through all of one: making it (`allocate`), and what its fields should hold
 *   (`check`)
 */

import { assign } from "./copy.ts"
import { Struct } from "./core.ts"
import {
  DATAVIEW as importedDATAVIEW,
  LENGTH as importedLENGTH,
  OFFSET as importedOFFSET,
} from "./internals.ts"
import {
  fillingOf,
  FITTING,
  nameOf,
  NeedsBytes,
  placeSized,
  Plan,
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
  readonly isSettable = false
  private made?: ViewType

  /** Where everything in it is */
  protected abstract frame(
    dataView: DataView,
    byteOffset: number,
    most: number,
    shape: Shape,
    filling?: Filling,
  ): Frame
  protected abstract makeViews(): ViewType
  protected abstract failingIn(frame: Frame, prefix: string): Iterable<string>

  get views(): ViewType {
    return (this.made ??= this.makeViews())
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
  /** @throws {RangeError} If it was not looked at before, and what is there cannot be it */
  private frameOf(region: Region, { at, size, frame, shape }: Part): Frame {
    if (frame !== undefined) return frame
    if (shape !== undefined && shape.size === size) {
      return this.frame(region.dataView, region.byteOffset + at, size, shape)
    }
    return placeSized(this, region, at, size, size).frame!
  }
  get(region: Region, part: Part): Struct {
    return this.views.make(this.frameOf(region, part))
  }
  /** It is changed in place, as `assign` does for one that cannot be set */
  set(region: Region, part: Part, value: unknown): void {
    assign(this.get(region, part), value as object)
  }
  *failing(region: Region, part: Part, path: string): Generator<string> {
    let frame
    try {
      frame = this.frameOf(region, part)
    } catch (error) {
      if (!(error instanceof RangeError)) throw error
      yield path
      return
    }
    if (this.expects) yield* this.failingIn(frame, path && `${path}.`)
  }
}

/** @throws {TypeError} If it is not a view of one of these types */
export function frameOfView(view: Struct): Frame {
  const frame = (view as unknown as Partial<Framed>)[FRAME]
  if (frame === undefined) throw new TypeError("Expected a view of a declared type")
  return frame
}

/**
 * The bytes of a new struct or list that holds `values`. What they leave out is 0.
 *
 * @param size Its size, for one that does not say where it ends
 * @param isFitted Whether to make one that does not say its size as large as `values`
 */
export function allocate(
  plan: ViewedPlan,
  values: unknown,
  size: number | undefined,
  isFitted: boolean,
): Uint8Array<ArrayBuffer> {
  const filling = fillingOf(values, "")
  const shape = plan.shape(size ?? (isFitted ? FITTING : undefined), filling)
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
      return bytes.slice(0, byteLength)
    } catch (error) {
      if (!(error instanceof NeedsBytes)) throw error
      count = Math.max(error.count, 2 * count)
    }
  }
}

/**
 * What does not hold what it should, by path: `["points.0.kind"]`. That is a constant, or a struct
 * or a list whose fields or items do not end where it does, or anything that cannot be read. Of
 * fields in parallel, only those whose type goes by a tag are looked at, since nothing else says
 * which of them are there.
 *
 * @throws {TypeError} If `view` is not one of a declared type
 */
export function check(view: Struct): string[] {
  const frame = frameOfView(view)
  const { byteLength: size } = frame
  return [...frame.plan.failing(frame, { at: 0, size, end: size, frame }, "")]
}
