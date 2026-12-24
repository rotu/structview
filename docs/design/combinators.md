# Design: struct types from combinators

Status: draft, from design discussions (2026-12-20 and 2026-12-24). Nothing here is final.

**The code is behind the design.** The direction in [Libraries and environments](#libraries-and-environments) is decided, and its details are proposals. A draft of it reads and writes bytes (`src/library.ts` and the files beside it, not exported from the package): libraries written by hand, `bind`, the ready-made environment, [interpretations](#interpretations), and `alloc`, `check`, and `update`. It has no `measure` yet. What the package exports is an earlier step: a layout is a JavaScript value that holds its types and functions, and `view(T, bytes)` takes it. [Implemented so far](#implemented-so-far) describes that. The rules for sizes, positions, params, and constraints are the same in both.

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

- A **library** is data: a JSON object that declares types and calcs by name. A type is what some bytes are and what they should hold: a basic type such as `u16le`, a magic number, a checksum, or a struct. It holds no functions.
- An **environment** is code: it gives the names the meaning that data cannot, such as how a `u16le` is read from a `DataView`, and how a checksum is worked out.
- **`bind(library, environment)`** checks the two against each other once, and gives what reads and writes each struct.

```ts
const net = bind(library, environment) // a missing type or calc fails here, not at the first packet
const p = new net.Packet(bytes)
const q = net.Packet.alloc({ tile: { width: 8, height: 8 } })
```

### The library

```json
{
  "types": {
    "u8": { "size": 1 },
    "u16le": { "size": 2 },
    "bytes": {},
    "Magic": { "base": "u16le", "value": 21058 },
    "Version": { "base": "u8" },
    "Sum16": { "base": "u16le", "args": ["bytes"] },
    "Tile": {
      "fields": [
        { "name": "width", "type": "u8", "role": "static" },
        { "name": "height", "type": "u8", "role": "static" },
        {
          "name": "pixels",
          "type": "bytes",
          "size": { "calc": "area", "args": [{ "ref": "width" }, { "ref": "height" }] }
        }
      ],
      "params": { "width": { "ref": "width" }, "height": { "ref": "height" } }
    },
    "Packet": {
      "fields": [
        { "name": "start", "type": "Magic" },
        { "name": "version", "type": "Version" },
        { "name": "reserved", "type": { "base": "u8", "value": 0 } },
        { "name": "tile", "type": "Tile" },
        {
          "name": "sum",
          "type": "Sum16",
          "args": [{ "span": [{ "offset": "start" }, { "end": "tile" }] }]
        }
      ]
    }
  },
  "calcs": {
    "area": { "args": ["number", "number"] }
  }
}
```

The spelling is a sketch. What it settles:

- **Everything is a type, in one list.** There are three kinds: a **basic** type, which the environment reads and writes; a type with a **`base`**, which has the bytes of another type and says what they should hold; and a **struct**, which has `fields`. A field names its type the same way whichever kind it is, so a struct in a struct needs no notation of its own.
- **A library is complete.** A type or a calc that it uses and does not declare is an error when it is built, and when it is bound.
- **References to fields are paths** from the start of the named struct they are in, `"info.width"` for a field of a struct written in place in it. A path never leaves the named struct, so a struct means the same wherever it is used, and two structs can use the same field names.
- **Fields are an array,** since JSON does not promise to keep an object's keys in order.
- **Basic types are declared, not known.** The core has no `u16` and no `string`. A library declares each one it uses, with its size if that is fixed, so that offsets can be worked out from the library alone. One without a size takes the size its place gives it, as text and raw bytes do. What the core does know is structure: structs, unions, arrays, optional members, sizes, positions, params, and expectations.
- **Some type names are standard (for now).** A short, documented list of names says what their bytes mean, so that a library's JSON can be understood without its environment: `u8`, `i8` and `bool`; `u16`, `i16`, `u32`, `i32`, `u64`, `i64`, `f16`, `f32` and `f64`, each ending in `le` or `be`; and `bytes`, `utf8` and `cstring`, which have no size. The list is documentation: the core does not know it. It says what value the bytes stand for, not what an environment reads it as, such as a `bigint` or a `number`. Any other basic type is a program's own. Proposed: its name has a dot in it, as in `"cerulean.angle16"`, so that a name added to the list later cannot clash with it. If this turns out not to be enough, a declaration can say more about a type later, without changing the libraries there are.
- **Types can be written in place.** `{ "base": "u8", "value": 0 }` where a name would go is a type without a name, for a constant used once. So is a struct used once, and an array. A type that needs something from the environment has a name, since that is how the environment finds it.
- **A calc is a name with the arguments it takes.** It gives a size, an offset, or a count, so it is not a type: it describes no bytes. The arithmetic is the environment's. What a calc reads is in the data, so the rules for sizes can still be checked, and a tool can still show what a size depends on. A calc is declared once and shared by every struct in the library, so one name cannot mean two things in it. An expression language could be added later as another kind of value; it is not wanted now.
- **Structs have names,** which generated code needs: a WGSL or C struct is declared by name.
- **Recursion is possible, and not supported yet.** A struct can name itself in the data. Until it is supported, a cycle is an error when the library is built or bound: a cycle of fixed-size members has no size, and reading one that is not needs a limit on its depth for data that is not trusted.

### Expectations

A type with a `base` is laid out and read as its base, and adds an **expectation**: what the bytes should hold. This is one idea in place of constants, derived fields, checksums, and validation, which the code has as `d.const`, `d.expect`, and `d.checksum`.

|  | Where the expectation is | Example |
| --- | --- | --- |
| A fixed value | in the library: `value` | a magic number, a reserved byte |
| A value worked out from other fields or bytes | the environment: a function `value`, given the type's `args` | a checksum, a size that follows from another |
| No one right value | the environment: a function `accepts`, given the value read | a version from 1 to 3 |

- **An expectation is not a guarantee.** Reading bytes that do not hold what they should is not an error: the field reads what is there, and a size that reads it uses what is there. `check(view)` says which fields do not hold what they should, and the caller decides what that means. So a damaged packet can still be looked at, and TypeScript gives the field its base's type (`number`), not the value's (`21058`).
- **A field whose type gives a value is read-only.** `alloc` writes the fixed values, and `update` writes those and the ones worked out, once the rest is filled in. A field whose type only accepts or rejects values is written like any other.
- **What an expectation reads is in the data.** The type says which arguments it takes, and the field gives them: `Sum16` is the part that is shared, and which bytes it covers is the packet's. So the order to write them in can be worked out, and a tool can show what a checksum covers.
- **A struct can have an expectation too,** since it is a type: a rule about several fields, such as `start` being at or before `end`, is a function `accepts` that is given a view of the struct. Not in the draft, where it is an error. Proposed: the library says that the environment must give one, with `"expects": true`, so that one left out is an error when the library is bound. A type with a `base` and no `value` always needs one.
- **A tool that does not care follows `base`.** A generator of WGSL reads `Magic` as a `u16le`.
- **A fixed value is written in the form its base has in JSON (for now).** For the standard types: a number for an integer or a float, `true` or `false` for `bool`, text for `utf8` and `cstring`, and hexadecimal text for `bytes`, as in `"89504e47"`. An integer that a JSON number cannot hold exactly is decimal text, `"18446744073709551615"`, and so is a float that JSON has no number for: `"NaN"`, `"Infinity"`, `"-Infinity"`, `"-0"`. A program's own basic type says what form its values have.

### The environment

For JavaScript, a basic type is how to read and write one value, and its size if it is fixed. A type with a base gives only what the library cannot say:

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
    Sum16: { value: (covered) => covered.reduce((sum, x) => (sum + x) & 0xffff, 0) },
    Version: { accepts: (version) => 1 <= version && version <= 3 },
  },
  calcs: { area: (width, height) => width * height },
}
```

- **`bind` checks it:** everything the library needs is there, and each basic type's size is the one the library declares. In TypeScript, one that is missing is a type error too. `Magic` and `Tile` need nothing: the library says all there is to say.
- **A basic type without a `write` is read-only,** as `bytes` is here: its value is a view of the bytes, to change in place.
- **A basic type turns a fixed value into bytes:** its `parse` gives the value that the JSON stands for, if that is not the value itself. `bind` does it once for each and keeps the bytes, so checking one compares bytes, whatever the type reads as, and a value its base cannot hold is an error when the library is bound. For a basic type that says nothing about the form its values have in JSON, the JSON value is the value.
- **The environment decides what values are.** One can read a `u64le` as a `bigint`, and another as a `number`. The same library binds to either.
- **Calcs take and give numbers.** A type that a size reads must read as a number; a `bigint` is converted, and one too large to be exact is a `RangeError`.
- **Other languages are other environments.** To declare a struct in WGSL, a basic type is its WGSL name and alignment: a struct that needs a type WGSL does not have cannot be declared in it. A declared struct has only fixed offsets, so it needs no calcs.
- **The package has a ready-made environment,** with the usual integers, floats, and text, and declarations of the same types for the builder. It is an ordinary environment: the core does not use it, and a program can extend or replace it.

### Schema files

**A format is written as data, in a module of its own, with the functions that JSON cannot hold beside it.** This is the main way to declare one. The two are separate exports, so the library is still plain data:

```ts
export const ipv4 = {
  types: {
    // ...
    Ipv4: {
      size: { ref: "total_length" },
      fields: [
        { name: "version_ihl", type: "u8", role: "static" },
        // ...
        {
          name: "options",
          type: "bytes",
          size: { calc: "ihl_options", args: [{ ref: "version_ihl" }] },
        },
      ],
    },
  },
  calcs: { ihl_options: { args: ["number"] } },
} as const

