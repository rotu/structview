# Design: what may come later

What [the design for binary formats](combinators.md) leaves out, for now: ideas and open questions. None of it is in the code.

## Kept out of the core, for now

These came up and were dropped or moved to a layer above, because the core does not need them:

- **Formats as JSON.** An earlier draft (last in commit `ec6301c`) kept a format as data, and named the functions that it needed, which were bound to it at run time. It made each format two halves, for little that a tool could use: a tool would still need the functions to know where anything is. A simple struct could be written out as JSON, or read from it, by a function apart from the core.
- **Members that end at a terminator, outside a fence** (a string that ends at its zero): nothing says how long one is, so `alloc` cannot make room for it, and writing it would move every later field. Inside a fence they are fine: the fence's size is known, so no later field depends on the scan. A basic type can say how long a value is (`sizeOf`). One that could say it of the bytes too would allow one anywhere: `place` would give its end, as it does for a struct. Members that start with their own length are fine anywhere.
- **Streaming in every type:** most framed protocols put the length in a fixed header, so a stream reader needs only "given these first bytes, how long is the record?", which is resolving the layout with "need more bytes" as a possible answer: [`measure`](combinators.md#streams). Reading streams is a layer on top, for packed layouts (not C or WGSL). Decoders (below) go before or after its framing.
- **Decoders, on streams and on regions** (Kaitai's `process`; SLIP, zlib, XOR): a decoder transforms bytes, so it should work on a stream as well as on one region, which is a stream of one chunk. Wanted, but not now. A stream pipeline mixes decoders with framing in either order: SLIP frames the escaped bytes at each `0xC0`, then unescapes each frame; a compressed stream inflates first, then frames. Within a struct, a decoded region is a fence whose member reads as a read-only view over the decoded copy, so that a write cannot silently land in a copy. Leaning: a decoder is synchronous and incremental, as `TextDecoder` is (`decode(chunk, { stream: true })`), so that a struct can decode a region while reading a view, and a `TransformStream` wraps it for asynchronous pipelines. An algorithm the platform offers only asynchronously (`DecompressionStream`) is reimplemented synchronously. Open when it comes: whether a region decodes when the view is made, on first read (then cached), or on every read; whether its member is a read-only view of the struct or a plain object, as `decode` gives; and terminated regions (up to a `0xC0`), the simplest case of sizes from bytes. Encoding back is further out: in a region, the encoded size may not fit.
- **Acting on validation** (`throwIfInvalid`, or checks when a view is made): the library says whether a constant is as it should be, and the caller decides what a mismatch means. Fields that read as objects with a validity check were dropped too: checksum and constant fields read as plain values.

## The layouts of C and WGSL

| Topic | Decision |
| --- | --- |
| Layout rules | A `struct` says where each of its fields is. C, WGSL and Rust place fields by rules of their own, which a function can work out: it takes fields, and gives them with the `at` of each and a `size`. So the core knows no language's rules. How is [not decided](#not-decided-yet). Kaitai is not a layout: a .ksy spec imports to ordinary types (see [Kaitai import](#kaitai-import)). |
| C and WGSL structs | The goal is to read the bytes a C or WGSL declaration describes, so each follows its language's rules exactly. Fixed minimum size, with at most one flexible last member. Not expected to be read from streams: they describe memory shared with C code or a GPU, not framed messages. |
| C layout | C's own rules, with GCC and Clang's `packed` and C's `alignas`, for members and for whole structs. As in C: a struct is laid out once and packing does not reach into the structs it holds; a packed struct has alignment 1 unless `alignas` raises it; a packed struct places its members ignoring their alignment, except where a member has an explicit `alignas`. |
| WGSL layout | WGSL's own rules, with `@align(n)` and `@size(n)`, which can only make a member's alignment or size larger. A layout that breaks WGSL's rules for host-shareable memory is rejected when it is defined, as a shader would fail to compile. |
| Alignment | Every type has an alignment (1 for most packed types). Each layout places a type by its own language's rules about alignment (above). A view's offset within a buffer is not checked against the type's alignment: DataView reads at any offset, and requirements such as WebGPU's offset alignment for binding a buffer belong to the code that binds it. |

## Types with parameters, and their context

A type with a parameter is a function that gives a type: `const mat3 = (T) => struct({ … })`. And a namespace made with other tools has other types, all through. Each call makes a type of its own, so one that is used in several places is best called once. What follows is for parameters that the context gives, which may not be needed.

WGSL writes `mat3x3<T>`, and a struct written once should serve for `f32` and for `f16`, with `T` given by where the struct is used. Kaitai's `meta` is the same idea. So a type may have **parameters**, and the **context** it is used in binds them. What should hold, however it is spelled:

- **A type's free parameters** are its own unbound ones and its members'. They are bound explicitly or by the context: a struct binds its members' free parameters to its own bindings, and those it has not bound stay free and become its own. A binding made inside wins over one from outside, so a type that fixes its byte order keeps it wherever it is used (Kaitai's meta inheritance), and a free one is filled in where it is used.
- **Parameters are static: one layout per type and bindings.** Bound parameters change accessors, sizes and alignments, so binding them makes a separate layout, planned for those bindings and cached. A parameter whose value comes from the data, such as Kaitai's calculated endianness, makes a tagged union of its layouts.
- **A type with a free parameter is not complete:** a view of it is an error, and so is a struct that places it without binding the parameter.
- **Which context passes through:** a layout's structs bind and pass on the parameters of that layout, through regions holding structs of the same layout too; a struct of another layout neither binds nor passes them on, and a fence blocks all of them, so a type in a fence is bound inside the fence or not at all.

Values are not type parameters: a length that a layout reads is resolved per view, and one plan serves them all. A type parameter changes the plan; a value changes only where things are in one view.

## Kaitai import

**Kaitai is not a layout.** With layouts, positions, struct sizes, fixed values, and tagged unions in the core, a .ksy spec's `seq` places its members exactly as a packed struct does, so the importer (`fromKaitai`) makes a namespace:

| Kaitai | Here |
| --- | --- |
| `seq` | `fields`, each with its offset worked out if it is fixed, and else after the one before it |
| `size`, `repeat: expr`, `repeat: eos` | a region: a field that says its `size` or `length`, or the rest |
| `size` with `type` (a substream) | a field with a `size` whose type is a struct; `_io` is the region |
| `pos` instances | fields with an `at`, which can be another field |
| the size of a type given by its parent | the region holding it |
| `contents` | `constant` |
| `valid` | `constant`, or for the program |
| value instances | a getter on a class |
| `switch-on`, `if` | tagged unions |
| `_parent`, `_root` | the outer struct, where a field can depend on them; [not all of them](#not-decided-yet) |
| `strz`, `str` with `encoding` | basic types without a size, one for each encoding |
| expressions | functions, compiled by the importer with Kaitai's semantics (`/` and `%` round toward negative infinity) |

What Kaitai needs beyond that is not Kaitai's own, and every packed layout gets it too: **bitfields**, for `b1` to `b64` and `bit-endian` (IPv4's header length wants them as well; [not decided yet](#not-decided-yet)), and **parameters** for a byte order that is only known when bytes are read.

A Kaitai type depends on its context in two ways, and the importer models both:

- **`meta` (`endian`, `bit-endian`, `encoding`) follows how the types are written:** a type under `types:` takes each key it does not set from the type it is written in, key by key.
- **`_parent`, `_root` and `_io` follow where the type is used:** the instance whose member it is, the outermost instance, and the region it is read from.
- **A calculated endianness (`endian: { switch-on: … }`) is both:** a nested type with no endian of its own takes the parent's decision, made per instance.

In Kaitai's own generated code, `_parent` and `_root` are pointers held by every object, and `seq` is read eagerly, in order, while instances are read lazily. Its expressions cannot change anything: a child reads its parent and never writes it.

**Meta chooses basic types.** Most of it is settled when a spec is imported: a `u4` in a big-endian type is `be.u32`. What is not settled then, such as a calculated endianness, needs parameters.

**`_parent`, `_root` and `_io` are compiled out where possible.** An expression that reads them compiles out when it can be evaluated while the layout is resolved, in the order it is resolved. No view then holds a link to its parent:

- **`_parent.x` and `_root.a.b`, where the target is read earlier**, the common case (a count or size in a header). The layout of the struct around it can use it to size what it places. A type whose own layout reads it needs a number from outside, as Kaitai's written `params` give, which structs do not take now ([question 17](#not-decided-yet)). The rules for any field read by the layout apply: read before it is used, and a view keeps the layout it was made with.
- **`_io.size`, `_io.pos` and `_io.eof`** in sizes, counts and conditions: the size of the region being resolved and the offset in it.
- **`_root._io`, for absolute positions:** every view already holds the DataView of the whole buffer, so this is a base offset, a number.
- **A calculated endianness:** each nested type that sets none reads the parent's resolved endianness the same way.

What does not compile out:

- **A field read later.** Kaitai reads it as null; here it is an error in the layout, as the field has no place.
- **Instances, through `_parent` or not.** Kaitai's laziness lets an instance read anywhere, even instances that depend on each other in a cycle, and file formats with large offset tables (ELF, ZIP) are usable only lazily. Evaluating them while resolving would read data nobody asked for; a lazy, live version needs a link to the parent's view.
- **`repeat-until` with `_` and `_index`:** the sequence layer, not struct layouts.
- **`process`** (XOR, zlib, and the like): it reads bytes that are not in the buffer, so its result is a copy, not a view. See decoders, [kept out for now](#kept-out-of-the-core-for-now).

**Order.** Most of this is worth doing only once the core has what every packed layout needs:

1. Tagged unions (`switch-on`, `if`, and a calculated endianness).
2. Parameters, for WGSL's and C's generic types and for a byte order known only from the bytes.
3. Bitfields.
4. Kaitai import, for specs without `_parent`, `_root` or `_io`; others raise an unsupported-feature error, as `fromKaitai` in #15 does.
5. `_parent`, `_root` and `_io`, after counting how many formats in Kaitai's gallery need them, and in which form.
6. Lazy instances, perhaps never as views: #15's records, which read data rather than view it, may be the better home.

A value from `_parent` used outside the layout (a value instance such as `_parent.scale * raw`) is what it was when the layout was worked out, whatever is written to `scale` later. That matches Kaitai, where a changed field does not reach instances already computed until they are invalidated. A parent field read lazily stays out of reach, with lazy instances.

## Relation to work in progress

- **#15** (`claude/bold-hopper-l26ucc`) has much of the machinery: `cLayout`, `wgslLayout`, and `kaitaiLayout` work out fixed offsets by a language's rules; records (`sized`, `rest`, `repeat`, `oneOf`, codecs) resolve data-dependent sizes in a `measure` pass, read from streams, and fill in length fields on write. Records give copied snapshots, not live views, and live outside the struct classes; this design brings the two together.
- **#14** (documentation generator) reads what field factories record about each field. Types would be its source, once they take a `description`. Its `remarks` and #15's `doc` still need to be reconciled into one form.

## Not decided yet

1. **Tagged unions, when no case matches:** the view fails when it is made, the member is absent, or a default case reads it. A case for any other tag overlaps the literal cases, so where one exists, checking the tag cannot narrow the member to one case.
2. **What a checksum covers.** A function that computes one has a view, and its bytes. Where a field after a part of variable size starts, it has to work out again. The library could give the places of the fields.
3. **Whether a field can be read-only,** such as a checksum, which a program should not write. Nothing says that now, but a basic type without a `set`.
4. **Sizes from what is not a length:** a text that ends at its zero byte, or a block that ends at a marker. Proposed: a function of a basic type that finds how many bytes its value takes. That could be for numbers of a variable size too, and for a text whose size is right before it, which would make a list of those read as `["a", "bc"]`.
5. **Bitfields.** IPv4's header length is a nibble, and has a basic type of its own. Proposed: a combinator that takes some of the bits of a wider integer, counted from its least significant bit. Both halves of IPv4's first byte are in parallel, so what follows them is after that byte:

   ```ts
   const version = e.field(bits(u8, { from: 4, count: 4 }))
   const ihl = e.field(bits(u8, { from: 0, count: 4 }))
   e.layout(e.seq(e.par({ size: 1 }, version, ihl), length))
   ```

   The integer's type gives the byte order, and counting by value rather than by position means there is no bit order to declare. How a compiler shares integers out among C's bitfields depends on the platform, so it is a layout's to say (question 7). Kaitai's `b1` to `b64`, with a `bit-endian`, turn into these when a spec is imported. Not settled: signed ones, and one that no integer type covers.

6. **Alignment in the neutral layouts:** C places an aligned type misaligned inside a packed struct, and WGSL rejects the definition. When a packed struct holds a C or WGSL struct, does it follow C (place it at the next byte, misaligned), reject the definition, or pad?
7. **How the layout rules of a language are given,** such as C's or WGSL's. Each is a function that gives what `struct` takes: a `size`, and fields that have an `at`. So a tool can print the offsets that it gave, and for Rust, which reorders the fields of a struct that is not `repr(C)`, it can look up offsets that the compiler printed (`offset_of!`). Not settled: how a type says its alignment, which what it is in must know; how `packed` and `alignas` are said; and whether to emulate MSVC's `#pragma pack(n)`, which caps alignment at `n` rather than 1.
8. **Reading a struct that does not fit in one buffer:** one too large for memory, or in pieces that are not worth joining. It would take a reader that gives fields or items one at a time, to be designed when something needs it.
9. **`defineStruct` and `defineArray`:** side by side with this for good, or built on it one day.
10. **Speed:** fields after a variable part read a per-view base offset. Benchmarks for them wait until the design settles.
11. **Fields that a view does not have,** but that are only in the layout. They have no name, so `check` reports the struct they are in, and a constant in one cannot be written.
12. **When wrong values matter.** Only when asked, for now, by `check`. An access that rejects what does not hold (an option of `read`, say) could come later, most likely for a stream reader, which has to find where a packet starts.
13. **Whether `constant` and `check` are worth having,** now that a constant is not written by itself. A program can compare a magic number too.
14. **Fields counted from the end.** `e.rest` is the last field, so there is no way yet to write a checksum after it, whose place is 4 bytes before the end, unless something else says how large what is before it is.
15. **Names:** `namespace`, `constant`, `layout`, `seq`, `par`, `rest`, `until`, `le` and `be`, and where they are exported.
16. **Types that are not in one place.** `at` is for a type that is one run of bytes. One could be in several, such as a number split between two fields, or in none, if it is only worked out from others. Such a type would take something else in place of `at`.
17. **Structs that need a number from outside** other than their size, such as an entry of a table whose format version is in the file's header. It could be an option of its field.
18. **How a tool looks into a type,** to write documentation or WGSL from it: there is no public way to ask a type for its fields and what was said of them.
19. **Numbers in a nested struct that others depend on,** such as the length in a header that many messages start with. Fields that are `static`, and so are part of what a struct shows to the one it is in, could say which of them can be used. It is not needed yet: until then, the header's fields can be written in the struct itself, or the program that uses the types can check that the two agree.
20. **Values of fields in parallel.** `read` gives every field, so it fails if one of them cannot be what is there. A view does not. Something would have to say which are there: a tag that hides the others would do, now that it has no part in where fields are.
21. **Resizing.** Writing never moves other data. Something like a struct could one day allow it, by recording splices of the buffer under it, to be made when it is done. Nothing needs that yet.
22. **Fields that are there if there is space for them,** in formats where the size of a block is all that says which it has, and newer versions add some at the end. When one is read, the size says which are there. When one is made, those that are given say the size.
23. **Fields whose type a tag says,** where the tag also says how large they are, so that they cannot be in parallel. TCP's options are the one case so far, and a function goes through those.
