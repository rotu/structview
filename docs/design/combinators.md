# Design: binary formats as types that are values

Status: draft, from design discussions (2026-12-20 to 2026-12-25). Nothing here is final. There is a [draft](#the-draft) of the code, which the package does not export yet.

## Why

Positions stay explicit: no layout depends on a language's assumed alignment unless the type says which language's rules it follows. Today a struct class's fields are property descriptors at fixed offsets, so a field whose position depends on the data (after a length-prefixed payload, say) cannot be declared.

So making a view of a struct over bytes has three stages:

1. Resolve the layout: read the lengths, counts, and tags that determine where everything is.
2. Check that the bytes cover that layout.
3. Return a view whose layout is fixed from then on.

**A format is declared in JavaScript, not in JSON.** An earlier draft kept a format as JSON data, with its functions beside it under names that the data gave. All six formats written with it needed functions, so the data alone described little, and each format was written in two halves that had to be matched up again, in TypeScript too. What data was good for is not lost: a type can still be looked into, by a tool that runs the module.

## Types

```ts
export const { Point, Text, Shape } = namespace(le, ({ struct, array, u8, u16, f32, utf8 }) => {
  const Point = struct({ size: 8, fields: { x: f32.at(0), y: f32.at(4) } })
  const Text = struct({
    fields: { length: u16.at(0), data: utf8 },
    layout: ({ fields: { length, data } }) => data.place({ at: length.end, size: length.value }),
  })
  const Shape = struct({
    fields: {
      magic: u16.at(0, { value: 0x5348 }),
      count: u8.at(2),
      origin: Point.at(4),
      points: array(Point),
      name: Text,
    },
    layout({ fields: { count, origin, points, name } }) {
      const { end } = points.place({ at: origin.end, length: count.value })
      return name.place({ at: end })
    },
  })
  return { Point, Text, Shape }
})
```

**A type says how bytes are read and written. A field is a type in a struct, maybe with its place.** `u16` is a type, and `u16.at(2)` is a field: a `u16` that starts 2 bytes into its struct. They are separate, since a place means nothing where there is no struct: `array(u16.at(2))` is an error, in TypeScript too.

A field's place comes from one of these:

| What says it | How | When it is known |
| --- | --- | --- |
| you | `u16.at(2)` | when the struct is declared |
| the order | [`struct((e) => ({ fields: { … } }))`](#fields-in-order) | when the struct is declared, or a view is made |
| a rule | [`packed({ kind: u8, length: u16 })`](#rules-that-place-fields) | when the struct is declared |
| what other fields hold | a type alone, that the struct's [`layout`](#layouts) places | when a view is made |

So a field either has a place or does not. One that does not is for the layout, or comes after the one before it if the struct is given a function. A rule fills in the places before the struct is given them.

A field can say more than its place, as options: `utf8.at(8, { size: 4 })`. For one that is placed by the order of the fields, that is `e.field(utf8, { size: 4 })`, where `e` is what [the function](#fields-in-order) is given; and for one that a layout places, `field(utf8, { size: 4 })`.

|  | What it says | Of which types |
| --- | --- | --- |
| `optional` | that it may not be there | any |
| `value` | what it [should hold](#what-fields-should-hold) | basic |
| `size` | how many bytes it takes | those that do not say it themselves: `bytes`, `utf8`, an open struct, a list |
| `length` | how many items it has | arrays and sequences |
| `stride` | how far apart its items are | arrays |
| `align` | what that is a multiple of, if it is an item's size rounded up | arrays |

- **What a type does not take is an error,** in TypeScript too, but for what it takes and has said already: a `size` for a `u16` is an error when the module runs. So is saying a thing twice, if they differ: a `length` in a field, and another in the layout.
- **A list can say its `length` and `stride` itself,** as those make sense without a struct: `array(u16, { length: 4 })`. That is a type, and can be an item of another list.
- **Positions and sizes are numbers.** `at` does not take a function of the other fields. A place that data gives is [a link](#fields-in-order) to a number, or is for a layout.
- **An object can take a new key later,** such as a `description` for documentation, which is wanted, and not in the draft.

Types are made of others by functions, the **combinators**. The core has six, and [`packed`](#rules-that-place-fields) is written with them:

|                                | What it makes                                                 |
| ------------------------------ | ------------------------------------------------------------- |
| `struct({ fields, … })`        | fields by name, each where it says or its struct does         |
| `array(item, options?)`        | items at equal distances                                      |
| `sequence(item, { next }?)`    | items that each start where the one before ends               |
| `sized(size, content)`         | something with its size in bytes before it                    |
| `counted(count, list)`         | an array or a sequence with the number of its items before it |
| `basic({ size, get, set, … })` | a type from functions that read and write its values          |

Another combinator is an ordinary function that takes types and gives one.

### Namespaces

**`namespace(tools, declare)` gives the types that `declare` returns,** which have their names in errors: `Shape.points needs 24 bytes, but only 3 are left`. One that is not returned is named by where it is used.

- **The tools are what a format is written with:** the combinators, and the numbers and text. `le` and `be` are two sets, whose `u16` and so on have that byte order. So a format does not repeat it, a format that has either order is declared once and made with both, and one that has both uses the other's by name (`be.u16`). A program can give its own tools, such as a set whose `u64` reads as a `number`.
- **It is not needed.** `le.struct({ … })` makes a type by itself.
- **A schema file is a module that exports what `namespace` gives.** [`ipv4.schema.ts`](../../tests/formats/ipv4.schema.ts), [`bmp.schema.ts`](../../tests/formats/bmp.schema.ts) and [`tls.schema.ts`](../../tests/formats/tls.schema.ts) are complete examples.

### Structs

- **A struct says where it ends,** in one of three ways. It is an error to say none: it is never worked out from the fields. In a struct with a `size`, or an open one, what the layout gives is not used, so a layout can be one expression there too.

  |  | Where it ends | What it is for |
  | --- | --- | --- |
  | `size: 8` | always there | a header |
  | a `layout` that gives `{ end }` | where its bytes say | a message with a length in it |
  | `open: true` | where its place does | a block whose size is all that says which fields it has |

- **The first two are closed:** bytes after the end are not the struct's, and are an error if its place is larger. **An open one can hold more than its fields,** such as those of a later version.
- **Fields can overlap, and there can be holes, at the end too.** Nothing needs a field for padding, and a format of which only a part is known can be written down as it is. So a field that should have moved when another grew, and did not, is not caught. Where fields overlap, writing one changes the others.
- **A field without a place is for the layout.** It never means "after the one before", and the order of the fields means nothing, but where the declaration says so: in [a function](#fields-in-order), and in `packed`.
- **A struct type is a class.** `new Point(bytes)` is a view, `class Vector extends Point { … }` adds members to it, and it is a type like any other, `Point.at(4)`. It is not called without `new`. A struct nested in another is a plain view, not an instance of a class that extends its type's.
- **It needs no name.** One used once can be written where it is used.

### Fields in order

**A struct that is given a function has its fields in order:** each starts where the one written before it ends, and the struct ends where the last one does. The function is run once, when the struct is declared.

```ts
const Chunk = struct((e) => {
  const [length, items] = e.sized(u32, utf8)
  return { fields: { length, type: e.field(utf8, { size: 4 }), items } }
})

Chunk.encode({ type: "TEXT", items: "hey" }) // the length is written: 3
```

- **What `e` makes stands for one field,** so others can depend on it: the function keeps it in a variable, and gives it a name in `fields`. Any other field can be a type alone. `e.field(u8)` is one field, and `e.field(u8, { value: 1 })` says more of it.
- **Three of them make two fields that belong together:** a number, and what it says something of. They can have other fields between them, and cross others of the same kind. The number has to be first.

  |                             | What the number says                                 |
  | --------------------------- | ---------------------------------------------------- |
  | `e.sized(size, content)`    | how many bytes `content` takes                       |
  | `e.counted(count, list)`    | how many items `list` has                            |
  | `e.offset(offset, content)` | where `content` starts, from the start of the struct |

- **They work both ways.** When a struct is read, the number says how large the other is. When one is made, it is written from what the other is made from, whatever value it is given itself, so a value can be read, changed and written. If only the number is given, it is room to fill in: `Chunk.alloc({ length: 16 })`. An offset is the exception: it is not known from what is there, so one that is given is used, and otherwise it is where the field before ends.
- **The second can be made part of another,** and then the number says it of each item. That is how an image has a width and a height, here with rows that are padded to 4 bytes, and that start where the file says:

  ```ts
  const [width, Row] = e.counted(i32, array(Bgr))
  const [height, all] = e.counted(i32, array(Row, { align: 4 }))
  const [pixel_offset, rows] = e.offset(u32, all)
  ```

  All of them have to be fields of the same struct. Without a row, there is only the width itself to say what it is, so then one that is given is used.

- **`{ from: "start" }` counts from the start of the struct,** for a number that says where its content ends, such as the total length of a packet. **`{ align: 4 }`** rounds the number up when it is written, for a list that can have bytes after its last item, such as TCP's options.
- **What the number means is for its type.** The length of an IPv4 header is in words of 4 bytes, so [its type](../../tests/formats/ipv4.schema.ts) multiplies by 4 in its `get`, and divides in its `set`, and the field reads as bytes.
- **A field with an `at` is there,** and the one after it starts where that ends. So there can be holes, and fields that overlap, such as the two halves of a byte.
- **What is wrong with it is found when it is declared:** one of the two without the other, or before it, and a field that does not say where it ends.
- **`finish` is a second argument,** `struct((e) => …, { finish })`. TypeScript knows the fields only when it is through with the function, so one that the function gave could not have the type of its view.
- **It has no layout.** For places that are counted from the end, a struct needs [one](#layouts), and is declared with an object.

**A field's type can depend on the fields before it.** Then `e.field` is given a function, in place of a type:

```ts
const Option = struct((e) => {
  const kind = e.field(u8)
  const data = e.field((get) => (get(kind) === 1 ? none : Data))
  return { fields: { kind, data } }
})
```

- **`get` gives what a field holds.** The function runs for each struct, and `kind` is the same in all of them, so it is not a value.
- **`none` is the type of a field that is not there.** It takes no bytes, and is always `undefined`. So every view has the same members, whatever it holds, and there is one way to say what a field is and whether it is.
- **It is what the struct is written with too.** The kind is for whoever makes the struct to give, and not worked out from the data. A value for a field that is `none` is an error.
- **To TypeScript, it can be any of the types.** Checking `kind` does not narrow it.
- **`e.sized` takes such functions too,** for either of the two. If the number is `none`, it says nothing.

### Rules that place fields

**A rule is a function that takes fields, and gives them with their places, and the size of them all.** That is what an object for `struct` has, so `struct` knows no rules. `packed` is the only one so far: each field starts where the one before it ends.

```ts
const Header = struct(packed({ kind: u8, length: u16 })) // at 0 and 1, and 3 bytes
```

- **What it gives is plain data,** so the places can be looked at, and the struct has a known size, and can be the item of an array.
- **It can be the start of a struct,** whose layout places the rest:

  ```ts
  const head = packed({ kind: u8, length: u16 })
  const Message = struct({
    fields: { ...head.fields, data: bytes },
    layout: ({ fields: { length, data } }) => data.place({ at: head.size, size: length.value }),
  })
  ```

- **It takes fields whose size is always the same.** For others, give `struct` [a function](#fields-in-order). It goes on from a field with an `at`, as that does.
- **The order in which the fields are written counts here.** JavaScript puts a name that is a number first, wherever it is written, so that is an error.
- **C's rules, and WGSL's,** can be functions like it, once a type says its alignment: see [later](later.md#the-layouts-of-c-and-wgsl).

### Layouts

A struct's `layout` places the fields that do not say where they are.

- **It is given the struct's fields,** by name. One that has a place has `at` and `end`, from the start of the struct. One that is a value has that as its `value`, and one that is a struct has its `fields`. An optional field that is not there is `undefined`.
- **`place` takes what the type does not say:** `at`; the `size`, or `to`, where it ends; and a list's `length` and `stride`. These are what a field's options take, and work the same way. It gives the field with its place, so parts that each give their own size are placed one after another.
- **It lays out the items of nested arrays too,** with `of`:

  ```ts
  layout: ({ fields: { width, height, rows } }) =>
    rows.place({ at: 8, length: height.value, of: { length: width.value } }),
  ```

- **It gives where the struct ends,** unless the struct is open or has a `size`: anything with an `end`, such as the last field. Then it is given `space` too, the struct's size.
- **It must place every field that is left to it,** but for an optional one, which is there if it does.
- **It reads fields, and no other bytes,** so there is nothing to read before it has a place.
- **`alloc` runs the same layout.** Making a struct is reading one from bytes that are 0, where each value that is given is written as soon as its field has a place. So making a struct cannot disagree with reading it. A layout can run more than once, and must do the same each time for the same values.
- **A view keeps the layout it is made with,** whatever is written later. Write a count of 3 where there were 2, and the view has 2 items still, inside the same bounds. View the bytes again for the new layout. So fields that a layout depends on can be written like any other.

### Open structs

In some formats, the size of a block is all that says which fields it has:

```ts
const Profile = struct({
  open: true,
  fields: {
    count: u16.at(6),
    mounting: f32.at(8, { optional: true }),
    heading: f32.at(12, { optional: true }),
  },
})
```

- **An optional field that says where it is is there if all of it fits.** One without a place is there if the layout places it, for a rule that takes more than that. When the results are at the end, and what is before them depends on how many there are:

  ```ts
  layout({ fields: { count, mounting, results }, space }) {
    const at = space - 2 * count.value
    if (12 <= at) mounting.place.at(8)
    results.place({ at, length: count.value })
  }
  ```

- **Something must say its size:** its place, an array's stride, the `sized` that it is in, the bytes it is read from, or `alloc`'s second argument. Where nothing does (in a sequence, in `viewPrefix`, and in a stream) it is an error, since the bytes after it are something else's, and an optional field could take them for its own.

### Arrays and sequences

|  | `array` | `sequence` |
| --- | --- | --- |
| Item `i` starts at | `i * stride` | the end of item `i - 1` |
| Finding one | is arithmetic, whatever the bytes hold | takes going through those before it |
| Its items | have a size, or take no more than the stride | end where they say, and can differ |
| A view of it has | an iterator, `length`, and `item(i)` | an iterator |

- **An array's stride is the size of its items,** unless it is said: for the padded rows of an image, or for WGSL, where a `vec3f` takes 12 bytes and an array has one every 16. Items without a size of their own need it said.
- **Without a `length`, both take as many items as fill their size.** One that does not divide evenly is an error, and so is an item that is cut off.
- **A list of bytes is usually better as `bytes`,** which reads as a `Uint8Array`.
- **An array is a sequence that can do more,** so code that takes a sequence takes an array too.
- **Whether items can be set is apart from both.** `setItem` and `set` are there only for values that can be written and are not fixed, on the view and in its type. Structs and lists are changed in place, through what the iterator gives.

A sequence is defined by its steps, and an array is one whose steps are all its stride. From a place in it, and the bytes that there are, a step gives one of these:

|        | What it says                           |
| ------ | -------------------------------------- |
| `item` | the next item, and the cursor after it |
| `done` | there are no more, and where they end  |
| `more` | how many bytes it takes to tell        |

- **A step keeps nothing.** A cursor is a position, a count, and the item before. So a step can be taken again from the same cursor once there are more bytes, and a stream need not keep the items it has given. What `more` means is for its caller to say: a loop throws, and a stream waits.
- **What is wrong with an item is an error when it is reached,** and not when the view is made, if the sequence has a size. Without one, making the view goes through the items to find where they end. `check` goes through them all.
- **`next` says where the item after another starts,** or `undefined`, if that was the last: `({ end, fields: { kind } }) => (kind.value === 0 ? undefined : { at: end })`. It is told of the item before, and of nothing else. It cannot go back, so a sequence always ends, and can be read from a stream.
- **Bytes after the last item are not an error, and not part of the sequence.** There are some if it ends before its place does, and `remainder(view.options)` gives them. If `next` ends it, the format allows that, as TCP's options do, which are padded. If a `length` does, the format has said two things that do not agree, so `check` reports it.

### How many bytes, and how many items

Two things can be said of how long a list is: its size in bytes, and how many items it has. Formats give either, or both, and put them right before the list or somewhere else. So each can come from two places:

|                | Right before it      | From anywhere else             |
| -------------- | -------------------- | ------------------------------ |
| Its size       | `sized(u16, list)`   | `place({ at, size })`, or `to` |
| How many items | `counted(u16, list)` | `place({ at, length })`        |

- **They can be mixed.** `sized(u16, counted(u8, list))` has its size, its count, and its items, and its size counts the count. `counted(u8, sized(u16, list))` has the count first. `sized(u16, list)`, placed with a `length`, has its size before it, and its count in a header, perhaps.
- **What a type has before it is not for the layout to say,** which is an error. A layout can say the stride of an array with something before it, as of any other.
- **A field of either is what it holds:** `hello.cipher_suites` is a list of numbers, and not a struct with a `size` and a `data`. In a layout its `at` and `end` count what is before it, and so do a `size` and a `to` that the layout gives.
- **It can be read and written by itself:** `Names.read(bytes)`, `Names.encode(["a", "bc"])`, and `measure`, where `Names` is `counted(u16, sequence(sized(u8, utf8)))`. It has no `view`, since what it holds may be only a value, such as text.
- **What is before it is written from what it holds,** by `alloc` and `encode`. So there is no number to give, and none to get wrong. What is written in place later keeps its size, and its count. This is the only place where the library works a length out. One in any other place has to be given, as a layout does not run backwards.
- **`sized` takes any type:** `sized(u8, utf8)` is text after its size. `counted` takes a list, or one that is `sized`.
- **If both are said, they should agree.** An array whose items do not take its size is an error. Of a sequence, telling takes going through it, so it is `check` that reports it.

### Basic types

```ts
const u24 = basic({
  size: 3,
  get: (dv, at) => dv.getUint8(at) * 0x10000 + dv.getUint16(at + 1),
  set(dv, at, value: number) {
    dv.setUint8(at, value >>> 16)
    dv.setUint16(at + 1, value)
  },
})
```

- **`get` and `set` are what a field's getter and setter do.** `set` takes what `get` gives. Without one, a field cannot be set.
- **Without a `size`, it takes the size its place gives it,** as a third argument. `sizeOf(value)` says how many bytes a value takes, for a fixed value, and for `sized`.
- **`get` can give something live.** A field of `bytes` gives a `Uint8Array` to change in place. Setting it copies as many bytes in. A value that is read has a copy.
- **`set` works on the bytes as they are,** so types can share a byte: each of two 4-bit fields leaves the other's bits.
- **Which values are valid is for `set` to say,** by throwing. The integers of `le` and `be` throw a `RangeError` for what they cannot hold, such as 300 in a `u8`. Another's can wrap it, as a DataView does.

## What fields should hold

A field can have a value that it should hold: a fixed one, `u16.at(0, { value: 0x4d42 })`, or one that its struct's `finish` gives. This is one idea in place of constants, derived fields, checksums, and validation.

```ts
finish: ({ version }, bytes) => ({
  length: bytes.length,
  version: 1 <= version && version <= 3 ? version : undefined,
}),
```

- **It is not a guarantee.** Reading bytes that do not hold what they should is not an error: the field reads what is there. `check(view)` says which fields do not hold what they should, and the caller decides what that means. So a damaged packet can still be looked at.
- **`finish` is given a view of the struct, and its bytes,** and gives what fields should hold, by name. It changes nothing itself. It gives those of its struct's own fields, and not of what is in a struct in it. Fields it leaves out are not its concern, and `undefined` says that one is wrong, and that there is no telling what it should be.
- **`alloc` writes the fixed values,** and `update` writes those and what `finish` gives, once the rest is filled in. A field with a fixed value is read-only. One that `finish` gives can be written.
- **What a checksum covers is in `finish`,** which can skip ranges, or count the checksum itself as 0.

## Views and values

A primitive in a DataView is a value, which is got and set whole: `getUint16`, `setUint16`. A struct can be that too, or a view, which stays on the bytes. They are separate functions:

|  | From | Gives |  |
| --- | --- | --- | --- |
| `Packet.view(bytes)`, or `new` | bytes | a view | shows the bytes as they are, and changes them |
| `Packet.read(bytes)` | bytes | a value | plain objects and arrays, that nothing done to the bytes changes |
| `Packet.write(bytes, value)` | a value |  | writes all of it, over whatever was there |
| `Packet.encode(value)` | a value | new bytes | as `write` does |

- **A type offers what all that is in it does.** Structs and lists can be viewed. A struct with a field that cannot be written has no `write` or `encode`. A function that takes a type asks for what it uses: `ValueReader`, `ValueWriter` or `Viewer`.
- **`write` is not `assign`.** `assign(view, values)` changes some fields of a struct that is there, whose layout stays. `write` takes the layout from the value, as `alloc` does, and must take all the bytes it is given. What is left out is 0. If it throws, it has written nothing.
- **Fixed values and those of `finish` are the format's,** so `write` writes them itself, whatever the value has for them. A checksum is right after a change to a value that was read. A value of a format that is wrong is not written back wrong: for that, copy the bytes.
- **A list is written from anything with a `length` that can be iterated over,** as `assign` takes. A generator is not, since a layout can run more than once.
- **What no field covers is not in a value.** Holes, and bytes after the last item of a sequence, are 0 when it is written.
- **`toObject(view)` and `assign(view, values)` are ordinary functions,** which use a struct's properties and know nothing of layouts, so they work on a struct from `defineStruct` too.

### Making and checking structs

```ts
const p = Packet.alloc({ tile: { width: 8, height: 8 } }) // writes these and the fixed values
p.version = 1
p.tile.pixels.set(image)
update(p) // writes the checksum
check(p) // [], or the paths of the fields that do not hold what they should: ["version", "sum"]
```

- **`alloc` takes any of the values that `encode` does,** and gives a view. Those that the layout depends on have to be there, since the view keeps its layout: one that is left out is 0. So a count without its items is a struct to fill in, and items without their count are an error.
- **An open struct needs a size,** which is the second argument: `Profile.alloc({ count: 3 }, 22)`.
- **`update` writes what is in nested structs first,** and then what the struct's own `finish` gives, which sees the struct as it is before that. So if one of the values it gives depends on another, it has to work out both. `check` reports it if it does not.
- **`update` can write a field that the layout depends on.** The view keeps its layout then too, so what it wrote may not be one that can be read: `Packet.view(structBytes(p))` tells.

### Exact, or by prefix

**Leftover bytes are an error,** unless something says otherwise. `new Packet(source)` fails if `source` holds more than a closed struct. `Packet.viewPrefix(source)` views the start, and `structByteLength(p)` is then where the next record starts. An array's stride larger than its items is not leftover: padding there is the array's own, whatever its items are. A field of a given size cannot say yet that it may be larger than the struct in it, as an Ethernet frame that pads an IPv4 packet needs.

## Streams

Records in a file or on a connection are a sequence whose bytes are not all there yet, and whose end may never come. So they are read one at a time:

```ts
const input = new StreamReader(response.body, { maxSize: 65536 })
const first = await input.read(Packet) // undefined, if the stream has ended
for await (const p of input.readAll(Packet)) console.log(p.packet_id)
```

- **It is a layer on top,** and uses two functions of a type: `read`, and `measure`.
- **`Packet.measure(bytes)` gives how many bytes the struct at the start takes,** as far as they tell. If that is more than there are, it may not be all: get that many, and measure again. It stops at the first value a layout reads that is not there, or the first item of a sequence that ends past the bytes there are. So a count in the bytes, which can be anything, costs no more than the bytes do.
- **`input.readItems(Options)` gives the items of a list as they arrive,** by its steps, so it is never in memory as a whole. If something outside it says its size, that is an option: `readItems(Extensions, { size: 145 })`.
- **An open struct cannot be read from a stream,** unless it is the last thing in it: `input.readRest(Profile)` waits for the end.
- **The source is a web `ReadableStream`, or anything to iterate over,** asynchronous or not, whose pieces are `Uint8Array`s. Where they are cut means nothing.
- **The types can differ:** `read(Header)`, and then `readAll(Record)`.
- **Leaving a loop early leaves the stream open,** since something else may be read next. `cancel` ends it.
- **`maxSize` is the most that one struct may take.** Without it there is no limit but what the source sends.
- **A stream that ends inside a struct is a `RangeError`.**
- **`structChunks(structs)` goes the other way:** it gives the bytes of each, as an asynchronous generator, so `ReadableStream.from(structChunks(packets))` is a stream.
- **For now everything is copied, and every read is asynchronous,** even if the bytes are there.

## Types in TypeScript

What a type reads as follows from its declaration, with nothing written twice: `u16` reads as a number, so a struct with a field of it has a number there, and so does its `layout`, its `finish`, and what `encode` takes.

- **What a field says is part of its type.** So a layout can place only the fields that have no place. That it gives a size to one that needs it is checked when it runs.
- **TypeScript cannot see that a layout forgets a field,** which is a `TypeError` when a struct is read or made.
- **A schema file that a package publishes** has to write out the types of its exports if `isolatedDeclarations` is on, as this package's build has. These are too long to write by hand, so for now such a package needs that off.

## Decisions

| Topic | Decision |
| --- | --- |
| Declaring types | **In JavaScript, as values** (see [Types](#types)). JSON was tried, with functions that it named (last in commit `ec6301c`), and before that, combinators in a scope (last in `78d100a`), where a field was a function of the ones before it. |
| Numbers that say a size | **Two fields that are made together,** in a function that is run when the struct is declared. A layout cannot do it: it is given what a number holds, so it goes only from numbers to places. A second hook, from content to numbers, was tried, and says everything twice. So was one that is run once and links fields after they are declared, which is a second place to look. |
| Which fields a layout is for | **As few as can be.** None of the six formats needs one. A layout goes one way, so whoever makes a struct has to give each number that it reads. It is given the fields as an argument, where a function has them in variables, which have their types already. |
| Types and fields | **Two things.** A type was once a function that gave another with more said of it, `u16({ at: 2 })` (last in commit `0f8ab1c`). So a type with a place was a type still, and `array(u16({ at: 2 }))` was taken, and the place ignored. |
| Places that a rule gives | **Worked out before `struct`,** and not by a rule given as its `layout`, which would run for every view, and leave the struct without a known size. |
| How views are made | One private constructor per struct, whose prototype has the members' accessors. Measured on Node 24 with 12 layouts in use, reading three fields: about 2.7 ns an item where the code handles one layout, as fast as hand-written DataView code, but about 130 ns in one loop shared by every layout, where a single constructor that looks fields up in the layout takes about 48 ns. These were measured on an earlier draft. |
| Who places a field | **Its struct,** in one function for all of them. A function for each field and one for the struct's size were tried on IPv4, TCP and TLS: a layout was spread over many small functions, and the library had to sort them and find circles. |
| Where a struct ends | **It says so,** or is open. Working it out from the furthest field would hide a hole at the end. |
| Fields that set the layout | **Like any other,** and a view keeps the layout it was made with. They were read-only once, which could not be enforced, since fields can overlap and anyone can write to the buffer. |
| Byte order | Part of what a type is. The core knows none: `le` and `be` are sets of tools. |
| Nesting | A struct is laid out once, by the rules it was defined with, and has the same layout wherever it is used. It is told nothing by what it is in, but its size. Its layout reads its own fields, and those of the structs in it. |
| Fences | A **fence** is a region whose size the outer type gives, read by a type that follows other conventions: `cstring.field({ size: 16 })` is `char[16]` to C and a string to the view. So C and WGSL never need an exception to their rules: only the contents of a fence are exempt from them. |
| Conditional members | **The member is always there, and its type depends on a value read earlier** (Kaitai's `switch-on`, and its `if`): [`e.field`](#fields-in-order) is given a function, and `none` is the type of one that is absent. A tagged union, whose view narrows when a sibling tag is checked (`if (m.kind === 1) m.body.celsius`), was tried, and took too much to declare. |
| Checks when a view is made | **Bounds only.** What to do about a wrong checksum or magic number is the caller's decision. |
| `defineStruct` | **Kept as it is, beside this.** Whether it should one day be built on this is open ([question 9](later.md#not-decided-yet)). |
| Recursion | A type that contains itself is not supported yet: reading one needs a limit on its depth for data that is not trusted. |
| Order of work | The packed layout first. Then C and WGSL layout rules. Kaitai import last: it needs bitfields and parameters. |

## The draft

What it leaves out, and what is not decided, is in [what may come later](later.md).

`src/library.ts` and the files beside it. The package does not export it; `toObject` and `assign` it does.

- **It has** everything above that does not say otherwise. IPv4, TCP, BMP, WAV, binary glTF (GLB), and a TLS ClientHello are written as schema files, with tests that read and write each.
- **Sizes** read from the bytes that are not non-negative integers are a `RangeError` when the view is made, as a short buffer is.
- **Not yet:** a list of fixed values (one of structs that have them can be), descriptions of types and fields, a struct placed by prefix, tagged unions that narrow, bitfields, fixed values of structs and lists, types that contain themselves, C and WGSL layouts, [Kaitai import](later.md#kaitai-import), [type parameters](later.md#types-with-parameters-and-their-context), and code generation.
