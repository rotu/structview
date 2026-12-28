/** @file Types that are not made of others: how `BasicType`s are used */

import type { BasicType } from "./library.ts"
import {
  about,
  FITTING,
  NeedsBytes,
  Plan,
  throwMisfit,
  throwNoEnd,
  throwTooShort,
  whatIs,
  type Extent,
  type Filling,
  type Part,
  type Region,
  type Shape,
} from "./library-plan.ts"

export class BasicPlan extends Plan {
  readonly kind = "value"
  readonly type: BasicType<any>
  readonly fixedSize: number | undefined

  constructor(type: BasicType<any>) {
    super()
    this.type = type
    this.fixedSize = type.size
  }

  readonly expects = false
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
    if (this.fixedSize !== undefined && part.size !== this.fixedSize) yield path
  }
}

/** One that is in parallel with others can be given a size that is for those */
function checkSize(plan: BasicPlan, size: number): void {
  if (plan.fixedSize !== undefined && size !== plan.fixedSize) {
    throwMisfit(plan, plan.fixedSize, size)
  }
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
