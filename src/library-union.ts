/**
 * @file Unions: a place that holds one of several structs. Nothing in it says which. Its size does,
 *   if only one of them can be that large. It never guesses.
 */

import { Struct } from "./core.ts"
import { BasicPlan, NONE } from "./library-basic.ts"
import {
  checkHeld,
  fillingFor,
  FITTING,
  nameOf,
  placeSized,
  throwNoEnd,
  throwTooShort,
  whatIs,
  type Expected,
  type Filling,
  type Frame,
  type Held,
  type Link,
  type Params,
  type Scope,
} from "./library-plan.ts"
import type { StructFrame, StructPlan, StructShape } from "./library-struct.ts"
import { ViewedPlan, type ViewType } from "./library-views.ts"

export class UnionPlan extends ViewedPlan {
  readonly kind = "union"
  readonly branches: readonly StructPlan[]
  readonly expects: boolean
  override readonly links: readonly Link[]
  override readonly holds: readonly Held[]
  override readonly isLocal: boolean
  protected get takes(): readonly (keyof Params)[] {
    return ["size"]
  }

  constructor(branches: readonly StructPlan[]) {
    super()
    this.branches = branches
    this.expects = branches.some((branch) => branch.expects)
    this.links = branches.flatMap((branch) => branch.links)
    this.holds = branches.flatMap((branch) => branch.holds)
    this.isLocal = this.links.length > 0 || this.holds.length > 0
    checkHeld(this.holds)
  }

  protected settle(): void {}
  get fixedSize(): number | undefined {
    return this.said.size
  }
  get takesRest(): boolean {
    return this.fixedSize === undefined
  }

  shape(given?: number, filling?: Filling, scope?: Scope): StructShape {
    const size = this.fixedSize ?? given
    if (size !== FITTING) return { size, takesRest: size === undefined, scope }
    const branches = filling?.values === undefined ? [] : this.branchesFor(filling)
    if (branches.length === 1) return branches[0]!.shape(FITTING, filling, scope)
    return { size: undefined, takesRest: true, scope }
  }

  protected frame(
    dataView: DataView,
    byteOffset: number,
    most: number,
    { size, takesRest, scope }: StructShape,
    filling?: Filling,
  ): Frame {
    if (takesRest) throwNoEnd(this)
    if (size !== undefined && most < size) throwTooShort(this, size, most)
    const region = { dataView, byteOffset }
    const canBe = filling?.values === undefined ? this.branches : this.branchesFor(filling)
    if (size === undefined) {
      const [branch] = canBe
      return branch!.place(region, 0, most, branch!.shape(FITTING, filling, scope), filling).frame
    }
    // One that is made is not tried, since that would write it
    const isTried = filling === undefined
    const fitting = canBe.flatMap((branch): readonly (() => Frame)[] => {
      const { fixedSize } = branch
      if (fixedSize !== undefined && fixedSize !== size && 1 < canBe.length) return []
      const place = () => placeSized(branch, region, 0, size, size, filling, scope).frame!
      if (!isTried || fixedSize === size) return [place]
      const frame = tryTo(place)
      return frame === undefined ? [] : [() => frame]
    })
    if (fitting.length === 1) return fitting[0]!()
    throw new RangeError(
      fitting.length === 0
        ? `None of the types that ${nameOf(this)} can be takes ${size} bytes`
        : `${nameOf(this)} can be more than one of its types, so something other than its size must say which`,
    )
  }

  /** Those that have all the fields that there are values for, and no others that need one */
  private branchesFor(filling: Filling): readonly StructPlan[] {
    const { values, path } = filling
    if (typeof values !== "object" || values === null) {
      throw new TypeError(`${whatIs(path)} must be an object`)
    }
    const names: string[] = []
    // Those of a view are on its prototype
    for (const name in values) names.push(name)
    const branches = this.branches.filter(({ entries }) => {
      if (!names.every((name) => entries.some((e) => e.name === name))) return false
      return entries.every(({ name, plan, info, choose }) => {
        if (fillingFor(filling, name).values !== undefined || choose !== undefined) return true
        if (plan instanceof BasicPlan && (plan.expects || plan.type === NONE)) return true
        return entries.some(({ links }) => links.some(({ number }) => number === info))
      })
    })
    if (branches.length > 0) return branches
    throw new TypeError(
      `${whatIs(path)} must have every field of one of the types that it can be, and no others: it has ${names.join(", ") || "none"}`,
    )
  }

  /** What is there is a view of what it holds */
  protected makeViews(): ViewType {
    return {
      prototype: Struct.prototype,
      make: (frame) => (frame.plan as StructPlan).views.make(frame),
    }
  }
  expectedIn(frame: Frame, prefix: string): Iterable<Expected> {
    return (frame.plan as StructPlan).expectedIn(frame as StructFrame, prefix)
  }
}

/** `undefined`, if what is there cannot be that */
function tryTo<T>(place: () => T): T | undefined {
  try {
    return place()
  } catch (error) {
    if (error instanceof RangeError) return undefined
    throw error
  }
}
