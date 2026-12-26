/**
 * @file A TLS 1.3 ClientHello, read and written through its schema file. Four parts in a row each
 *   start with their own size, so where one is depends on the bytes of all those before it.
 */
import { toObject, assign, structBytes, structByteLength } from "#src/mod.ts"
import { StreamReader } from "#src/library-stream.ts"
import { be } from "#src/library-tools.ts"
import { check, update } from "#src/library-write.ts"
import { describe, expect, expectTypeOf, test } from "vitest"
import { all } from "./all.ts"
import { ClientHello, Extension } from "./tls.schema.ts"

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
    expect(hello.legacy_session_id.length).toBe(0)
    expect([...hello.cipher_suites]).toEqual([0x1301, 0x1303, 0x1302])
    expect([...hello.legacy_compression_methods]).toEqual([0])
    const extensions = [...hello.extensions]
    expect(extensions.map((e) => e.type)).toEqual([0, 0xff01, 10, 35, 51, 43, 13, 45, 28])
    expect(new TextDecoder().decode(extensions[0]!.data.subarray(5))).toBe("server")
    expectTypeOf(hello.cipher_suites.item(0)).toBeNumber()
  })

  test("a longer part moves those after it", () => {
    const hello = new ClientHello(withSessionId())
    expect(hello.legacy_session_id.length).toBe(32)
    expect([...hello.cipher_suites]).toEqual([0x1301, 0x1303, 0x1302])
    expect([...hello.extensions].length).toBe(9)
  })

  test("alloc makes each part as large as what it is given, after the one before", () => {
    for (const bytes of [example, withSessionId()]) {
      const hello = new ClientHello(bytes)
      const copy = ClientHello.alloc({
        legacy_session_id: new Uint8Array(hello.legacy_session_id.length),
        cipher_suites: [0, 0, 0],
        legacy_compression_methods: new Uint8Array(1),
        extensions: [...hello.extensions].map(({ data }) => ({
          data: new Uint8Array(data.length),
        })),
      })
      expect(structByteLength(copy)).toBe(bytes.length)
      assign(copy, toObject(hello))
      expect(structBytes(copy)).toEqual(bytes)
    }
  })

  test("encode writes every size, from what there is", () => {
    const { length: _, ...value } = ClientHello.read(example)
    expect(ClientHello.encode(value)).toEqual(example)
    const longer = { ...value, legacy_session_id: new Uint8Array(32).fill(0xff) }
    expect(ClientHello.encode(longer)).toEqual(withSessionId())
    // 1 + 3 + 2 + 32, and four sizes of 1, 2, 1 and 2 bytes
    expect(ClientHello.encode({}).length).toBe(44)
    const large = { legacy_session_id: new Uint8Array(256) }
    expect(() => ClientHello.encode(large)).toThrow(/^legacy_session_id: u8 cannot hold 256/)
  })

  test("a value of it can be read, and written back", () => {
    for (const bytes of [example, withSessionId()]) {
      const value = ClientHello.read(bytes)
      expect(value).toEqual(toObject(new ClientHello(bytes)))
      expect(ClientHello.encode(value)).toEqual(bytes)
    }
  })

  test("the extensions can be read as they arrive", async () => {
    const Extensions = be.sequence(Extension)
    const whole = [...new ClientHello(example).extensions]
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

  test("sizes that do not add up are an error", () => {
    const changed = (at: number, by: number) => {
      const bytes = example.slice()
      bytes[at]! += by
      return bytes
    }
    // An odd size of the cipher suites, each of which is 2 bytes
    expect(() => new ClientHello(changed(40, 1))).toThrow(
      /The length of ClientHello\.cipher_suites is 3\.5/,
    )
    expect(() => new ClientHello(changed(50, 1))).toThrow(/extensions needs 146 bytes, but only/)
    expect(() => new ClientHello(changed(50, -1))).toThrow(/is 195 bytes, but it is given 196/)
    // Nothing is found with the message's own, but it is checked
    const hello = new ClientHello(changed(3, -1))
    expect(check(hello)).toEqual(["length"])
    expect(structBytes(update(hello))).toEqual(example)
  })

  test("a message that is cut off is an error, wherever that is", () => {
    for (const bytes of [example, withSessionId()]) {
      for (let n = 0; n < bytes.length; n++) {
        expect(() => new ClientHello(bytes.subarray(0, n))).toThrow(RangeError)
      }
    }
  })
})