export const ipv4Calcs = {
  ihl_options: (version_ihl: number): number => (version_ihl & 0xf) * 4 - 20,
}
```

```ts
const { Ipv4 } = bind(ipv4, { ...standard, calcs: ipv4Calcs })
```

- **The file needs no imports.** It holds what belongs to the format, and not how a `u16be` is read, which is the program's choice when it binds the library. [`ipv4.schema.ts`](../../tests/formats/ipv4.schema.ts) and [`bmp.schema.ts`](../../tests/formats/bmp.schema.ts) are complete examples.
- **`bind` checks the two against each other,** in TypeScript too: a calc that is missing, or takes something other than numbers, is an error there.
- **What works out or accepts a type's values goes there too,** such as a checksum's function, as an export for the environment's `types`: `{ types: { ...standard.types, ...packetTypes }, calcs: packetCalcs }`.

### Interpretations

Reading a struct is two things: finding where everything is, and making something of it. The first is the same whatever is made: the sizes, the offsets, the references, and the errors. So one walk does it, and an **interpretation** says only what a struct becomes and what an array becomes:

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
| `json` | a proxy that looks like a plain object, live over the bytes | a proxy that looks like a JavaScript array |

- **They agree.** For any bytes, copying a struct view out with `decode` gives what `object` does, and a `json` one looks the same. A write through one is seen by the others.
- **What a basic type reads as passes through.** An environment that reads a `u16le` as something else gives the same structs and arrays with that in place of each, and TypeScript infers it.
- **`json` cannot do what bytes cannot:** add a member, grow an array, or change a read-only member. Each is a `TypeError`. `structuredClone` does not take a proxy.
- **Only a struct view is made by `alloc`,** or taken by `check` and `update`. An `object` is a copy, and a `json` one can be read from the same bytes.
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
const p = Packet.alloc({ tile: { width: 8, height: 8 } }) // writes the params and the fixed values
p.version = 1
p.tile.pixels.set(image)
update(p) // writes the checksum
check(p) // [], or the paths of the fields that do not hold what they should: ["version", "sum"]
```

- **`alloc` takes params, and TypeScript infers them** from the library: a struct's own, by name, and those of its members that take some, by the member's name. For an array it is a list, with the params of each item in order: `{ count: 2, names: [{ n: 2 }, { n: 3 }] }`.
- **It works sizes out with the walk that reads them,** with the params in place of the bytes that are not there yet. So making and reading a struct cannot disagree about where things are.
- **A struct's `params` list each field that its layout reads, and its space if what is in it depends on that.** One left out is an error when the library is bound, and the message says what to add. This holds for a library that is only read, too.
- **A value that does not fit is an error:** a param of 300 in a `u8` is a `RangeError`, and so is a fixed value, when the library is bound. This is found by writing the value and reading it back, so a basic type's `read` must give back what its `write` was given.
- **`update` writes values in the order they need:** what is in nested structs first, and a checksum over another checksum after it. One worked out from itself is a `TypeError`. That includes a checksum whose span covers it, as IPv4's header checksum does, which counts itself as 0.
- **They act on a whole struct.** A field of a struct written in place can depend on what is around it, so `check(p.info)` is an error for such a struct, and `check(p.tile)`, whose type has a name, is not.
- **An array's item written in place has no static fields:** nothing could read one or list it as a param, so nothing could write it. The item's type needs a name.

### Building a library

The builder captures names from JavaScript variables at every level. A library is the outermost scope: a type or a calc is made without a name and referred to by its variable, and its name is the key it is listed under. Fields of a struct work the same way.

```ts
const u8 = basic({ size: 1 })
const u16le = basic({ size: 2 })
const bytes = basic()

const Magic = refine(u16le, { value: 0x5242 })
const Sum16 = refine(u16le, { args: ["bytes"] })
const area = calc(["number", "number"])

const Tile = obj((d) => {
  const width = d.static(u8)
  const height = d.static(u8)
  const pixels = d.field(bytes, { size: d.call(area, width, height) })
  return { params: { width, height }, fields: { width, height, pixels } }
})

const Packet = obj((d) => {
  const start = d.field(Magic)
  const reserved = d.field(refine(u8, { value: 0 })) // used once, so written in place
  const tile = d.field(Tile)
  const sum = d.field(Sum16, { args: [d.span(d.offset(start), d.end(tile))] })
  return { fields: { start, reserved, tile, sum } }
})

const library = defineLibrary({
  types: { u8, u16le, bytes, Magic, Sum16, Tile, Packet },
  calcs: { area },
})
```

A scope has no maker for each type (`d.u16()`), since the core does not know the types: `d.field(u16le)`. A fixed value is given in the form it has in JSON, or as a `bigint`, which the builder writes as a number if one can hold it exactly, else as decimal text. A type that is used and not listed is an error when the library is built, except one with a fixed value, or a struct made in the scope (`d.struct`), which are written in place. The builder is one way to make a library; writing the data by hand is another.

### Types in TypeScript

What a struct reads as follows from the library's own type and the environment's: the library says which members there are, and the environment what each basic type reads as. The one object model is `View`, live over the bytes.

