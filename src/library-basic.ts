/** @file Types that are not made of others: how `BasicType`s, constants, and `none` are used */

import type { BasicType } from "./library.ts"
import {
  FITTING,
  nameOf,
  NeedsBytes,
  Plan,
  throwMisfit,
  throwNoEnd,
  throwTooShort,
  whatIs,
  type Extent,
  type Filling,
  type Params,
  type Part,
  type Region,
  type Shape,
} from "./library-plan.ts"

export class BasicPlan extends Plan {
  readonly kind = "value"
  readonly type: BasicType<any>
  /** What it should always hold, for a constant */
  readonly value: unknown
  fixedSize: number | undefined
  protected get takes(): readonly (keyof Params)[] {
    return ["size"]
  }

  readonly said: Params

  constructor(type: BasicType<any>, value?: unknown, said: Params = {}) {
    super()
    this.type = type
    this.value = value
    this.said = said
    this.settle()
  }

  /** The same type, but one that should always hold `value`. It can have a name of its own. */
  constant(value: unknown): BasicPlan {
    const { type, said } = this
    /** As it is written over zeros, since a type can leave some of the bits */
    const written = (given: unknown, size: number): string => {
      const bytes = new Uint8Array(size)
      writeValue(type, new DataView(bytes.buffer), given, "A constant")
      return bytes.join()
    }
    const only: BasicType<unknown> = {
      ...type,
      set:
        type.set &&
        ((dataView, at, given, size) => {
          if (written(given, size) !== written(value, size)) {
            throw new RangeError(`It always holds ${String(value)}, not ${String(given)}`)
          }
          type.set!(dataView, at, given, size)
        }),
    }
    return new BasicPlan(only, value, said)
  }

  protected settle(): void {
    const { type, value } = this
    const { size = type.size } = this.said
    if (type.size !== undefined && type.size !== size) {
      throw new RangeError(`The size of ${nameOf(this)} is ${type.size}, not ${size}`)
    }
    this.fixedSize = size
    if (!this.expects) return
    this.fixedSize ??= sizeOfValue(type, value, "A constant")
    // An error now, if it cannot be written
    writeValue(type, new DataView(new ArrayBuffer(this.fixedSize)), value, "A constant")
  }

  get expects(): boolean {
    return this.value !== undefined
  }
  get isSettable(): boolean {
    return this.type.set !== undefined
  }
  get takesRest(): boolean {
    return this.fixedSize === undefined
  }

  shape(given?: number, filling?: Filling): Shape {
    let size = this.fixedSize ?? given
    if (size === FITTING) {
      size = filling ? sizeOfValue(this.type, filling.values, whatIs(filling.path)) : 0
    }
    return { size, takesRest: size === undefined }
  }

  place(region: Region, at: number, most: number, { size }: Shape, filling?: Filling): Part {
    if (size === undefined) throwNoEnd(this)
    if (most < size) throwTooShort(this, size, most)
    if (filling !== undefined) {
      const { dataView, byteOffset } = region
      const end = byteOffset + at + size
      if (dataView.byteLength < end) throw new NeedsBytes(end)
      writeValue(this.type, placeIn(region, { at, size }), filling.values, whatIs(filling.path))
    }
    return { at, size, end: at + size, frame: undefined }
  }

  get({ dataView, byteOffset }: Region, { at, size }: Part): unknown {
    checkSize(this, size)
    return this.type.get(dataView, byteOffset + at, size)
  }
  set({ dataView, byteOffset }: Region, { at, size }: Part, value: unknown, name: string): void {
    if (!this.isSettable) throw new TypeError(`${name} cannot be set`)
    checkSize(this, size)
    this.type.set!(dataView, byteOffset + at, value, size)
  }

  *failing(region: Region, part: Part, path: string): Generator<string> {
    if (!this.expects) return
    const { buffer, byteOffset, byteLength } = placeIn(region, part)
    const bytes = new Uint8Array(buffer, byteOffset, byteLength)
    const written = bytes.slice()
    writeValue(this.type, new DataView(written.buffer), this.value, path)
    if (written.some((x, i) => x !== bytes[i])) yield path
  }
}

/** One that is in parallel with others can be given a size that is for those */
function checkSize(plan: BasicPlan, size: number): void {
  if (plan.fixedSize !== undefined && size !== plan.fixedSize) {
    throwMisfit(plan, plan.fixedSize, size)
  }
}

/** What a field has that is not there: no bytes, and no value */
export const NONE: BasicType<undefined> = {
  size: 0,
  get: () => undefined,
  set: (_dataView, _offset, value) => {
    if (value !== undefined) throw new RangeError("It is not in this struct")
  },
}

/** The place of a value alone */
const placeIn = (
  { dataView, byteOffset }: Region,
  { at, size }: Pick<Extent, "at" | "size">,
): DataView => new DataView(dataView.buffer, dataView.byteOffset + byteOffset + at, size)

/** How many bytes a value of a type without a size takes */
function sizeOfValue(type: BasicType<any>, value: unknown, what: string): number {
  return about(what, () => {
    if (type.sizeOf !== undefined) return type.sizeOf(value)
    throw new TypeError("Its type has no sizeOf function, so something must say its size")
  })
}

/** Write a value over all of `place`: whether its type can hold that is for the type to say */
function writeValue(type: BasicType<any>, place: DataView, value: unknown, what: string): void {
  about(what, () => {
    if (type.set === undefined) throw new TypeError("It is of a type that cannot be written")
    type.set(place, 0, value, place.byteLength)
  })
}

/** Errors from a basic type say what it is of, which it does not know */
function about<T>(what: string, run: () => T): T {
  try {
    return run()
  } catch (error) {
    const Kind = [RangeError, TypeError].find((E) => error instanceof E)
    throw Kind ? new Kind(`${what}: ${(error as Error).message}`, { cause: error }) : error
  }
}
