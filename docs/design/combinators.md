# Design: binary formats as types that are values

Status: draft, from design discussions (2026-12-20 to 2026-12-25). Nothing here is final. There is a [draft](#the-draft) of the code, which the package does not export yet.

## Why

No place depends on a language's assumed alignment unless the type says which language's rules it follows. Today a struct class's fields are property descriptors at fixed offsets, so a field whose position depends on the data (after a length-prefixed payload, say) cannot be declared.

So making a view of a struct over bytes has three stages:

1. Resolve the layout: read the lengths, counts, and tags that determine where everything is.
2. Check that the bytes cover that layout.
3. Return a view whose layout is fixed from then on.

**A format is declared in JavaScript, not in JSON.** An earlier draft kept a format as JSON data, with its functions beside it under names that the data gave. All six formats written with it needed functions, so the data alone described little, and each format was written in two halves that had to be matched up again, in TypeScript too. What data was good for is not lost: a type can still be looked into, by a tool that runs the module.

## Types

```ts
export const { Point, Text, Shape } = namespace(
  le,
  ({ struct, array, constant, u8, u16, f32, utf8 }) => {
    const Point = struct({ fields: { x: f32, y: f32 } })
    const Text = struct((e) => {
      const length = e.field(u16)
      return { fields: { length, data: e.field(utf8, { size: length }) } }
    })
    const Shape = struct((e) => {
      const count = e.field(u8)
      const points = e.field(array(Point, { length: count }))
      return {
        fields: { magic: constant(u16, 0x5348), count, points, name: Text },
      }
    })
    return { Point, Text, Shape }
  },
)
```

**Three things are apart:**

|  | What it says | What makes it |
| --- | --- | --- |
| a type | what bytes mean, and nothing of where they are | the tools: `u16`, `struct`, `array`, `sequence` |
| a layout | where the fields of one struct are, and nothing of what they hold | the `e` of that struct: `e.seq`, `e.par` |
| the `fields` of a struct | what a view of it has, by name | what the struct is given |

A layout cannot be used as a type, or a type as a layout: both are errors, in TypeScript too. `sequence` is a type, whose items are of one type and any number. `e.seq` is a layout, of fields that are each known.

**A type says how bytes are read and written. A field is a type in a struct, maybe with its place.** `u16` is a type, and `u16.at(2)` is a field: a `u16` that starts 2 bytes into its struct. They are separate, since a place means nothing where there is no struct: `array(u16.at(2))` is an error, in TypeScript too.

**Each field starts where the one written before it ends.** What is the same in every struct is worked out once, when it is declared, and is not again for each view. So a place is known then, unless something before it has a size that its bytes say.

**A field with an `at` is where that says, and moves no other.** The others follow each other as if it were not there: in `{ a: u8, far: u8.at(8), b: u8 }`, `b` is right after `a`. It can overlap them, and leave holes. To have fields that follow one that has a place, put them in a struct and give that the place. The struct ends where the last of all its fields does.

**A field says where it is, and how large.** That is its `at`, and a `size` if its type does not say it: `utf8.at(8, { size: 4 })`, or `e.field(utf8, { size: 4 })` in [a struct that is given a function](#fields-that-depend-on-others). Nothing else is for a field to say.

**A list says what is in it:** its items, its `length`, and for an array its `stride`, which is how far apart they are. Those make sense without a struct: `array(u16, { length: 4 })` is a type, and can be an item of another list. In place of a stride, `align` says what that is a multiple of, and the size of an item is rounded up to it.

- **What something does not take is an error,** in TypeScript too, such as a `length` for a field. A `size` that its type does not have is one when the module runs.
- **Positions and sizes are numbers.** `at` does not take a function of the other fields. A place that data gives is [another field](#fields-that-depend-on-others).
- **An object can take a new key later,** such as a `description` for documentation, which is wanted, and not in the draft.

Types are made of others by functions, the **combinators**. The core has five:

|                                | What it makes                                        |
| ------------------------------ | ---------------------------------------------------- |
| `struct({ fields, … })`        | fields by name, one after another, or where they say |
| `array(item, options?)`        | items at equal distances                             |
| `sequence(item, { until }?)`   | items that each start where the one before ends      |
| `basic({ size, get, set, … })` | a type from functions that read and write its values |
| `constant(type, value)`        | one that always holds that value                     |

Another combinator is an ordinary function that takes types and gives one.

### Namespaces

**`namespace(tools, declare)` gives the types that `declare` returns,** which have their names in errors: `Shape.points needs 24 bytes, but only 3 are left`. One that is not returned is named by where it is used.

- **The tools are what a format is written with:** the combinators, and the numbers and text. `le` and `be` are two sets, whose `u16` and so on have that byte order. So a format does not repeat it, a format that has either order is declared once and made with both, and one that has both uses the other's by name (`be.u16`). A program can give its own tools, such as a set whose `u64` reads as a `number`.
- **It is not needed.** `le.struct({ … })` makes a type by itself.
- **A schema file is a module that exports what `namespace` gives.** [`ipv4.schema.ts`](../../tests/formats/ipv4.schema.ts), [`bmp.schema.ts`](../../tests/formats/bmp.schema.ts) and [`tls.schema.ts`](../../tests/formats/tls.schema.ts) are complete examples.

### Structs

- **A struct ends where the last of its fields does,** unless it says something else:

  |  | Where it ends | What it is for |
  | --- | --- | --- |
  | nothing | where the last field written does | most structs |
  | `size: 8` | always there | one with a hole at the end, or whose fields overlap |
  | `e.rest(bytes)`, as the last field | where its place does | one that ends with whatever is left |
  | `e.optional(field)` | where its place does | one whose size says which fields it has |

- **Bytes after the end are not the struct's,** and are an error if its place is larger. One that is to hold more than its fields, such as those of a later version, says so with a [`rest`](#the-rest-of-a-struct).
- **Fields can overlap, and there can be holes, at the end too.** Nothing needs a field for padding, and a format of which only a part is known can be written down as it is. So a field that should have moved when another grew, and did not, is not caught. Where fields overlap, writing one changes the others.
- **The order in which the fields are written counts.** JavaScript puts a name that is a number first, wherever it is written, so that is an error for a field without an `at`.
- **A struct type is a class.** `new Point(bytes)` is a view, `class Vector extends Point { … }` adds members to it, and it is a type like any other, `Point.at(4)`. It is not called without `new`. A struct nested in another is a plain view, not an instance of a class that extends its type's.
- **It needs no name.** One used once can be written where it is used.

### Fields that depend on others

**A struct can be given a function, whose `e` makes fields that others can depend on.** The rest is as in any struct. The function is run once, when the struct is declared.

```ts
const Chunk = struct((e) => {
  const length = e.field(u32)
  const items = e.field(utf8, { size: length })
  return { fields: { length, type: e.field(utf8, { size: 4 }), items } }
})

Chunk.encode({ type: "TEXT", items: "hey" }) // the length is written: 3
```

- **What `e` makes is one field, of that struct.** The function keeps it in a variable, and gives it a name in `fields`. Any other field can be a type alone. `e.field(u8)` is one field, and `e.field(utf8, { size: 4 })` says more of it.
- **It is of no other struct.** Each has its own `e`, so where one is declared inside another, it is plain whose field each one is. To put a field in a struct that it was not made for is an error, and so is to depend on one there, or to give one two names. That is what `e.field` is for: a `field` that belonged to nothing could be put in two structs, and would then say nothing of which one is meant.
- **Where a field takes a number, it takes a field that holds one,** if that has its place already. Those whose `at` is a number, and of which nothing else is said, have theirs first, then those that follow each other, and last the others with an `at`. So it does not matter which is declared first. More than one can take the same.

  |  | What the number says |
  | --- | --- |
  | `{ size: length }` | how many bytes it takes |
  | `{ to: length }` | where it ends, from the start of the struct, such as the total length of a packet |
  | `{ at: offset }` | where it starts, from the start of the struct |

- **It works both ways.** When a struct is read, the number says how large the other field is. When one is made, it is written from what that is made from, whatever value it is given itself, so a value can be read, changed and written. If only the number is given, it is room to fill in: `Chunk.alloc({ length: 16 })`. If neither is, it is 0. So a header whose `to` says where its options end needs one of them, if only `options: []`. If two fields take the same number, they have to agree.
- **A place that is given is used,** as it is not known from what is there. Otherwise the field is put after all that is placed before it, and its place is written.
- **A list takes them too,** as its `length` or its `stride`, wherever it is. So the lists in it can too, and what each one says stands beside its items. That is how an image has a width and a height, here with rows that are padded to 4 bytes, and that start where the file says:

  ```ts
  const rows = e.field(array(array(Bgr, { length: width }), { length: height, align: 4 }), {
    at: pixel_offset,
  })
  ```

  Without a row, there is only the width itself to say what it is, so then one that is given is used. So is a stride that is given: how far apart items are is not known from them.

- **Such a list is only for the struct that the number is in.** `array(Bgr, { length: width })` means nothing without its width. To view it alone, or to put it in another struct, is an error.
- **With a `size` or a `to`, `align: 4` rounds the number up** when it is written, for a list that can have bytes after its last item, such as TCP's options.
- **What the number means is for its type.** The length of an IPv4 header is in words of 4 bytes, so [its type](../../tests/formats/ipv4.schema.ts) multiplies by 4 in its `get`, and divides in its `set`, and the field reads as bytes.
- **What is wrong with it is found when it is declared:** a number that is not in the struct, or has its place after what takes it, a field that nothing says the size of, and a struct whose `size` is too small whatever its bytes hold.

**A field's type can depend on the fields before it.** Then `e.field` is given a function, in place of a type:

```ts
const Option = struct((e) => {
  const kind = e.field(u8)
  const data = e.field((get) => (get(kind) === 1 ? none : Data))
  return { fields: { kind, data } }
})
```

- **`get` gives what a field holds.** The function runs for each struct, and `kind` is the same in all of them, so it is not a value.
- **It cannot be looked into, so little is known before it runs:** where its field starts, but not where what is after that does, even if all it can give are of one size. What it does wrong is found then too, and not when the struct is declared. It runs once for each view that is made, so types that it makes, such as an `array`, are better made outside it.
- **`none` is the type of a field that is not there.** It takes no bytes, and is always `undefined`. So every view has the same members, whatever it holds, and there is one way to say what a field is and whether it is.
- **It is what the struct is written with too.** The kind is for whoever makes the struct to give, and not worked out from the data. If it is a number that something else is said by, it has to be right, since the type went by it. A value for a field that is `none` is an error.
- **To TypeScript, it can be any of the types.** Checking `kind` does not narrow it.
- **It takes `size`, `to` and `at` too,** which can only be other fields. If one of those is `none`, it says nothing.

### The rest of a struct

**`e.rest` makes a last field that takes all that the others leave:**

```ts
const Block = struct((e) => ({ fields: { kind: u8, data: e.rest(bytes) } }))
```

- **Such a struct is not a whole type by itself,** as `bytes` is not: something else has to say its size. That is its place, an array's stride, a field, or the bytes it is read from or written to. So it has `read`, `write` and `view`, and `alloc` with a size, but no `encode`, `viewPrefix` or `measure`, and TypeScript knows that. It cannot be an item of a sequence, either.
- **A field that says its size is written from its value,** as for any other. If the rest has no value, that has to be given.
- **It is for a type that does not say where it ends.** That can be `bytes`, a list without a length, or another such struct, or a type that a function gives.
- **Nothing is ignored.** What is not known of a block is in its rest, so it is still there when the block is read and written again.

### Layout

**Where fields are is apart from which of them a view has.** The `fields` of a struct are what a view has. They are placed in that order, unless `e.layout` says how:

```ts
const Message = struct((e) => {
  const kind = e.field(u8)
  const code = e.field(u16)
  const ratio = e.field(f32)
  const sum = e.field(u8)
  e.layout(e.seq(kind, e.par(code, ratio), sum))
  return { fields: { kind, code, ratio, sum } }
})
```

- **It is called, and not part of what the function gives,** since TypeScript has no use for it. It is called once.
- **`e.seq` is for fields one after another, and `e.par` for fields in parallel,** which start at the same place. What is after those starts where the longest ends. Each takes fields, and other layouts: `e.par(plain, e.seq(heading, results))`.
- **A field has one place,** so to put one in a layout twice is an error.
- **It has every field that a view has,** but for those with an `at`. Those are where that says whatever the layout is, so one in a layout is an error.
- **It can have fields that a view does not.** Such a field has no name, so it cannot be given a value. It is for a number that something else is written from. A `rest` cannot be one, or what is in it would be lost.

### Fields in parallel

`e.par` is what C calls a union.

- **Nothing picks one.** Nothing in the bytes says which is there, so a view has all of them, and each reads those bytes in its own way. The wrong one reads as something too. For the program to know which is right is up to the format.
- **Each has a size that is known before what is in any of them is read.** It is always the same, or a field before them says it, or it is the rest of the struct. So nothing depends on which is there, and what is after them stays where it is. A number in one of them cannot be the size of another field, in the same group or after it: what needs that is a struct of its own, with a `size`:

  ```ts
  const kind = e.field(u8)
  const size = e.field(u16)
  const v4 = e.field(Ipv4Address, { size })
  const host = e.field(Host, { size }) // has a length of its own, and then a name
  const port = e.field(u16)
  e.layout(e.seq(kind, size, e.par(v4, host), port))
  ```

- **What is in one is looked at when it is asked for,** as with [any field whose size is known](#what-a-view-looks-at). So `view.host` can be read whatever `v4` would make of its bytes, and it is `view.v4` that is an error if they cannot be that. But `read` gives all the fields of a struct, so that is an error too: use a view for these.
- **A type that a tag says cannot be in parallel,** and need not be. One that is `none` takes no bytes, so such fields can be one after another: `e.field((get) => (get(kind) === 1 ? u16 : none))`.
- **What is written is what is given.** What is not given is left alone.
- **If two are given values that do not agree about the same bytes, that is an error,** and not for the last of them to win. So to change a value that is read, and write it, leave out the others. That is so for all fields that overlap. `assign` and the setters of a view do not look for that: they write one field after another.
- **`check` leaves them alone too:** a constant in one is not wrong if another is there. It can be given a struct in one itself: `check(view.host)`.

### What a view looks at

**If the size of a field is known without what is in it, that is not looked at before it is asked for.** It is known if it is always the same, or if a field before it says it, or if the field is the rest. So where the next field starts does not depend on it. If a block is damaged, or is of a kind that is not known, what is around it can be read still: making the view is no error, and `view.block` is. `read` asks for everything, so that is one too, and `check` reports it.

- **Without a size, a field is looked at when the view is made,** as far as it takes to find where it ends.
- **So is a list that takes a number from another field,** such as its `length`, since that could be changed after.
- **Nothing is kept,** so each `view.block` looks again. To read much of one, keep it in a variable.
- **Writing goes the other way.** What is given says how large a field is, and that is written in the number that says so. What cannot be read is not made, so all of it is looked at, but for fields in parallel.

### Optional fields

In some formats, the size of a block is all that says which fields it has:

```ts
const Profile = struct((e) => ({
  fields: { id: u8, angle: e.optional(u16), gain: e.optional(u8) },
}))
const Block = struct((e) => {
  const size = e.field(u8)
  return { fields: { size, profile: e.field(Profile, { size }) } }
})
Block.read(bytes) // { size: 3, profile: { id: 7, angle: 90, gain: undefined } }
Block.encode({ profile: { id: 7, angle: 90 } }) // the size is written: 3
```

- **It is `undefined` if it would end after the struct does.** That is about the view, and not the layout: a field has its place, whether it is there or not. So a small one is never taken to be where a large one does not fit.
- **Such a struct does not say where it ends,** so what is said above of one with a rest is so for it too.
- **`check` tells if the size fits.** Reading does not mind a field that is cut off, or bytes after the last. `check` reports the struct for them.
- **To keep them, end with a rest:** `more: e.rest(bytes)`. It starts after the last field that is there.
- **A field that says its size is written from what it is given.** The struct ends after the last of that, and any field before it is there too, as 0. But a size that is given itself is used, since there can be more than what is known.
- **It works in parallel.** Here there is a heading if there is space for one before the results, and then there are `results` too:

  ```ts
  const Profile = struct((e) => {
    const count = e.field(u16)
    const plain = e.field(array(u16, { length: count }))
    const heading = e.field(f32)
    const results = e.field(array(u16, { length: count }))
    e.layout(e.seq(count, e.par(plain, e.seq(heading, results))))
    return {
      fields: { count, plain, heading: e.optional(heading), results: e.optional(results) },
    }
  })
  ```

- **How large it is must be known before what is in it is read.** It can be a list whose length is another field, but not a sequence.

### Arrays and sequences

|  | `array` | `sequence` |
| --- | --- | --- |
| Item `i` starts at | `i * stride` | the end of item `i - 1` |
| Finding one | is arithmetic, whatever the bytes hold | takes going through those before it |
| Its items | have a size, or take no more than the stride | end where they say, and can differ |
| A view of it has | an iterator, `length`, and `item(i)` | an iterator |

- **An array's stride is the size of its items,** unless it is said: for the padded rows of an image, or for WGSL, where a `vec3f` takes 12 bytes and an array has one every 16. Items without a size of their own need it said.
- **Without a `length`, both take as many items as fill their size.** One that does not divide evenly is an error, and so is an item that is cut off. Such a list is not a whole type by itself, as [a struct with a rest](#the-rest-of-a-struct) is not: it has no `encode`, `viewPrefix` or `measure`. To make one alone, say how many it has: `array(u16, { length: values.length }).encode(values)`. In a struct, a field that says its size or its length is still written from it, as a list's value says how many items it has.
- **A list of bytes is usually better as `bytes`,** which reads as a `Uint8Array`.
- **An array is a sequence that can do more,** so code that takes a sequence takes an array too.
- **Whether items can be set is apart from both.** `setItem` and `set` are there only for values that can be written and are not fixed, on the view and in its type. Structs and lists are changed in place, through what the iterator gives.

A sequence is defined by its steps, and an array is one whose steps are all its stride. From a place in it, and the bytes that there are, a step gives one of these:

|        | What it says                           |
| ------ | -------------------------------------- |
| `item` | the next item, and the cursor after it |
| `done` | there are no more, and where they end  |
| `more` | how many bytes it takes to tell        |

- **A step keeps nothing.** A cursor is a position, a count, and whether the item before was the last. So a step can be taken again from the same cursor once there are more bytes, and a stream need not keep the items it has given. What `more` means is for its caller to say: a loop throws, and a stream waits.
- **What is wrong with an item is an error when it is reached,** and not when the view is made, if the sequence has a size. Without one, making the view goes through the items to find where they end. `check` goes through them all.
- **`until` says whether an item is the last:** `({ kind }) => kind === 0`. It is given what going through the sequence gives, a view or a value, and nothing of the items before.
- **Bytes after the last item are not an error, and not part of the sequence.** There are some if it ends before its place does, and `remainder(view.options)` gives them. If `until` ends it, the format allows that, as TCP's options do, which are padded. If a `length` does, the format has said two things that do not agree, so `check` reports it.

### How many bytes, and how many items

Two things can be said of how long a list is: its size in bytes, and how many items it has. Formats give either, or both, and put them right before the list or somewhere else. Each is a field, and it does not matter where that is: `{ size: bytes }`, or `{ to: end }`, of the field says the first, and `{ length: count }` of the list the second.

- **If both are said, they should agree.** An array whose items do not take its size is an error. Of a sequence, telling takes going through it, so it is `check` that reports it.
- **There is no type for something with its size before it.** The size is a field like any other, so it can be read, and it is in the value: a list of texts reads as `[{ size: 1, text: "a" }]`, and not as `["a"]`. A format that has many of them can have a function that makes such a struct of any type:

  ```ts
  const Sized = <T extends AnyType>(Type: T) =>
    struct((e) => {
      const size = e.field(u8)
      return { fields: { size, data: e.field(Type, { size }) } }
    })
  ```

### Basic types

```ts
const u24 = basic({
  size: 3,
  get: (dv, at) => dv.getUint8(at) * 0x10000 + dv.getUint16(at + 1),
  set: (dv, at, value: number) => {
    dv.setUint8(at, value >>> 16)
    dv.setUint16(at + 1, value)
  },
})
```

- **`get` and `set` are what a field's getter and setter do.** `set` takes what `get` gives. Without one, a field cannot be set.
- **Without a `size`, it takes the size its place gives it,** as a third argument. `sizeOf(value)` says how many bytes a value takes, for a constant, and for a number that is written from it.
- **`get` can give something live.** A field of `bytes` gives a `Uint8Array` to change in place. Setting it copies as many bytes in. A value that is read has a copy.
- **`set` works on the bytes as they are,** so types can share a byte: each of two 4-bit fields leaves the other's bits.
- **Which values are valid is for `set` to say,** by throwing. The integers of `le` and `be` throw a `RangeError` for what they cannot hold, such as 300 in a `u8`. Another's can wrap it, as a DataView does.

## What is written, and what is checked

**Only what is given is written,** and the numbers that say how large that is, how many, or where. The rest is 0. A magic number has to be given, as anything else has, and so has a checksum:

```ts
const ip = Ipv4.view(Ipv4.encode({ version: 4, ttl: 64, options, payload }))
ip.header_checksum = headerChecksum(ip) // a function, in the schema file
```

- **The library cannot know which fields are there,** so it cannot fill them in. In a `par`, a constant or a checksum of one may be over what another holds. A number that says a size is not like that: it is written only for something that is given.
- **A constant is a type that holds one value,** such as `constant(u16, 0x4d42)`. To write another is an error. It can be an item of a list, or what a function chooses, and can have a name. It is made of a basic type, and has the size of its value if that has none: `constant(utf8, "RIFF")` is 4 bytes.
- **Reading bytes that do not hold what they should is not an error:** the field reads what is there. `check(view)` gives the paths of constants that are something else, of structs and lists whose content does not end where they do, and of what cannot be read. The caller decides what that means, so a damaged packet can still be looked at.
- **A size that is around a struct is a size.** The length of a TLS message counts what follows it, so [its type](../../tests/formats/tls.schema.ts) has a struct for that, whose `size` it is. It needs nothing that computes it.

## Views and values

A primitive in a DataView is a value, which is got and set whole: `getUint16`, `setUint16`. A struct can be that too, or a view, which stays on the bytes. They are separate functions:

|  | From | Gives |  |
| --- | --- | --- | --- |
| `Packet.view(bytes)`, or `new` | bytes | a view | shows the bytes as they are, and changes them |
| `Packet.read(bytes)` | bytes | a value | plain objects and arrays, that nothing done to the bytes changes |
| `Packet.write(bytes, value)` | a value |  | writes all of it, over whatever was there |
| `Packet.encode(value)` | a value | new bytes | as `write` does, for one that says where it ends |

- **Structs and lists can be viewed, read and written.** A field whose type has no `set` is left out of what is written, and stays 0 unless another field is in the same bytes: to give it a value is an error. A function that takes a type asks for what it uses: `ValueReader`, `ValueWriter` or `Viewer`.
- **`write` is not `assign`.** `assign(view, values)` changes some fields of a struct that is there, and moves none. `write` works out where each goes from the value, as `alloc` does, and must take all the bytes it is given. What is left out is 0. If it throws, it has written nothing.
- **A constant that is wrong is not written back wrong:** it is an error to give one that was read. For that, copy the bytes.
- **A list is written from anything with a `length` that can be iterated over,** as `assign` takes. A generator is not, since it can take more than one try to find how many bytes that is.
- **What no field covers is not in a value.** Holes, and bytes after the last item of a sequence, are 0 when it is written.
- **`toObject(view)` and `assign(view, values)` are ordinary functions,** which use a struct's properties and know nothing of types, so they work on a struct from `defineStruct` too.

### Making and checking structs

```ts
const p = Packet.alloc({ tile: { width: 8, height: 8 } }) // the rest is 0
p.version = 1
p.tile.pixels.set(image)
check(p) // [], or the paths of what does not hold what it should: ["magic"]
```

- **Making a struct is reading one from bytes that are 0,** where each value that is given is written as soon as its field has a place. So making one cannot disagree with reading it.
- **Writing does not move anything.** How large each field is, and where, is settled when the struct is made: by the values that it is made from, and then never again.
- **`alloc` takes any of the values that `encode` does,** and gives a view. A count without its items is a struct to fill in, with room for as many.
- **A view keeps its fields where they were when it was made,** whatever is written later. Write a count of 3 where there were 2, and the view has 2 items still, inside the same bounds. View the bytes again to see what they say now. So a number that others depend on can be written like any other.
- **A struct with a rest, or with optional fields, needs a size,** which is the second argument: `Block.alloc({ kind: 3 }, 22)`.

### Exact, or by prefix

**Leftover bytes are an error,** unless something says otherwise. `new Packet(source)` fails if `source` holds more than the struct. `Packet.viewPrefix(source)` views the start, and `structByteLength(p)` is then where the next record starts. An array's stride larger than its items is not leftover: padding there is the array's own, whatever its items are. A field of a given size cannot say yet that it may be larger than the struct in it, as an Ethernet frame that pads an IPv4 packet needs.

## Streams

Records in a file or on a connection are a sequence whose bytes are not all there yet, and whose end may never come. So they are read one at a time:

```ts
const input = new StreamReader(response.body, { maxSize: 65536 })
const first = await input.read(Packet) // undefined, if the stream has ended
for await (const p of input.readAll(Packet)) console.log(p.packet_id)
```

- **It is a layer on top.** The structs are the items of a sequence whose bytes are not all there yet, so they are found by its steps. It waits only when the next is not all there.
- **Views share the piece that they arrived in.** Each piece is copied once, as its source may use it again, and nothing is copied for each struct. So a struct keeps that whole piece in memory. Copy one that is to be kept: `Packet.view(structBytes(p).slice())`.
- **It is an asynchronous generator, and not a transform stream,** which would be about as fast, but could not read a header first, or leave what follows. `ReadableStream.from(input.readAll(Packet))` is a stream of packets, where there is such a function.
- **`Packet.measure(bytes)` gives how many bytes the struct at the start takes,** as far as they tell. If that is more than there are, it may not be all: get that many, and measure again. It stops at the first number that something depends on and that is not there, or the first item of a sequence that ends past the bytes there are. So a count in the bytes, which can be anything, costs no more than the bytes do.
- **`input.readItems(Options)` gives the items of a list as they arrive,** by its steps, so it is never in memory as a whole. If something outside it says its size, that is an option: `readItems(Extensions, { size: 145 })`.
- **A struct with a rest, or with optional fields, cannot be read from a stream,** unless it is the last thing in it: `input.readRest(Block)` waits for the end. One in a struct that says its size can.
- **The source is a web `ReadableStream`, or anything to iterate over,** asynchronous or not, whose pieces are `Uint8Array`s. Where they are cut means nothing.
- **The types can differ:** `read(Header)`, and then `readAll(Record)`.
- **Leaving a loop early leaves the stream open,** since something else may be read next. `cancel` ends it.
- **`maxSize` is the most that one struct may take.** Without it there is no limit but what the source sends.
- **A stream that ends inside a struct is a `RangeError`.**
- **`structChunks(structs)` goes the other way:** it gives the bytes of each, as an asynchronous generator, so `ReadableStream.from(structChunks(packets))` is a stream.

## Types in TypeScript

What a type reads as follows from its declaration, with nothing written twice: `u16` reads as a number, so a struct with a field of it has a number there, and so does what `encode` takes.

- **Whose field each one is, TypeScript does not know.** Using one in another struct is an error when that is declared. So is a field that nothing says the size of.
- **A schema file that a package publishes** has to write out the types of its exports if `isolatedDeclarations` is on, as this package's build has. These are too long to write by hand, so for now such a package needs that off.

## Decisions

| Topic | Decision |
| --- | --- |
| Declaring types | **In JavaScript, as values** (see [Types](#types)). JSON was tried, with functions that it named (last in commit `ec6301c`), and before that, combinators in a scope (last in `78d100a`), where a field was a function of the ones before it. |
| Numbers that say a size | **An option that is another field,** in a function that is run when the struct is declared. It was once two fields that were made together, `const [length, items] = e.sized(u32, utf8)`: that took a function for each thing a number can say, and lists that were made of such halves. A function that placed the fields could not do it: it was given what a number holds, so it went only from numbers to places. A second one, from content to numbers, was tried, and says everything twice. So was one that is run once and links fields after they are declared, which is a second place to look. |
| A size right before something | **A field, as anywhere else.** There were two types for it, `sized(u8, utf8)` and `counted(u8, list)`, whose value had no number in it (last in commit `71a7a2f`). They were a second way to say what an option does, and a kind of type that everything else had to look into. |
| What places the fields | **Their order, and `at`.** There were three more ways (last in commit `c39bb9a`): a function `layout`, that placed fields for each view; `packed`, a rule that gave fields their places; and `field`, for those that a layout was to place. A layout went one way, so whoever made a struct had to give each number that it read, and none of the six formats needed one. One thing is lost: a field cannot take a number that is in a nested struct (see [later](later.md#not-decided-yet)). |
| Fields that are there if there is space | **`e.optional`, which is about the view.** Before, it was an option of each field (last in `56fc736`), so each was there if it fit, and could be read from the bytes of another before it that did not. |
| What a view has, and where that is | **Two things:** `fields`, and `e.layout`. While they were one, fields could overlap only at places that are always the same. |
| Unions | **Of places, and not of types:** `e.par`. A type that was one of several structs was tried (last in `70a9307`). It had to pick one, by its size, and to pass on to each branch what the struct around it knew. |
| Which of the fields in parallel is there | **Nothing depends on it.** Each could once say its own size, or have a type that a tag chose (last in `7f3a787`). So all of them were read to find where the next field is, and that failed for bytes that were not theirs. |
| A value that is always the same | **A type, `constant(u16, 0x4d42)`.** It was an option of a field, `value` (last in `fa6ef1e`). It says what the bytes hold, as a type does, and not where they are. |
| Checksums, and other values that follow from the rest | **For the program to compute.** A struct could have a function `finish`, that gave what its fields should hold, and constants were written without being given (last in `73a3f77`). With fields in parallel, there is no telling which of those are there. |
| Whose a field is | **That of the struct whose `e` made it.** One made outside a struct could be put in two. |
| Types and fields | **Two things.** A type was once a function that gave another with more said of it, `u16({ at: 2 })` (last in commit `0f8ab1c`). So a type with a place was a type still, and `array(u16({ at: 2 }))` was taken, and the place ignored. |
| How many items a list has | **It is said in its type.** A field could say it too, for its list (last in `01d5b46`), so there were two ways to say one thing, and each took a copy of the type. |
| What the items of a list take from fields | **It is said in the type of the items.** It was once said with the field, in an option `of` for its items, with another in that for theirs (last in `540e5bf`). So a row was described in two places, and the padding between rows as if it were in a row. |
| How views are made | One private constructor per struct, whose prototype has the members' accessors. Measured on Node 24 with 12 layouts in use, reading three fields: about 2.7 ns an item where the code handles one layout, as fast as hand-written DataView code, but about 130 ns in one loop shared by every layout, where a single constructor that looks fields up in the layout takes about 48 ns. These were measured on an earlier draft. |
| Fields with an `at` | **They are no part of the layout.** One once moved those written after it (last in `6c44cfb`), so whether a field was where it said, or also said where others are, was for the order to tell. |
| Where a struct ends | **Where its last field does,** or it says so, or its last field is the `rest`, or some are optional. A hole at the end is there only if a `size` says so. |
| Numbers that others depend on | **Like any other,** and a view keeps its fields where they were when it was made. They were read-only once, which could not be enforced, since fields can overlap and anyone can write to the buffer. |
| Where the rules of a type are | **With the type.** Each step of finding where things are once had a case for each kind of type (last in `fe34c82`), and a struct worked out the numbers of the lists in it, and of those in them. |
| Byte order | Part of what a type is. The core knows none: `le` and `be` are sets of tools. |
| Nesting | A struct is laid out once, by the rules it was defined with, and has the same layout wherever it is used. It is told nothing by what it is in, but its size. Its fields depend on each other, and not on what is in the structs among them. |
| Fences | A **fence** is a region whose size the outer type gives, read by a type that follows other conventions: `cstring` with a `size` of 16 is `char[16]` to C and a string to the view. So C and WGSL never need an exception to their rules: only the contents of a fence are exempt from them. |
| Conditional members | **The member is always there, and its type depends on a value read earlier** (Kaitai's `switch-on`, and its `if`): [`e.field`](#fields-that-depend-on-others) is given a function, and `none` is the type of one that is absent. A tagged union, whose view narrows when a sibling tag is checked (`if (m.kind === 1) m.body.celsius`), was tried, and took too much to declare. |
| Checks when a view is made | **Bounds only,** and of a field whose size is known, not those of what is in it. What to do about a wrong checksum or magic number is the caller's decision. |
| `defineStruct` | **Kept as it is, beside this.** Whether it should one day be built on this is open ([question 9](later.md#not-decided-yet)). |
| Recursion | A type that contains itself is not supported yet: reading one needs a limit on its depth for data that is not trusted. |
| Order of work | Fields one after another first. Then C and WGSL layout rules. Kaitai import last: it needs bitfields and parameters. |

## The draft

What it leaves out, and what is not decided, is in [what may come later](later.md).

`src/library.ts` and the files beside it. The package does not export it; `toObject` and `assign` it does.

**What a type is made of asks it, and does not look into it.** Every type answers the same questions (`Plan`, in `library-plan.ts`), and each of the three that there are, a value, a list and a struct, is in a file of its own. Layouts are in `library-layout.ts`, since they are not types:

|  |  |
| --- | --- |
| `shape` | what it knows of its size before it has a place, given how large it is to be, if anything says |
| `place` | where it ends, given where it starts and how much space there is; and writes it, if it is being made |
| `get`, `set` | what it reads as, and changing that |
| `failing` | what in it does not hold what it should, for `check` |

A list that takes its `length` from a field asks the struct that it is in, its `Scope`, what that field holds, or says what it should. So a struct does not know what its lists do with a number, and a list does not know where one is. Which field each of these is, is found once, when the struct is declared.

**A type is made once, and does not change.** What a field says of itself is not in its type, so one type can be shared by any number of fields. It does not know what those are called. So an error says what is wrong, and what is around it adds where: `Hello.cipher_suites: The length of an array is 3.5`.

- **It has** everything above that does not say otherwise. IPv4, TCP, BMP, WAV, binary glTF (GLB), and a TLS ClientHello are written as schema files, with tests that read and write each.
- **Sizes** read from the bytes that are not non-negative integers are a `RangeError` when they are needed, as a short buffer is.
- **Not yet:** descriptions of types and fields, a struct placed by prefix, tagged unions that narrow, bitfields, constants of structs and lists, types that contain themselves, C and WGSL layouts, [Kaitai import](later.md#kaitai-import), [type parameters](later.md#types-with-parameters-and-their-context), and code generation.
