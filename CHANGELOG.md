# Changelog

## 0.17.0-pre — 2026-04-12

- Add variable-length `string` field: `byteLength` is now optional and defaults to the end of the struct's buffer.
- Add `bytes` field: returns a live `Uint8Array` view into the struct's buffer, with optional fixed or variable length.
- Speed up field access about 4–5x, and about 25x in programs that use many struct types: field getters no longer slow down as more struct classes pass through them, including in Node 22.
- BREAKING: Every struct is now a DataView internally: `Struct` extends `DataView`, and field accessors call DataView methods on the struct itself. `Struct.prototype` has a null prototype, so structs inherit no DataView methods and no `Object.prototype` methods: every property name is free for fields, and `String(struct)` throws. `ArrayBuffer.isView(struct)` is now true, and `structuredClone(struct)` returns a plain `DataView`.
- BREAKING: Remove `dataViewSymbol`; structs no longer hold a separate DataView. `AnyStruct` is now `Struct`, and `instanceof Struct` checks the prototype chain instead of looking for that symbol key.
- `structDataView()` and `Struct.toDataView()` return a DataView over the struct's memory, created on first use and then reused. Calling a field accessor or `structDataView()` on an object that is not a struct throws a `TypeError`.
- `string` fields work where there is no `TextDecoder` or `TextEncoder` (QuickJS, for example), using a pure-JS UTF-8 decoder and encoder that read and write the same bytes the same way: malformed input decodes to U+FFFD, a lone surrogate encodes as U+FFFD, and a value too long for the field stops before the first character that does not fit. Before, defining a `string` field there threw a `ReferenceError`.
- `f16` and `f16be` fields and arrays work where DataView has no `getFloat16` and `setFloat16` (Node 22, for example), using a pure-JS conversion that rounds the same way. Before, defining an `f16` or `f16be` field there threw a `TypeError`.
- Iterating a `defineArray` array is about 10% faster. It reads the array's length once, when iteration starts, so items added by growing a resizable buffer during iteration are no longer visited.
- `util.inspect()` and `console.log()` show a struct's fields, as `Point [Struct] { x: 1.5, y: 2 }`, and show arrays as lists of their items. Before, Node showed every struct's `buffer`, `byteOffset`, and `byteLength` as `undefined`, and no fields.
- `Struct.prototype[Symbol.toStringTag]` is now a data property with the value `"Struct"`, like `DataView.prototype[Symbol.toStringTag]`. It was a getter returning `Struct.name`, which changes when a bundler renames classes.
- `defineArray` holds structs or scalar values, and its items behave like struct fields of the same type. `defineArray({ of: Particle })` gives live views of its items, as before. `defineArray({ of: f32 })`, or any other fixed-size field type, gives values: read them with `item(i)` and write them with `setItem(i, value)`. They may start at any byte offset, in either byte order, and include 64-bit integers (as bigints) and booleans.
- Every fixed-size field factory, `u8` to `f64` and `bool` and the big-endian `u16be` to `f64be`, is also a scalar type (`ScalarType<T>`): it has `BYTE_LENGTH`, `decode(view, byteOffset)`, and `encode(view, byteOffset, value)`, where `view` is a struct or a `DataView`.
- `fromDataView({ BYTE_LENGTH, decode, encode })` makes a scalar type of your own, whose `decode` and `encode` get a real `DataView` with methods. Like the built-in ones, it is also a field factory: `u24be(4)` is a field, and `defineArray({ of: u24be })` an array. Each access looks up the struct's DataView, so it is slower than a built-in scalar type.
- `defineArray`'s `byteStride` defaults to the `BYTE_LENGTH` of `of`, so declare `static BYTE_LENGTH` on a struct class to leave it out. `defineStruct` never works out `BYTE_LENGTH` from the fields.
- An array class with a fixed `length` has `BYTE_LENGTH` equal to `length * byteStride`, so `alloc()` needs no arguments, and the class can be the `of` of another array.
- Every array has `set(source, offset)` and `subarray(begin, end)`, like a TypedArray's. A struct array's `set` copies from an array of the same struct class and `byteStride`. A subarray has no fixed length.
- Reading a `substruct` field is faster, so nested structs are about 1.6x as fast to walk (a binary STL mesh's triangles, with a normal and three vertices each). It used to make a second, cached DataView for every outer struct.
- `substruct(ctor, offset)` without a length uses the inner class's static `BYTE_LENGTH`, if it has one. Before, it used the rest of the outer struct.
- BREAKING: A `string` field keeps a UTF-8 byte order mark at its start, as U+FEFF, so its bytes round-trip exactly. Before, reading it dropped the mark.
- BREAKING: `defineArray({ struct, byteStride })` is now `defineArray({ of, byteStride })`.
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
