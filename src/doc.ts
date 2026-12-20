/**
 * @file Documentation for struct classes: `describeStruct` gives what a struct class holds,
 *   `structToMarkdown` writes one as a Markdown section with a table of its fields, and
 *   `toMarkdown` writes a document of several. Add remarks to a field with a `remarks` key on its
 *   descriptor, as in `{ ...u8(0), remarks: "Major version" }`, and to a struct or array class with
 *   `static REMARKS = "..."`.
 */

import { Struct } from "./core.ts"
import * as fields from "./fields.ts"
import { arrayDefinitions, fieldInfos, structFieldMaps, type FieldInfo } from "./internals.ts"

/** A struct or array class: any subclass of `Struct` */
type StructClass = abstract new (...args: never[]) => Struct

/** What a struct class is */
export type StructDescription = {
  /** The class's name, or the name it was given (see `toMarkdown`) */
  readonly name: string
  /** The class */
  readonly struct: StructClass
  /** The class's `REMARKS` */
  readonly remarks: string | undefined
  /** The class's `BYTE_LENGTH`: its size in bytes, if it has a fixed size */
  readonly byteLength: number | undefined
} & (
  | {
      /** A class from `defineStruct` */
      readonly kind: "struct"
      readonly fields: readonly FieldDescription[]
    }
  | {
      /** A class from `defineArray` */
      readonly kind: "array"
      readonly of: TypeDescription
      readonly byteStride: number
      /** Its fixed number of items; `undefined` if it holds as many as fit in its bytes */
      readonly length: number | undefined
    }
  | {
      /** A subclass of `Struct` that neither `defineStruct` nor `defineArray` made */
      readonly kind: "unknown"
    }
)

/** A field of a struct */
export type FieldDescription = {
  readonly name: string
  /** The `remarks` of the field's descriptor */
  readonly remarks: string | undefined
  /** Where the field starts in the struct; `undefined` if the library does not know */
  readonly byteOffset: number | undefined
  /** The field's size in bytes; `undefined` if it varies or is not known */
  readonly byteLength: number | undefined
  readonly type: TypeDescription
}

/** What a field holds, or what an array's items are */
export type TypeDescription =
  | {
      /**
       * A fixed-size value, such as `u8` or a type of your own from `fromDataView`. Also the
       * integer fields of any byte length, such as `biguintle`.
       */
      readonly kind: "scalar"
      readonly type: object
      readonly byteLength: number
    }
  | {
      /** A UTF-8 string, or bytes as a `Uint8Array` */
      readonly kind: "string" | "bytes"
    }
  | {
      /** A struct: a `substruct` field, or the items of an array of structs */
      readonly kind: "struct"
      readonly struct: StructClass
    }
  | {
      /** An `array` field */
      readonly kind: "array"
      readonly of: TypeDescription
      readonly byteStride: number
      readonly length: LengthDescription
    }
  | {
      /** A `typedArray` field */
      readonly kind: "typedArray"
      /** The TypedArray class, such as `Float32Array` */
      readonly species: object
      readonly length: LengthDescription
    }
  | {
      /** A field computed from other fields, with `fromStruct` */
      readonly kind: "computed"
    }
  | {
      /** A field the library knows nothing about: from `fromDataView` with functions, or your own */
      readonly kind: "unknown"
    }

/** Where an array field's length comes from */
export type LengthDescription =
  | { readonly kind: "none" }
  | { readonly kind: "number"; readonly value: number; readonly inBytes: boolean }
  | { readonly kind: "field"; readonly field: string; readonly inBytes: boolean }
  | { readonly kind: "computed"; readonly inBytes: boolean }

/**
 * Describe a struct or array class: its fields and their layout, or its items, with their remarks.
 *
 * Fields are listed in the order given to `defineStruct`. A subclass's own getters are not fields.
 *
 * @param struct A class from `defineStruct` or `defineArray`, or a subclass of one
 * @param name Its name in the description; defaults to the class's `name`
 */
