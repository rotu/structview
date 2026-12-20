# Design: struct types from combinators

Status: draft, from a design discussion (2026-12-20). Nothing here is implemented yet.

## Why

Positions stay explicit: no layout depends on a language's assumed alignment unless the type says which language's rules it follows. Today a struct class's fields are property descriptors at fixed offsets, so a field whose position depends on the data (after a length-prefixed payload, say) cannot be declared. And a field that determines the layout, such as a length, should not be writable on an object whose layout already depends on it.

So making a struct over bytes has three stages:

1. Resolve the layout: read the lengths, counts, and tags that determine where everything is.
2. Check that the bytes cover that layout.
3. Return a view whose layout is fixed from then on.

A format must be able to grow: a later version may append fields, so a struct has to accept bytes beyond the fields it knows about, at the top level and wherever it is nested.

## Sizes: inside-out and outside-in

A type's size and the space it is given are separate, and the two can come from different directions:

- **Inside-out:** a type knows its _minimum size_, the least space its fields need.
- **Outside-in:** where a struct is used, the space it is given comes from outside the type: the buffer, a length field of the struct around it (`payload_length`), or an array's stride.

**The layout reconciles the two.** Each layout decides whether a type may sit in more space than its minimum size, and what happens to the rest. In C and WGSL, an array's stride follows from the element's size and alignment, so there is nothing to reconcile. In another layout, a stride larger than the element might be padding, or room for fields of a later version; that is the layout's rule, not a general one.

**Reading a struct from a bigger buffer is supported.** `new Type(buffer)` can be given more bytes than the type needs, and the bytes past its known fields are ignored. That is how a format can grow:

- A field added in a later version is `optional(f32)`: present if the space given covers it, decided once when the view is made. Otherwise it reads `undefined`.
- A packet whose payload holds a newer, longer report still reads with the older report type, viewed over the payload's bytes.

Making a view fails if the space given is shorter than the layout needs.

## Decisions

| Topic | Decision |
| --- | --- |
| Declaring types | Combinators that return a **class**. No `extends defineStruct` needed; subclassing is possible but not encouraged. |
| Layout rules | Chosen by the namespace's struct combinator: explicit offsets, `binary.struct` (packed), `c.struct`, `wgsl.struct`, `kaitai.seq`. Each namespace also holds its own types (`c.uint32_t`, `wgsl.vec3f`). |
| Byte order | Set per namespace (`binary({ endian: "big" })`): the namespace's types take it. |
| Nesting | A struct is laid out once, by the rules it was defined with. The outer struct places it by its minimum size and alignment; whether it may be given more space than that is up to the outer layout (see above). |
| C and WGSL structs | Fixed minimum size, like the real languages, with at most one flexible last member. Not expected to be read from streams: they describe memory shared with C code or a GPU, not framed messages. |
| Alignment | Every type has an alignment (1 for most packed types), kept in its type info. It must be respected wherever the type is placed: in a struct of any layout, as an array item (with the stride), and where a view is made over a buffer. |
| Variable sizes | A member's size comes from an earlier sibling field: by name (`bytes({ length: "payload_length" })`, `["head", "n"]`), which can be documented and filled in on alloc, or by a function, an escape hatch for arithmetic that shows as "computed" and whose value must be given on alloc. |
| Parsing | Gives a **live view** over the buffer. Layout is resolved once, when the view is made. |
| Making a view | **`new Type(buffer)`** resolves the layout. Nested structs and array items are made internally, without running constructors. |
| Fields that set the layout | **Read-only** on the view; they return the value resolved when it was made. |
| Writing | **Alloc, then edit**: give the values that set the layout, get a view, set the rest in place. |
| Later-version fields | `optional(type)`, present if the space given covers it. A new version that should be a separate type is a new struct of the same fields plus more (`binary.struct({ ...v1, heave_m: f32 })`); no API for it. |
| Checks when a view is made | **Bounds only**, against what the layout needs; more bytes than that are allowed. Nothing else is checked, and nothing else throws: what to do about a wrong checksum or magic number is the caller's decision. |
| Checksums | The type declares a checksum field's **span and algorithm** (`le.u16.check(sum16, { from: "start", to: "payload" })`), so the docs can say what it covers. The caller asks per field: `check(p, "checksum")` gives `{ actual, expected, ok }` and never throws. After editing, the caller writes a fresh value with `update(p, "checksum")`; nothing updates it automatically. |
| Constants | Magic numbers, version tags, and must-be-zero bytes are their own field type (`le.constant(...)`), separate from checksums. `alloc` writes them. |
| References to an enclosing struct | **None.** A struct refers only to its own earlier fields. A length that sits outside goes in the outer struct, around the inner one. |
| Arrays | **Separate types**: fixed-size items give an indexable array (`item(i)`, `length`); whether the stride may exceed the item's size is the layout's decision. Variable-size items give a sequence: iterable, with a count, but no `item(i)`; only its total size is resolved when the view is made. |
| Type info | One frozen, symbol-keyed object on the class (`T[layout]`), with minimum size, alignment, fields and offsets, and docs. No statics that change behavior. |
| `defineStruct`/`defineArray` | **Rebuilt on top** of the new core as the explicit-offsets combinator. |
| First namespaces | Explicit offsets and binary (packed). Then C and WGSL, which are small once the core exists. Kaitai last: it brings its own expression language and parameters. |

## Kept out of the core, for now

These came up and were dropped or moved to a layer above, because the core does not need them:

- **Self-sizing members in views** (`cstring`, `lengthPrefixed(u8, utf8)`): in a live view, every later field's offset would depend on scanning the bytes. Sibling references cover the formats at hand (a checksum after a payload). Self-sizing members belong to sequences and streams.
- **Streaming in every combinator:** most framed protocols put the length in a fixed header, so a stream reader needs only "given these first bytes, how long is the record?", which is resolving the layout with "need more bytes" as a possible answer. Reading streams is a layer on top, for the binary and Kaitai layouts (not C or WGSL): it hands out views over its own buffer by default (valid until the next record), or over copies if asked.
- **`withFields` on struct types:** spreading the fields of one struct into another does the same.
- **Acting on validation** (`throwIfInvalid`, or checks when a view is made): the library says what a checksum covers and whether it matches, and the caller decides what a mismatch means. Fields that read as objects with a validity check were dropped too: checksum and constant fields read as plain values.

## Sketch: Surveyor packet

```ts
import { binary, check, update } from "@rotu/structview"
const le = binary({ endian: "little" })

const reportFields = { pitch: le.f32, roll: le.f32, heave_m: le.optional(le.f32) } // heave_m: added in v2

class Packet extends le.struct({
  // `extends` optional; `const Packet = le.struct(...)` works too
  start: le.constant(le.u16, 0x5242), // "BR"; written by alloc
  payload_length: le.u16, // sets the layout: read-only on views
  packet_id: le.u16,
  src_device_id: le.u8,
  dst_device_id: le.u8,
  payload: le.bytes({ length: "payload_length" }),
  checksum: le.u16.check(sum16, { from: "start", to: "payload" }), // reads as a number
}) {}

const p = new Packet(buffer) // resolve the layout, check bounds, return the view
p.payload_length // number, read-only
p.packet_id = 1300 // other fields are writable in place
if (!check(p, "checksum").ok) dropPacket() // the caller decides what a mismatch means
update(p, "checksum") // after editing: write the checksum of the bytes it covers
const report = new (le.struct(reportFields))(p.payload) // a v1 report (8 bytes) or v2 (12): both read
report.heave_m // number, or undefined if the payload is only 8 bytes
const q = Packet.alloc({ payload_length: 12 }) // alloc, then edit
```

## Relation to work in progress

- **#15** (`claude/bold-hopper-l26ucc`) has much of the machinery: `cLayout`, `wgslLayout`, and `kaitaiLayout` work out fixed offsets by a language's rules; records (`sized`, `rest`, `repeat`, `oneOf`, codecs) resolve data-dependent sizes in a `measure` pass, read from streams, and fill in length fields on write. Records give copied snapshots, not live views, and live outside the struct classes; this design brings the two together.
- **#14** (documentation generator) reads what field factories record about each field. The type info object (`T[layout]`) would be its source, and the generator would document sibling references by name. Its `remarks` and #15's `doc` still need to be reconciled into one form.

## Not decided yet

1. **Explicit offsets plus variable parts:** in the explicit-offset namespace, may only the tail vary (a flexible last member, `optional` fields), may sizes come from siblings while offsets stay constant (as `array` fields do today), or may offsets come from siblings too?
2. **Tagged unions:** the tag sets the layout, so it is read-only and the case is fixed when the view is made. How `p.body` shows the case:
   - **A. Wrapper:** `p.body` is `{ kind: 1, value: Point } | { kind: 2, value: Label } | { kind: "other", tag: number, value: Uint8Array }`. TypeScript narrows it with no help, and unknown tags have a discriminant of their own. But it is an extra layer (`p.body.value.x`), the tag appears twice, and each read makes a wrapper unless the view makes it once and keeps it.
   - **B. The case's view:** `p.body` is `Point | Label | Uint8Array`. Cheapest and reads naturally (`p.body.x`), but TypeScript cannot connect `p.kind` to `p.body`: users need a cast, `instanceof`, or a type guard.
   - **C. The view is the union:** the view's type is `{ kind: 1; body: Point } | { kind: 2; body: Label } | …`, so `if (p.kind === 1) p.body.x` narrows with TypeScript's own discriminated unions, and nothing is wrapped. It works only for a tag that is a direct sibling with literal values (`p.head.kind` narrows `p.head`, not `p`; a tag from a function narrows nothing), and a catch-all for unknown tags (`kind: number`) overlaps the literal cases and spoils narrowing.
   - Leaning: C where the tag is a direct sibling, A for tags in nested structs or from functions.
3. **Checking constants:** whether `check(p, "start")` also works for constant fields, or constants are compared some other way (their expected value is in the type info).
4. **Checksum spans:** which forms a span can take: a range of fields (`from`/`to`), everything before the checksum field, byte offsets, or several ranges.
5. **Enforcing alignment:** when an aligned type (a C or WGSL struct, say) is placed where its alignment does not hold, whether the layout pads to the next aligned offset, rejects the definition, or (for a view over a buffer, or an offset only known from the data) fails when the view is made. The answer may differ by layout: a packed layout pads nothing by definition.
6. **What resolving a layout returns** when the bytes are incomplete, for the stream layer: a size, or how many more bytes are needed, and in what form.
7. **Reading from a bigger buffer:** whether `new Type(buffer)` accepts extra bytes by default or only when asked (say, with an option), and whether a view's length is then the type's or the buffer's.
8. **Speed:** fields after a variable part read a per-view base offset. Benchmarks for them wait until the design settles.
