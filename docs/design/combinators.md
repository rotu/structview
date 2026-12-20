# Design: struct types from combinators

Status: draft, from a design discussion (2026-12-20). Nothing here is implemented yet.

## Why

Positions stay explicit: no layout depends on a language's assumed alignment unless the type says which language's rules it follows. Today a struct class's fields are property descriptors at fixed offsets, so a field whose position depends on the data (after a length-prefixed payload, say) cannot be declared. And a field that determines the layout, such as a length, should not be writable on an object whose layout already depends on it.

So making a struct over bytes has three stages:

1. Resolve the layout: read the lengths, counts, and tags that determine where everything is.
2. Check that the bytes cover that layout.
3. Return a view whose layout is fixed from then on.

## Decisions

| Topic | Decision |
| --- | --- |
| Declaring types | Combinators that return a **class**. No `extends defineStruct` needed; subclassing is possible but not encouraged. |
| Layout rules | Chosen by the namespace's struct combinator: `c.struct`, `c.packed`, `wgsl.struct`, `binary.struct`, `kaitai.seq`, explicit offsets. Each namespace also holds its own types (`c.uint32_t`, `wgsl.vec3f`). |
| Byte order | Set per namespace (`binary({ endian: "big" })`): the namespace's types take it. |
| Nesting | A struct is laid out once, by the rules it was defined with. The outer struct places it whole, using its size and alignment (like C). |
| C and WGSL structs | Fixed size, like the real languages, with at most one flexible last member. |
| Variable sizes (neutral namespaces) | Both ways: **outside-in** (`bytes({ length: "payload_length" })`, a sibling field gives the size) and **inside-out** (members such as `cstring` and `lengthPrefixed(u8, utf8)` that know their own size). |
| Sibling references | By name (`"n"`, `["head", "n"]`). Names can be documented and filled in on alloc. A function is the escape hatch for arithmetic; it shows as "computed" and its value must be given on alloc. |
| Parsing | Gives a **live view** over the buffer. Layout is resolved once, when the view is made. |
| Fields that set the layout | **Read-only** on the view; they return the value resolved when it was made. |
| Writing | **Alloc, then edit**: give the values that set the layout, get a view, set the rest in place. |
| Later-version fields | Both: `optional(f32)`, which is present if the bytes cover it (decided when the view is made), and methods on a struct type that return a new type with fields, or padding, added at the end. |
| Type info | One frozen, symbol-keyed object on the class (`T[layout]`), with size, alignment, fields and offsets, and docs. No statics that change behavior. |
| Streaming | First-class. Resolving a layout can answer "need N more bytes" instead of failing. A stream reader gives views over its own buffer by default (valid until the next record), or over copies if the caller asks. |
| Tagged unions | **Discriminated**: `p.body` is `{ kind: 1, value: Point } \| { kind: 2, value: Label }`. |
| Checks when a view is made | **Bounds only.** Fields that stand for an invariant (checksums, magic) read as a **field object**: `p.checksum.value`, `p.checksum.throwIfInvalid()`. |
| Making a view | **`new Type(buffer)`** resolves the layout. Nested structs and array items are made internally, without running constructors. |
| References to an enclosing struct | **None.** A struct refers only to its own earlier fields. A length that sits outside goes in the outer struct, around the inner one. |
| Arrays | **Separate types**: fixed-size items give an indexable array (`item(i)`, `length`). Variable-size items give a sequence: iterable, with a count, but no `item(i)`; only its total size is resolved when the view is made. |
| `defineStruct`/`defineArray` | **Rebuilt on top** of the new core as the "explicit offsets" combinator. |
| First namespaces | Explicit offsets, binary (packed), C, WGSL, Kaitai. |

## Sketch: Surveyor packet

```ts
import { binary } from "@rotu/structview"
const le = binary({ endian: "little" })

class Packet extends le.struct({
  // `extends` optional; `const Packet = le.struct(...)` works too
  start: le.magic("BR"), // a constant: a field object, .value, .throwIfInvalid()
  payload_length: le.u16, // sets the layout: read-only on views
  packet_id: le.u16,
  src_device_id: le.u8,
  dst_device_id: le.u8,
  payload: le.bytes({ length: "payload_length" }),
  checksum: le.checksum(le.u16, sumOfBytesBefore), // a field object: .value, .throwIfInvalid()
}) {}

const p = new Packet(buffer) // stage 1: resolve layout; stage 2: bounds; stage 3: view
p.payload_length // number, read-only
p.packet_id = 1300 // ordinary fields are writable in place
p.checksum.throwIfInvalid() // invariants are checked only when asked
const q = Packet.alloc({ payload_length: 12 }) // alloc, then edit

// Streaming: the same type tells a reader how much it needs
Packet.measure(bytes) // → size, or "need N more bytes"
```

Later versions:

```ts
const ReportV1 = le.struct({ pitch: le.f32, roll: le.f32 })
const ReportV2 = ReportV1.withFields({ heave_m: le.f32 }) // a new, longer type
const Report = le.struct({ pitch: le.f32, roll: le.f32, heave_m: le.optional(le.f32) }) // one type
```

Union:

```ts
const Shape = le.struct({
  kind: le.u8,
  body: le.oneOf("kind", { 1: Point, 2: Label }), // p.body: { kind: 1, value: Point } | …
})
```

## Relation to work in progress

- **#15** (`claude/bold-hopper-l26ucc`) has much of the machinery: `cLayout`, `wgslLayout`, and `kaitaiLayout` work out fixed offsets by a language's rules; records (`sized`, `rest`, `repeat`, `oneOf`, codecs) resolve data-dependent sizes in a `measure` pass, read from streams, and fill in length fields on write. Records give copied snapshots, not live views, and live outside the struct classes; this design brings the two together.
- **#14** (documentation generator) reads what field factories record about each field. The type info object (`T[layout]`) would be its source, and the generator would document sibling references by name. Its `remarks` and #15's `doc` still need to be reconciled into one form.

## Not decided yet

1. **Explicit offsets plus variable parts:** in the explicit-offset namespace, may only the tail vary (a flexible last member, `optional` fields), may sizes come from siblings while offsets stay constant (as `array` fields do today), or may offsets come from siblings too?
2. **What `measure` returns:** a size, or how many more bytes are needed, and in what form.
3. **Speed:** fields after a variable part read a per-view base offset. Benchmarks for them wait until the design settles.