- **TypeScript has to see the library's exact strings,** so a library is exported `as const` from a TypeScript module (see [Schema files](#schema-files)). One written in the call to `bind` works too.
- **A library that a package publishes is written out in full.** TypeScript's `isolatedDeclarations`, which this package's build keeps to, writes the exact type of an object `as const` into the `.d.ts` file, but not of one with a spread (`...standardTypes`) or with `satisfies`: each is an error. Nothing is lost without `satisfies`, since `bind` checks a library's shape.
- A builder's reference from one type to another carries the target's type, only for TypeScript, since its name is not known until the library is built.
- **Elsewhere the types are lost, not the library.** TypeScript widens the strings of an ordinary `.json` import, so a `"u16le"` is only a `string`, and knows nothing of JSON parsed at run time. Such a library can be bound and read, but its members have no types.
- **A name that is not declared is a type error,** as well as an error when the library is bound.

These were checked in throwaway prototypes: a round trip of IPv4 and BMP structs through JSON, inference through references between structs, calcs checked by name and number of arguments, a recursive struct written by hand, one library bound to two environments, WGSL as a third, and one list of types with fixed, worked out, and accepted values, in place and by name.

## Sizes: inside-out and outside-in

A type's size and the space it is given are separate, and the two can come from different directions:

- **Inside-out:** a type knows its _minimum size_, the least space its fields need.
- **Outside-in:** where a struct is used, the space it is given comes from outside the type: the buffer, a length field of the struct around it (`payload_length`), or an array's stride.