export function describeStruct(struct: StructClass, name?: string): StructDescription {
  if (!(typeof struct === "function" && struct.prototype instanceof Struct)) {
    throw new TypeError("Expected a struct class")
  }
  const remarks = Reflect.get(struct, "REMARKS") as unknown
  const byteLength = Reflect.get(struct, "BYTE_LENGTH") as unknown
  const common = {
    name: name ?? struct.name,
    struct,
    remarks: typeof remarks === "string" ? remarks : undefined,
    byteLength: typeof byteLength === "number" ? byteLength : undefined,
  }
  for (let p: object | null = struct.prototype; p !== null; p = Object.getPrototypeOf(p)) {
    const fieldMap = structFieldMaps.get(p)
    if (fieldMap !== undefined) {
      return { ...common, kind: "struct", fields: describeFields(fieldMap) }
    }
    const array = arrayDefinitions.get(p)
    if (array !== undefined) {
      return {
        ...common,
        kind: "array",
        of: describeItem(array.of),
        byteStride: array.byteStride,
        length: array.length,
      }
    }
  }
  return { ...common, kind: "unknown" }
}

function describeFields(fieldMap: PropertyDescriptorMap): FieldDescription[] {
  // Each field's name, by its getter, which identifies it (see `fieldInfos`)
  const names = new Map<unknown, string>()
  for (const [name, descriptor] of Object.entries(fieldMap)) {
    const get = (descriptor as { get?: unknown }).get
    if (get !== undefined) names.set(get, name)
  }
  return Object.entries(fieldMap).map(([name, descriptor]) => {
    const get = (descriptor as { get?: unknown }).get
    const info = typeof get === "function" ? fieldInfos.get(get) : undefined
    const remarks = (descriptor as { remarks?: unknown }).remarks
    return {
      name,
      remarks: typeof remarks === "string" ? remarks : undefined,
      byteOffset: info !== undefined && "byteOffset" in info ? info.byteOffset : undefined,
      byteLength: info === undefined ? undefined : fieldByteLength(info),
      type: info === undefined ? { kind: "unknown" } : describeFieldType(info, names),
    }
  })
}

function fieldByteLength(info: FieldInfo): number | undefined {
  switch (info.kind) {
    case "scalar":
    case "string":
    case "bytes":
    case "substruct":
      return info.byteLength
    case "array":
      if (typeof info.length !== "number") return undefined
      if (info.inBytes) return info.length
      // The last item needs only its own size, not a whole stride
      return info.length === 0
        ? 0
        : (info.length - 1) * info.byteStride + itemByteLength(info.of, info.byteStride)
    case "typedArray":
      return typeof info.length === "number"
        ? info.length * (Reflect.get(info.species, "BYTES_PER_ELEMENT") as number)
        : undefined
    default:
      return undefined
  }
}

function itemByteLength(of: object, byteStride: number): number {
  const byteLength = Reflect.get(of, "BYTE_LENGTH") as unknown
  return typeof byteLength === "number" ? byteLength : byteStride
}

function describeFieldType(info: FieldInfo, names: ReadonlyMap<unknown, string>): TypeDescription {
  switch (info.kind) {
    case "scalar":
      return { kind: "scalar", type: info.type, byteLength: info.byteLength }
    case "string":
    case "bytes":
      return { kind: info.kind }
    case "substruct":
      return { kind: "struct", struct: info.of as StructClass }
    case "array":
      return {
        kind: "array",
        of: describeItem(info.of),
        byteStride: info.byteStride,
        length: describeLength(info.length, info.inBytes, names),
      }
    case "typedArray":
      return {
        kind: "typedArray",
        species: info.species,
        length:
          typeof info.length === "string"
            ? { kind: "field", field: info.length, inBytes: false }
            : describeLength(info.length, false, names),
      }
    case "computed":
      return { kind: "computed" }
    case "dataView":
      return { kind: "unknown" }
  }
}

function describeItem(of: object): TypeDescription {
  if (typeof of === "function" && of.prototype instanceof Struct) {
    return { kind: "struct", struct: of as StructClass }
  }
  return { kind: "scalar", type: of, byteLength: Reflect.get(of, "BYTE_LENGTH") as number }
}

function describeLength(
  length: unknown,
  inBytes: boolean,
  names: ReadonlyMap<unknown, string>,
): LengthDescription {
  if (length === undefined) return { kind: "none" }
  if (typeof length === "number") return { kind: "number", value: length, inBytes }
  const get = (length as { get?: unknown }).get
  const field = names.get(get)
  if (field !== undefined) return { kind: "field", field, inBytes }
  return { kind: "computed", inBytes }
}

