/** @file Types that are not made of others: how `BasicType`s, constants, and `none` are used */

import type { BasicType } from "./library.ts"
import {
  FITTING,
  nameOf,
  NeedsBytes,
  Plan,
  throwNoEnd,
  throwTooShort,
  whatIs,
  type Expected,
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
    return new BasicPlan(this.type, value, this.said)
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
    return !this.expects && this.type.set !== undefined
  }
  get takesRest(): boolean {
    return this.fixedSize === undefined
  }

  shape(given?: number, filling?: Filling): Shape {
    let size = this.fixedSize ?? given
    if (size === FITTING) {
      const { values, path } = filling!
      size = values === undefined ? 0 : sizeOfValue(this.type, values, whatIs(path))
    }
    return { size, takesRest: size === undefined }
  }

  place(region: Region, at: number, most: number, { size }: Shape, filling?: Filling): Part {
    if (size === undefined) throwNoEnd(this)
    if (most < size) throwTooShort(this, size, most)
    const value = filling && (this.value ?? filling.values)
    if (value !== undefined) {
      const { dataView, byteOffset } = region
      const end = byteOffset + at + size
      if (dataView.byteLength < end) throw new NeedsBytes(end)
      writeValue(this.type, placeIn(region, { at, size }), value, whatIs(filling!.path))
    }
    return { at, size, end: at + size, frame: undefined }
  }

  get({ dataView, byteOffset }: Region, { at, size }: Part): unknown {
    return this.type.get(dataView, byteOffset + at, size)
  }
  set({ dataView, byteOffset }: Region, { at, size }: Part, value: unknown, name: string): void {
    if (!this.isSettable) throw new TypeError(`${name} cannot be set`)
    this.type.set!(dataView, byteOffset + at, value, size)
  }

  *expected(region: Region, part: Part, path: string): Generator<Expected> {
    if (this.expects) yield this.shouldHold(region, part, path, this.value)
  }
  /** @param value `undefined`, if there is no telling what it should be, but it is wrong */
  shouldHold(region: Region, part: Part, path: string, value: unknown): Expected {
    const { type } = this
    const place = placeIn(region, part)
    const bytes = new Uint8Array(place.buffer, place.byteOffset, place.byteLength)
    return {
      path,
      /** Whether writing it would change nothing */
      isMet: () => {
        if (value === undefined) return false
        const written = bytes.slice()
        writeValue(type, new DataView(written.buffer), value, path)
        return written.every((x, i) => x === bytes[i])
      },
      write: () => {
        if (value !== undefined) writeValue(type, place, value, path)
      },
    }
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