**A struct's size is its own, or its space.** A struct whose members have fixed sizes, or sizes from its fields (`byteLength: total_length` included), has a size of its own. A struct that reads the space it is given has that size, and lists `d.space` among its params (see Params): `d.space` is the space's size, a value for calcs (Kaitai's `_io.size`; `d.calc([d.space], (n) => n / 2)` gives each half of a struct read in halves its size), and a member that takes the rest reads it too. An optional member reads the space only to decide whether it is there: the struct's size is what its members present cover.

**Leftover bytes are the placement's decision.** Where a struct with a size of its own is placed in more space than it needs, the bytes left over are an error by default, a `RangeError` when the view is made. The places that give a struct its space say otherwise where they mean to: `viewPrefix(T, source)` makes a view over the start of `source`, the rest not part of it, as a reader of consecutive records needs; a region holding a struct says the same with `d.as(region, T, { prefix: true })`, as an Ethernet frame holding an IPv4 packet followed by padding does; and a stream reader hands out records by prefix, since the rest is the next record. With an exact placement, `byteLength: size_field` is a check: the view fails unless the field matches the space. An array's stride larger than its items is not leftover: padding there is the array's layout rule. In C and WGSL, an array's stride follows from the element's size and alignment, so there is nothing to reconcile.

A format that grows is read in one of two ways, each explicit:

- A field added in a later version is `optional(f32)`: present if the space given covers it, decided once when the view is made. Otherwise it reads `undefined`. `{ pitch, roll, heave_m: optional(f32) }` reads 8 bytes or 12, and 10 is an error.
- A packet whose payload holds a newer, longer report reads with the older report type by prefix, `viewPrefix(Report, p.payload)`.

Making a view fails if the space given is shorter than the layout needs.

## Decisions

| Topic | Decision |
| --- | --- |
| Declaring types | A builder makes a **library**, plain data (see [Libraries and environments](#libraries-and-environments)). `struct(members)` for a struct whose members are types; `obj((d) => ({ params, fields, byteLength }))` for one whose members refer to one another: the callback gets the struct's **scope**, `d`, which makes members with an identity the rest of the definition can use, and returns the definition: its `fields`, in order, its `params` (what it needs to be read or made; see Params), and optionally its `byteLength`. `params` and `byteLength` may be left out. `struct(fields)` is `obj(() => ({ fields }))`. The combinator is `obj`, not `struct`, so that the definition's record is not mistaken for a struct's members; a shorter spelling, such as a callback that returns fields alone, may come later as sugar. Inside a scope, `d.struct(members)`, `d.union(members)` and `d.obj(...)` make nested structs, which are part of the layout and have no name of their own. |
| Spelling in this table | Rows below write `le.u16`, `d.u16()`, `view(T, source)`, `d.const(d.u16, value)`, `d.checksum(...)`, and calcs as functions, as the code has them now. In a library they are `d.field(u16le)`, `net.T.view(source)`, a field of a type with a `base` (see [Expectations](#expectations)), and `d.call(double, n)`. A layout is a struct type. The rules are the same. |
| Methods | A type is data, so it names no class for its views. A program can extend the class that `bind` gives (see [Struct classes](#struct-classes)), which reaches the views made with it, and not those nested in other structs. A function that takes a view works for any. |
| Access | **There is one walk over the bytes,** and what it makes is a live view unless another [interpretation](#interpretations) is asked for. A bound struct has `view(source)` and `viewPrefix(source)`, `alloc(params)` for a view of a new struct, and `measure(source)` for how many bytes it takes. In the code now these are functions that take the layout first. Every struct has `view` and `alloc`. It has `measure` only if its own bytes tell its size, so one that takes the rest of its space, or has a trailer placed from the end, has none, and TypeScript says so where it can tell. A list of variable-size items can be iterated in a view, but has no `item(i)`; a member after it is found by going through the list when the view is made, unless the list's size in bytes is given. |
| Values as objects | **`decode(view)` and `encode(view, values)` are ordinary functions,** which copy values between a struct and a JavaScript object, recursively. They use a struct's properties and know nothing of layouts, so they work on any struct, one from `defineStruct` too, and are no part of the core. `encode` changes no layout: arrays and bytes keep their length, and it skips the fields that `update` writes. To keep a struct whose buffer will be reused, copying its bytes and viewing the copy does as well. |
| How views are made | One private constructor per struct, whose prototype has the members' accessors. It is made when a library is bound, and is not part of the API, so it can change. Measured on Node 24 with 12 layouts in use, reading three fields: about 2.7 ns an item where the code handles one layout, as fast as hand-written DataView code, but about 130 ns in one loop shared by every layout, where a single constructor that looks fields up in the layout takes about 48 ns. Generated classes are no faster in the first case and still slower than the lookup in the second (88 ns). In the draft it is what the `structView` interpretation does, and the core knows nothing of it. |
| Params | **What a struct needs is an output of its definition, listed by name:** `params: { payload_length }`, so TypeScript infers the names and types from the definition, and the argument types of `alloc` and `view` follow from them. A param is one of three things. A **context param**, `d.param()`, is a value from where the struct is used, which reading and `alloc` both need: `view(Frame, bytes, { channels: 2 })`, and in another struct, the place that uses the layout gives its values from the outer struct's (a number, a read-only field, or a calc): `{ "type": "Frame", "params": { "channels": { "ref": "channels" } } }`, from `d.bind(Frame, { channels })` in the builder. A **read-only field** (`d.static`, `d.expect`) is read from the bytes, and `alloc` takes it and writes it. **`d.space`**, the space the struct is given, comes from the bytes' size, and `alloc` takes it. Every field and context param that the layout reads (a size, an offset, the struct's size) must be listed, and a struct whose layout depends on its space (a member that takes the rest, an optional member, or one that reads `d.space`, with no `byteLength`) must list `d.space`: what a struct needs is never implicit. A read-only field the layout does not read may be listed, so that `alloc` writes it. **`alloc` takes params only, never fields' values:** `alloc(Packet, { payload_length: 12 })` makes the struct, writes its params and constants, and the caller fills in the rest on the view. So `alloc` never works a size field out from a value, and nothing needs to run a calc backwards. Params of members that take them come under the member's name: `alloc(Frame, { size: 60, packet: { version_ihl: 0x45, total_length: 28 } })`; a nested `d.obj` lists fields in it the same way, and an array's items take none (their layout is shared, so it reads only fields outside them). A layout's context params never surface in an outer struct's params: `d.bind` gives them. Layout information gives each param as what it is: `{ kind: "param", name }`, a field's path, or `{ kind: "space", of: "" }`. |
| Layout rules | Chosen by the namespace: `binary` (packed), `c`, `wgsl`. Kaitai is not a layout: a .ksy spec imports to binary structs (see [Kaitai import](#kaitai-import)). Each has two combinators, as C does: `struct`, each member after the one before by the namespace's rules, and `union`, every member at the start, as long as its longest member. In the binary layout a union's members may have any size, as a struct's may; `c.union` will keep C's rules. A choice that depends on the data is a tagged union (below). Each namespace also holds its own types (`c.uint32_t`, `wgsl.vec3f`). Leaning: these rules belong to the builder, which writes the offsets they give into the library, so that the core knows no language's rules. For that a type declares its alignment too. |
| Positions and sizes of structs | **Positions are values.** In the binary layout, every member's offset is a value, computed like a size. By default it is where the member before it ends (0 for the first, and for every member of a union). `d.rel(2, d.u32)` adds 2 bytes to that default; `d.abs(pixel_offset, rows)` replaces it with an offset from the struct's start; and `d.abs({ end: d.space }, d.u16)` places a member so that it ends there, its start worked out from its size, which must not depend on its own bytes (a trailer). Whatever placed a member, the next one follows it. `d.offset(member)` and `d.end(member)` are where a member of the struct starts and ends, readable in sizes, offsets, and calcs of members placed after it, and in constraints: `d.abs(d.end(header), body)` places `body` after `header` whatever came between. An offset is a number, a static field, a position, or a calc, read by the rules for sizes, and must not be negative. Members may overlap: an overlay is members at the same `abs`, and `le.union(members)` is a struct whose members default to offset 0. A struct covers every member. `d.space` is the size of the space the struct is given, readable in calcs, so a struct can depend on it (and then lists it among its params). `byteLength: value` in an obj's definition sets the struct's size instead, from a number, a static field, or a calc: its members must fit, bytes past them are not read, a member that takes the rest takes the rest of the struct, and an optional member is there if the struct's size covers it. Layout information gives each member's offset wherever it does not depend on the bytes (`Packet[layout].members[2].byteOffset`), and its `abs` or `rel` offset where one was given. C and WGSL place members by their own rules, so they have neither modifier (WGSL has `align` and `size`). |
| Byte order | Part of what a type is, so the environment's: a library declares `u16le` and `u16be` as two types, and the core knows neither. The standard names say their byte order. |
| Nesting | A struct is laid out once, by the rules it was defined with. The outer struct places it by its minimum size and alignment; whether it may be given more space than that is up to the outer layout (see above). |
| C and WGSL structs | The goal is to read the bytes a C or WGSL declaration describes, so each follows its language's rules exactly. Fixed minimum size, with at most one flexible last member. Not expected to be read from streams: they describe memory shared with C code or a GPU, not framed messages. |
| C layout | One `c.struct`, plus combinators that emulate GCC and Clang's `packed` and C's `alignas`, for members and for whole structs; no separate packed-struct combinator. As in C: a struct is laid out once and packing does not reach into the structs it holds; a packed struct has alignment 1 unless `alignas` raises it; a packed struct places its members ignoring their alignment, except where a member has an explicit `alignas`. |
| WGSL layout | `wgsl.struct`, plus `align` and `size` combinators for `@align(n)` and `@size(n)`, which can only make a member's alignment or size larger. A layout that breaks WGSL's rules for host-shareable memory is rejected when it is defined, as a shader would fail to compile. |
| Alignment | Every type has an alignment (1 for most packed types), kept in its type info. Each layout places a type by its own language's rules about alignment (above). A view's offset within a buffer is not checked against the type's alignment: DataView reads at any offset, and requirements such as WebGPU's offset alignment for binding a buffer belong to the code that binds it. |
| Fences | A **fence** is a region whose size the outer type gives, read by a type that follows other conventions: a codec, or a struct of another layout. The region is a real type of the outer layout, and the fence says how to read its bytes: `c.as(c.char.array(16), binary.cstring)` is `char[16]` to C and a string to the view. So C and WGSL never need an exception to their rules: their fences are their own fixed-size types, and only the contents are exempt from C's and WGSL's memory layout conventions. In C and WGSL a fence's size is constant; in the binary layout it may come from a field (`d.as(d.bytes({ length: name_length }), le.cstring)`). Things a language cannot declare, such as zero-terminated strings or length-prefixed lists, can only appear in its structs inside a fence. A region holding a struct of the same layout (`d.as(d.bytes({ length: n }), d.struct(...))`, Kaitai's `size` with `type`) is not a fence: the struct resolves within the region's size, and lexical scope and parameters pass through it. A codec is a basic type without a size, injected like any other, so in a library a fence is a region's size and the type that reads it. |
| Regions | **One sizing primitive.** A region is a size (fixed, a field, a calc, or the rest of the space) and a way to read its bytes (as bytes, through a codec, as a struct, or as items). `bytes`, a fence (`as`), a member that takes the rest, an array (a count of items, each `byteStride` apart), and a sized struct (Kaitai's substream) are each a region, spelled for what it is used for. |
| Variable sizes | A member's size comes from fields placed before it. A size is a number, a static field (`d.bytes({ length: payload_length })`, `d.array(Point, { length: count })`, `d.array(frame, { byteLength: data_size })`), or a **calc**: a named function, declared by the library and given by the environment, with the fields it reads as arguments. A calc's argument may be another calc. Every field a size reads is one of the struct's params, which `alloc` takes (see Params), so there is no separate length-field declaration, a calc only ever runs forward, and `alloc`'s type says exactly which values it needs. A field placed in a nested struct is read from outside it the same way. In the builder, references are values, not names or paths, so a typo is a JavaScript error; the builder writes the paths into the library. A calc's function is opaque: layout information gives a size as a number, a field by name (dotted into nested structs, `"format.block_align"`), a position, `{ kind: "space", of }`, or `{ kind: "calc", reads: [...] }`, the fields it reads in the end. The core has no operators and no expression language. The Kaitai importer gives a library and the functions its calcs need, compiled from Kaitai's expressions with Kaitai's semantics. |
| Parsing | Gives a **live view** over the buffer. Layout is resolved once, when the view is made. |
| Making a view | **`view(T, buffer)`** resolves the layout. Nested structs' views and array items are made when they are read. |
| Fields that set the layout | **Read-only** on the view, and in their types; they return the value resolved when it was made. A size or a position reads only read-only fields: a **static field**, `d.static(d.u8)`, declared for the layout to read, and constrained fields. A size that reads a writable field is a type error, and an error when the struct is defined. Every one the layout reads is a param, which `alloc` takes and writes. A field only a constraint reads stays writable. `static` is a working name. |
| Writing | **Alloc, edit, update**: give the values that set the layout and get a view, with its constants written; set the rest in place; then `update(view)` writes the derived fields (below). |
| Later-version fields | `optional(type)`, present if the space given covers it: a conditional member (below) whose condition is the space left. It comes last, as now: a condition on the space anywhere else would make the members after it ambiguous. A new version that should be a separate type is a new struct of the same fields plus more (`binary.struct({ ...v1, heave_m: f32 })`); no API for it. |
| Conditional members | **One primitive: the tagged union.** A member whose type is chosen by a value read earlier (Kaitai's `switch-on`). A member present only when a condition holds (Kaitai's `if`) is a tagged union of that member and nothing, and `optional` is one whose condition is the space left. One combinator, `d.switch(tag, cases, otherwise?)`: the tag is a static field or a calc, the cases are keyed by its value, and a condition is a switch too (`d.switch(d.calc([flags], (f) => f & 1), { 1: le.u64 })`). The view is the union: its type is one type per case, so checking a sibling tag narrows the member (`if (m.kind === 1) m.body.celsius`). What happens when no case matches is open (question 1 below). |
| Checks when a view is made | **Bounds only**: the space given must be what the layout needs, or, by prefix, at least that much. Nothing else is checked, and nothing else throws: what to do about a wrong checksum or magic number is the caller's decision. |
| Constraints | A field whose value should follow from something else is a **constraint**, made by the scope, and read-only. Two kinds, by when the value is known: a **constant**, `d.const(d.u16, 0x5242)`, for magic numbers, versions, and must-be-zero bytes, known when the type is defined; and a **derived field**, `d.expect(d.u32, d.calc([data_size], (n) => n + 36))`, whose value follows from the struct's other fields or bytes, known only once they are filled in. A checksum is a derived field over a span of bytes: `d.checksum(d.u16, sum16, d.span(d.offset(start), d.end(payload)))` is a spelling of `d.expect(d.u16, d.calc([d.span(d.offset(start), d.end(payload))], sum16))`. `alloc` writes the fields that set the layout and the constants, not derived fields: their value from bytes about to be filled in would be wrong. `update(view)` writes every constraint of the view and of the structs in it, nested ones and the ones a span covers first, and returns the view; `update(view, "name")` writes one and returns its value. `check(view, "name")` gives `{ actual, expected, ok }`; `check(view)` gives the names of the constraints that do not hold (nested ones dotted, `"format.id"`). Neither throws for a mismatch, and nothing updates a constraint by itself. A constraint may read any field of its struct, before or after it, without making it read-only. In a library, a constraint is a field whose type has an expectation, and `accepts` is new: a constraint now always has one right value. |
| Constraints' scope | A constraint belongs to its struct: its span and the fields it reads are in that struct. An expectation's arguments follow the same rule. |
| Checksum spans | A span is a range of the struct's bytes, an input of a calc that reads as a `Uint8Array`, from one position to another: `d.span(from, to)`. Each end is a value the layout gives, a position from the struct's start: a number, a read-only field's value, `d.offset(member)` or `d.end(member)`, `d.space`, or a calc of them, worked out when the span is read. `d.span(d.offset(start), d.end(payload))` covers `start` through `payload`. A member is not a position, so it is not an end. A span may cover any of the struct's bytes, the checksum's own included; the function gets them as they are. A span reads no writable field, so the fields it covers stay writable. It must lie within the struct, and a checksum always says what it covers: a trailer that covers the bytes before it is `d.span(0, d.calc([d.space], (s) => s - 2))`. |
| Reading from a bigger buffer | **Exact by default, prefix when asked.** `view(T, source)` fails if `source` holds more than the struct; `viewPrefix(T, source)` views the start, and `structByteLength(p)` is then where the next record starts. The same holds for a region holding a struct (`d.as(region, T, { prefix: true })`). A struct that reads its space (`d.space`, or a member that takes the rest) is as long as the space. Classes from `defineStruct` keep their behavior: they run to the end of the space they are given. |
| References from outside a struct | **Lexical scope.** A struct made inside a scope reads the fields of the scopes around it wherever they are placed, if they are read after them: a tile struct inside a sprite sheet's scope reads the sheet's `tile_width`. That is Kaitai's `_parent` and `_root`, made explicit. A field in an array's item has a value per item, so only that item reads it. Members reused with different fields are a JavaScript function that takes them (`frame(d, channels)` returns a frame's members): binding is calling it. The values read are snapshots taken when the view is made, like any field that sets the layout. Checked when the struct is defined: each member is placed once, in its own scope's tree, after what it reads. |
| Complete types | **Only a complete type makes views.** A struct that reads fields placed outside it has no layout of its own: it is a member, not a layout that `view` takes, and only the outermost struct has views of its own. A type with a free parameter is not complete either (see [Types with parameters](#types-with-parameters-and-their-context)): making a view of it, allocating it, or placing it where nothing binds the parameter is a type error, and an error when the type is defined. A layout with context params is complete, but using it in another layout takes values for them; a fence cannot hold one, and neither can an array whose items' size depends on their bytes or their space. |
| Arrays | **Separate types**: fixed-size items give an indexable array (`item(i)`, `length`); whether the stride may exceed the item's size is the layout's decision. Variable-size items give a sequence: iterable, with a count, but no `item(i)`; only its total size is resolved when the view is made. |
| Type info | **The library is the type info.** It is plain data, so nothing else is needed to describe a layout: a generator of documentation or of WGSL reads the library. What follows from it (minimum sizes, fixed offsets, which fields the layout reads) is worked out by a function, not stored in it. In the code now, this is a frozen, symbol-keyed object on the layout, `T[layout]`. |
| Reading from a stream | **`measure(T, bytes)` is a number:** how many bytes the struct at their start takes, as far as they tell. If it is more than there are, read at least that many and measure again; otherwise it is the struct's size. It resolves the layout in an open space, and stops at the first field the layout reads that is not there. A layout whose size is its space (one that lists `d.space`) has none to measure: a type error, and a `TypeError`. A length in the bytes can be anything, so the caller compares the number with the longest struct it accepts. |
| `defineStruct` | **Kept as it is, beside this.** A class is not data, so one from `defineStruct` cannot be a type in a library, as it can in the code now. Whether `defineStruct` should one day be built on libraries is open (question 12 below). |
| Order of work | Libraries, environments and binding first, for the packed layout, with the ready-made JavaScript environment. Then C and WGSL layout rules, and WGSL as an environment. Kaitai import last: it needs bitfields and parameters. |

## Implemented so far

This describes the code, which comes before [libraries and environments](#libraries-and-environments): a layout here is a JavaScript value with its types and functions in it, not data that can be written as JSON.

`binary({ endian })` gives a frozen namespace, one per byte order: scalars (`u8` to `f64`, `bool`), `struct`, `union`, `bytes`, `array`, `as` (fences), `optional`, and the codecs `utf8` and `cstring` (also `binary.utf8` and `binary.cstring`). `struct` and `union` take members; `obj` takes a callback that gets a scope and returns a definition. `check`, `update`, the `layout` symbol, `layoutOf(type)`, and the types `Scope`, `Value`, `Param`, and `Space` are exported beside it. Rules the first version settles, beyond the decisions above:

- **Members** are the namespace's types, layouts from combinators, the members a scope makes, and, for interop, any scalar type (`u16` from the field factories, a type of your own), classes from `defineStruct`, and other `Struct` subclasses with a static `BYTE_LENGTH`. A member of a class from `defineStruct` is an instance of that class, with its methods.
- **Handles and templates.** What a scope makes (`d.u8()`, `d.bytes(...)`, `d.struct(...)`) has identity: it is placed once, and the rest of the definition can read it. What a namespace makes (`le.u8`, `le.bytes({ length: 4 })`) is a template, placed as often as it is named; its sizes are numbers. When the outermost struct is made, its definition is walked once, in order: that places every member, checks what each size, offset, and constraint reads (placed, earlier, read-only, in the same definition, not in another array item), and makes a plan and layout information for each struct in it. A struct a scope made is not a layout that `view` takes: it may depend on fields outside it.
- **Views** resolve their layout when made: one walk over the plan reads each static field and works out each member's offset and size, kept in a frame for each struct in the view. A struct member's view is made once and kept. An array's items share one frame, worked out once per view: their layout reads only fields outside them, and a static field in an item reads its bytes each time. A struct of a fixed layout with no static fields keeps no frame.
- **Positions:** a member's offset is the value its placement gives: the end of the member before it plus `rel`'s offset, `abs`'s offset, or for `abs({ end })`, the end less the member's size. Positions read only members of their own struct, so the walk that resolves a view works them out from the struct's frame as far as it has gone. Where the values a position reads are the same in every view (numbers, and positions of members with fixed places and sizes), the offset is fixed when the type is defined, and the layout information gives it. A member that follows a member taking the rest is an error, and so is a required member that follows an optional one; members placed with `abs` follow nothing.
- **Unions** place every member at 0 by default, and the union is as long as its longest member.
- **Layout information** of a struct lists its members in order, each with its type, its offset where that does not depend on the bytes, its `abs`, `rel`, or `end` where it gives one, whether it is read-only, and whether a size or an offset reads it. A size or an offset is a number, a field's path from the outermost struct (`"format.block_align"`), a position (`{ kind: "end", of: "body" }`), or a calc as the fields and positions it reads in the end. `layoutOf(type)` gives any member type's information, including scalar types with none of their own and a scope's members once their struct is made.
- **`alloc(T, params)`** takes the struct's params by name, and members' params under the member's name. It is the walk a view makes, with the params' values in place of the bytes', in the space a `d.space` param gives (exactly that space), or else an open one. A param it needs and was not given, or a name that is not a param, is a `TypeError` that names it; a field param whose value the field cannot hold is a `RangeError`, and so is a space too small for the members. It writes field params and constants, the items' constants included, and gives the new view its context params. `view`, `viewPrefix` and `measure` take context params only: a field param or the space given to one is a `TypeError`, since the bytes give it.
- **`d.bind(Type, values)`** places a layout that takes context params, as a member or as an array's items, each param given a value of the outer struct's, read by the rules for sizes. An item frame is shared, so items of a layout read only values outside them.
- **`update(view)`** writes the constraints of nested structs and of arrays' items first, then constants, then expectations without spans, then those with spans, each after the ones in its span. `check` and `update` cover nested structs, fences holding structs, and the items of arrays of structs; `check` names a constraint in an item with its index, `"records.2.sum"`.
- **`defineStruct` classes** list the fields their field factories made: scalars (`f32(0)`, `biguintle`, `fromDataView(type)`), `bytes`, `string` (as a fence read as UTF-8), `substruct`, and `array` with a length that is a number or another field (named in the layout information). Fields of other kinds (`fromStruct`, `typedArray`, hand-written descriptors) are not members. The class's size is its static `BYTE_LENGTH` if it declares one, else where its last field ends when every field has a fixed size; with neither, it takes the rest of the space it is given, as a `substruct` field does.
- **Sizes** read from the bytes that are not non-negative integers are a `RangeError` when the view is made, as a short buffer is; so is an offset that would be negative.
- **Taking the rest:** a member with no length (`le.bytes()`, `le.array(le.u8)`) takes the rest of the space, so no member may follow it (a member after it is placed with `d.abs`). So does a struct whose size is its space.
- **Optional members** come last: every member after an optional one is optional. One is there if the space left, or the struct's size, covers its minimum size; if it is there but its own layout does not fit, making the view fails. An optional member cannot take the rest.
- **Arrays** of fixed-size items reuse `StructArray` and `ScalarArray`. In the binary layout `byteStride` may exceed the item's size, and the array takes `length * byteStride` bytes, the last item's padding included. A stride from a field gives each view its own array class.
- **Fences** take their size from the region, which is bytes; a struct inside resolves within it, and fills it unless `prefix`; a codec reads and writes all of it.
- **Member names** that look like array indices are rejected: JavaScript lists them first, whatever order they were written in.
- **`decode(view)`** copies a struct's values out: structs to plain objects, arrays to JavaScript arrays, bytes to a `Uint8Array` over a buffer of its own. A class from `defineStruct` gives its fields and getters, without its methods. **`encode(view, values)`** is the reverse, and gives back the view, for `update(encode(view, values))`. It takes an object of any of the struct's members, or another struct with the same ones. An array or bytes of another length is a `RangeError`, and so is another value for a static field; a name the struct does not have is a `TypeError`; constants and derived fields are skipped, for `update` to write.
- **An array's layout** has no fields for `alloc` to write, so `alloc` does not take one: `view(le.array(Point), new ArrayBuffer(n))`.
- **Not yet:** C, WGSL, Kaitai import (see [Kaitai import](#kaitai-import)), bitfields, [type parameters](#types-with-parameters-and-their-context), tagged unions, sequences of variable-size items, reading and writing streams beyond `measure`, code generation, and documentation text in the layout information.

## Kept out of the core, for now

These came up and were dropped or moved to a layer above, because the core does not need them:

- **Self-sizing members in views, outside a fence** (`cstring`, `lengthPrefixed(u8, utf8)`): in a live view, every later field's offset would depend on scanning the bytes. Inside a fence they are fine: the fence's size is known, so no later field depends on the scan. Sibling references cover the formats at hand (a checksum after a payload). Outside fences, self-sizing members belong to sequences and streams.
- **Streaming in every combinator:** most framed protocols put the length in a fixed header, so a stream reader needs only "given these first bytes, how long is the record?", which is resolving the layout with "need more bytes" as a possible answer: `measure`. Reading streams is a layer on top, for the binary layout (not C or WGSL): it hands out views over its own buffer by default (valid until the next record), or over copies if asked. Decoders (below) go before or after its framing.
- **Decoders, on streams and on regions** (Kaitai's `process`; SLIP, zlib, XOR): a decoder transforms bytes, so it should work on a stream as well as on one region, which is a stream of one chunk. Wanted, but not now. A stream pipeline mixes decoders with framing in either order: SLIP frames the escaped bytes at each `0xC0`, then unescapes each frame; a compressed stream inflates first, then frames. Within a struct, a decoded region is a fence whose member reads as a read-only view over the decoded copy (`d.as(region, le.decoded(slipUnescape, Ipv4))`, names not decided), so that a write cannot silently land in a copy. Leaning: a decoder is synchronous and incremental, as `TextDecoder` is (`decode(chunk, { stream: true })`), so that a struct can decode a region while reading a view, and a `TransformStream` wraps it for asynchronous pipelines. An algorithm the platform offers only asynchronously (`DecompressionStream`) is reimplemented synchronously. Open when it comes: whether a region decodes when the view is made, on first read (then cached), or on every read; whether its member is a read-only view of the struct or a plain object, as `decode` gives; and terminated regions (`d.bytes({ until: 0xc0 })`), the simplest case of sizes from bytes. Encoding back is further out: in a region, the encoded size may not fit.
- **`withFields` on struct types:** spreading the fields of one struct into another does the same.
- **Acting on validation** (`throwIfInvalid`, or checks when a view is made): the library says what a checksum covers and whether it matches, and the caller decides what a mismatch means. Fields that read as objects with a validity check were dropped too: checksum and constant fields read as plain values.

## Sketch: Surveyor packet

As it would be with a library. Not implemented; names are not decided. The pull request's description has an example of what the code does now.

```ts
import { bind, defineLibrary, obj, refine } from "@rotu/structview"
import { bytes, environment, f32le, u16le, u8 } from "@rotu/structview/standard" // the ready-made one

const Start = refine(u16le, { value: 0x5242 }) // "BR"
const Sum16 = refine(u16le, { args: ["bytes"] }) // the environment works it out

const Packet = obj((d) => {
  const start = d.field(Start) // written by alloc
  const payload_length = d.static(u16le) // read-only on views
  const payload = d.field(bytes, { size: payload_length })
  return {
    params: { payload_length }, // the layout reads it, so alloc takes it
    fields: {
      start,
      payload_length,
      packet_id: d.field(u16le),
      src_device_id: d.field(u8),
      dst_device_id: d.field(u8),
      payload,
      checksum: d.field(Sum16, { args: [d.span(d.offset(start), d.end(payload))] }), // written by update
    },
  }
})

const Report = obj((d) => ({
  params: { size: d.space },
  fields: { pitch: d.field(f32le), roll: d.field(f32le), heave_m: d.optional(f32le) }, // heave_m: added in v2
}))

const library = defineLibrary({ types: { u8, u16le, f32le, bytes, Start, Sum16, Packet, Report } })
JSON.stringify(library) // the whole format, for a file or another program

const surveyor = bind(library, {
  types: {
    ...environment.types,
    Sum16: { value: (covered) => covered.reduce((sum, x) => (sum + x) & 0xffff, 0) },
  },
})

const p = surveyor.Packet.view(buffer) // resolve the layout, check bounds, return the view
p.payload_length // number, read-only
p.packet_id = 1300 // other fields are writable in place
if (!check(p, "checksum").ok) dropPacket() // the caller decides what a mismatch means
const report = surveyor.Report.view(p.payload) // a v1 report (8 bytes) or v2 (12): both read; 10 is an error

const q = surveyor.Packet.alloc({ payload_length: 12 }) // params only; payload_length and start are written
q.payload.set(reportBytes) // fill in the fields...
update(q) // ...then write the checksum
```

## Relation to work in progress

- **#15** (`claude/bold-hopper-l26ucc`) has much of the machinery: `cLayout`, `wgslLayout`, and `kaitaiLayout` work out fixed offsets by a language's rules; records (`sized`, `rest`, `repeat`, `oneOf`, codecs) resolve data-dependent sizes in a `measure` pass, read from streams, and fill in length fields on write. Records give copied snapshots, not live views, and live outside the struct classes; this design brings the two together.
- **#14** (documentation generator) reads what field factories record about each field. The library would be its source, and the generator would document sibling references by name. Its `remarks` and #15's `doc` still need to be reconciled into one form.

## Fences: reading and writing the contents

The fence's size is outside-in and the contents' size inside-out, reconciled as everywhere else:

- **Contents shorter than the fence:** a codec decides, as for a string, which ends at its zero byte when read and is zero-filled when written, as `strncpy` does; a struct with a size of its own in a larger fence is an error unless the fence says `prefix`.
- **Contents that would need more than the fence** (a string with no zero byte in its 16 bytes): the content type decides, by an option: read all of the fence, as `strnlen` does, or fail when the view is made.
- **Writing a value too long for the fence** throws, or truncates if the content type says so.

## Types with parameters, and their context

This was written before basic types became the environment's, which covers part of it: a library that declares a type `T` can be bound once with `T` as `f32` and once as `i32`, which both have the size it declares. What that does not cover is a `T` of another size, such as `f16`, or one library using the same layout with two different `T`s. To be worked out again.

So far every type has been complete when defined: `wgsl.mat3x3f` is one type. But WGSL writes `mat3x3<T>`, and a struct written once should serve for `f32` and for `f16`, with `T` given by where the struct is used. Kaitai's `meta` is the same idea. So a type may have **parameters**, and the **context** it is used in binds them.

- **A parameter is an object, not a name:** `const T = wgsl.param({ of: [wgsl.f32, wgsl.f16] })`, used as `wgsl.mat3x3(T)`. Two libraries' `T`s cannot collide, and TypeScript can track which parameters a type still has and what each may be bound to. A namespace can predefine its own (the binary namespace's `endian`, `bitEndian`, and `encoding`, for Kaitai import). Leaning; the spelling is not decided.
- **A type's free parameters** are its own unbound ones and its members'. They are bound explicitly (`Particle.with(T, wgsl.f16)`, which is a type) or by the context: a struct binds its members' free parameters to its own bindings, and those it has not bound stay free and become its own. A binding made inside wins over one from outside, so a type that fixes `endian` keeps it wherever it is used (Kaitai's meta inheritance), and a free one is filled in where it is used.
- **Parameters are static: one layout per type and bindings.** Bound parameters change accessors, sizes and alignments, so binding them makes a separate layout, planned for those bindings and cached, so that the same bindings always give the same one (for `instanceof`, and one `Maker` per class for speed). A parameter whose value comes from the data, such as Kaitai's calculated endianness, makes a tagged union of its classes.
- **A type with a free parameter is not complete** (see the decision): `view(Particle, buffer)` with `T` free is a type error, and so is a struct that places it without binding `T`; both are also errors at run time, when the type is defined.
- **Which context passes through:** a layout's structs bind and pass on the parameters of that layout, through regions holding structs of the same layout too; a struct of another layout neither binds nor passes them on, and a fence blocks all of them, so a type in a fence is bound inside the fence or not at all.
- **A type with no parameters is a complete type,** so the binary layout is unchanged, and `wgsl.mat3x3f` stays as a name for `mat3x3` bound to `f32`. A binary namespace that binds its byte order, as every one written by hand does, makes complete types.

Values are not type parameters: a field read from an enclosing scope (Kaitai's `_parent.x`, below), or an obj's params (`d.param()`, given with `d.bind`; see Params), is a value resolved per view, and one class serves them all. A type parameter changes the class; a value param changes only a view's layout.

## Kaitai import

**Kaitai is not a layout.** With static fields, calcs, positions, struct sizes, constraints, and tagged unions in the core, a .ksy spec's `seq` places its members exactly as a binary struct does, so the importer (`fromKaitai`) makes a library, and the functions for its calcs:

| Kaitai | Binary struct |
| --- | --- |
| `seq` | members in order |
| `size`, `repeat: expr`, `repeat: eos` | a region: a static field, a calc, or the rest |
| `size` with `type` (a substream) | a region holding a struct, which scope and parameters pass through; `_io` is the region |
| `pos` instances | `d.abs`, after the `seq` members, since the next member follows an `abs` one |
| the size of a type given by its parent | `d.byteLength`, or the region holding it |
| `contents` | a type with a fixed `value` |
| `valid` | a type with an expectation: a fixed `value`, or `accepts` |
| value instances | `d.calc` |
| `switch-on`, `if` | tagged unions |
| `_parent`, `_root` | lexical scope (below) |
| `strz`, `str` with `encoding` | basic types without a size, one for each encoding |
| expressions | calcs, compiled by the importer with Kaitai's semantics (`/` and `%` round toward negative infinity) |

What Kaitai needs beyond that is not Kaitai's own, and the binary layout gets it too: **bitfields**, for `b1` to `b64` and `bit-endian` (IPv4's header length wants them as well; [not decided yet](#not-decided-yet)), and **parameters** for byte order, bit order, and encoding.

A Kaitai type depends on its context in two ways, and the importer models both while it builds the structs, even where the classes it makes show neither:

- **`meta` (`endian`, `bit-endian`, `encoding`) follows how the types are written:** a type under `types:` takes each key it does not set from the type it is written in, key by key.
- **`_parent`, `_root` and `_io` follow where the type is used:** the instance whose member it is, the outermost instance, and the region it is read from.
- **A calculated endianness (`endian: { switch-on: … }`) is both:** a nested type with no endian of its own takes the parent's decision, made per instance.

In Kaitai's own generated code, `_parent` and `_root` are pointers held by every object, and `seq` is read eagerly, in order, while instances are read lazily. Its expressions cannot change anything: a child reads its parent and never writes it.

**Meta chooses basic types.** Most of it is settled when a spec is imported: a `u4` in a big-endian type is the library's `u32be`. What follows was written for namespaces, and holds for a key that is not settled then, such as a calculated endianness:

```ts
type BinaryParams = {
  endian?: "little" | "big" | EndianSwitch // a switch is decided per view, when the layout is resolved
  bitEndian?: "little" | "big"
  encoding?: string
}
```

`binary({ endian: "big", encoding: "ascii" })` binds them, as every namespace written by hand does; `binary({})` leaves them free, so its `u32` has a free `endian` until something binds it. The importer makes one namespace for each type in the `types:` tree, binding the keys that type's meta sets on top of the one it is written in, as Kaitai's meta inheritance does, so most of it is settled when the spec is imported. A key nothing binds is filled in where the type is used (which also covers a calculated endianness); Kaitai reports an error there instead. These parameters are the binary layout's own: C and WGSL structs neither bind nor pass them on, and a fence blocks them, so a type in a fence starts from its own.

**`_parent`, `_root` and `_io` are compiled out where possible.** An expression that reads them compiles out when it can be evaluated while the layout is resolved, in the order it is resolved. It then becomes a **field** of an enclosing scope, read lexically, a value passed to the type's resolve, and no view holds a link to its parent:

- **`_parent.x` and `_root.a.b`, where the target is read earlier**, the common case (a count or size in a header). The importer makes a type in the scope of the type that uses it, reading that type's field; a type used by several types takes what it reads as `d.param()`s, bound with `d.bind` where it is used, as Kaitai's written `params` are. `_parent._parent.x` and `_root.x` are fields of scopes further out. The rules for any field read by the layout apply: read before it is used, then a read-only snapshot.
- **`_io.size`, `_io.pos` and `_io.eof`** in sizes, counts and conditions: the size of the region being resolved and the offset in it.
- **`_root._io`, for absolute positions:** every view already holds the DataView of the whole buffer, so this is a base offset, a number.
- **A calculated endianness:** each nested type that sets none reads the parent's resolved endianness the same way.

What does not compile out:

- **A field read later.** Kaitai reads it as null; here it is an error when the type is defined.
- **Instances, through `_parent` or not.** Kaitai's laziness lets an instance read anywhere, even instances that depend on each other in a cycle, and file formats with large offset tables (ELF, ZIP) are usable only lazily. Evaluating them while resolving would read data nobody asked for; a lazy, live version needs a link to the parent's view.
- **`repeat-until` with `_` and `_index`:** the sequence layer, not struct layouts.
- **`process`** (XOR, zlib, and the like): it reads bytes that are not in the buffer, so its result is a copy, not a view. See decoded regions, [kept out for now](#kept-out-of-the-core-for-now).

No struct reads fields across a fence or from another layout's struct, so a type placed there must be complete.

**Order.** Most of this is worth doing only once the core has the layout features every namespace needs:

1. Regions as the one sizing primitive, and unions of fixed-size members only, in the code as it is.
2. Scopes, static fields, calcs, positions (`rel`, `abs`), struct sizes, and constraints, in place of sizes, constants, and checksum spans by name.
3. Tagged unions (`switch-on`, `if`, and a calculated endianness), with `optional` rebuilt on them.
4. Parameters, for WGSL's and C's generic types and for the binary namespace's byte order, bit order, and encoding, which concern definitions only, nothing at run time.
5. Bitfields.
6. Kaitai import to binary structs, for specs without `_parent`, `_root` or `_io`; others raise an unsupported-feature error, as `fromKaitai` in #15 does.
7. `_parent`, `_root` and `_io` as fields read lexically, after counting how many formats in Kaitai's gallery need them, and in which form.
8. Lazy instances, perhaps never as views: #15's records, which read data rather than view it, may be the better home.

A value from `_parent` used outside the layout (a value instance such as `_parent.scale * raw`) is a snapshot too, like every field the layout reads, so `scale` is read-only once an instance reads it. That matches Kaitai, where a changed field does not reach instances already computed until they are invalidated. A parent field read lazily stays out of reach, with lazy instances.

## Not decided yet

1. **Tagged unions, when no case matches:** the view fails when it is made, the member is absent, or a default case reads it. A case for any other tag overlaps the literal cases, so where one exists, checking the tag cannot narrow the member to one case.
2. **Checksum spans beyond one range:** several ranges, or one that skips or zeroes the checksum itself, which IPv4's header checksum needs.
3. **The name of `d.static`,** a field the layout reads: `static`, `fixed`, `layout`, or another.
4. **Sizes from bytes:** whether a calc that gives a size or a position may read a span (to sniff a version, or find a terminator) before the layout is fixed, and what `alloc` does with one.
5. **Bitfields, and a more general constraint engine.** IPv4's header length is a nibble, read here with a calc; with bitfields it would be a field. Kaitai's `b1` to `b64` need them too, with a bit order (`bitEndian`). A field that must equal a size it does not give (`d.sync(field, payload.length)`) waits for that engine.
6. **Alignment in the neutral layouts:** C places an aligned type misaligned inside a packed struct, and WGSL rejects the definition. When a binary (packed) struct holds a C or WGSL struct, does it follow C (place it at the next byte, misaligned), reject the definition, or pad?
7. **Spelling of the C combinators:** for example `c.packed(c.struct({ ... }))` and `c.alignas(8, c.uint32_t)`, or options on `c.struct`; and whether to emulate MSVC's `#pragma pack(n)` too, which caps alignment at `n` rather than 1.
8. **Whether a fixed value is the best way to write a constant.** It is the choice for now. The alternative is the bytes themselves, which need no type to compare or write, but are harder to read and to write by hand.
9. **Whether standard type names are enough.** They are the choice for now. The alternative is a declaration that says more than a type's size: its byte order, and whether it is signed.
10. **Reading a struct that does not fit in one buffer:** one too large for memory, or in pieces that are not worth joining. A view needs its bytes in one buffer. It would take a reader that gives fields or items one at a time, to be designed when something needs it.
11. **Libraries that use other libraries.** Not wanted now: in the builder, the same type can be listed in two libraries. Then the types and calcs it uses must be listed in both too.
12. **`defineStruct` and `defineArray`:** side by side with libraries for good, or built on them one day.
13. **Speed:** fields after a variable part read a per-view base offset. Benchmarks for them wait until the design settles. Reading through an environment's functions should cost what it does now, since the field accessors already call functions given to them; that is to be measured.
14. **Sugar for obj and alloc:** a shorter spelling of an obj whose params are only what its layout reads (a callback returning fields alone, its params inferred), and making a struct from values rather than params (a helper that works the params out from a payload's length, as `alloc` once did), on top of `alloc(params)`.
15. **When expectations act.** Only when asked, for now, by `check`, `alloc`, and `update`. An access that rejects what does not hold (`view(bytes, { check: true })`, say) could come later, most likely for a stream reader, which has to find where a packet starts.
16. **Whether interpretations are public,** and whether `decode` should be the `object` interpretation rather than a function over any struct.
17. **Whether `args` and `params` are one thing.** Both are what a type is given where it is used: `args`, in order, for a function of the environment's; `params`, by name, for a struct's layout.
18. **Names:** `defineLibrary`, `bind`, `basic`, `refine`, `calc`, `d.field`, `d.call`, `base`, `value`, `accepts`, `expects`, and where the ready-made environment is exported.
