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
        "width": { "at": 0, "type": "u8", "readonly": true },
        "height": { "at": 1, "type": "u8", "readonly": true },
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
- **A type is written one way everywhere: `"type"` says what kind it is, and the rest is what that kind takes.** A `struct` takes `fields`, an `array` or a `sequence` takes `of`, and the name of another type takes a `value` that it holds, or a `size`. It is the same in a field, in an `of`, and under a name of its own, so an array of arrays needs no notation of its own. An option that a kind does not take is an error.
- **A field is a type that also says where it is,** with `"at"`, and `readonly` and `optional` if it needs them. Its size is its type's, or for a basic type without one, such as text, the `size` that the field says.
- **A type that neither the library nor the environment has is an error** when the library is bound.
- **Fields are what the bytes hold, and a struct exposes them.** Something worked out from them, such as where a header ends, is not a field.
- **Positions and sizes are numbers,** and nothing else. Where a field's place depends on what the bytes hold, it has no `at`, and the struct's `onLayout` [hook](#hooks) places it. So data gets into a layout in one way only: a hook reads it, on purpose.
- **A struct without an `onLayout` hook has one layout, whatever the bytes.** Each of its fields says where it is, and has a size that is always the same; the struct ends where the last of them does, or has the `size` it says, which can be more. The data says all of it, and nothing in it means "the rest of the space" or "if there is room". Any other layout is the work of the struct's hook, even if all that varies is where its last field ends.
- **Fields are keyed by name,** as types are.
- **A field says where it starts, unless the struct's hook does,** counted from the start of the struct it is in. For one that always starts at the same place that is a number, which repeats what the sizes before it add up to, on purpose: a field added in the middle of a struct moves nothing after it, so a change to a format is seen in each field it moves. A field without an `at` is for the struct's `onLayout` hook to place, and never means "after the one before". In a struct that names no such hook, one is an error when the library is bound. In one that does, a field that the hook does not place is an error when a struct is read or made.
- **The order of the keys means nothing,** since JSON does not promise to keep it. Fields that are placed by their order need another kind of type, whose fields are a list, which is [not decided](#not-decided-yet).
- **Fields can overlap, and can have gaps between them.** Neither is an error: a gap can be padding, and two fields can be two ways to read the same bytes, as in a C `union`. So a field that should have moved when another grew, and did not, is not caught either. Where fields overlap, writing one changes the others, even a `readonly` one.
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
| Items | of any type with a size | structs, arrays, and sequences |

- **The data says which.** An array whose items vary in size, with nothing to say its `stride`, is an error, and does not turn into a sequence: what an array promises to whoever reads the library would depend on a type somewhere else. That error is from `bind` if the array has an `at`. If not, a hook could give the stride, so it comes when a struct is read.
- **A sequence of values is an error.** Those have one size, so they are an array.
- **A sequence can have a `length`, a size, or both.** With only a size, it has as many items as fill that.
- **A view of either has `length`, `item(i)`, and an iterator.** A view's layout is resolved once, when it is made, so a sequence is gone through then, and what is found is kept. So a sequence that is cut off is an error at once, and not in the middle of a loop. It costs memory for each item. A sequence too long for that is one to read [from a stream](#streams).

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
- **Only a field that nothing can change later has a `value`:** one that says `"readonly": true`, or has a fixed value. So a view can never be written in a way that its layout does not fit. TypeScript sees that, and it is a `TypeError` too.
- **`place` says what the data does not:** `at`; the `size` of its place, or `to`, where that ends; and for an array, its `length` and `stride`, or for a sequence, its `length`. What the data says already is a type error. A place of no given size, for what would take the rest of the space, is an error, so a hook that means that says it: `data.place({ at, to: c.space })`.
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
- **It says where the struct ends,** which nothing else does: a struct with a hook has no `size` in the data. A field that has its place has an `end`, so a hook can give one of those: `({ fields }) => fields.tile`. It must place every field that is left to it, but for an optional one, which is there if it does.
- **`c.space` is the size of the space that the struct is given,** which something has to say: the size of its place, its array's stride, the bytes it is read from, or what `alloc` is given. Where nothing does, reading it is a `RangeError`: in a sequence, in a place without a size, in `readPrefix`, and in a stream. There, the bytes after the struct are something else's, and a hook could take them for its own: a report with an optional last field would read the first byte of the next report as that. An array or a sequence without a `length` follows the same rule.
- **It is given no other bytes.** What a layout depends on is in the fields, so the data shows it, and there is nothing to read before it has a place.
- **So `alloc` runs the same hook, once.** When a struct is read, a field's `value` comes from the bytes; when it is made, from what `alloc` is given. Neither is there before the field has a place. So there is one way from the fields to a layout, and making a struct cannot disagree with reading it.
- **It must do the same each time** for the same values.
- **A rule for placing fields is a hook too,** if it needs no more than the fields: one that puts each after the one before goes through `Object.values(c.fields)`.
- **An `onFinish` hook changes nothing:** it gives values, and `bind`'s code decides what to do with them.
- **It is given a view of the struct, and its bytes,** and gives an object with the values that fields should hold, by name: `{ sum: 153 }`. It gives those of its own fields, and not of what is in a struct in it, which has hooks of its own. Fields it leaves out are not its concern.
- **`undefined` says that a field is wrong, and that there is no telling what it should be:** `version` in a packet of an unknown version. `check` reports it, and `update` leaves it.

### What fields should hold

A field can have a value that it should hold: a fixed one, which the library says with `value`, or one that an `onFinish` hook gives. This is one idea in place of constants, derived fields, checksums, and validation.

- **It is not a guarantee.** Reading bytes that do not hold what they should is not an error: the field reads what is there, and a size that reads it uses what is there. `check(view)` says which fields do not hold what they should, and the caller decides what that means. So a damaged packet can still be looked at, and TypeScript gives the field the type it is read as (`number`), not the value's (`21058`).
- **`alloc` writes the fixed values,** and `update` writes those and what hooks give, once the rest is filled in. A field with a `value` is read-only. One that a hook gives can be written, and must not say `"readonly": true`: that is for what is decided when the struct is made, which `update` leaves alone.
- **A generator of WGSL can ignore it,** and read `Magic` as a `u16le`.
- **A fixed value is written in the form its type has in JSON (for now).** For the standard types: a number for an integer or a float, `true` or `false` for `bool`, text for `utf8` and `cstring`, and hexadecimal text for `bytes`, as in `"89504e47"`. An integer that a JSON number cannot hold exactly is decimal text, `"18446744073709551615"`, and so is a float that JSON has no number for: `"NaN"`, `"Infinity"`, `"-Infinity"`, `"-0"`. A program's own basic type says what form its values have.

### The environment

For JavaScript, a basic type is how to read and write one value, and its size if it is fixed. Its [hooks](#hooks) are under the names that structs give them:

```ts
const environment = {
  types: {
    u8: { size: 1, read: (dv, at) => dv.getUint8(at), write: (dv, at, v) => dv.setUint8(at, v) },
    u16le: {
      size: 2,
      read: (dv, at) => dv.getUint16(at, true),
      write: (dv, at, v) => dv.setUint16(at, v, true),
    },
    bytes: { read: (dv, at, size) => new Uint8Array(dv.buffer, at, size) },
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
- **A basic type without a `write` is read-only,** as `bytes` is here: its value is a view of the bytes, to change in place.
- **A basic type can be written with other values than it reads as,** if its `write` takes them: one that reads as a `Date` can take a `number` too, or only that. What is passed to a function has the type that `write` takes: to `alloc`, `encode`, and an array's `setItem` and `set`, and what an `onFinish` hook gives. `view.a = value` takes what the field reads as, and only if `write` does too; if not, the field is read-only in TypeScript, and `encode(view, { a: value })` sets it. TypeScript can give a property one type for reading and another for setting only if its name is written out, and here the names come from the library.
- **Which values are valid is for `write` to say,** by throwing. The core does not check that what it wrote reads back the same. The integers of `standard` throw a `RangeError` for what they cannot hold, such as 300 in a `u8`, and another environment's can wrap it, as a DataView does.
- **A basic type turns a fixed value into bytes:** its `parse` gives the value that the JSON stands for, if that is not the value itself. `bind` does it once for each and keeps the bytes, so checking one compares bytes, whatever the type reads as, and one that its `write` throws for is an error when the library is bound. For a basic type that says nothing about the form its values have in JSON, the JSON value is the value.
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
        version_ihl: { at: 0, type: "u8", readonly: true },
        total_length: { at: 2, type: "u16be", readonly: true },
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

### Interpretations

Reading a struct is two things: finding where everything is, and making something of it. The first is the same whatever is made: the hooks, the sizes, the offsets, and the errors. So one walk does it, and an **interpretation** says only what a struct becomes and what an array becomes:

```ts
interface Interpretation {
  struct(members: readonly Member[]): (struct: Frame) => unknown
  array(items: Items): (array: Frame) => unknown
}

const object: Interpretation = {
  struct: (members) => (frame) => Object.fromEntries(members.map((m) => [m.name, m.get(frame)])),
  array: (items) => (frame) =>
    Array.from({ length: items.count(frame) }, (_, i) => items.get(frame, i)),
}
```

A member gets and sets itself, wherever it is, so an interpretation sees no offset and no size. What a member that is a struct gives is what the interpretation made of that struct. In other words, reading is a fold over the type, and an interpretation is what the fold does at each struct and array. The functions are called once for each type, when the library is bound, so an interpretation can prepare a class or a list of names then.

|  | A struct becomes | An array becomes |
| --- | --- | --- |
| `structView`, the default | an instance of a class, with getters and setters | an array view, with `item(i)` |
| `object` | a plain object, read now | a JavaScript array, read now |

- **They agree.** For any bytes, copying a struct view out with `decode` gives what `object` does.
- **What a basic type reads as passes through.** An environment that reads a `u16le` as something else gives the same structs and arrays with that in place of each, and TypeScript infers it.
- **Only a struct view is made by `alloc`,** or taken by `check` and `update`. An `object` is a copy.
- **An interpretation of a program's own** is any object with the two functions. Whether to make that public is open: the frame it is given is not settled.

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

The library still names no class, so the types stay data; the class is what the `structView` interpretation makes of one. `new` views a source that holds exactly one struct, and `Packet.readPrefix(bytes)` the start of a longer one. **A struct nested in another is a plain view,** not an instance of a class that extends its type's: nothing tells the outer struct about that class. A function that takes a view works for both.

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

- **`alloc` takes the fields that say `"readonly": true`,** by name, since nothing can write them later. TypeScript infers them from the library. For a struct or an array in it, it takes what that needs, by the member's name; for an array that is a list, with what each item needs in order: `{ info: { count: 2 }, names: [{ n: 2 }, { n: 3 }] }`. One that is left out is an error. A function that turns other arguments into these, such as the sizes of a packet's parts, is an ordinary one that a program or a schema file can add, as in `Ipv4.alloc(ipv4Fields({ options: 4, payload: 8 }))`.
- **It works sizes out with the walk that reads them,** with those fields in place of the bytes that are not there yet, and the same [hooks](#hooks). So making and reading a struct cannot disagree about where things are.
- **A struct that takes the space it is given needs a size,** which is the second argument: `Rest.alloc({ n: 1 }, 40)`. That is one whose hook reads `c.space`. Without one it is a `RangeError`.
- **A value that does not fit is an error:** 300 in a `u8` is a `RangeError`, and so is a fixed value, when the library is bound. That is the environment's to decide: these are what the `write` of `standard`'s types throws.
- **`update` writes values in the order they need:** what is in nested structs first. Then it writes what the struct's own hook gives, and runs the hook again until that stays the same, so one of the fields it gives can depend on another. One that depends on itself is a `TypeError`. A checksum among the bytes it covers must leave itself out, as IPv4's does, which counts itself as 0.
- **`update` never writes a field that says `"readonly": true`,** since that is settled. If a hook gives another value for one, `check` reports it.
- **They act on a whole struct,** with the structs in it. `check(p.tile)` is of that one alone.

### Streams

Records in a file or on a connection are a sequence whose bytes are not all there yet, and whose end may never come. So they are read one at a time:

```ts
const input = new StreamReader(response.body, { maxSize: 65536 })
const first = await input.read(Packet) // undefined, if the stream has ended
for await (const p of input.readAll(Packet)) console.log(p.packet_id)
```

- **It is a layer on top of `bind`,** and uses two functions of a type: `read`, and `measure`.
- **`Packet.measure(bytes)` gives how many bytes the struct at the start takes,** as far as they tell. If that is more than there are, it may not be all: get that many, and measure again. It resolves the layout with no end to the space, and stops at the first value a hook reads that is not there. So it needs nothing more from a format, and its hooks do not know of it.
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

**A struct's size is its own, or its space.** A struct whose members have fixed sizes, or whose hook works out where it ends from its fields, has a size of its own. A struct whose hook reads `c.space` (Kaitai's `_io.size`) can take all of the space it is given, or use it only to decide whether an optional member is there.

**Leftover bytes are the placement's decision.** Where a struct with a size of its own is placed in more space than it needs, the bytes left over are an error by default, a `RangeError` when the view is made. The places that give a struct its space say otherwise where they mean to. `Packet.readPrefix(source)` makes a view over the start of `source`, the rest not part of it, as a reader of consecutive records needs. A member of a given size should be able to say the same, as an Ethernet frame holding an IPv4 packet followed by padding needs; how a field says so in the data is not decided. With an exact placement, a hook that ends the struct where a field says is a check: the view fails unless the field matches the space. An array's stride larger than its items is not leftover: padding there is the array's layout rule. In C and WGSL, an array's stride follows from the element's size and alignment, so there is nothing to reconcile.

A format that grows is read in one of two ways, each explicit:

- A field added in a later version is `"optional": true`, and the struct's hook places it if the space given covers it, which is decided once, when the view is made. Otherwise it reads `undefined`. A report of `pitch`, `roll`, and an optional `heave_m`, each an `f32le`, reads 8 bytes or 12, and 10 is an error.
- A packet whose payload holds a newer, longer report reads with the older report type by prefix, `Report.readPrefix(p.payload)`, unless that type reads its space. One that does can allow for longer ones itself: its hook places the fields it knows, and ends the struct at `c.space`.

Making a view fails if the space given is shorter than the layout needs.

## Decisions

| Topic | Decision |
| --- | --- |
| Declaring types | A format is a **library**, written as plain data, with its functions beside it (see [Schema files](#schema-files)). There is no other way to declare one for now (see [Kept out](#kept-out-of-the-core-for-now)). |
| Values as objects | **`decode(view)` and `encode(view, values)` are ordinary functions,** which copy values between a struct and a JavaScript object, recursively. They use a struct's properties and know nothing of layouts, so they work on any struct, one from `defineStruct` too, and are no part of the core. `encode` changes no layout: arrays and bytes keep their length, a read-only field must have the value it has, and it skips the fields that `update` writes. To keep a struct whose buffer will be reused, copying its bytes and viewing the copy does as well. |
| How views are made | One private constructor per struct, whose prototype has the members' accessors. It is made when a library is bound, and is not part of the API, so it can change. Measured on Node 24 with 12 layouts in use, reading three fields: about 2.7 ns an item where the code handles one layout, as fast as hand-written DataView code, but about 130 ns in one loop shared by every layout, where a single constructor that looks fields up in the layout takes about 48 ns. Generated classes are no faster in the first case and still slower than the lookup in the second (88 ns). These were measured on the code before libraries. It is what the `structView` interpretation does, and the core knows nothing of it. |
| What making a struct takes | **`alloc` takes no other fields' values** than the read-only ones: it makes the struct, writes those and the fixed values, and the caller fills in the rest on the view. So nothing needs to run a hook backwards. |
| Layout rules | A `struct` says where each of its fields is. C, WGSL and Rust place fields by rules of their own, which are the environment's to give, so that the core knows no language's rules; how is [not decided](#not-decided-yet). Kaitai is not a layout: a .ksy spec imports to a library (see [Kaitai import](#kaitai-import)). |
| Positions and sizes of structs | **A position is a number, or the hook's to give.** `"at"` gives a member's, from the struct's start, and a member without one is placed by the hook. There is no way to say in the data that a member starts where another ends: the `onLayout` hook does that, and can align it. A hook can give where a member's place ends in place of its size. Members may overlap. A struct ends where its last member does, or where its `"size"` or its hook says: its members must fit in that, and bytes past them are not read. |
| Byte order | Part of what a type is, so the environment's: `u16le` and `u16be` are two types, and the core knows neither. The standard names say their byte order. |
| Nesting | A struct is laid out once, by the rules it was defined with. The outer struct places it by its minimum size and alignment; whether it may be given more space than that is up to the outer layout (see above). |
| C and WGSL structs | The goal is to read the bytes a C or WGSL declaration describes, so each follows its language's rules exactly. Fixed minimum size, with at most one flexible last member. Not expected to be read from streams: they describe memory shared with C code or a GPU, not framed messages. |
| C layout | C's own rules, with GCC and Clang's `packed` and C's `alignas`, for members and for whole structs. As in C: a struct is laid out once and packing does not reach into the structs it holds; a packed struct has alignment 1 unless `alignas` raises it; a packed struct places its members ignoring their alignment, except where a member has an explicit `alignas`. |
| WGSL layout | WGSL's own rules, with `@align(n)` and `@size(n)`, which can only make a member's alignment or size larger. A layout that breaks WGSL's rules for host-shareable memory is rejected when it is defined, as a shader would fail to compile. |
| Alignment | Every type has an alignment (1 for most packed types). Each layout places a type by its own language's rules about alignment (above). A view's offset within a buffer is not checked against the type's alignment: DataView reads at any offset, and requirements such as WebGPU's offset alignment for binding a buffer belong to the code that binds it. |
| Fences | A **fence** is a region whose size the outer type gives, read by a type that follows other conventions, such as text or a struct of another layout. In a library that is a field with a `size`, and the type that reads it: `{ "type": "cstring", "size": 16 }` is `char[16]` to C and a string to the view. So C and WGSL never need an exception to their rules: only the contents of a fence are exempt from them. In C and WGSL a fence's size is constant; in a packed layout it may come from a field. Things a language cannot declare, such as zero-terminated strings or length-prefixed lists, can only appear in its structs inside a fence. |
| Regions | **One sizing primitive.** A region is a size (fixed, or a hook's to give) and a way to read its bytes: as a basic type without a size of its own, as a struct (Kaitai's substream), or as the items of an array or a sequence. |
| Variable sizes | **Data gets into a layout only when a hook reads it,** from a field that has its place and is read-only. `alloc`'s type says exactly which values it needs, and there is no separate length-field declaration. |
| Parsing | Gives a **live view** over the buffer. Layout is resolved once, when the view is made. |
| Fields that set the layout | **Read-only** on the view, and in their types; they return the value that the layout read when the view was made. A field says so for itself, with `"readonly": true`, and a hook cannot read the value of one that does not. A field that only an `onFinish` hook reads stays writable. |
| Writing | **Alloc, edit, update**: give the read-only fields and get a view, with its fixed values written; set the rest in place; then `update(view)` writes the values worked out from others, and the fixed ones again. |
| Later-version fields | `"optional": true`, and the struct's hook places it if the space given covers it. A new version that should be a separate type is a new struct of the same fields plus more. |
| Conditional members | **One primitive: the tagged union.** Not in the draft, and its spelling in the data is not decided. A member whose type is chosen by a value read earlier (Kaitai's `switch-on`): the tag is a field that the hook reads, and the cases are keyed by its value. A member present only when a condition holds (Kaitai's `if`) is a tagged union of that member and nothing, and an optional one is one whose condition is in the hook. The view is the union: its type is one type per case, so checking a sibling tag narrows the member (`if (m.kind === 1) m.body.celsius`). What happens when no case matches is open (question 1 below). |
| Checks when a view is made | **Bounds only**: the space given must be what the layout needs, or, by prefix, at least that much. Nothing else is checked, and nothing else throws: what to do about a wrong checksum or magic number is the caller's decision. `check(view)` says which fields do not hold what they should (see [What fields should hold](#what-fields-should-hold)). |
| Scope of hooks | An `onFinish` hook is about the struct that names it: it is given that struct and its bytes, and gives values of its own fields, and not of those in the structs that it holds. |
| What a checksum covers | **The hook decides,** from the struct's bytes. So it can skip ranges, or count itself as 0, and the data has no notation for it. The cost is that a tool cannot tell from the data what a checksum covers. |
| Reading from a bigger buffer | **Exact by default, prefix when asked.** `new Packet(source)` fails if `source` holds more than the struct; `Packet.readPrefix(source)` views the start, and `structByteLength(p)` is then where the next record starts. A struct that reads its space has no prefix to view: that is a `RangeError`. Classes from `defineStruct` keep their behavior: they run to the end of the space they are given. |
| References from outside a struct | **There are none.** A struct's hook reads its own fields, and those of the structs in it, and lays out all that is in it but what those structs lay out themselves. A field in an array's item has a value per item, so nothing outside the item can read it. The values read are snapshots taken when the view is made, like any field that sets the layout. |
| Complete types | **Every struct makes views by itself.** |
| Arrays and sequences | **The data says which** (see [Arrays and sequences](#arrays-and-sequences)). An array has a `length`, or takes as many items as fill the space that a hook gives it, and a `stride`, which may be more than the item's size. A view of one is indexable (`item(i)`, `length`) and iterable. Items whose size depends on their bytes are a sequence: each starts where the one before ends, and is found when the view is made. |
| Type info | **The library is the type info.** It is plain data, so nothing else is needed to describe a layout: a generator of documentation or of WGSL reads the library. What follows from it (minimum sizes, fixed offsets, which fields the layout reads) is worked out by a function, not stored in it. |
| Reading from a stream | **A layer on top, which needs one number:** `measure` gives how many bytes the struct at the start of some bytes takes, as far as they tell (see [Streams](#streams)). |
| `defineStruct` | **Kept as it is, beside this.** A class is not data, so one from `defineStruct` cannot be a type in a library. Whether `defineStruct` should one day be built on libraries is open (question 12 below). |
| Order of work | The packed layout first, with the ready-made JavaScript environment. Then C and WGSL layout rules, and WGSL as an environment. Kaitai import last: it needs bitfields and parameters. |

## The draft

`src/library.ts` and the files beside it. The package does not export it; `decode` and `encode` it does.

- **It has** libraries, `bind`, the ready-made environment (`standard`), the two interpretations, struct classes, `alloc`, `check`, `update`, and `measure`; and reading and writing [streams](#streams). IPv4, BMP, WAV, binary glTF (GLB), and a TLS ClientHello are written as [schema files](#schema-files), with tests that read and write each.
- **Sizes** read from the bytes that are not non-negative integers are a `RangeError` when the view is made, as a short buffer is; so is an offset that would be negative.
- **Taking the rest** is always said by a hook: `place({ at, to: c.space })`.
- **Not yet:** a struct placed by prefix, tagged unions, bitfields, fixed values of structs and arrays, types that contain themselves, C and WGSL layouts, [Kaitai import](#kaitai-import), [type parameters](#types-with-parameters-and-their-context), code generation, and documentation text in the library.

## Kept out of the core, for now

These came up and were dropped or moved to a layer above, because the core does not need them:

- **A builder.** Earlier drafts declared structs in JavaScript, with combinators and a scope (`le.obj((d) => ...)`). Turning such a declaration into data is mostly mechanical, so it added a second way to say everything, and each new feature had to be designed twice. It is gone from the code (last in commit `78d100a`), to concentrate on the data. Something like it will probably come back, as one way to make a library.
- **Members that end at a terminator, outside a fence** (a string that ends at its zero): nothing says how long one is, so `alloc` cannot make room for it, and writing it would move every later field. Inside a fence they are fine: the fence's size is known, so no later field depends on the scan. A basic type that can say how long a value is, in the bytes or on its own, would allow a read-only one anywhere: `place` would give its end, as it does for a struct. Members that start with their own length are fine anywhere.
- **Streaming in every type:** most framed protocols put the length in a fixed header, so a stream reader needs only "given these first bytes, how long is the record?", which is resolving the layout with "need more bytes" as a possible answer: [`measure`](#streams). Reading streams is a layer on top, for packed layouts (not C or WGSL). Decoders (below) go before or after its framing.
- **Decoders, on streams and on regions** (Kaitai's `process`; SLIP, zlib, XOR): a decoder transforms bytes, so it should work on a stream as well as on one region, which is a stream of one chunk. Wanted, but not now. A stream pipeline mixes decoders with framing in either order: SLIP frames the escaped bytes at each `0xC0`, then unescapes each frame; a compressed stream inflates first, then frames. Within a struct, a decoded region is a fence whose member reads as a read-only view over the decoded copy, so that a write cannot silently land in a copy. Leaning: a decoder is synchronous and incremental, as `TextDecoder` is (`decode(chunk, { stream: true })`), so that a struct can decode a region while reading a view, and a `TransformStream` wraps it for asynchronous pipelines. An algorithm the platform offers only asynchronously (`DecompressionStream`) is reimplemented synchronously. Open when it comes: whether a region decodes when the view is made, on first read (then cached), or on every read; whether its member is a read-only view of the struct or a plain object, as `decode` gives; and terminated regions (up to a `0xC0`), the simplest case of sizes from bytes. Encoding back is further out: in a region, the encoded size may not fit.
- **Acting on validation** (`throwIfInvalid`, or checks when a view is made): the library says what a checksum covers and whether it matches, and the caller decides what a mismatch means. Fields that read as objects with a validity check were dropped too: checksum and constant fields read as plain values.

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
        payload_length: { at: 2, type: "u16le", readonly: true }, // alloc takes it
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
p.payload_length // number, read-only
p.packet_id = 1300 // other fields are writable in place
if (check(p).includes("checksum")) dropPacket() // the caller decides what a mismatch means
const report = new Report(p.payload) // a v1 report (8 bytes) or v2 (12): both read; 10 is an error

const q = Packet.alloc({ payload_length: 12 }) // writes payload_length and start
q.payload.set(reportBytes) // fill in the fields...
update(q) // ...then write the checksum
```

## Relation to work in progress

- **#15** (`claude/bold-hopper-l26ucc`) has much of the machinery: `cLayout`, `wgslLayout`, and `kaitaiLayout` work out fixed offsets by a language's rules; records (`sized`, `rest`, `repeat`, `oneOf`, codecs) resolve data-dependent sizes in a `measure` pass, read from streams, and fill in length fields on write. Records give copied snapshots, not live views, and live outside the struct classes; this design brings the two together.
- **#14** (documentation generator) reads what field factories record about each field. The library would be its source, and the generator would document sibling references by name. Its `remarks` and #15's `doc` still need to be reconciled into one form.

## Fences: reading and writing the contents

The fence's size is outside-in and the contents' size inside-out, reconciled as everywhere else:

- **Contents shorter than the fence:** a basic type decides, as for a string, which ends at its zero byte when read and is zero-filled when written, as `strncpy` does; a struct with a size of its own in a larger fence is an error unless the fence says it is a prefix.
- **Contents that would need more than the fence** (a string with no zero byte in its 16 bytes): the content type decides: read all of the fence, as `strnlen` does, or fail when the view is made.
- **Writing a value too long for the fence** throws, or truncates if the content type says so.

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

- **`_parent.x` and `_root.a.b`, where the target is read earlier**, the common case (a count or size in a header). The hook of the struct around it can use it to size what it places. A type whose own layout reads it needs a number from outside, as Kaitai's written `params` give, which structs do not take now ([question 22](#not-decided-yet)). The rules for any field read by the layout apply: read before it is used, then a read-only snapshot.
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
16. **Whether interpretations are public,** and whether `decode` should be the `object` interpretation rather than a function over any struct.
17. **Whether a rule should say more.** `undefined` from an `onFinish` hook says that a field is wrong, but not why, and a rule about several fields has to choose which to report.
18. **Names:** `bind`, `of`, `value`, `hooks`, `onLayout`, `onFinish`, and where the ready-made environment is exported.
19. **How the data says what the draft lacks:** a struct placed by prefix, and a tagged union.
20. **Parts that follow one another.** A hook that goes through the fields places them, whatever they are. Whether the ready-made environment should have that one, and the one for bytes that start with their length, is open.
21. **Types that are not in one place.** `at` is one way for a field to say where it is, for a type that is one run of bytes. One could be in several, such as a number split between two fields, or in none, if it is only worked out from others. Such a type would say what it needs in place of `at`.
22. **Structs that need a number from outside** other than the size of their space, such as an entry of a table whose format version is in the file's header. Vars did this, at the cost of a notation, a list on every struct in between, and a second argument to every constructor. If it comes back, it would be something that `place` gives to the hook of what it places, and nothing in the data.
