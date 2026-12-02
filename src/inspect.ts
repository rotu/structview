/**
 * @file Internal helpers for showing structs in `util.inspect` and `console.log` (Node, Deno, and
 *   Bun all use `Symbol.for("nodejs.util.inspect.custom")`). Nothing here imports `node:util`: the
 *   host passes its `inspect` function to the custom method.
 */

const inspectCustom = Symbol.for("nodejs.util.inspect.custom")

type Inspect = (value: unknown, options?: InspectOptions) => string
type InspectOptions = {
  readonly depth?: number | null
  readonly maxArrayLength?: number | null
  readonly stylize?: (text: string, style: string) => string
}

/** What to show inside the brackets: field values, or list items */
export type InspectContents =
  | { readonly kind: "fields"; readonly fields: Record<string, unknown> }
  | { readonly kind: "items"; readonly length: number; readonly item: (i: number) => unknown }

/**
 * Make `util.inspect` show each object that inherits from `proto` as `Name [Tag] { ... }` (or
 * `Name(length) [Tag] [ ... ]` for items), where `Name` is its class and `Tag` its
 * `Symbol.toStringTag`; `[Tag]` is left out when it equals `Name`. The method is defined with a
 * symbol key, so it takes no field name, and with `defineProperty`, so it is not in the public
 * type.
 */
export function defineInspect<T extends object>(
  proto: T,
  contents: (self: T) => InspectContents,
): void {
  Object.defineProperty(proto, inspectCustom, {
    configurable: true,
    writable: true,
    value: function (
      this: T,
      depth: number | null,
      options: InspectOptions,
      inspect?: Inspect,
    ): unknown {
      const stylize = options.stylize ?? ((text: string) => text)
      const c = contents(this)
      const name = className(this)
      const tag = Reflect.get(this, Symbol.toStringTag) as unknown
      const suffix = typeof tag === "string" && tag !== name ? ` [${tag}]` : ""
      const prefix = (c.kind === "items" ? `${name}(${c.length})` : name) + suffix
      if (depth !== null && depth < 0) {
        return stylize(`[${prefix}]`, "special")
      }
      let body: object
      if (c.kind === "fields") {
        body = c.fields
      } else {
        // Read only the items inspect will show. The array still has the full length, so inspect
        // stops at maxArrayLength (before the empty slots) and reports how many more there are.
        const shown = Math.min(c.length, options.maxArrayLength ?? Infinity)
        const items: unknown[] = []
        for (let i = 0; i < shown; i++) items.push(c.item(i))
        items.length = c.length
        body = items
      }
      if (typeof inspect !== "function") {
        // An older host that does not pass `inspect`: let it format the contents itself
        return body
      }
      // `depth` is how many more levels to show (null for no limit). `body` stands in for this
      // object, so it gets the same depth, not one less.
      return `${prefix} ${inspect(body, { ...options, depth })}`
    },
  })
}

/**
 * The values of every accessor with a string key on `self`'s prototype chain, base class first.
 * These are the struct's fields, plus any getters a subclass adds. A getter that throws (say, over
 * a detached buffer) is shown as `[Getter threw ...]` instead of breaking `inspect`.
 */
export function fieldValues(self: object): Record<string, unknown> {
  const chain: object[] = []
  for (let p = Object.getPrototypeOf(self) as object | null; p; p = Object.getPrototypeOf(p)) {
    chain.unshift(p)
  }
  const fields: Record<string, unknown> = {}
  for (const p of chain) {
    for (const key of Object.getOwnPropertyNames(p)) {
      if (Object.hasOwn(fields, key) || !Object.getOwnPropertyDescriptor(p, key)!.get) continue
      let value: unknown
      try {
        value = Reflect.get(self, key)
      } catch (e) {
        value = verbatim(`[Getter threw ${String(e)}]`, "special")
      }
      // defineProperty, so a field named `__proto__` is an ordinary key
      Object.defineProperty(fields, key, { value, enumerable: true, writable: true })
    }
  }
  return fields
}

/**
 * The nearest named class on the prototype chain. Reads each prototype's own `constructor`, and
 * skips it when it is not a function: a struct can have a field named `constructor`.
 */
function className(self: object): string {
  for (let p = Object.getPrototypeOf(self) as object | null; p; p = Object.getPrototypeOf(p)) {
    const ctor = Object.getOwnPropertyDescriptor(p, "constructor")?.value as unknown
    if (typeof ctor === "function" && ctor.name) return ctor.name
  }
  return "Object"
}

/** A value that `inspect` shows as exactly `text` */
function verbatim(text: string, style?: string): object {
  return {
    [inspectCustom](_depth: number, options: InspectOptions) {
      return style && options.stylize ? options.stylize(text, style) : text
    },
  }
}