/** Options for `structToMarkdown` */
export type StructMarkdownOptions = {
  /** The struct's name in its heading; defaults to the class's `name` */
  readonly name?: string
  /** The level of its heading: 1 for `#`. Defaults to 2. */
  readonly headingLevel?: number
  /**
   * Where a struct class is documented, to link fields of that type to it, such as `#${anchor}` or
   * `other.md#vec3`; `undefined` for no link
   */
  readonly href?: (struct: StructClass) => string | undefined
  /**
   * Names for the struct classes and scalar types (from `fromDataView`) that fields hold, where
   * they differ from the class's `name` or the type is not built in
   */
  readonly names?: ReadonlyMap<unknown, string>
}

/**
 * Write the Markdown documentation of one struct or array class: a heading, its remarks, its size,
 * and a table of its fields, with each field's offset, name, type, and remarks. The type of a field
 * that holds a struct, or an array of them, names that struct, linked to where `href` says it is
 * documented. Put such sections together into a document of your own, or use `toMarkdown`.
 *
 * @example
 *   const href = (struct) => `#${struct.name.toLowerCase()}`
 *   const doc = [Header, Record].map((s) => structToMarkdown(s, { href })).join("\n\n")
 *
 * @param struct A class from `defineStruct` or `defineArray`, or a subclass of one
 */
export function structToMarkdown(struct: StructClass, options: StructMarkdownOptions = {}): string {
  const level = options.headingLevel ?? 2
  if (!(Number.isInteger(level) && level >= 1 && level <= 6)) {
    throw new RangeError("headingLevel must be an integer from 1 to 6")
  }
  const renderer = new MarkdownRenderer(options.names ?? new Map(), options.href ?? noLink)
  return renderer.struct(describeStruct(struct, options.name ?? options.names?.get(struct)), level)
}

function noLink(): undefined {
  return undefined
}

/** Options for `toMarkdown` */
export type MarkdownOptions = {
  /** A heading for the whole document, at `headingLevel`; the structs' headings go one level below */
  readonly title?: string
  /** The level of the first heading: 1 for `#`. Defaults to 1. */
  readonly headingLevel?: number
}

/**
 * Write a Markdown document of struct and array classes, with a section for each from
 * `structToMarkdown`, and fields that hold a struct linked to its section.
 *
 * Give the classes as a module's exports (`import * as structs from "./structs.ts"`), to document
 * every struct and array class among them in order of name, or as an array, in its order. Other
 * exports, such as scalar types of your own from `fromDataView`, name those types where fields use
 * them. The structs that fields hold, and that are not among those given, follow them, in the order
 * they are first used.
 *
 * @example
 *   import * as structs from "./structs.ts"
 *   await writeFile("STRUCTS.md", toMarkdown(structs, { title: "File format" }))
 *
 * @param types A module's exports, or the struct classes to document
 */
export function toMarkdown(
  types: Readonly<Record<string, unknown>> | Iterable<StructClass>,
  options: MarkdownOptions = {},
): string {
  const level = options.headingLevel ?? 1
  if (!(Number.isInteger(level) && level >= 1 && level <= 6)) {
    throw new RangeError("headingLevel must be an integer from 1 to 6")
  }
  const names = new Map<unknown, string>()
  const queue: StructClass[] = []
  const entries: Iterable<readonly [string | undefined, unknown]> =
    Symbol.iterator in types
      ? Array.from(types as Iterable<StructClass>, (t) => [undefined, t] as const)
      : // By name, as a module namespace lists them, whatever object holds them
        Object.entries(types).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  for (const [name, value] of entries) {
    if (isStructClass(value)) {
      if (!names.has(value)) {
        names.set(value, name ?? value.name)
        queue.push(value)
      }
    } else if (name !== undefined && (typeof value === "function" || typeof value === "object")) {
      if (value !== null && !names.has(value)) names.set(value, name)
    }
  }
  // The structs that the fields of those in the queue hold, added as they are found
  for (let i = 0; i < queue.length; i++) {
    const description = describeStruct(queue[i]!, names.get(queue[i]))
    for (const [used, where] of structsUsedBy(description)) {
      if (!names.has(used)) {
        names.set(used, used.name || where)
        queue.push(used)
      }
    }
  }
  // Each struct's anchor, unique among them
  const anchors = new Map<unknown, string>()
  const taken = new Set<string>()
  for (const struct of queue) {
    let name = names.get(struct)!
    for (let n = 2; taken.has(anchor(name)); n++) name = `${names.get(struct)!} (${n})`
    names.set(struct, name)
    taken.add(anchor(name))
    anchors.set(struct, `#${anchor(name)}`)
  }
  const sections: string[] = []
  if (options.title !== undefined) sections.push(`${"#".repeat(level)} ${options.title}`)
  const headingLevel = options.title === undefined ? level : Math.min(level + 1, 6)
  const href = (struct: StructClass) => anchors.get(struct)
  for (const struct of queue) {
    sections.push(structToMarkdown(struct, { headingLevel, href, names }))
  }
  return sections.join("\n\n") + "\n"
}

