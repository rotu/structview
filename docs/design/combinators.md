# Design: binary formats as data

Status: draft, from design discussions (2026-12-20 and 2026-12-24). Nothing here is final.

**The code is behind the design.** The direction in [Libraries and environments](#libraries-and-environments) is decided, and its details are proposals. There is a [draft](#the-draft) of it, which the package does not export yet.

## Why

Positions stay explicit: no layout depends on a language's assumed alignment unless the type says which language's rules it follows. Today a struct class's fields are property descriptors at fixed offsets, so a field whose position depends on the data (after a length-prefixed payload, say) cannot be declared. And a field that determines the layout, such as a length, should not be writable on an object whose layout already depends on it.

**A layout is data, and says nothing about how its bytes are accessed.** The same bytes are read in different ways: in place, at any member, over a buffer or a mapped file; in order, as they arrive, as values; or by a program in another language. So a layout is plain data that can be written as JSON, and what reads it is separate. A size is a fact about the layout, and only some layouts have a fixed one; a class with a static `BYTE_LENGTH` made it a fact about one way to read them.

So making a view of a struct over bytes has three stages:

1. Resolve the layout: read the lengths, counts, and tags that determine where everything is.
2. Check that the bytes cover that layout.
3. Return a view whose layout is fixed from then on.

A struct and the same struct followed by bytes it does not know about are different things. A struct may depend on its size in ways that matter (its first half read one way and its second another, or valid only if a length field matches its size), so what happens to bytes past a struct's members is decided where it is placed, and by default they are an error.

## Libraries and environments

A format is described in two parts, and binding puts them together:

- A **library** is data: a JSON object that declares types by name. A type is what some bytes are and what they should hold: a basic type such as `u16le`, a magic number, a checksum, or a struct. It holds no functions.
- An **environment** is code: it gives the names the meaning that data cannot, such as how a `u16le` is read from a `DataView`, how a checksum is worked out, and how a length in the bytes gives a position.
- **`bind(library, environment)`** checks the two against each other once, and gives what reads and writes each struct.

```ts
const net = bind(library, environment) // a missing type or hook fails here, not at the first packet
const p = new net.Packet(bytes)
const q = net.Packet.alloc({ tile: { width: 8, height: 8 } })
```

### The library

```json
{
  "types": {
    "Magic": { "type": "u16le", "value": 21058 },
    "Tile": {
      "type": "struct",
      "onLayout": "tile_pixels",
      "fields": {
        "width": { "at": 0, "type": "u8" },
        "height": { "at": 1, "type": "u8" },
        "pixels": { "type": "bytes" }
      }
    },
    "Packet": {
      "type": "struct",
      "onLayout": "packet_layout",
      "onFinish": "packet_values",
      "fields": {
        "start": { "at": 0, "type": "Magic" },
        "version": { "at": 2, "type": "u8" },
        "reserved": { "at": 3, "type": "u8", "value": 0 },
        "sum": { "at": 4, "type": "u16le" },
        "tile": { "at": 6, "type": "Tile" }
      }
    }
  }
}
```

The spelling is a sketch. What it settles:

- **Everything is a type, in one list,** and there are two sorts of name. A **basic** type, such as `u16le`, is one that the environment reads and writes. The rest have a **`type`**, and are made of others, so they need nothing from the environment.
- **A type is written one way everywhere: `"type"` says what kind it is, and the rest is what that kind takes.** A `struct` takes `fields`, and a `size` or an `onLayout` hook; an `array` or a `sequence` takes `of`; and the name of another type takes a `value` that it holds, or a `size`. It is the same in a field, in an `of`, and under a name of its own, so an array of arrays needs no notation of its own. An option that a kind does not take is an error.
- **A field is a type that also says where it is,** with `"at"`, and `optional` if a hook can leave it out. Its size is its type's, or for a basic type without one, such as text, the `size` that the field says.
- **A type that neither the library nor the environment has is an error** when the library is bound.
- **Fields are what the bytes hold, and a struct exposes them.** Something worked out from them, such as where a header ends, is not a field.
- **Positions and sizes are numbers,** and nothing else. Where a field's place depends on what the bytes hold, it has no `at`, and the struct's `onLayout` [hook](#hooks) places it. So data gets into a layout in one way only: a hook reads it, on purpose.
- **A struct without an `onLayout` hook has one layout, whatever the bytes.** It says its `size`, and each of its fields says where it is, and has a size that is always the same: `{ "type": "struct", "size": 4, "fields": { "x": { "at": 0, "type": "u16le" } } }`. The size is not worked out from the fields, so padding at the end needs no field, and a tool that reads the data needs no rule for it. A field that goes past it is an error when the library is bound. The data says all of the layout, and nothing in it means "the rest of the space" or "if there is room". Any other layout is the work of the struct's hook, even if all that varies is where its last field ends. That says where the struct ends, so a struct with one has no `size`.
- **Fields are keyed by name,** as types are.
- **A field says where it starts, unless the struct's hook does,** counted from the start of the struct it is in. For one that always starts at the same place that is a number, which repeats what the sizes before it add up to, on purpose: a field added in the middle of a struct moves nothing after it, so a change to a format is seen in each field it moves. A field without an `at` is for the struct's `onLayout` hook to place, and never means "after the one before". In a struct that names no such hook, one is an error when the library is bound. In one that does, a field that the hook does not place is an error when a struct is read or made.
- **The order of the keys means nothing,** since JSON does not promise to keep it. Fields that are placed by their order need another kind of type, whose fields are a list, which is [not decided](later.md#not-decided-yet).
- **Fields can overlap, and can have gaps between them.** Neither is an error: a gap can be padding, and two fields can be two ways to read the same bytes, as in a C `union`. So a field that should have moved when another grew, and did not, is not caught either. Where fields overlap, writing one changes the others.
- **Every struct is a type with a name.** A field, or an array's `of`, names it. So there is one kind of struct: each can have hooks, can be read, made and checked by itself, and has the same layout wherever it is used. Generated code needs the name too: a WGSL or C struct is declared by it.
- **Basic types are the environment's, and the core knows none:** it has no `u16` and no `string`. A library does not declare the ones it uses: a name that it does not have is the environment's. So a library cannot say what size a basic type has: only the environment does. One that the environment gives no size takes the size its place gives it, as text and raw bytes do. What the core does know is structure: `struct`, `array` and `sequence`, unions, optional members, sizes, positions, and fixed values.
- **Some type names are standard (for now).** A short, documented list of names says what their bytes mean, so that a library's JSON can be understood without its environment: `u8`, `i8` and `bool`; `u16`, `i16`, `u32`, `i32`, `u64`, `i64`, `f16`, `f32` and `f64`, each ending in `le` or `be`; and `bytes`, `utf8` and `cstring`, which have no size. The list is documentation: the core does not know it. It says what value the bytes stand for, not what an environment reads it as, such as a `bigint` or a `number`. Any other basic type is a program's own. Proposed: its name has a dot in it, as in `"cerulean.angle16"`, so that a name added to the list later cannot clash with it. If this turns out not to be enough, a declaration can say more about a type later, without changing the libraries there are.
- **Other types can be written in place.** `{ "at": 3, "type": "u8", "value": 0 }` is a constant used once, and needs no name. Nor does an array or a sequence used once. A type that needs something from the environment has a name, since that is how the environment finds it.
- **There is no arithmetic in the data.** It is all in [hooks](#hooks), which a struct names. The data says which fields a hook places. It does not say where the bytes put a field, or what a checksum covers, which a tool would need the hooks for: even for bytes that start with their own length, though one hook can do that for all of them. An expression language could be added later as another way to say it; it is not wanted now.
- **Recursion is possible, and not supported yet.** A struct can name itself in the data. Until it is supported, a cycle is an error when the library is bound: a cycle of fixed-size members has no size, and reading one that is not needs a limit on its depth for data that is not trusted.

### Arrays and sequences

Both are items of one type, one after another. What differs is how an item is found:

|  | `array` | `sequence` |
| --- | --- | --- |
| Item `i` starts at | `i * stride` | the end of item `i - 1` |
| The items' sizes | the same, or no more than the stride | can all differ |
| Finding one | is arithmetic, whatever the bytes hold | takes going through those before it |
| Its size | can be fixed, so one can be in a struct without a hook | never is |
| Bytes after the last | none: its size is that of its items | some, if it ends before its place does |
| Items | of any type with a size | structs, arrays, and sequences |

- **The data says which.** Neither turns into the other because of what its items are: what each promises to whoever reads the library would depend on a type somewhere else.
- **A list of bytes is usually better as `bytes`,** which reads as a `Uint8Array`, with all that JavaScript has for those. An array of `u8` is for bytes that are apart from each other.
- **A sequence of values is an error.** Those have one size, so they are an array.
- **An array has a `length` and a `stride`,** each of which the data says, or the hook that places it: `data.place({ at, length: length.value / 2 })`. The stride is not taken from the size of its items, since how a language spaces them is its own to say: in WGSL, a `vec3<f32>` takes 12 bytes, and an array has one every 16. Nothing works the length out from the space there is, so a hook that knows only a size divides it, and one that does not divide evenly is a `RangeError`, as any other length that is not a whole number is. An array of arrays needs both for each. One that is read by itself, and not as a field, needs them in the data.
- **A sequence can have a `length`, a size, or both.** With only a size, it has as many items as fill that, since there is no knowing how many those are without going through them.
- **When it is read, an array is a sequence that can do more.** A view of a sequence has only an iterator: its items are found by going through them, each time. A view of an array has that, and `length` and `item(i)`, so code that takes a sequence takes an array too. In the data they are two kinds, since what an array promises should not depend on what a hook gives: a `length` alone does not find an item, and a `stride` can be a hook's to say.
- **Whether items can be set is a third thing, apart from both.** `setItem` and `set` are there only for values that the environment can write and the library does not fix, on the view and in its type. Structs, arrays, and bytes are changed in place, through what the iterator gives. An iterator gives a value and not a way to set it, so nothing about going through a sequence promises that.

A sequence is defined by its steps, and an array is one whose steps are all its stride. From a place in it, and the bytes that there are, a step gives one of these:

|  | What it says |  |
| --- | --- | --- |
| `item` | the next item, and the cursor after it |  |
| `done` | there are no more, and where they end | It says so where its `length`, its size, or its hook does. |
| `more` | how many bytes it takes to tell | What that means is for its caller to say: a loop throws, and a stream waits. |

- **A step keeps nothing.** A cursor is a position, a count, and the item before. So a step can be taken again from the same cursor once there are more bytes, and a stream need not keep the items it has given.
- **What is wrong with an item is an error when it is reached,** and not when the view is made, if the sequence has a size. Without one, making the view goes through the items to find where they end, which is where the struct's next field, or its end, can be. Going through them all, as `check` does, finds what is wrong before anything is done with them.
- **An `onNext` hook says where the next item starts,** or `undefined`, if there is none: `(previous) => ({ at: previous.end + (previous.end % 2) })`. It is told of the item before, and of nothing else. It cannot go back, so a sequence always ends, and can be read from a stream. The item that says it is the last is an item too.
- **Bytes after the last item are not an error, and not part of the sequence.** There are some if a sequence ends before the place it was given does: `done` says where, and `remainder(view.options)` gives them. For one that its hook ends, the format allows it, as TCP's options do, which are padded. If a `length` ends it, its library has said two things that do not agree, so `check` reports it. A sequence with only a size has none: an item that does not fit is an error.
- **One without a length, a size, or a hook never says that it is done.** Only a stream can hold one: if the stream ends between two items, so does the sequence.

### Hooks

What data cannot say about a struct is in functions of the environment's, **hooks**. The struct names them, so its data says that they are there, and several structs can share one. The key says when a hook runs, and always starts with `on`; the name says what it works out. There are two:

|  | When it runs | What it does |
| --- | --- | --- |
| `onLayout` | when a struct is read or made, after the fields that the library places | places the others, and says where the struct ends |
| `onFinish` | when asked, by `check` or `update` | gives what fields should hold, now that the rest are filled in |

- **An `onLayout` hook is given the struct's fields,** by name. It places each field without an `at`, and then knows where that ends, so parts that each give their own size are placed one after another:

  ```ts
  length_prefixed(c) {
    const { length, data } = c.fields
    return { end: data.place({ at: length.end, size: length.value }).end }
  },
  person(c) {
    const { name, city, email } = c.fields
    const f1 = city.place({ at: name.end }) // the library places the first
    const f2 = email.place({ at: f1.end })
    return { end: f2.end }
  },
  ```

- **A field that has its place** has `at` and `end`, from the start of its struct, as in the data. A struct has `fields` too, so a hook can read a length in a shared header. An optional one that is not there is `undefined`.
- **Any field that is a value has a `value`,** and a layout can depend on all of them. That does not make those fields read-only: another field over the same bytes, another view, or the buffer itself could change them anyway.
- **So a view keeps the layout it is made with,** whatever is written later. Write a count of 3 where there were 2, and the view has 2 items still, inside the same bounds. View the bytes again for the new layout. An item of an array or a sequence is viewed each time it is asked for, so it has the layout of its bytes as they are then.
- **`place` says what the data does not:** `at`; the `size` of its place, or `to`, where that ends; for a sequence, its `length`; and for an array, its `length` and `stride` in place of a size. What the data says already is a type error. A place of no given size, for what would take the rest of the space, is an error, so a hook that means that says it: `data.place({ at, to: c.space })`.
- **A hook lays out the items of nested arrays too,** with `of`, which says the same of each item that is an array. So the struct that holds the sizes is the one that uses them, and a row need not be told its width:

  ```ts
  bmp_rows(c) {
    const { file, info, rows } = c.fields
    const { width, height } = info.fields
    return rows.place({
      at: file.fields.pixel_offset.value,
      length: height.value,
      stride: Math.ceil((width.value * 3) / 4) * 4,
      of: { length: width.value },
    })
  },
  ```

- **A struct is told nothing by what it is in,** but the space it has. It has a hook of its own, which reads its own fields and `c.space`. An earlier draft had vars, numbers that a struct took from the one around it, for a row of an image or a frame of audio; those are arrays of arrays now. What cannot be said any more is a struct whose layout needs some other number from outside. If a format needs that, `place` could pass it on.
- **It says where the struct ends,** which nothing else does: a `size` beside it is an error. A field that has its place has an `end`, so a hook can give one of those: `({ fields }) => fields.tile`. It must place every field that is left to it, but for an optional one, which is there if it does.
- **`c.space` is the size of the space that the struct is given,** which something has to say: the size of its place, its array's stride, the bytes it is read from, or what `alloc` is given. Where nothing does, reading it is a `RangeError`: in a sequence, in a place without a size, in `viewPrefix`, and in a stream. There, the bytes after the struct are something else's, and a hook could take them for its own: a report with an optional last field would read the first byte of the next report as that. A sequence without a `length` follows the same rule.
- **It is given no other bytes.** What a layout depends on is in the fields, so the data shows it, and there is nothing to read before it has a place.
- **So `alloc` runs the same hook.** Making a struct is reading one from bytes that are 0, where each value that is given is written as soon as its field has a place, those that the library places first. So a hook reads what is in the bytes, through whichever field, and making a struct cannot disagree with reading it. A hook can run more than once, since how many bytes it takes is not known before.
- **It must do the same each time** for the same values.
- **A rule for placing fields is a hook too,** if it needs no more than the fields: one that puts each after the one before goes through `Object.values(c.fields)`.
- **An `onFinish` hook changes nothing:** it gives values, and `bind`'s code decides what to do with them.
- **It is given a view of the struct, and its bytes,** and gives an object with the values that fields should hold, by name: `{ sum: 153 }`. It gives those of its own fields, and not of what is in a struct in it, which has hooks of its own. Fields it leaves out are not its concern.
- **`undefined` says that a field is wrong, and that there is no telling what it should be:** `version` in a packet of an unknown version. `check` reports it, and `update` leaves it.

### Hooks for each field (a trial)

In place of one `onLayout` for a struct, each field that the library does not place can name a hook of its own. IPv4 and TLS are written this way, and the other formats with `onLayout`, to compare the two. One of them is to go.

|  | When it runs | What it gives |
| --- | --- | --- |
| `onPlace`, of a field | when a struct is read or made | where the field is: `at`, and what the data does not say of its size |
| `onSize`, of a struct | after its fields have their places | its size, if the data does not say it |

```ts
Text: {
  type: "struct",
  onSize: "text_size",
  fields: {
    length: { at: 0, type: "u8" },
    data: { type: "utf8", onPlace: "text_data" },
  },
},
```

```ts
text_data: ({ length }) => ({ at: length.end, size: length.value }),
text_size: ({ data }) => data.end,
```

- **A field's size is settled where the field is,** by the data or its hook. Neither hook is told the space that the struct is given, so no field takes its size from what it is in, and a struct has the same layout wherever it is. What this gives up is a layout that depends on the size of a buffer, such as a report whose last field is there if there is room for it. If it is kept, `c.space`, `alloc`'s size, and `readRest` can go.
- **Hooks are given the struct's fields, each in its place.** Reading one that has a hook runs that first, once. So the fields can be listed in any order, and there is no `place` to call or to forget. Fields that depend on each other in a circle are a `TypeError` when a struct is read or made.
- **A field without an `at` or a hook is an error when the library is bound.** With `onLayout`, one that the hook forgets is found when a struct is read or made.
- **An optional field's hook gives `undefined`** if it is not there.
- **There are more hooks, and each is smaller:** three for IPv4's layout in place of one, and seven for TLS in place of three. Many structs need one that only says that they end where their last field does.

### What fields should hold

A field can have a value that it should hold: a fixed one, which the library says with `value`, or one that an `onFinish` hook gives. This is one idea in place of constants, derived fields, checksums, and validation.

- **It is not a guarantee.** Reading bytes that do not hold what they should is not an error: the field reads what is there, and a size that reads it uses what is there. `check(view)` says which fields do not hold what they should, and the caller decides what that means. So a damaged packet can still be looked at, and TypeScript gives the field the type it is read as (`number`), not the value's (`21058`).
- **`alloc` writes the fixed values,** and `update` writes those and what hooks give, once the rest is filled in. A field with a `value` is read-only. One that a hook gives can be written.
- **A generator of WGSL can ignore it,** and read `Magic` as a `u16le`.
- **A fixed value is written in the form its type has in JSON (for now).** For the standard types: a number for an integer or a float, `true` or `false` for `bool`, text for `utf8` and `cstring`, and hexadecimal text for `bytes`, as in `"89504e47"`. A 64-bit integer that a JSON number cannot hold exactly is decimal text, `"18446744073709551615"`. A program's own basic type says what form its values have.

### The environment

For JavaScript, a basic type is what a field of it does in its place: what getting it gives, and what setting it does; and its size if it is fixed. Its [hooks](#hooks) are under the names that structs give them:

```ts
const environment = {
  types: {
    u8: { size: 1, get: (dv, at) => dv.getUint8(at), set: (dv, at, v) => dv.setUint8(at, v) },
    u16le: {
      size: 2,
      get: (dv, at) => dv.getUint16(at, true),
      set: (dv, at, v) => dv.setUint16(at, v, true),
    },
    bytes: {
      get: (dv, at, size) => new Uint8Array(dv.buffer, at, size),
      read: (dv, at, size) => new Uint8Array(dv.buffer, at, size).slice(),
    },
  },
  hooks: {
    tile_pixels({ fields: { width, height, pixels } }) {
      return { end: pixels.place({ at: height.end, size: width.value * height.value }).end }
    },
    // It ends where its last field does
    packet_layout: ({ fields: { tile } }) => ({ end: tile.end }),
    packet_values: ({ version }, bytes) => ({
      // every byte but its own
      sum: bytes.reduce((sum, x, i) => (i === 4 || i === 5 ? sum : (sum + x) & 0xffff), 0),
      version: 1 <= version && version <= 3 ? version : undefined,
    }),
  },
}
```

- **`bind` checks it:** everything the library needs is there. In TypeScript, a type that is missing is a type error too. `Magic` needs nothing: the library says all there is to say.
- **`get` and `set` are what a field's getter and setter do.** Without a `set`, it cannot be set. They are functions of a place, and `bind` makes the accessors from them: a type that made its own would be no faster, and would have to make one for each struct where a hook says the place.
- **`set` works on the bytes as they are,** and everything that writes a value does it that way, so types can share a byte: each of two 4-bit fields leaves the other's bits. `check` sees whether writing a value would change something.
- **A type can have a `read` and a `write` too,** if its `get` gives something live. A field of `bytes` gives a `Uint8Array` to change in place, and `read` a copy of it. A value of a struct has the copy.
- **A basic type is set with what it gets.** One whose `set` takes something else is read-only in TypeScript.
- **Which values are valid is for `set` to say,** by throwing. The core does not check that what it wrote reads back the same. The integers of `standard` throw a `RangeError` for what they cannot hold, such as 300 in a `u8`, and another environment's can wrap it, as a DataView does.
- **A basic type turns a fixed value into bytes:** its `parse` gives the value that the JSON stands for, if that is not the value itself. `bind` does it once for each. Checking one compares bytes, whatever the type reads as, and one that its `set` throws for is an error when the library is bound. For a basic type that says nothing about the form its values have in JSON, the JSON value is the value.
- **The environment decides what values are.** One can read a `u64le` as a `bigint`, and another as a `number`. The same library binds to either.
- **A size is a number.** A type that reads as something else, such as a `bigint`, is for the hook to turn into one.
- **Other languages are other environments.** To declare a struct in WGSL, a basic type is its WGSL name and alignment: a struct that needs a type WGSL does not have cannot be declared in it. A declared struct has only fixed offsets, so it needs no hooks.
- **The package has a ready-made environment,** with the usual integers, floats, and text. It is an ordinary environment: the core does not use it, and a program can extend or replace it.

### Schema files

**A format is written as data, in a module of its own, with the functions that JSON cannot hold beside it.** The two are separate exports, so the library is still plain data:

```ts
import type { LayoutContext } from "…" // for TypeScript only

export const ipv4 = {
  types: {
    // ...
    Ipv4: {
      type: "struct",
      onLayout: "ipv4_layout",
      onFinish: "ipv4_checksum",
      fields: {
        version_ihl: { at: 0, type: "u8" },
        total_length: { at: 2, type: "u16be" },
        // ...
        options: { type: "bytes" },
        payload: { type: "bytes" },
      },
    },
  },
} as const

export const ipv4Environment = {
  hooks: {
    ipv4_layout(c: LayoutContext<typeof ipv4, "Ipv4">): { end: number } {
      const { version_ihl, total_length, destination, options, payload } = c.fields
      const header_size = (version_ihl.value & 0xf) * 4
      options.place({ at: destination.end, to: header_size })
      payload.place({ at: header_size, to: total_length.value })
      return { end: total_length.value }
    },
    // ipv4_checksum
  },
}
```

```ts
const { Ipv4 } = bind(ipv4, extend(standard, ipv4Environment))
```

- **The file imports a type at most.** `LayoutContext` is what a hook is given, worked out from the library, since it is too long to write by hand. It holds what belongs to the format, and not how a `u16be` is read, which is the program's choice when it binds the library. [`ipv4.schema.ts`](../../tests/formats/ipv4.schema.ts) and [`bmp.schema.ts`](../../tests/formats/bmp.schema.ts) are complete examples, and in [`tls.schema.ts`](../../tests/formats/tls.schema.ts) a hook places four parts that each give their own size.
- **`bind` checks the two against each other,** in TypeScript too: a hook that is missing, or that reads or places a field there is not, is an error there. TypeScript cannot see that a hook forgets to place one, which is a `TypeError` when a struct is read or made.
- **The second export is all that the format adds to an environment:** its hooks, and any basic types of its own, such as the space-padded JSON in [`glb.schema.ts`](../../tests/formats/glb.schema.ts). `extend(standard, ipv4Environment)` is an environment with the types and hooks of both, and of two with the same name, the second's.
- **A hook that reads a type of the format's own is told of it,** with a third argument, `LayoutContext<typeof tls, "ClientHello", typeof types>`, since the library does not say what a type reads as. Those types are in a `const` of their own, `types`, that the export includes: TypeScript cannot work out the type of an object from a hook in it that refers to the same object. (Where `isolatedDeclarations` is on, the export has to say `types: types as typeof types`.)

### Struct classes

For struct views, `bind` gives a class for each struct type:

```ts
class Packet extends bind(library, environment).Packet {
  get farthest(): number {
    return Math.max(...[...this.points].map((p) => Math.hypot(p.x, p.y)))
  }
}
new Packet(bytes).farthest
```

The library still names no class, so the types stay data; the class is what `bind` makes of one. `new` views a source that holds exactly one struct, and `Packet.viewPrefix(bytes)` the start of a longer one. **A struct nested in another is a plain view,** not an instance of a class that extends its type's: nothing tells the outer struct about that class. A function that takes a view works for both.

### Views and values

A primitive in a DataView is a value, which is got and set whole: `getUint16`, `setUint16`. A struct can be that too, or a view, which stays on the bytes. They are separate functions, on what `bind` gives for a type:

|  | From | Gives |  |
| --- | --- | --- | --- |
| `Packet.view(bytes)`, or `new` | bytes | a view | shows the bytes as they are, and changes them |
| `Packet.read(bytes)` | bytes | a value | plain objects and arrays, that nothing done to the bytes changes |
| `Packet.write(bytes, value)` | a value |  | writes all of it, over whatever was there |
| `Packet.encode(value)` | a value | new bytes | as `write` does |

- **A type offers what all that is in it does.** Everything can be viewed. A struct with a field that cannot be written has no `write` or `encode`, but a fixed value needs no `set`. A function that takes a type asks for what it uses: `ValueReader`, `ValueWriter` or `Viewer`.
- **`write` is not `assign`.** `assign(view, values)` changes some fields of a struct that is there, whose layout stays. `write` takes the layout from the value, as `alloc` does, so the fields that it depends on must be in the value, and it must take all the bytes it is given. What is left out is 0. If it throws, it has written nothing.
- **Fixed values and those of an `onFinish` hook are the format's,** so `write` writes them itself, whatever the value has for them. So a checksum is right after a change to a value that was read. A value of a format that is wrong is not written back wrong: for that, copy the bytes.
- **What no field covers is not in a value.** Padding, and bytes after the last item of a sequence, are 0 when it is written.

**There is one object model, a view, live over the bytes,** and `toObject(view)` copies one out into plain objects and arrays. An earlier draft had interpretations, which said what a struct and an array become, so that the same walk could make other things of them. The only other thing it made was what `read` gives.

**Later, when something needs it:** the environment will give the classes for nested structs, as it gives the meaning of every other name, so `packet.origin` could be a class of the program's own. It is not in the draft. One thing to settle then: such a class would extend the one `bind` gives, which does not exist until the environment does.

### Making and checking structs

```ts
const { Packet } = bind(library, environment)
const p = Packet.alloc({ tile: { width: 8, height: 8 } }) // writes these and the fixed values
p.version = 1
p.tile.pixels.set(image)
update(p) // writes the checksum
check(p) // [], or the paths of the fields that do not hold what they should: ["version", "sum"]
```

- **`alloc` takes values as `encode` does,** any of them, and gives a view. Those that the layout depends on have to be there, since the view keeps its layout: one that is left out is 0. Nothing in the library says which those are, as that is what its hooks do. So a count without its items is a struct to fill in, and items without their count are an error. A function that turns other arguments into these, such as the sizes of a packet's parts, is an ordinary one that a program or a schema file can add, as in `Ipv4.alloc(ipv4Fields({ options: 4, payload: 8 }))`.
- **It works sizes out with the walk that reads them,** with those fields in place of the bytes that are not there yet, and the same [hooks](#hooks). So making and reading a struct cannot disagree about where things are.
- **A struct that takes the space it is given needs a size,** which is the second argument: `Rest.alloc({ n: 1 }, 40)`. That is one whose hook reads `c.space`. Without one it is a `RangeError`.
- **A value that does not fit is an error:** 300 in a `u8` is a `RangeError`, and so is a fixed value, when the library is bound. That is the environment's to decide: these are what the `set` of `standard`'s types throws.
- **`update` writes what is in nested structs first,** and then what the struct's own hook gives. The hook runs once, and sees the struct as it is before that. So if one of the values it gives depends on another, such as a checksum over a length that it also gives, it has to work out both. `check` reports it if it does not. A checksum among the bytes it covers must leave itself out, as IPv4's does, which counts itself as 0.
- **`update` can write a field that the layout depends on,** if a hook gives its value or the library fixes it. The view keeps its layout then too, so what it wrote may not be one that can be read: `Packet.view(structBytes(p))` tells.
- **They act on a whole struct,** with the structs in it. `check(p.tile)` is of that one alone.

### Streams

Records in a file or on a connection are a sequence whose bytes are not all there yet, and whose end may never come. So they are read one at a time:

```ts
const input = new StreamReader(response.body, { maxSize: 65536 })
const first = await input.read(Packet) // undefined, if the stream has ended
for await (const p of input.readAll(Packet)) console.log(p.packet_id)
```

- **It is a layer on top of `bind`,** and uses two functions of a type: `read`, and `measure`.
- **`Packet.measure(bytes)` gives how many bytes the struct at the start takes,** as far as they tell. If that is more than there are, it may not be all: get that many, and measure again. It resolves the layout with no end to the space, and stops at the first value a hook reads that is not there, or the first item of a sequence that ends past the bytes there are. So a count in the bytes, which can be anything, costs no more than the bytes do. So it needs nothing more from a format, and its hooks do not know of it.
- **`input.readItems(Options)` gives the items of a sequence or an array as they arrive,** by its steps, so it is never in memory as a whole. What follows it stays, for the next read. If something outside the sequence says its size, that is an option: `readItems(Extensions, { size: 145 })`.
- **A struct that takes the space it is given cannot be read from a stream,** since nothing says where it ends: a `RangeError`. That is one whose hook reads `c.space`. If it is the last thing in the stream, that says where: `input.readRest(Report)` waits for the end, and reads all of the rest as one.
- **The source is a web `ReadableStream`, or anything to iterate over,** asynchronous or not, whose pieces are `Uint8Array`s. Where they are cut means nothing.
- **The types can differ:** `read(Header)`, and then `readAll(Record)`. So a file whose last field is a long sequence can be read without holding all of it, by reading its parts in place of the whole.
- **Leaving a loop early leaves the stream open,** since something else may be read next. `cancel` ends it.
- **A length in the bytes can be anything,** so `maxSize` is the most that one struct may take. Without it there is no limit but what the source sends.
- **A stream that ends inside a struct is a `RangeError`.**
- **`structChunks(structs)` goes the other way:** it gives the bytes of each, as an asynchronous generator, so `ReadableStream.from(structChunks(packets))` is a stream. A list, a generator, or a sequence can be its source.
- **For now everything is copied, and every read is asynchronous,** even if the bytes are there. Each struct has a buffer of its own, which stays as it is when the next is read. A faster one could hand out views of its own buffer, good until the next read, and a plain iterable could be read without waiting.

### Types in TypeScript

What a struct reads as follows from the library's own type and the environment's: the library says which members there are, and the environment what each basic type reads as. The one object model is `View`, live over the bytes.

- **TypeScript has to see the library's exact strings,** so a library is exported `as const` from a TypeScript module (see [Schema files](#schema-files)). One written in the call to `bind` works too.
- **A library that a package publishes is written out in full.** TypeScript's `isolatedDeclarations`, which this package's build keeps to, writes the exact type of an object `as const` into the `.d.ts` file, but not of one with a spread or with `satisfies`: each is an error. Nothing is lost without `satisfies`, since `bind` checks a library's shape.
- **Elsewhere the types are lost, not the library.** TypeScript widens the strings of an ordinary `.json` import, so a `"u16le"` is only a `string`, and knows nothing of JSON parsed at run time. Such a library can be bound and read, but its members have no types.
- **A name that neither the library nor the environment has is a type error,** as well as an error when the library is bound. TypeScript reports it at the environment, as a type that is missing there: `Property 'u16bee' is missing`.

These were checked in throwaway prototypes: a round trip of IPv4 and BMP structs through JSON, inference through references between structs, hooks checked by the fields they read and place, a recursive struct written by hand, one library bound to two environments, WGSL as a third, and fixed values in place and by name.

## Sizes: inside-out and outside-in

A type's size and the space it is given are separate, and the two can come from different directions:

- **Inside-out:** a type knows its _minimum size_, the least space its fields need.
- **Outside-in:** where a struct is used, the space it is given comes from outside the type: the buffer, a length field of the struct around it (`payload_length`), or an array's stride.

**A struct's size is its own, or its space.** A struct that says its `size`, or whose hook works out where it ends from its fields, has a size of its own. A struct whose hook reads `c.space` (Kaitai's `_io.size`) can take all of the space it is given, or use it only to decide whether an optional member is there.

**Leftover bytes are the placement's decision.** Where a struct with a size of its own is placed in more space than it needs, the bytes left over are an error by default, a `RangeError` when the view is made. The places that give a struct its space say otherwise where they mean to. `Packet.viewPrefix(source)` makes a view over the start of `source`, the rest not part of it, as a reader of consecutive records needs. A member of a given size should be able to say the same, as an Ethernet frame holding an IPv4 packet followed by padding needs; how a field says so in the data is not decided. With an exact placement, a hook that ends the struct where a field says is a check: the view fails unless the field matches the space. An array's stride larger than its items is not leftover: padding there is the array's layout rule. In C and WGSL, an array's stride follows from the element's size and alignment, so there is nothing to reconcile.

A format that grows is read in one of two ways, each explicit:

- A field added in a later version is `"optional": true`, and the struct's hook places it if the space given covers it, which is decided once, when the view is made. Otherwise it reads `undefined`. A report of `pitch`, `roll`, and an optional `heave_m`, each an `f32le`, reads 8 bytes or 12, and 10 is an error.
- A packet whose payload holds a newer, longer report reads with the older report type by prefix, `Report.viewPrefix(p.payload)`, unless that type reads its space. One that does can allow for longer ones itself: its hook places the fields it knows, and ends the struct at `c.space`.

Making a view fails if the space given is shorter than the layout needs.

## Decisions

| Topic | Decision |
| --- | --- |
| Declaring types | A format is a **library**, written as plain data, with its functions beside it (see [Schema files](#schema-files)). There is no other way to declare one for now (see [Kept out](later.md#kept-out-of-the-core-for-now)). |
| Values as objects | **`toObject(view)` and `assign(view, values)` are ordinary functions,** which copy values between a struct and a JavaScript object, recursively. They use a struct's properties and know nothing of layouts, so they work on any struct, one from `defineStruct` too, and are no part of the core. `assign` changes no layout: arrays and bytes keep their length, and it skips the fields that `update` writes. To keep a struct whose buffer will be reused, copying its bytes and viewing the copy does as well. |
| How views are made | One private constructor per struct, whose prototype has the members' accessors. It is made when a library is bound, and is not part of the API, so it can change. Measured on Node 24 with 12 layouts in use, reading three fields: about 2.7 ns an item where the code handles one layout, as fast as hand-written DataView code, but about 130 ns in one loop shared by every layout, where a single constructor that looks fields up in the layout takes about 48 ns. Generated classes are no faster in the first case and still slower than the lookup in the second (88 ns). These were measured on the code before libraries. |
| What making a struct takes | **`alloc` takes the values that `read` gives,** and what is left out is 0. It took only the fields that said `"readonly": true`, which had to be all that the layout read. Now a mistake there is a `RangeError` when it runs, and not a type error, and the library says less. Nothing runs a hook backwards: a length has to be given. |
| Positions and sizes of structs | **A position is a number, or the hook's to give.** `"at"` gives a member's, from the struct's start, and a member without one is placed by the hook. There is no way to say in the data that a member starts where another ends: the `onLayout` hook does that, and can align it. A hook can give where a member's place ends in place of its size. Members may overlap. A struct has the `size` it says, or ends where its hook says: its members must fit in that, and bytes past them are not read. |
| Byte order | Part of what a type is, so the environment's: `u16le` and `u16be` are two types, and the core knows neither. The standard names say their byte order. |
| Nesting | A struct is laid out once, by the rules it was defined with. The outer struct places it by its minimum size and alignment; whether it may be given more space than that is up to the outer layout (see above). |
| Fences | A **fence** is a region whose size the outer type gives, read by a type that follows other conventions, such as text or a struct of another layout. In a library that is a field with a `size`, and the type that reads it: `{ "type": "cstring", "size": 16 }` is `char[16]` to C and a string to the view. So C and WGSL never need an exception to their rules: only the contents of a fence are exempt from them. In C and WGSL a fence's size is constant; in a packed layout it may come from a field. Things a language cannot declare, such as zero-terminated strings or length-prefixed lists, can only appear in its structs inside a fence. |
| Regions | **One sizing primitive.** A region is a size (fixed, or a hook's to give) and a way to read its bytes: as a basic type without a size of its own, as a struct (Kaitai's substream), or as the items of an array or a sequence. |
| Variable sizes | **Data gets into a layout only when a hook reads it,** from a field that has its place. There is no separate length-field declaration. |
| Parsing | Gives a **live view** over the buffer. Layout is resolved once, when the view is made. |
| Fields that set the layout | **Like any other,** and a view keeps the layout it was made with. They were read-only once, to keep a view and its layout from disagreeing. That could not be enforced, since fields can overlap and anyone can write to the buffer, and views are safe without it: their bounds do not move. |
| Writing | **Alloc, edit, update**: give the fields that the layout depends on and get a view, with its fixed values written; set the rest in place; then `update(view)` writes the values worked out from others, and the fixed ones again. |
| Later-version fields | `"optional": true`, and the struct's hook places it if the space given covers it. A new version that should be a separate type is a new struct of the same fields plus more. |
| Conditional members | **One primitive: the tagged union.** Not in the draft, and its spelling in the data is not decided. A member whose type is chosen by a value read earlier (Kaitai's `switch-on`): the tag is a field that the hook reads, and the cases are keyed by its value. A member present only when a condition holds (Kaitai's `if`) is a tagged union of that member and nothing, and an optional one is one whose condition is in the hook. The view is the union: its type is one type per case, so checking a sibling tag narrows the member (`if (m.kind === 1) m.body.celsius`). What happens when no case matches is open ([question 1](later.md#not-decided-yet)). |
| Checks when a view is made | **Bounds only**: the space given must be what the layout needs, or, by prefix, at least that much. Nothing else is checked, and nothing else throws: what to do about a wrong checksum or magic number is the caller's decision. `check(view)` says which fields do not hold what they should (see [What fields should hold](#what-fields-should-hold)). |
| Scope of hooks | An `onFinish` hook is about the struct that names it: it is given that struct and its bytes, and gives values of its own fields, and not of those in the structs that it holds. |
| What a checksum covers | **The hook decides,** from the struct's bytes. So it can skip ranges, or count itself as 0, and the data has no notation for it. The cost is that a tool cannot tell from the data what a checksum covers. |
| Reading from a bigger buffer | **Exact by default, prefix when asked.** `new Packet(source)` fails if `source` holds more than the struct; `Packet.viewPrefix(source)` views the start, and `structByteLength(p)` is then where the next record starts. A struct that reads its space has no prefix to view: that is a `RangeError`. Classes from `defineStruct` keep their behavior: they run to the end of the space they are given. |
| References from outside a struct | **There are none.** A struct's hook reads its own fields, and those of the structs in it, and lays out all that is in it but what those structs lay out themselves. A field in an array's item has a value per item, so nothing outside the item can read it. The values read are snapshots taken when the view is made, like any field that sets the layout. |
| Complete types | **Every struct makes views by itself.** |
| Arrays and sequences | **The data says which** (see [Arrays and sequences](#arrays-and-sequences)). An array has a `length`, and a `stride`, which may be more than the item's size, both from the data or a hook. Only a sequence can take as many items as fill its space. A view of an array is indexable (`item(i)`, `length`) and iterable, and one of a sequence only iterable. Items whose size depends on their bytes are a sequence: each starts where the one before ends, or where a hook says, and is found by going through them. |
| Type info | **The library is the type info.** It is plain data, so nothing else is needed to describe a layout: a generator of documentation or of WGSL reads the library. What follows from it (minimum sizes, fixed offsets, which fields the layout reads) is worked out by a function, not stored in it. |
| Reading from a stream | **A layer on top, which needs one number:** `measure` gives how many bytes the struct at the start of some bytes takes, as far as they tell (see [Streams](#streams)). |
| `defineStruct` | **Kept as it is, beside this.** A class is not data, so one from `defineStruct` cannot be a type in a library. Whether `defineStruct` should one day be built on libraries is open ([question 12](later.md#not-decided-yet)). |
| Order of work | The packed layout first, with the ready-made JavaScript environment. Then C and WGSL layout rules, and WGSL as an environment. Kaitai import last: it needs bitfields and parameters. |

## The draft

What it leaves out, and what is not decided, is in [what may come later](later.md).

`src/library.ts` and the files beside it. The package does not export it; `toObject` and `assign` it does.

- **It has** libraries, `bind`, the ready-made environment (`standard`), struct classes, `alloc`, `check`, `update`, and `measure`; and reading and writing [streams](#streams). IPv4, BMP, WAV, binary glTF (GLB), and a TLS ClientHello are written as [schema files](#schema-files), with tests that read and write each.
- **Sizes** read from the bytes that are not non-negative integers are a `RangeError` when the view is made, as a short buffer is; so is an offset that would be negative.
- **Taking the rest** is always said by a hook: `place({ at, to: c.space })`.
- **Not yet:** a struct placed by prefix, tagged unions, bitfields, fixed values of structs and arrays, types that contain themselves, C and WGSL layouts, [Kaitai import](later.md#kaitai-import), [type parameters](later.md#types-with-parameters-and-their-context), code generation, and documentation text in the library.

## Example: Surveyor packet

A schema file:

```ts
export const surveyor = {
  types: {
    Start: { type: "u16le", value: 0x5242 }, // "BR"
    Packet: {
      type: "struct",
      onLayout: "surveyor_layout",
      onFinish: "surveyor_checksum",
      fields: {
        start: { at: 0, type: "Start" }, // written by alloc
        payload_length: { at: 2, type: "u16le" }, // the layout depends on it
        packet_id: { at: 4, type: "u16le" },
        src_device_id: { at: 6, type: "u8" },
        dst_device_id: { at: 7, type: "u8" },
        payload: { type: "bytes" },
        checksum: { type: "u16le" }, // written by update
      },
    },
    Report: {
      type: "struct",
      onLayout: "surveyor_report_layout",
      fields: {
        pitch: { at: 0, type: "f32le" },
        roll: { at: 4, type: "f32le" },
        heave_m: { type: "f32le", optional: true }, // added in v2
      },
    },
  },
} as const

export const surveyorEnvironment = {
  hooks: {
    surveyor_layout(c: LayoutContext<typeof surveyor, "Packet">): { end: number } {
      const { payload_length, dst_device_id, payload, checksum } = c.fields
      const { end } = payload.place({ at: dst_device_id.end, size: payload_length.value })
      return { end: checksum.place({ at: end }).end }
    },
    surveyor_report_layout(c: LayoutContext<typeof surveyor, "Report">): { end: number } {
      const { roll, heave_m } = c.fields
      return c.space === roll.end ? roll : heave_m.place({ at: roll.end })
    },
    // the sum of every byte before it
    surveyor_checksum: (_view: object, bytes: Uint8Array): { checksum: number } => ({
      checksum: bytes.subarray(0, -2).reduce((sum, x) => (sum + x) & 0xffff, 0),
    }),
  },
}
```

And a program that uses it:

```ts
const { Packet, Report } = bind(surveyor, extend(standard, surveyorEnvironment))

const p = new Packet(buffer) // resolve the layout, check bounds, return the view
p.payload_length // number
p.packet_id = 1300 // other fields are writable in place
if (check(p).includes("checksum")) dropPacket() // the caller decides what a mismatch means
const report = new Report(p.payload) // a v1 report (8 bytes) or v2 (12): both read; 10 is an error

const q = Packet.alloc({ payload_length: 12 }) // writes payload_length and start
q.payload.set(reportBytes) // fill in the fields...
update(q) // ...then write the checksum
```

## Fences: reading and writing the contents

The fence's size is outside-in and the contents' size inside-out, reconciled as everywhere else:

- **Contents shorter than the fence:** a basic type decides, as for a string, which ends at its zero byte when read and is zero-filled when written, as `strncpy` does; a struct with a size of its own in a larger fence is an error unless the fence says it is a prefix.
- **Contents that would need more than the fence** (a string with no zero byte in its 16 bytes): the content type decides: read all of the fence, as `strnlen` does, or fail when the view is made.
- **Writing a value too long for the fence** throws, or truncates if the content type says so.
