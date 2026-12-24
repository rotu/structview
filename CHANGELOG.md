# Changelog

## Unreleased

- Add `binary({ endian })`, a first version of struct types made from combinators (see docs/design/combinators.md). `le.struct({ ... })` returns a layout whose members are placed one after another: a value, not a class, which functions take to access bytes; `le.obj((d) => ({ params, fields, byteLength }))` gives a scope `d` whose fields other members can depend on, and lists what the struct needs as its params (`d.param()` for a value from where it is used, given in another struct with `d.bind(Type, { ... })`; a read-only field that the layout reads; `d.space`, the space it is given): sizes and counts from earlier fields (`d.bytes({ length: n })`), values derived with `d.calc(inputs, fn)`, positions as values (`d.abs(offset, member)`, `d.abs({ end }, member)` for a member that ends there, `d.rel(offset, member)`, and `d.offset(member)` and `d.end(member)` to read where a member is), fixed values (`d.static`, `d.const`, `d.expect`), checksums over a span of positions (`d.checksum(d.u16, sum16, d.span(d.offset(header), d.end(payload)))`), and the struct's own size (`d.space`, `byteLength`). `view(Type, buffer)` gives a live view, typed as `View<typeof Type>`: it resolves the layout once and requires the bytes to match it exactly. `viewPrefix(Type, buffer)` views a struct at the start of longer bytes. `measure(Type, bytes)` gives how many bytes the struct at the start of `bytes` takes, or while some of it is missing, at least how many, for reading a stream. Also `optional`, `array`, fences (`le.as(region, contents)`) with the `utf8` and `cstring` codecs, `alloc(Type, params)`, which takes the struct's params (and members' params under the member's name) and writes them and the constants, leaving the other fields to be set on the view, `check` and `update` for constraints and checksums (in arrays' items too), `le.union({ ... })` for members that all start at 0, as in C, and each type's layout information under the `layout` symbol (`layoutOf(type)` for any member type). Experimental: the API may change.
- Add `decode(struct)` and `encode(struct, values)`, which copy values between any struct (a class from `defineStruct` or `defineArray`, or a view of a layout) and an ordinary object, recursively. `decode` gives plain objects and arrays, typed as `Plain<Struct>`, which can be spread, logged, or cloned. `encode` takes an object of any of the struct's members, or another struct with the same ones; it changes no lengths, and gives back the struct.
- Classes from `defineStruct` have layout information too, `Class[layout]`: the fields that field factories made, with their offsets and types, and the class's size (its static `BYTE_LENGTH` if it declares one). They can be members of a struct from `binary(...).struct` without a `BYTE_LENGTH`. Their fields behave as before.
- BREAKING: Require Node 24 or later. In Node 22, field access in a program with many struct classes is several times slower than in Node 24 and later (see 0.17.0), and CI no longer tests it.
- Add `biguintbe` and `bigintbe`: big-endian integer fields of any byte length, like `biguintle` and `bigintle`.
- `biguintle` and `bigintle` (and the new big-endian ones) take their byte length as a number, as `string` and `bytes` do: `biguintle(2, 12)`. Deprecate the `{ byteLength: 12 }` form, which still works for `biguintle` and `bigintle`.
- `bigintle` checks its byte length, as `biguintle` did. Before, a byte length of 0 made a field that always read `0n`.
- BREAKING: Every size and position given where a struct, field, or array is defined, and the `offset` of an array's `set`, is checked the same way: one that is not a number (or is missing) throws a `TypeError`, and a number that is not an integer in range a `RangeError`. Before, some checks threw a `RangeError` for a value that was not a number, and `biguintle` threw a `TypeError` for a byte length of 0.
- BREAKING: Field factories check their offset and length when the field is defined, not when it is read: `u8(-1)`, `u8(1.5)`, `u8("2")`, `string(0, -1)`, and `substruct(S, -1)` throw. Before, most of them threw only when the field was read, and some read the wrong bytes: `u8(1.5)` read byte 1, and `u8("2")` read byte 2 of a struct at offset 0 but byte 122 of one at offset 12. An `array` field also checks a fixed `length` or `byteLength` when it is defined.
- The `Struct` constructor checks `byteOffset` and `byteLength` before it allocates a buffer.
- Deprecate the `typedArray` field: use an `array` field, such as `array(f32, 4, { length: count })`. It can start at any byte offset and be big-endian, and takes its length from a field itself rather than the field's name.
- Rename `substruct`'s third parameter from `bytelength` to `byteLength`, as everywhere else. Only the name changes.

## 0.17.0 — 2026-12-08

- Add variable-length `string` field: `byteLength` is now optional and defaults to the end of the struct.
- Add `bytes` field: returns a live `Uint8Array` view into the struct's buffer, with optional fixed or variable length.
- Making a struct no longer makes a DataView. Every struct over a buffer shares one DataView of the whole buffer, and holds where it starts in it and its length, under symbol keys. `new` on a struct class takes about 0.6x as long as `new DataView` in Node 24 and later, and 0.7–0.9x in Node 22; in 0.16 it took about 1.6x.
- An array's `item(i)`, its iterator, and `substruct` fields make structs without running the struct class's constructor: each is an instance of the class over the right bytes, and nothing more. V8 can then often avoid allocating them at all. Walking a binary STL mesh (each triangle a normal and an array of three vertices) takes about 1.5x as long as hand-written DataView code with index loops, and about 2x with `for..of`, however many other array types the program iterates (Node 22 is slower, see below); in 0.16 it took 300–450x.
- Code that reaches many structs in one function, such as `t.vertices.item(j).x` for every field, takes about 1.6x as long as hand-written DataView code in Node 26, against 700–1100x in 0.16: the library's code on that path is small enough for V8 to inline all of it. Node 24 inlines less of it, and takes 45–80x.
- Once an iterator over an array of structs is done, `next()` returns `{ done: true, value }` with `value` a struct just past the last item, not `undefined`. `for..of`, spreading, and destructuring never read it, and it lets V8 avoid allocating the items of a `for..of` loop.
- Once an iterator over an array of scalars is done, `next()` returns `{ done: true, value }` with `value` what the type reads from zeroed bytes (0, 0n, or false), not `undefined`. As with arrays of structs, `for..of` and the like never read it; it lets V8 avoid allocating each number. `for..of` over an `f64` array takes about 3x as long as a DataView loop.
- An array of scalars' `set(source)` reads an Array source by index, as `TypedArray.prototype.set` does, and writes each value directly: about 1.3x as long as a DataView loop. Any other iterable is read through its iterator, stopping at its `length`.
- BREAKING: A struct subclass's constructor no longer runs for the structs that `item(i)`, iteration, and `substruct` fields give.
- BREAKING: Field reads and writes are bounds-checked against the struct's buffer, not the struct itself: a field that lies past the end of its struct, but within the buffer, reads and writes the bytes there.
- In Node 22, field access in a program with many struct classes is several times slower than in Node 24 and later (about 5–14x as long as hand-written DataView code, against 0.9–1.2x), about as slow as in 0.16. In Node 24 and later it is 20–25x as fast as in 0.16.
- `Struct.prototype` has a null prototype, so structs inherit no `Object.prototype` methods: every property name is free for fields, and `String(struct)` throws.
- Deprecate the `bigendian` namespace object: import `u16be`, `f32be`, and the other big-endian fields directly. Deprecate `AnyStruct`: use `Struct`. `element()` on arrays of structs stays deprecated: use `item()`.
- BREAKING: Remove `dataViewSymbol`. `AnyStruct` is now `Struct`, and `instanceof Struct` checks the prototype chain instead of looking for that symbol key.
- `structDataView()` and `Struct.toDataView()` make a DataView of exactly the struct's memory the first time they are called on a struct, and return the same one after that.
- No longer published to JSR: install `@rotu/structview` from npm. 0.16.2 is the last version on JSR.
- The npm package no longer includes the TypeScript source (`src/`). Its JavaScript has source maps instead, which embed the source, so debuggers and stack traces (in Node, with `--enable-source-maps`) show the original files and lines.
- The npm package's exports point every runtime and bundler at the built JavaScript in `dist/`, with a declaration file (`.d.ts`) next to each entry point. Before, Node got JavaScript without types, and everything else, including TypeScript with `bundler` resolution, got the TypeScript source, which browsers cannot run and TypeScript checked under the user's compiler options.
- `f16` and `f16be` fields and arrays work where DataView has no `getFloat16` and `setFloat16` (Node 22, for example), using a pure-JS conversion that rounds the same way. Before, defining an `f16` or `f16be` field there threw a `TypeError`.
- Iterating a `defineArray` array of structs takes under 1 ns per item in Node 24 and later, and about 17 ns in Node 22, against about 350 ns in 0.16. It reads the array's length once, when iteration starts, so items added by growing a resizable buffer during iteration are no longer visited.
- `Struct.prototype[Symbol.toStringTag]` is now a data property with the value `"Struct"`, like `DataView.prototype[Symbol.toStringTag]`. It was a getter returning `Struct.name`, which changes when a bundler renames classes.
- `defineArray` holds structs or scalar values, and its items behave like struct fields of the same type. `defineArray({ of: Particle })` gives live views of its items, as before. `defineArray({ of: f32 })`, or any other fixed-size field type, gives values: read them with `item(i)` and write them with `setItem(i, value)`. They may start at any byte offset, in either byte order, and include 64-bit integers (as bigints) and booleans.
- Every fixed-size field factory, `u8` to `f64` and `bool` and the big-endian `u16be` to `f64be`, is also a scalar type (`ScalarType<T>`): it has `BYTE_LENGTH`, `decode(dataView, byteOffset)`, and `encode(dataView, byteOffset, value)`. Arrays and fields pass the DataView of the whole buffer, and the value's offset in it.
- `array(of, byteOffset, { length })` is a field for an array whose length the struct gives: `length` (a number of items) or `byteLength` (a size in bytes) is a number or a numeric field, such as `u32(0)`; with neither, the array runs to the end of the struct. Reading the field gives an array with the length read at that time, and throws a `RangeError` if the length is invalid or the array does not fit. Unlike a `defineArray` array, the last item needs only its own size, not a whole `byteStride`, so items interleaved with other data can end the struct.
- `fromStruct(get, set?)` is a field computed from the struct's other fields, for example an array field's `length` when no single field holds it.
- `fromDataView({ BYTE_LENGTH, decode, encode })` makes a scalar type of your own into a field factory too: `u24be(4)` is a field, and `defineArray({ of: u24be })` an array.
- `defineArray`'s `byteStride` defaults to the `BYTE_LENGTH` of `of`, so declare `static BYTE_LENGTH` on a struct class to leave it out. `defineStruct` never works out `BYTE_LENGTH` from the fields.
- An array class with a fixed `length` has `BYTE_LENGTH` equal to `length * byteStride`, so `alloc()` needs no arguments, and the class can be the `of` of another array.
- Every array has `set(source, offset)` and `subarray(begin, end)`, like a TypedArray's. A struct array's `set` copies from an array of the same struct class and `byteStride`. A subarray has no fixed length.
- `substruct(ctor, offset)` without a length uses the inner class's static `BYTE_LENGTH`, if it has one. Before, it used the rest of the outer struct.
- Deprecate `defineArray`'s `struct` option: give the struct class as `of`, as in `defineArray({ of: Particle })`. `struct` still works, but an array takes one or the other, not both.
- BREAKING: An array's `item(i)` throws a `RangeError` unless `i` is an integer from 0 up to (not including) its `length`. Before, `item(-1)` read the bytes before the array without complaint.
- BREAKING: An array without a fixed `length` holds as many whole items as fit in its bytes. Before, its `length` could be fractional, such as 2.5.

## 0.16.2 — 2026-04-05

- Fix npm package imports under Node by shipping JavaScript entrypoints instead of relying on TypeScript-only package resolution from `node_modules`.

## 0.16.1 — 2026-04-02

- Align release publishing so npm and JSR stay version-synchronized.

## 0.16.0 — 2026-04-01

- BREAKING: `Struct` no longer calls `Object.preventExtensions()` during construction. If you want non-extensible instances, call `Object.preventExtensions()` yourself after object construction.

## 0.15.0 — 2026-03-27

- cc3b63a — Fix fromDataView: enumerable, complete comment, optional setter, readonly inference (#5)

## 0.14.1 — 2026-01-20

- 6367cf8 — minor fixes

## 0.14.0 — 2026-01-10

- 8149f55 — type defineArray with item method instead of element

## 0.13.1 — 2026-01-10

- 338cc56 — ci: test in Node and Bun

## 0.13.0 — 2025-11-10

- 703ee48 — Support static `.alloc` method and static `BYTE_LENGTH` field for fixed-sized structs

## 0.12.0 — 2025-10-22

- a92e393 — infer fields with no setter as readonly

## 0.11.1 — 2025-10-22

- ca94807 — Make `instanceof Struct` work better when bundled

## 0.11.0 — 2025-10-21

- d8ea5bd — `defineStruct` will now make properties enumerable if not specified

## 0.10.3 — 2025-10-20

- 345f6a4 — export bigendian module in npm build

## 0.10.2 — 2025-10-20

- ccc734e — Add bigendian to main module exports

## 0.10.1 — 2025-10-19

- feaf6c3 — Move `fromDataView` to `fields`

## 0.10.0 — 2025-10-15

- 980b488 — Support native TypedArray fields

## 0.9.0 — 2025-10-12

- a7abdfa — reorganize - no functional changes

## 0.8.2 — 2025-10-12

- 8bd28e5 — Another fix for Node tests

## 0.8.1 — 2025-10-12

- 84f20aa — fix for running tests under Node

## 0.8.0 — 2025-10-12

- f2b19b8 — bigint

## 0.7.3 — 2025-10-11

- 8c1bd00 — tighten up types

## 0.7.2 — 2025-10-11

- 5b337ab — better typing for array types

## 0.7.1 — 2025-10-11

- 9e6d578 — 0.7.1

## 0.7.0 — 2025-10-11

- 1849e1b — Publish to npm

## 0.6.1 — 2025-10-11

- ba74096 — 0.6.1

## 0.6.0 — 2025-10-10

- e64aebd — Add 1-byte boolean field declarator

## 0.5.0 — 2025-10-10

- caace83 — Struct constructor can allocate a struct if no buffer provided

## 0.4.2 — 2025-10-08

- d9966ea — Document arrays better

## 0.4.1 — 2025-10-07

- 9145818 — document bigendian

## 0.4.0 — 2025-10-07

- 802cd20 — Add big-endian support

## 0.3.0 — 2025-10-07

- 298a70e — Support dynamic-length arrays

## 0.2.0 — 2025-10-07

- 9a4e60c — Add support for statically-sized array of struct

## 0.1.2 — 2025-10-07

- 48a48c4 — fix property descriptor typing

## 0.1.1 — 2025-10-07

- 3d626b3 — Move example to readme

## 0.1.0 — 2025-10-06

- b4c4106 — wip