function isStructClass(value: unknown): value is StructClass {
  return typeof value === "function" && value.prototype instanceof Struct
}

/**
 * The struct classes that a struct's fields hold, or that an array class's items are, each with a
 * name for it if it has none, from where it is used: `Header.version`, or `Names item`
 */
function structsUsedBy(description: StructDescription): [StructClass, string][] {
  const types: [TypeDescription, string][] =
    description.kind === "struct"
      ? description.fields.map((field) => [field.type, `${description.name}.${field.name}`])
      : description.kind === "array"
        ? [[description.of, `${description.name} item`]]
        : []
  const used: [StructClass, string][] = []
  for (let [type, where] of types) {
    while (type.kind === "array") type = type.of
    if (type.kind === "struct") used.push([type.struct, where])
  }
  return used
}

class MarkdownRenderer {
  readonly names: ReadonlyMap<unknown, string>
  readonly href: (struct: StructClass) => string | undefined
  constructor(
    names: ReadonlyMap<unknown, string>,
    href: (struct: StructClass) => string | undefined,
  ) {
    this.names = names
    this.href = href
  }

  struct(description: StructDescription, level: number): string {
    const parts = [`${"#".repeat(level)} ${description.name || "anonymous struct"}`]
    if (description.remarks !== undefined) parts.push(description.remarks.trim())
    if (description.kind === "array") {
      const length: LengthDescription =
        description.length === undefined
          ? { kind: "none" }
          : { kind: "number", value: description.length, inBytes: false }
      parts.push(`Array: ${this.arrayType(description.of, description.byteStride, length)}.`)
    }
    parts.push(
      description.byteLength === undefined
        ? "Size: variable."
        : `Size: ${bytes(description.byteLength)}.`,
    )
    const rows: string[][] = []
    if (description.kind === "struct") {
      for (const field of description.fields) {
        rows.push(
          [
            field.byteOffset === undefined ? "" : String(field.byteOffset),
            code(field.name),
            this.type(field.type),
            field.remarks ?? "",
          ].map(cell),
        )
      }
    } else if (description.kind === "array") {
      rows.push(
        [`${description.byteStride}n`, code("[n]"), this.type(description.of), ""].map(cell),
      )
    }
    if (rows.length > 0) parts.push(table(["Offset", "Field", "Type", "Remarks"], [true], rows))
    return parts.join("\n\n")
  }

  type(type: TypeDescription): string {
    switch (type.kind) {
      case "scalar":
        return this.scalarName(type.type, type.byteLength)
      case "string":
        return "UTF-8 string"
      case "bytes":
        return "bytes"
      case "struct": {
        const size = Reflect.get(type.struct, "BYTE_LENGTH") as unknown
        const name = this.structName(type.struct)
        return typeof size === "number" ? `${name}, ${bytes(size)}` : name
      }
      case "array":
        return this.arrayType(type.of, type.byteStride, type.length)
      case "typedArray":
        return `${code(this.names.get(type.species) ?? (type.species as { name?: string }).name ?? "TypedArray")}${this.typedArrayLength(type.length)}`
      case "computed":
        return "computed"
      case "unknown":
        return ""
    }
  }

