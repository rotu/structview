/** @file Internal helper for calling built-in methods without `.call` */

/**
 * Turn a method into a function that takes its `this` as the first argument:
 * `uncurryThis(f)(thisArg, ...args)` is `f.call(thisArg, ...args)`.
 *
 * The result is a bound function, created once, so calling it does not look up `.call` on `f` (or
 * `Function.prototype`) each time. In Node 26 it is also faster in the field accessors than
 * `f.call(...)`. Call it at module level and keep the result in a module-local `const`; see the
 * note on imported bindings in fields.ts.
 */
export const uncurryThis: <T, A extends unknown[], R>(
  f: (this: T, ...args: A) => R,
) => (thisArg: T, ...args: A) => R =
  // oxlint-disable-next-line typescript/unbound-method -- bound here, which is the point
  Function.prototype.bind.bind(Function.prototype.call)
