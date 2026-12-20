import { execFile } from "node:child_process"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import {
  array,
  bigintbe,
  bigintle,
  biguintle,
  bytes,
  defineArray,
  defineStruct,
  f32,
  fromDataView,
  fromStruct,
  string,
  substruct,
  typedArray,
  u16,
  u16be,
  u8,
} from "#src/mod.ts"
import { describeStruct, structToMarkdown, toMarkdown } from "#src/doc.ts"
import { expect, expectTypeOf, test } from "vitest"
import * as fixture from "./fixtures/doc-structs.ts"

test("a field with remarks works and has the same type as without", () => {
  class S extends defineStruct({ a: { ...u16(0), remarks: "A" }, b: u8(2) }) {}
  const s = new S({ byteLength: 3 })
  s.a = 513
  expect(s.a).toBe(513)
  expectTypeOf(s.a).toEqualTypeOf<number>()
  const keys: string[] = []
  for (const key in s) keys.push(key)
  expect(keys).toEqual(["a", "b"])
})

test("describeStruct gives each field's layout, type, and remarks", () => {
  class Inner extends defineStruct({ x: f32(0) }) {
    static BYTE_LENGTH = 4
  }
  const n = u8(0)
  class S extends defineStruct({
    n: { ...n, remarks: "How many" },
    inner: substruct(Inner, 4),
    name: string(8, 4),
    rest: bytes(12),
    big: biguintle(1, 3),
    signed: bigintle(1, { byteLength: 3 }),
    signedBe: bigintbe(1, 5),
    items: array(u16be, 16, { length: n }),
    fixed: array(Inner, 16, { length: 3, byteStride: 6 }),
    floats: typedArray(20, { species: Float32Array, length: 2 }),
    twice: fromStruct((s: { n: number }) => s.n * 2),
    raw: fromDataView((dv) => dv.getUint8(0)),
    plain: { value: 1 },
  }) {
    static REMARKS = "S"
    get notAField() {
      return 1
    }
  }
  const d = describeStruct(S)
  expect(d).toMatchObject({ name: "S", struct: S, remarks: "S", byteLength: undefined })
  if (d.kind !== "struct") throw new Error("expected a struct")
  expect(d.fields.map((f) => [f.name, f.byteOffset, f.byteLength, f.remarks])).toEqual([
    ["n", 0, 1, "How many"],
    ["inner", 4, 4, undefined],
    ["name", 8, 4, undefined],
    ["rest", 12, undefined, undefined],
    ["big", 1, 3, undefined],
    ["signed", 1, 3, undefined],
    ["signedBe", 1, 5, undefined],
    ["items", 16, undefined, undefined],
    // The last item needs only its own size: 2 strides of 6 and one item of 4
    ["fixed", 16, 16, undefined],
    ["floats", 20, 8, undefined],
    ["twice", undefined, undefined, undefined],
    ["raw", undefined, undefined, undefined],
    ["plain", undefined, undefined, undefined],
  ])
  expect(d.fields.map((f) => f.type)).toEqual([
    { kind: "scalar", type: u8, byteLength: 1 },
    { kind: "struct", struct: Inner },
    { kind: "string" },
    { kind: "bytes" },
    { kind: "scalar", type: biguintle, byteLength: 3 },
    { kind: "scalar", type: bigintle, byteLength: 3 },
    { kind: "scalar", type: bigintbe, byteLength: 5 },
    {
      kind: "array",
      of: { kind: "scalar", type: u16be, byteLength: 2 },
      byteStride: 2,
      // The length is a field of the struct, found by its descriptor's getter
      length: { kind: "field", field: "n", inBytes: false },
    },
    {
      kind: "array",
      of: { kind: "struct", struct: Inner },
      byteStride: 6,
      length: { kind: "number", value: 3, inBytes: false },
    },
    {
      kind: "typedArray",
      species: Float32Array,
      length: { kind: "number", value: 2, inBytes: false },
    },
    { kind: "computed" },
    { kind: "unknown" },
    { kind: "unknown" },
  ])
})

test("describeStruct describes array classes", () => {
  class Samples extends defineArray({ of: f32, length: 4 }) {
    static REMARKS = "Samples"
  }
  expect(describeStruct(Samples)).toEqual({
    kind: "array",
    name: "Samples",
    struct: Samples,
    remarks: "Samples",
    byteLength: 16,
    of: { kind: "scalar", type: f32, byteLength: 4 },
    byteStride: 4,
    length: 4,
  })
  expect(() => describeStruct(Object as never)).toThrow(TypeError)
})