  /**
   * An array's type: how many items, what they are, and for structs how big each is, as in ``
   * `num_points` × AtofPoint, 16 bytes each ``. A stride that is not the item's size is given too.
   */
  arrayType(of: TypeDescription, byteStride: number, length: LengthDescription): string {
    const itemSize = itemByteLength(typeObject(of), byteStride)
    const item =
      of.kind === "struct"
        ? `${this.structName(of.struct)}, ${bytes(itemSize)} each`
        : this.type(of)
    const apart = byteStride === itemSize ? "" : `, ${bytes(byteStride)} apart`
    switch (length.kind) {
      case "none":
        return `${item}${apart}, as many as fit`
      case "number":
        return `${length.inBytes ? length.value / byteStride : length.value} × ${item}${apart}`
      case "field":
        return length.inBytes
          ? `(${code(length.field)} ÷ ${byteStride}) × ${item}${apart}`
          : `${code(length.field)} × ${item}${apart}`
      case "computed":
        return `${item}${apart}, as many as computed`
    }
  }

  typedArrayLength(length: LengthDescription): string {
    switch (length.kind) {
      case "none":
        return ""
      case "number":
        return `[${length.value}]`
      case "field":
        return `[${code(length.field)}]`
      case "computed":
        return ", computed length"
    }
  }

  scalarName(type: object, byteLength: number): string {
    const name = this.names.get(type)
    if (name !== undefined) return code(name)
    const builtin = builtins.get(type)
    if (builtin === undefined) return `custom (${bytes(byteLength)})`
    return bigIntTypes.has(type) ? `${code(builtin)} (${bytes(byteLength)})` : code(builtin)
  }

  /** A struct's name, linked to where `href` says it is documented */
  structName(struct: StructClass): string {
    const name = this.names.get(struct) ?? (struct.name || "anonymous struct")
    const href = this.href(struct)
    return href === undefined ? name : `[${name}](${href})`
  }
}

/** The integer fields of any byte length, whose size their name does not give */
const bigIntTypes: ReadonlySet<unknown> = new Set([
  fields.biguintle,
  fields.bigintle,
  fields.biguintbe,
  fields.bigintbe,
])

/** The built-in scalar types, and the integer fields of any byte length, by name */
const builtins: ReadonlyMap<unknown, string> = new Map(
  Object.entries({
    u8: fields.u8,
    u16: fields.u16,
    u32: fields.u32,
    u64: fields.u64,
    i8: fields.i8,
    i16: fields.i16,
    i32: fields.i32,
    i64: fields.i64,
    f16: fields.f16,
    f32: fields.f32,
    f64: fields.f64,
    u16be: fields.u16be,
    u32be: fields.u32be,
    u64be: fields.u64be,
    i16be: fields.i16be,
    i32be: fields.i32be,
    i64be: fields.i64be,
    f16be: fields.f16be,
    f32be: fields.f32be,
    f64be: fields.f64be,
    bool: fields.bool,
    biguintle: fields.biguintle,
    bigintle: fields.bigintle,
    biguintbe: fields.biguintbe,
    bigintbe: fields.bigintbe,
  }).map(([name, type]) => [type, name]),
)

function typeObject(type: TypeDescription): object {
  if (type.kind === "scalar") return type.type
  if (type.kind === "struct") return type.struct
  return {}
}

function bytes(n: number): string {
  return `${n} ${n === 1 ? "byte" : "bytes"}`
}

function code(text: string): string {
  return text.includes("`") ? `\`\` ${text} \`\`` : `\`${text}\``
}

/**
 * A Markdown table with its columns padded to line up, as Markdown formatters write them
 *
 * @param rightAligned Which columns are aligned right, by index
 */
function table(
  headings: readonly string[],
  rightAligned: readonly boolean[],
  rows: readonly (readonly string[])[],
): string {
  const widths = headings.map((heading, i) =>
    Math.max(heading.length, 3, ...rows.map((row) => row[i]!.length)),
  )
  const line = (cells: readonly string[]) =>
    `| ${cells
      .map((text, i) => (rightAligned[i] ? text.padStart(widths[i]!) : text.padEnd(widths[i]!)))
      .join(" | ")} |`
  const rule = widths.map((width, i) =>
    rightAligned[i] ? `${"-".repeat(width - 1)}:` : "-".repeat(width),
  )
  return [line(headings), line(rule), ...rows.map(line)].join("\n")
}

/** Text for a table cell: on one line, with `|` escaped */
function cell(text: string): string {
  return text
    .trim()
    .replaceAll(/\r?\n/g, "<br>")
    .replaceAll(/(?<!\\)\|/g, "\\|")
}

/** The anchor GitHub gives a heading */
function anchor(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N}\s_-]/gu, "")
    .replaceAll(/\s/g, "-")
}
