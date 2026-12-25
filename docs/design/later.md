# Design: what may come later

What [binary formats as data](combinators.md) leaves out, for now: ideas and open questions. None of it is in the code.

## Kept out of the core, for now

These came up and were dropped or moved to a layer above, because the core does not need them:

- **A builder.** Earlier drafts declared structs in JavaScript, with combinators and a scope (`le.obj((d) => ...)`). Turning such a declaration into data is mostly mechanical, so it added a second way to say everything, and each new feature had to be designed twice. It is gone from the code (last in commit `78d100a`), to concentrate on the data. Something like it will probably come back, as one way to make a library.
- **Members that end at a terminator, outside a fence** (a string that ends at its zero): nothing says how long one is, so `alloc` cannot make room for it, and writing it would move every later field. Inside a fence they are fine: the fence's size is known, so no later field depends on the scan. A basic type that can say how long a value is, in the bytes or on its own, would allow a read-only one anywhere: `place` would give its end, as it does for a struct. Members that start with their own length are fine anywhere.
- **Streaming in every type:** most framed protocols put the length in a fixed header, so a stream reader needs only "given these first bytes, how long is the record?", which is resolving the layout with "need more bytes" as a possible answer: [`measure`](combinators.md#streams). Reading streams is a layer on top, for packed layouts (not C or WGSL). Decoders (below) go before or after its framing.
- **Decoders, on streams and on regions** (Kaitai's `process`; SLIP, zlib, XOR): a decoder transforms bytes, so it should work on a stream as well as on one region, which is a stream of one chunk. Wanted, but not now. A stream pipeline mixes decoders with framing in either order: SLIP frames the escaped bytes at each `0xC0`, then unescapes each frame; a compressed stream inflates first, then frames. Within a struct, a decoded region is a fence whose member reads as a read-only view over the decoded copy, so that a write cannot silently land in a copy. Leaning: a decoder is synchronous and incremental, as `TextDecoder` is (`decode(chunk, { stream: true })`), so that a struct can decode a region while reading a view, and a `TransformStream` wraps it for asynchronous pipelines. An algorithm the platform offers only asynchronously (`DecompressionStream`) is reimplemented synchronously. Open when it comes: whether a region decodes when the view is made, on first read (then cached), or on every read; whether its member is a read-only view of the struct or a plain object, as `decode` gives; and terminated regions (up to a `0xC0`), the simplest case of sizes from bytes. Encoding back is further out: in a region, the encoded size may not fit.
- **Acting on validation** (`throwIfInvalid`, or checks when a view is made): the library says what a checksum covers and whether it matches, and the caller decides what a mismatch means. Fields that read as objects with a validity check were dropped too: checksum and constant fields read as plain values.

## The layouts of C and WGSL

| Topic | Decision |
| --- | --- |
| Layout rules | A `struct` says where each of its fields is. C, WGSL and Rust place fields by rules of their own, which are the environment's to give, so that the core knows no language's rules; how is [not decided](#not-decided-yet). Kaitai is not a layout: a .ksy spec imports to a library (see [Kaitai import](#kaitai-import)). |
| C and WGSL structs | The goal is to read the bytes a C or WGSL declaration describes, so each follows its language's rules exactly. Fixed minimum size, with at most one flexible last member. Not expected to be read from streams: they describe memory shared with C code or a GPU, not framed messages. |
| C layout | C's own rules, with GCC and Clang's `packed` and C's `alignas`, for members and for whole structs. As in C: a struct is laid out once and packing does not reach into the structs it holds; a packed struct has alignment 1 unless `alignas` raises it; a packed struct places its members ignoring their alignment, except where a member has an explicit `alignas`. |
| WGSL layout | WGSL's own rules, with `@align(n)` and `@size(n)`, which can only make a member's alignment or size larger. A layout that breaks WGSL's rules for host-shareable memory is rejected when it is defined, as a shader would fail to compile. |
| Alignment | Every type has an alignment (1 for most packed types). Each layout places a type by its own language's rules about alignment (above). A view's offset within a buffer is not checked against the type's alignment: DataView reads at any offset, and requirements such as WebGPU's offset alignment for binding a buffer belong to the code that binds it. |

## Types with parameters, and their context

To be worked out again: this was first written before basic types became the environment's, which covers part of it. A library that uses a type `T` without declaring it can be bound once with `T` as `f32` and once as `i32`, or as `f16`, whose size is another, if the struct's hook places what follows. What that does not cover is one library using the same struct with two different `T`s.

WGSL writes `mat3x3<T>`, and a struct written once should serve for `f32` and for `f16`, with `T` given by where the struct is used. Kaitai's `meta` is the same idea. So a type may have **parameters**, and the **context** it is used in binds them. What should hold, however it is spelled:

- **A type's free parameters** are its own unbound ones and its members'. They are bound explicitly or by the context: a struct binds its members' free parameters to its own bindings, and those it has not bound stay free and become its own. A binding made inside wins over one from outside, so a type that fixes its byte order keeps it wherever it is used (Kaitai's meta inheritance), and a free one is filled in where it is used.
- **Parameters are static: one layout per type and bindings.** Bound parameters change accessors, sizes and alignments, so binding them makes a separate layout, planned for those bindings and cached. A parameter whose value comes from the data, such as Kaitai's calculated endianness, makes a tagged union of its layouts.
- **A type with a free parameter is not complete:** a view of it is an error, and so is a struct that places it without binding the parameter.
- **Which context passes through:** a layout's structs bind and pass on the parameters of that layout, through regions holding structs of the same layout too; a struct of another layout neither binds nor passes them on, and a fence blocks all of them, so a type in a fence is bound inside the fence or not at all.

Values are not type parameters: a length that a hook reads is resolved per view, and one plan serves them all. A type parameter changes the plan; a value changes only where things are in one view.

## Kaitai import

**Kaitai is not a layout.** With hooks, positions, struct sizes, fixed values, and tagged unions in the core, a .ksy spec's `seq` places its members exactly as a packed struct does, so the importer (`fromKaitai`) makes a library, and its hooks:

| Kaitai | Library |
| --- | --- |
| `seq` | `fields`, each with its offset worked out if it is fixed, and else placed by the hook |
| `size`, `repeat: expr`, `repeat: eos` | a region: the `size` or `length` that the hook gives, or the rest |
| `size` with `type` (a substream) | a field with a `size` whose type is a struct; `_io` is the region |
| `pos` instances | fields that the hook places |
| the size of a type given by its parent | the region holding it |
| `contents` | a fixed `value` |
| `valid` | a fixed `value`, or an `onFinish` hook |
| value instances | worked out in the `onLayout` hook, if the layout reads them; else a getter on a class |
| `switch-on`, `if` | tagged unions |
| `_parent`, `_root` | the hook of the outer struct, which places what depends on them; [not all of them](#not-decided-yet) |
| `strz`, `str` with `encoding` | basic types without a size, one for each encoding |
| expressions | hooks, compiled by the importer with Kaitai's semantics (`/` and `%` round toward negative infinity) |

What Kaitai needs beyond that is not Kaitai's own, and every packed layout gets it too: **bitfields**, for `b1` to `b64` and `bit-endian` (IPv4's header length wants them as well; [not decided yet](#not-decided-yet)), and **parameters** for a byte order that is only known when bytes are read.

A Kaitai type depends on its context in two ways, and the importer models both:

- **`meta` (`endian`, `bit-endian`, `encoding`) follows how the types are written:** a type under `types:` takes each key it does not set from the type it is written in, key by key.
- **`_parent`, `_root` and `_io` follow where the type is used:** the instance whose member it is, the outermost instance, and the region it is read from.
- **A calculated endianness (`endian: { switch-on: … }`) is both:** a nested type with no endian of its own takes the parent's decision, made per instance.

In Kaitai's own generated code, `_parent` and `_root` are pointers held by every object, and `seq` is read eagerly, in order, while instances are read lazily. Its expressions cannot change anything: a child reads its parent and never writes it.

**Meta chooses basic types.** Most of it is settled when a spec is imported: a `u4` in a big-endian type is the library's `u32be`. What is not settled then, such as a calculated endianness, needs parameters.

**`_parent`, `_root` and `_io` are compiled out where possible.** An expression that reads them compiles out when it can be evaluated while the layout is resolved, in the order it is resolved. No view then holds a link to its parent:

- **`_parent.x` and `_root.a.b`, where the target is read earlier**, the common case (a count or size in a header). The hook of the struct around it can use it to size what it places. A type whose own layout reads it needs a number from outside, as Kaitai's written `params` give, which structs do not take now ([question 21](#not-decided-yet)). The rules for any field read by the layout apply: read before it is used, then a read-only snapshot.
- **`_io.size`, `_io.pos` and `_io.eof`** in sizes, counts and conditions: the size of the region being resolved and the offset in it.
- **`_root._io`, for absolute positions:** every view already holds the DataView of the whole buffer, so this is a base offset, a number.
- **A calculated endianness:** each nested type that sets none reads the parent's resolved endianness the same way.

What does not compile out:

- **A field read later.** Kaitai reads it as null; here it is an error when the library is bound.
- **Instances, through `_parent` or not.** Kaitai's laziness lets an instance read anywhere, even instances that depend on each other in a cycle, and file formats with large offset tables (ELF, ZIP) are usable only lazily. Evaluating them while resolving would read data nobody asked for; a lazy, live version needs a link to the parent's view.
- **`repeat-until` with `_` and `_index`:** the sequence layer, not struct layouts.
- **`process`** (XOR, zlib, and the like): it reads bytes that are not in the buffer, so its result is a copy, not a view. See decoders, [kept out for now](#kept-out-of-the-core-for-now).

**Order.** Most of this is worth doing only once the core has what every packed layout needs:

1. Tagged unions (`switch-on`, `if`, and a calculated endianness), with `optional` rebuilt on them.
2. Parameters, for WGSL's and C's generic types and for a byte order known only from the bytes.
3. Bitfields.
4. Kaitai import, for specs without `_parent`, `_root` or `_io`; others raise an unsupported-feature error, as `fromKaitai` in #15 does.
5. `_parent`, `_root` and `_io`, after counting how many formats in Kaitai's gallery need them, and in which form.
6. Lazy instances, perhaps never as views: #15's records, which read data rather than view it, may be the better home.

A value from `_parent` used outside the layout (a value instance such as `_parent.scale * raw`) is a snapshot too, like every field the layout reads, so `scale` is read-only once an instance reads it. That matches Kaitai, where a changed field does not reach instances already computed until they are invalidated. A parent field read lazily stays out of reach, with lazy instances.

## Relation to work in progress

- **#15** (`claude/bold-hopper-l26ucc`) has much of the machinery: `cLayout`, `wgslLayout`, and `kaitaiLayout` work out fixed offsets by a language's rules; records (`sized`, `rest`, `repeat`, `oneOf`, codecs) resolve data-dependent sizes in a `measure` pass, read from streams, and fill in length fields on write. Records give copied snapshots, not live views, and live outside the struct classes; this design brings the two together.
- **#14** (documentation generator) reads what field factories record about each field. The library would be its source, and the generator would document sibling references by name. Its `remarks` and #15's `doc` still need to be reconciled into one form.

## Not decided yet

1. **Tagged unions, when no case matches:** the view fails when it is made, the member is absent, or a default case reads it. A case for any other tag overlaps the literal cases, so where one exists, checking the tag cannot narrow the member to one case.
2. **How an `onFinish` hook finds a field's bytes.** It has all of the struct's, and a view. Where a field after a part of variable size starts, it has to work out again, though the `onLayout` hook has. It could be given the fields as that hook is, with their places.
3. **Whether a field can be read-only for other reasons,** such as a checksum, which `alloc` should not take, but a program should not write either: `"readonly": true` is for what is decided when a struct is made. Or a struct or an array whose members all are: now only a value can say it.
4. **Sizes from what is not a length:** a text that ends at its zero byte, or a block that ends at a marker. A hook sees only fields, so a type would have to say where a value of its own ends.

5. **Bitfields.** IPv4's header length is a nibble, read here with a hook; with bitfields it would be a field. Proposed: a bitfield is some of the bits of a wider integer, counted from its least significant bit. Both halves of IPv4's first byte are at 0:

   ```json
   "version": { "at": 0, "type": "bits", "of": "u8", "from": 4, "count": 4 },
   "ihl": { "at": 0, "type": "bits", "of": "u8", "from": 0, "count": 4, "readonly": true }
   ```

   The integer's type gives the byte order, and counting by value rather than by position means there is no bit order to declare. Several fields can be at the same bytes, so this needs nothing more of positions, but writing one must keep the bits of the others. How a compiler shares integers out among C's bitfields depends on the platform, so it is a layout's to say (question 7). Kaitai's `b1` to `b64`, with a `bit-endian`, turn into these when a spec is imported. Not settled: signed ones, and one that no integer type covers. A field that must equal a size it does not give waits for a more general constraint engine.

6. **Alignment in the neutral layouts:** C places an aligned type misaligned inside a packed struct, and WGSL rejects the definition. When a binary (packed) struct holds a C or WGSL struct, does it follow C (place it at the next byte, misaligned), reject the definition, or pad?
7. **How a program gives the layout rules of a language,** such as C, WGSL, or fields that simply follow one another. The type is one the environment gives, such as `c.struct`, whose fields are a list without an `at`. A rule cannot place one field at a time: Rust reorders the fields of a struct that is not `repr(C)`, and promises nothing about where it puts them. Proposed: a layout is a function that is given the whole declaration and gives back where each field is, and the struct's size and alignment.

   ```json
   "Point": { "type": "c.struct", "fields": [{ "name": "tag", "type": "u8" }, { "name": "x", "type": "f64le" }] }
   ```

   ```ts
   layouts["c.struct"](fields) // { size: 16, align: 8, at: { tag: 0, x: 8 } }
   ```

   `bind` runs it once, and the result is an ordinary `struct`, checked and read as one written by hand. So the core has one kind of struct, a tool can print the offsets a rule gave, and for Rust the function can look up offsets that the compiler printed (`offset_of!`), since it cannot work them out. An offset can be any that `at` can. Fields that follow one another and vary in size are for an `onLayout` hook instead. That could be a rule for fixed sizes too, once a field says its alignment, but `bind` would not know the offsets, so a tool could not print them. A layout places the fields and adds none, so TypeScript can still infer them from the data. Not settled: how a type says its alignment, how `packed` and `alignas` are said, and whether to emulate MSVC's `#pragma pack(n)`, which caps alignment at `n` rather than 1.

8. **Whether a fixed value is the best way to write a constant.** It is the choice for now. The alternative is the bytes themselves, which need no type to compare or write, but are harder to read and to write by hand.
9. **Whether standard type names are enough.** They are the choice for now. The alternative is a declaration that says more than a type's size: its byte order, and whether it is signed.
10. **Reading a struct that does not fit in one buffer:** one too large for memory, or in pieces that are not worth joining. A view needs its bytes in one buffer. It would take a reader that gives fields or items one at a time, to be designed when something needs it.
11. **Libraries that use other libraries.** Not wanted now: a type that two libraries use is written in both, with the types and hooks it uses.
12. **`defineStruct` and `defineArray`:** side by side with libraries for good, or built on them one day.
13. **Speed:** fields after a variable part read a per-view base offset. Benchmarks for them wait until the design settles. Reading through an environment's functions should cost what it does now, since the field accessors already call functions given to them; that is to be measured.
14. **Less to write:** a way to make a struct from values rather than from what its layout reads (a helper that works a length out from a payload), on top of `alloc`.
15. **When wrong values matter.** Only when asked, for now, by `check` and `update`. An access that rejects what does not hold (an option of `read`, say) could come later, most likely for a stream reader, which has to find where a packet starts.
16. **Whether a rule should say more.** `undefined` from an `onFinish` hook says that a field is wrong, but not why, and a rule about several fields has to choose which to report.
17. **Names:** `bind`, `of`, `value`, `hooks`, `onLayout`, `onFinish`, and where the ready-made environment is exported.
18. **How the data says what the draft lacks:** a struct placed by prefix, and a tagged union.
19. **Parts that follow one another.** A hook that goes through the fields places them, whatever they are. Whether the ready-made environment should have that one, and the one for bytes that start with their length, is open.
20. **Types that are not in one place.** `at` is one way for a field to say where it is, for a type that is one run of bytes. One could be in several, such as a number split between two fields, or in none, if it is only worked out from others. Such a type would say what it needs in place of `at`.
21. **Structs that need a number from outside** other than the size of their space, such as an entry of a table whose format version is in the file's header. Vars did this, at the cost of a notation, a list on every struct in between, and a second argument to every constructor. If it comes back, it would be something that `place` gives to the hook of what it places, and nothing in the data.