test("toMarkdown documents a module's struct classes, then the structs they hold, linked", () => {
  expect(toMarkdown(fixture, { title: "Fixture" })).toBe(`# Fixture

## Header

The start of every file

Size: variable.

| Offset | Field      | Type                         | Remarks              |
| -----: | ---------- | ---------------------------- | -------------------- |
|      0 | \`version\`  | [Version](#version), 2 bytes |                      |
|      2 | \`address\`  | \`u24be\`                      | Device address       |
|      5 | \`count\`    | \`u8\`                         | Number of \`readings\` |
|      6 | \`readings\` | \`count\` × \`f32\`              |                      |

## Names

Array: [Names item](#names-item), 8 bytes each, as many as fit.

Size: variable.

| Offset | Field | Type                      | Remarks |
| -----: | ----- | ------------------------- | ------- |
|     8n | \`[n]\` | [Names item](#names-item) |         |

## Version

Size: 2 bytes.

| Offset | Field   | Type | Remarks                                       |
| -----: | ------- | ---- | --------------------------------------------- |
|      0 | \`major\` | \`u8\` | Changes when old readers cannot read the file |
|      1 | \`minor\` | \`u8\` |                                               |

## Names item

Size: variable.

| Offset | Field  | Type         | Remarks |
| -----: | ------ | ------------ | ------- |
|      0 | \`name\` | UTF-8 string |         |
`)
})

/** The rows of the tables in some Markdown, without the padding that lines up the columns */
function tableRows(markdown: string): string[] {
  return markdown
    .split("\n")
    .filter(
      (line) => line.startsWith("|") && !line.startsWith("| -") && !line.startsWith("| Offset"),
    )
    .map((line) => line.replaceAll(/ {2,}/g, " "))
}

test("structToMarkdown documents one struct, linking the structs it holds where href says", () => {
  class Pair extends defineStruct({ a: u8(0), b: u8(1) }) {
    static BYTE_LENGTH = 2
  }
  const count = u8(0)
  class Outer extends defineStruct({
    count,
    pairs: array(Pair, 4, { length: count, byteStride: 4 }),
    first: substruct(Pair, 4),
  }) {}
  const markdown = structToMarkdown(Outer, { href: (s) => `pairs.md#${s.name.toLowerCase()}` })
  expect(markdown).toMatch(/^## Outer\n\nSize: variable\.\n/)
  expect(tableRows(markdown)).toEqual([
    "| 0 | `count` | `u8` | |",
    "| 4 | `pairs` | `count` × [Pair](pairs.md#pair), 2 bytes each, 4 bytes apart | |",
    "| 4 | `first` | [Pair](pairs.md#pair), 2 bytes | |",
  ])
  // No links without href, and names given in place of the classes'
  expect(
    tableRows(structToMarkdown(Outer, { names: new Map([[Pair, "Couple"]]), headingLevel: 1 })),
  ).toContain("| 4 | `first` | Couple, 2 bytes | |")
  expect(structToMarkdown(Outer, { name: "Thing", headingLevel: 1 })).toMatch(/^# Thing\n/)
  expect(() => structToMarkdown(Outer, { headingLevel: 0 })).toThrow(RangeError)
})

test("toMarkdown gives structs of the same name distinct headings and links", () => {
  const Inner1 = defineStruct({ a: u8(0) })
  const Inner2 = defineStruct({ b: u8(0) })
  Object.defineProperty(Inner1, "name", { value: "Inner" })
  Object.defineProperty(Inner2, "name", { value: "Inner" })
  class Outer extends defineStruct({ x: substruct(Inner1, 0), y: substruct(Inner2, 1) }) {}
  const markdown = toMarkdown([Outer])
  expect(tableRows(markdown).slice(0, 2)).toEqual(
    ["| 0 | `x` | [Inner](#inner) |", "| 1 | `y` | [Inner (2)](#inner-2) |"].map(
      (row) => `${row} |`,
    ),
  )
  expect(markdown).toContain("\n# Inner\n")
  expect(markdown).toContain("\n# Inner (2)\n")
})

test("toMarkdown keeps table cells on one line", () => {
  class S extends defineStruct({ a: { ...u8(0), remarks: "one | two\nthree" } }) {}
  expect(toMarkdown([S], { headingLevel: 3 })).toContain("| `a`   | `u8` | one \\| two<br>three |")
  expect(toMarkdown([S], { headingLevel: 3 })).toMatch(/^### S\n/)
  expect(() => toMarkdown([S], { headingLevel: 7 })).toThrow(RangeError)
})

test("structview-doc writes the Markdown for modules", async () => {
  const cli = fileURLToPath(new URL("../src/cli/structview-doc.ts", import.meta.url))
  const module = fileURLToPath(new URL("fixtures/doc-structs.ts", import.meta.url))
  const { stdout } = await promisify(execFile)(process.execPath, [cli, "-t", "Fixture", module])
  expect(stdout).toBe(toMarkdown(fixture, { title: "Fixture" }))
})
