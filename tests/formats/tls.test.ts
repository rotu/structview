/**
 * @file A TLS 1.3 ClientHello, read and written through its schema file. Four parts in a row each
 *   start with their own length, so where one is depends on the bytes of all those before it.
 */
import { toObject, assign, structBytes, structByteLength } from "#src/mod.ts"
import { bind, extend } from "#src/library-bind.ts"
import { standard } from "#src/library-standard.ts"
import { StreamReader } from "#src/library-stream.ts"
import { check } from "#src/library-write.ts"
import { describe, expect, expectTypeOf, test } from "vitest"
import { all } from "./all.ts"
import { tls, tlsEnvironment } from "./tls.schema.ts"

const { ClientHello } = bind(tls, extend(standard, tlsEnvironment))

const fromHex = (text: string) =>
  Uint8Array.from(text.match(/[0-9a-f]{2}/g)!, (byte) => Number.parseInt(byte, 16))

/** The ClientHello of the example handshake in RFC 8448, section 3 */
const example = fromHex(`
  01 00 00 c0 03 03 cb 34 ec b1 e7 81 63
  ba 1c 38 c6 da cb 19 6a 6d ff a2 1a 8d 99 12 ec 18 a2 ef 62 83
  02 4d ec e7 00 00 06 13 01 13 03 13 02 01 00 00 91 00 00 00 0b
  00 09 00 00 06 73 65 72 76 65 72 ff 01 00 01 00 00 0a 00 14 00
  12 00 1d 00 17 00 18 00 19 01 00 01 01 01 02 01 03 01 04 00 23
  00 00 00 33 00 26 00 24 00 1d 00 20 99 38 1d e5 60 e4 bd 43 d2
  3d 8e 43 5a 7d ba fe b3 c0 6e 51 c1 3c ae 4d 54 13 69 1e 52 9a
  af 2c 00 2b 00 03 02 03 04 00 0d 00 20 00 1e 04 03 05 03 06 03
  02 03 08 04 08 05 08 06 04 01 05 01 06 01 02 01 04 02 05 02 06
  02 02 02 00 2d 00 02 01 01 00 1c 00 02 40 01`)

/** As the example, with a session id of 32 bytes, as browsers send, so that every part moves */
function withSessionId(): Uint8Array {
  const id = new Uint8Array(32).fill(0xff)
  const bytes = new Uint8Array([...example.subarray(0, 38), 32, ...id, ...example.subarray(39)])
  bytes[3]! += 32
  return bytes
}

describe("TLS ClientHello", () => {
  test("reads the example in RFC 8448", () => {
    const hello = new ClientHello(example)
    expect(check(hello)).toEqual([])
    expect([hello.type, hello.length, structByteLength(hello)]).toEqual([1, 192, 196])
    expectTypeOf(hello.length).toBeNumber()
    expect(hello.random).toEqual(example.subarray(6, 38))
    expect(hello.legacy_session_id.data.length).toBe(0)
    expect([...hello.cipher_suites.data]).toEqual([0x1301, 0x1303, 0x1302])
    expect([...hello.legacy_compression_methods.data]).toEqual([0])
    const extensions = [...hello.extensions.data]
    expect(extensions.map((e) => e.type)).toEqual([0, 0xff01, 10, 35, 51, 43, 13, 45, 28])
    expect(new TextDecoder().decode(extensions[0]!.data.subarray(5))).toBe("server")
    expectTypeOf(hello.cipher_suites.data.item(0)).toBeNumber()
  })

  test("a longer part moves those after it", () => {
    const hello = new ClientHello(withSessionId())
    expect(hello.legacy_session_id.data.length).toBe(32)
    expect([...hello.cipher_suites.data]).toEqual([0x1301, 0x1303, 0x1302])
    expect([...hello.extensions.data].length).toBe(9)
  })

  test("alloc takes the length of each part, and puts each after the one before", () => {
    for (const bytes of [example, withSessionId()]) {
      const hello = new ClientHello(bytes)
      const copy = ClientHello.alloc({
        length: hello.length,
        legacy_session_id: { length: hello.legacy_session_id.length },
        cipher_suites: { length: 6 },
        legacy_compression_methods: { length: 1 },
        extensions: {
          length: 145,
          data: [...hello.extensions.data].map((e) => ({ length: e.length })),
        },
      })
      expect([...copy.extensions.data].map((e) => e.length)).toEqual(
        [...hello.extensions.data].map((e) => e.length),
      )
      assign(copy, toObject(hello))
      expect(structBytes(copy)).toEqual(bytes)
    }
  })

  test("a value of it can be read, and written back", () => {
    for (const bytes of [example, withSessionId()]) {
      const value = ClientHello.read(bytes)
      expect(value).toEqual(toObject(new ClientHello(bytes)))
      expect(ClientHello.encode(value)).toEqual(bytes)
    }
  })

  test("the extensions can be read as they arrive", async () => {
    const { Extension } = tls.types
    const { Extensions } = bind(
      { types: { Extension, Extensions: { type: "sequence", of: "Extension" } } } as const,
      extend(standard, tlsEnvironment),
    )
    const whole = [...new ClientHello(example).extensions.data]
    const bytes = example.subarray(-145)
    for (const size of [1, 7, 145]) {
      const chunks = Array.from({ length: Math.ceil(145 / size) }, (_, i) =>
        bytes.subarray(i * size, (i + 1) * size),
      )
      // What is around them says how many bytes they are. Or nothing does, if the stream ends there.
      for (const options of [{ size: 145 }, {}]) {
        const read = await all(new StreamReader(chunks).readItems(Extensions, options))
        expectTypeOf(read[0]!.type).toBeNumber()
        expect(read.map((e) => toObject(e))).toEqual(whole.map((e) => toObject(e)))
      }
      const short = new StreamReader(chunks).readItems(Extensions, { size: 160 })
      await expect(all(short)).rejects.toThrow(/The stream ends/)
    }
  })

  test("lengths that do not add up are an error", () => {
    const parts = {
      legacy_session_id: { length: 0 },
      cipher_suites: { length: 2 },
      legacy_compression_methods: { length: 1 },
      extensions: { length: 0, data: [] },
    }
    // 2 + 32 + 1 + (2 + 2) + (1 + 1) + 2
    expect(structByteLength(ClientHello.alloc({ length: 43, ...parts }))).toBe(47)
    const odd = { ...parts, cipher_suites: { length: 3 } }
    expect(() => ClientHello.alloc({ length: 44, ...odd })).toThrow(/length of .* is 1\.5/)
    expect(() => ClientHello.alloc({ length: 44, ...parts })).toThrow(
      /extensions is 2 bytes, but its place is 3/,
    )
    expect(() => ClientHello.alloc({ length: 42, ...parts })).toThrow(RangeError)
    const bytes = example.slice()
    bytes[3]! -= 1
    expect(() => ClientHello.viewPrefix(bytes)).toThrow(RangeError)
  })

  test("a message that is cut off is an error, wherever that is", () => {
    for (const bytes of [example, withSessionId()]) {
      for (let n = 0; n < bytes.length; n++) {
        expect(() => new ClientHello(bytes.subarray(0, n))).toThrow(RangeError)
      }
    }
  })
})
