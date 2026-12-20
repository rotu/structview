# Design: struct types from combinators

Status: draft, from a design discussion (2026-12-20). Nothing here is implemented yet.

## Why

Positions stay explicit: no layout depends on a language's assumed alignment unless the type says which language's rules it follows. Today a struct class's fields are property descriptors at fixed offsets, so a field whose position depends on the data (after a length-prefixed payload, say) cannot be declared. And a field that determines the layout, such as a length, should not be writable on an object whose layout already depends on it.

So making a struct over bytes has three stages:

1. Resolve the layout: read the lengths, counts, and tags that determine where everything is.
2. Check that the bytes cover that layout.
3. Return a view whose layout is fixed from then on.

A format must be able to grow: a later version may append fields, so a struct has to accept bytes beyond the fields it knows about, at the top level and wherever it is nested.

## Sizes and regions

**A type's size and a view's length are separate.** A type knows its _minimum size_: the least space its fields need. A view covers a _region_ whose length comes from outside the type: the buffer, a length field of the struct around it (`payload_length`), or an array's stride. The region may be longer than the minimum size; bytes past the known fields are ignored. Making a view fails only if the region is shorter than the layout needs.

This is how today's structs already work (a struct holds its own length), and it is what makes appended fields cheap:

- A field added in a later version is `optional(f32)`: present if the view's region covers it, decided once when the view is made. Otherwise it reads `undefined`.
- A struct nested in another is placed in the region the outer struct gives it, which must be at least the inner type's minimum size. A packet whose payload holds a newer, longer report still reads with the older report type.
- An array's stride may be larger than its item's minimum size, so items can grow too.

## Decisions

| Topic | Decision |
| --- | --- |
| Declaring types | Combinators that return a **class**. No `extends defineStruct` needed; subclassing is possible but not encouraged. |
| Layout rules | Chosen by the namespace's struct combinator: explicit offsets, `binary.struct` (packed), `c.struct`, `wgsl.struct`, `kaitai.seq`. Each namespace also holds its own types (`c.uint32_t`, `wgsl.vec3f`). |
| Byte order | Set per namespace (`binary({ endian: "big" })`): the namespace's types take it. |
| Nesting | A struct is laid out once, by the rules it was defined with. The outer struct places it by its minimum size and alignment, and gives it a region at least that long (see above). |
| C and WGSL structs | Fixed minimum size, like the real languages, with at most one flexible last member. |
| Variable sizes | A member's size comes from an earlier sibling field: by name (`bytes({ length: "payload_length" })`, `["head", "n"]`), which can be documented and filled in on alloc, or by a function, an escape hatch for arithmetic that shows as "computed" and whose value must be given on alloc. |
| Parsing | Gives a **live view** over the buffer. Layout is resolved once, when the view is made. |
| Making a view | **`new Type(buffer)`** resolves the layout. Nested structs and array items are made internally, without running constructors. |
| Fields that set the layout | **Read-only** on the view; they return the value resolved when it was made. |
| Writing | **Alloc, then edit**: give the values that set the layout, get a view, set the rest in place. |
| Later-version fields | `optional(type)`, present if the region covers it. A new version that should be a separate type is a new struct of the same fields plus more (`binary.struct({ ...v1, heave_m: f32 })`); no API for it. |
| Checks when a view is made | **Bounds only.** Invariants (checksums, magic numbers) are checked when asked, by a function such as `throwIfInvalid(view)`; their fields read as plain values like any other. |
| References to an enclosing struct | **None.** A struct refers only to its own earlier fields. A length that sits outside goes in the outer struct, around the inner one. |
| Arrays | **Separate types**: fixed-size items give an indexable array (`item(i)`, `length`), with a stride of at least the item's minimum size. Variable-size items give a sequence: iterable, with a count, but no `item(i)`; only its total size is resolved when the view is made. |
| Type info | One frozen, symbol-keyed object on the class (`T[layout]`), with minimum size, alignment, fields and offsets, and docs. No statics that change behavior. |
| `defineStruct`/`defineArray` | **Rebuilt on top** of the new core as the explicit-offsets combinator. |
| First namespaces | Explicit offsets and binary (packed). Then C and WGSL, which are small once the core exists. Kaitai last: it brings its own expression language and parameters. |

