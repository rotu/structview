# structview

The point of this package is provide the ability to manipulate binary structured data in a typesafe, declarative, object-oriented way.

1. Read and write binary-structured data with the same declaration
2. Single source of truth - changes to logical view are immediately reflected in the underlying binary structure and vice versa.
3. Written in TypeScript, written FOR JavaScript. Declaring a struct allows full type inference; no separate type declaration required!
4. Clean object format. No risk of your struct field names colliding with implementation details. Type inference won't show excessive properties.

[![NPM Version](https://img.shields.io/npm/v/@rotu/structview)](https://www.npmjs.com/package/@rotu/structview)

# Development

Contributor workflow notes, local commands, hooks, and release steps live in `AGENTS.md`.

# example

This example is pure JavaScript, but note that all property access is fully typechecked.

```js
import {
  array,
  defineArray,
  defineStruct,
  f16,
  f32,
  fromDataView,
  string,
  substruct,
  u16be,
  u8,
} from "@rotu/structview"

// defineStruct returns a new class, which can be extended with custom getters, setters, and methods.
// It's recommended to always extend even if you have no additional members, so your class has a name and so the declaration is hoisted.
class Version extends defineStruct({ major: u8(0), minor: u8(1), patch: u8(2) }) {
  asString() {
    // Struct fields are exposed as properties. They can be destructured like any other js object
    const { major, minor, patch } = this
    return `${major}.${minor}.${patch}`
  }
}

class ProductInfo extends defineStruct({
  version: substruct(Version, 0, 3),
  product: string(4, 12),
}) {}

const bytes = new Uint8Array(16)
const info = new ProductInfo(bytes)

info.product = "Widget"
// Basic object assignment and destructuring just works
Object.assign(info.version, { major: 1, minor: 42, patch: 1 })

// Object writes are saved in the underlying buffer
console.log("encoded hex:", bytes.toHex())

console.log(`${info.product} v${info.version.asString()}`)

// You can compose structs into arrays. A static BYTE_LENGTH gives the struct's size: the array's
// byteStride (bytes from one item to the next) defaults to it.
class Dish extends defineStruct({ price: f32(0), name: string(4, 12) }) {
  static BYTE_LENGTH = 16
}

// An array with a fixed length has a BYTE_LENGTH too (here 48), so alloc() needs no size
class Menu extends defineArray({ of: Dish, length: 3 }) {}

const myMenu = Menu.alloc()
Object.assign(myMenu.item(0), { name: "garden salad", price: 4 })
Object.assign(myMenu.item(1), { name: "soup du jour", price: 2.5 })
Object.assign(myMenu.item(2), { name: "fries", price: 2.25 })

// and arrays are iterable
for (const dish of myMenu) {
  console.log(`${dish.name} costs \$${dish.price}`)
}

// An array's items behave like struct fields of the same type. Items of a struct array are live
// views, as above. Items of a scalar type, such as u16be or f32, are values: read them with item()
// and write them with setItem() or set(). Unlike a Uint16Array's items, they can start at any byte
// offset, and be big-endian.
class Readings extends defineArray({ of: u16be }) {}
const readings = new Readings({ buffer: new ArrayBuffer(9), byteOffset: 1 })
readings.set([10, 20, 30, 40])
readings.setItem(0, 5)
console.log([...readings]) // [5, 20, 30, 40]
// subarray() gives a view of some of the same items, like a TypedArray's
console.log([...readings.subarray(1, 3)]) // [20, 30]

// fromDataView makes a scalar type of your own, for fields and arrays alike
const u24be = fromDataView({
  BYTE_LENGTH: 3,
  decode: (dv, offset) => (dv.getUint16(offset) << 8) | dv.getUint8(offset + 2),
  encode: (dv, offset, value) => {
    dv.setUint16(offset, value >>> 8)
    dv.setUint8(offset + 2, value & 0xff)
  },
})
class Addresses extends defineArray({ of: u24be, length: 2 }) {}
const addresses = Addresses.alloc() // BYTE_LENGTH is 6, so alloc() needs no size
addresses.set([0xc0ffee, 0x123456])
console.log(addresses.item(0).toString(16)) // c0ffee

// A struct can hold an array whose length one of its fields gives. The array field reads that
// length each time you read it.
const count = u8(3)
class Packet extends defineStruct({
  address: u24be(0),
  count,
  samples: array(f16, 4, { length: count }),
}) {}

const packet = new Packet(new Uint8Array(16))
packet.address = 0xc0ffee
packet.count = 3
packet.samples.set([0.5, -2, 1024])
console.log(packet.address.toString(16), [...packet.samples]) // c0ffee [0.5, -2, 1024]
```

# Documenting a binary format

`structview-doc` writes Markdown documentation for the struct and array classes that modules export: for each, a heading, its remarks, its size, and a table of its fields with their offsets, types, and remarks. A field that holds a struct, or an array of structs, names that struct and links to its own section; a struct the modules use without exporting it gets a section after the exported ones.

Give a field remarks with a `remarks` key on its descriptor, by spreading the field, as in `{ ...u8(0), remarks: "Major version" }`, and a struct or array class with `static REMARKS = "..."`. Remarks change nothing else about the class.

Run `npx structview-doc structs.js > structs.md`, with `--title` for a heading over the whole document, `--heading-level` for the level of the first heading, or `--out` to write to a file. TypeScript modules work too. Classes are documented in order of export name, and a scalar type of your own from `fromDataView` is named after its export. [examples/surveyor240.js](examples/surveyor240.js) and its documentation, [examples/surveyor240.md](examples/surveyor240.md), are an example.

From JavaScript, `toMarkdown(moduleExports, options)` from `@rotu/structview/doc` gives the same Markdown. To put a document together yourself, `structToMarkdown(StructClass, { href })` writes the section for one struct, with links to wherever `href` says each struct it holds is documented. `describeStruct(StructClass)` gives what a struct is made from, for other formats.

# Gotchas and rough edges

1. Resizable structs are not yet implemented. Resizable `Arraybuffer`s only allow you to add or remove bytes at the end which is not the best experience. You can still create a `Struct` on top of a resizable `ArrayBuffer` at your own risk.
2. Struct fields have a byte offset specified in bytes from the beginning of the declaring struct. This is a bit verbose but is a deliberate choice.
   - It prevents changes to the struct from accidentally changing other fields
   - It implicitly allows C-style `union`s for free.
   - Different languages and compilers have different expectations for alignment and spacing of fields.
3. ~~Be careful using `TypedArray`s. They have an alignment requirement relative to their underlying `ArrayBuffer`.~~ For arrays of numbers, use a scalar array such as `defineArray({ of: u16 })` instead: it can start at any byte offset, in either byte order.
4. `Struct` classes define properties on the prototype, _not_ on the instance. That means spread syntax (`x = {...s}`) and `JSON.stringify(s)` will _not_ reflect inherited fields.
