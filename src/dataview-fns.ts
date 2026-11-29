/**
 * @file Internal: every DataView method as a function taking the DataView first.
 *   `DataViewFns.getFloat32(dataView, 0, true)` does what `dataView.getFloat32(0, true)` does, and
 *   works on any object made by the DataView constructor, including a struct (see core.ts). It
 *   throws a TypeError for anything else, as the method would.
 */

/** Names of DataView's methods, such as `"getFloat32"` */
type DataViewMethodName = {
  [K in keyof DataView]: DataView[K] extends (...args: never) => unknown ? K : never
}[keyof DataView]

/**
 * Each DataView method, taking the DataView first. `dataView` is `unknown` because a struct is a
 * DataView at runtime but not in its type. `getFloat16` and `setFloat16` are undefined where
 * DataView does not have them, such as Node 22.
 */
export type DataViewFns = {
  readonly [K in DataViewMethodName]:
    | ((dataView: unknown, ...args: Parameters<DataView[K]>) => ReturnType<DataView[K]>)
    | (K extends "getFloat16" | "setFloat16" ? undefined : never)
}

/**
 * `Function.prototype.call`, typed so that `call.bind(method)` keeps the method's types.
 * `call.bind(method)(thisArg, ...args)` is `method.call(thisArg, ...args)`, without looking up
 * `.call` each time. V8 optimizes this bound function better than an arrow function that calls
 * `method.call(...)` or `Reflect.apply(...)`: field access was up to 9x slower with those.
 *
 * TypeScript's own type for `call.bind(method)` is `(thisArg: any, ...args: any[]) => any`.
 */
// oxlint-disable-next-line typescript/unbound-method -- binding it is the point
const call = Function.prototype.call as unknown as {
  bind<This, Args extends unknown[], Result>(
    method: (this: This, ...args: Args) => Result,
  ): (thisArg: This, ...args: Args) => Result
}

/* oxlint-disable typescript/unbound-method -- called with the DataView as `this` */

/**
 * Every DataView method, taking the DataView first. Import it under another name and keep it in a
 * module-local `const` before using it in a hot path; see the note in fields.ts.
 */
export const DataViewFns: DataViewFns = Object.freeze({
  getInt8: call.bind(DataView.prototype.getInt8),
  setInt8: call.bind(DataView.prototype.setInt8),
  getUint8: call.bind(DataView.prototype.getUint8),
  setUint8: call.bind(DataView.prototype.setUint8),
  getInt16: call.bind(DataView.prototype.getInt16),
  setInt16: call.bind(DataView.prototype.setInt16),
  getUint16: call.bind(DataView.prototype.getUint16),
  setUint16: call.bind(DataView.prototype.setUint16),
  getInt32: call.bind(DataView.prototype.getInt32),
  setInt32: call.bind(DataView.prototype.setInt32),
  getUint32: call.bind(DataView.prototype.getUint32),
  setUint32: call.bind(DataView.prototype.setUint32),
  getFloat16: DataView.prototype.getFloat16 ? call.bind(DataView.prototype.getFloat16) : undefined,
  setFloat16: DataView.prototype.setFloat16 ? call.bind(DataView.prototype.setFloat16) : undefined,
  getFloat32: call.bind(DataView.prototype.getFloat32),
  setFloat32: call.bind(DataView.prototype.setFloat32),
  getFloat64: call.bind(DataView.prototype.getFloat64),
  setFloat64: call.bind(DataView.prototype.setFloat64),
  getBigInt64: call.bind(DataView.prototype.getBigInt64),
  setBigInt64: call.bind(DataView.prototype.setBigInt64),
  getBigUint64: call.bind(DataView.prototype.getBigUint64),
  setBigUint64: call.bind(DataView.prototype.setBigUint64),
})
/* oxlint-enable typescript/unbound-method */

/** DataView's getters, each as a function taking the DataView, such as `buffer(dataView)` */
export type DataViewGetters = {
  readonly [K in "buffer" | "byteLength" | "byteOffset"]: (dataView: unknown) => DataView[K]
}

const getters = Object.getOwnPropertyDescriptors(DataView.prototype)

/**
 * DataView's getters, taking the DataView first: `DataViewGetters.byteLength(dataView)` is what
 * `dataView.byteLength` reads. Import it under another name and keep it in a module-local `const`
 * before using it in a hot path; see the note in fields.ts.
 */
export const DataViewGetters: DataViewGetters = Object.freeze({
  buffer: call.bind(getters.buffer.get!),
  byteLength: call.bind(getters.byteLength.get!),
  byteOffset: call.bind(getters.byteOffset.get!),
})