## Kept out of the core, for now

These came up and were dropped or moved to a layer above, because the core does not need them:

- **Self-sizing members in views** (`cstring`, `lengthPrefixed(u8, utf8)`): in a live view, every later field's offset would depend on scanning the bytes. Sibling references cover the formats at hand (a checksum after a payload). Self-sizing members belong to sequences and streams.
- **Streaming in every combinator:** most framed protocols put the length in a fixed header, so a stream reader needs only "given these first bytes, how long is the record?", which is resolving the layout with "need more bytes" as a possible answer. Reading streams is a layer on top: it hands out views over its own buffer by default (valid until the next record), or over copies if asked.
- **`withFields` on struct types:** spreading the fields of one struct into another does the same.
- **Invariant fields as objects** (`p.checksum.value`, `p.checksum.throwIfInvalid()`): they made those fields read differently from the rest, and made an object on each read.

## Sketch: Surveyor packet

```ts
import { binary, throwIfInvalid } from "@rotu/structview"
const le = binary({ endian: "little" })

const reportFields = { pitch: le.f32, roll: le.f32, heave_m: le.optional(le.f32) } // heave_m: added in v2

class Packet extends le.struct({
  // `extends` optional; `const Packet = le.struct(...)` works too
  start: le.magic("BR"), // must read "BR"; checked by throwIfInvalid
  payload_length: le.u16, // sets the layout: read-only on views
  packet_id: le.u16,
  src_device_id: le.u8,
  dst_device_id: le.u8,
  payload: le.bytes({ length: "payload_length" }),
  checksum: le.checksum(le.u16, sumOfBytesBefore), // a number; checked by throwIfInvalid
}) {}

const p = new Packet(buffer) // resolve the layout, check bounds, return the view
p.payload_length // number, read-only
p.packet_id = 1300 // other fields are writable in place
throwIfInvalid(p) // invariants are checked only when asked
const report = new (le.struct(reportFields))(p.payload) // a v1 report (8 bytes) or v2 (12): both read
report.heave_m // number, or undefined if the payload is only 8 bytes
const q = Packet.alloc({ payload_length: 12 }) // alloc, then edit
```

## Relation to work in progress

- **#15** (`claude/bold-hopper-l26ucc`) has much of the machinery: `cLayout`, `wgslLayout`, and `kaitaiLayout` work out fixed offsets by a language's rules; records (`sized`, `rest`, `repeat`, `oneOf`, codecs) resolve data-dependent sizes in a `measure` pass, read from streams, and fill in length fields on write. Records give copied snapshots, not live views, and live outside the struct classes; this design brings the two together.
- **#14** (documentation generator) reads what field factories record about each field. The type info object (`T[layout]`) would be its source, and the generator would document sibling references by name. Its `remarks` and #15's `doc` still need to be reconciled into one form.

## Not decided yet

1. **Explicit offsets plus variable parts:** in the explicit-offset namespace, may only the tail vary (a flexible last member, `optional` fields), may sizes come from siblings while offsets stay constant (as `array` fields do today), or may offsets come from siblings too?
2. **Tagged unions:** `p.body` as `{ kind: 1, value: Point } | …` narrows naturally in TypeScript, but makes a wrapper object on every read of a live view. The alternative returns the case's view directly (`Point | Label`), with the tag field as the discriminant, which is cheaper but harder to type.
3. **What resolving a layout returns** when the bytes are incomplete, for the stream layer: a size, or how many more bytes are needed, and in what form.
4. **Speed:** fields after a variable part read a per-view base offset. Benchmarks for them wait until the design settles.
