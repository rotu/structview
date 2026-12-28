/**
 * @file A TLS 1.3 ClientHello, read and written through its schema file. Four parts in a row each
 *   start with their own size, so where one is depends on the bytes of all those before it.
 */
import { toObject, assign, structBytes, structByteLength } from "#src/mod.ts"
import { StreamReader } from "#src/library-stream.ts"
import { be } from "#src/library-tools.ts"
import { check } from "#src/library-views.ts"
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
    const { body } = hello
    expect(body.random).toEqual(example.subarray(6, 38))
    expect(body.legacy_session_id.length).toBe(0)
    expect([...body.cipher_suites]).toEqual([0x1301, 0x1303, 0x1302])
    expect([...body.legacy_compression_methods]).toEqual([0])
    const extensions = [...body.extensions]
    expect(extensions.map((e) => e.type)).toEqual([0, 0xff01, 10, 35, 51, 43, 13, 45, 28])
    expect(new TextDecoder().decode(extensions[0]!.data.subarray(5))).toBe("server")
    expectTypeOf(body.cipher_suites.item(0)).toBeNumber()
  })

  test("alloc makes each part as large as what it is given, after the one before", () => {
    for (const bytes of [example, withSessionId()]) {
      const hello = new ClientHello(bytes)
      const copy = ClientHello.alloc({
        body: {
          legacy_session_id: new Uint8Array(hello.body.legacy_session_id.length),
          cipher_suites: [0, 0, 0],
          legacy_compression_methods: new Uint8Array(1),
          extensions: [...hello.body.extensions].map(({ data }) => ({
            data: new Uint8Array(data.length),
          })),
        },
      })
      expect(structByteLength(copy)).toBe(bytes.length)
      assign(copy, toObject(hello))
      expect(structBytes(copy)).toEqual(bytes)
    }
  })

  test("encode writes the size of what there is, unless that is given", () => {
    const { type, body } = ClientHello.read(example)
    expect(ClientHello.encode({ type, body })).toEqual(example)
    const longer = {
      ...body,
      session_id_length: 32,
      legacy_session_id: new Uint8Array(32).fill(0xff),
    }
    expect(ClientHello.encode({ type, body: longer })).toEqual(withSessionId())
    // 1 + 3 + 2 + 32, and four sizes of 1, 2, 1 and 2 bytes
    expect(ClientHello.encode({ body: {} }).length).toBe(44)
    const large = { body: { legacy_session_id: new Uint8Array(256) } }
    expect(() => ClientHello.encode(large)).toThrow(/session_id_length: u8 cannot hold 256/)
  })

  test("the extensions can be read as they arrive", async () => {
    const Extensions = be.sequence(Extension)
    const whole = [...new ClientHello(example).body.extensions]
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
    expect(() => ClientHello.read(changed(40, 1))).toThrow(
      /^Hello\.cipher_suites: The length of an array is 3\.5/,
    )
    expect(() => ClientHello.read(changed(50, 1))).toThrow(
      /extensions: .* needs 146 bytes, but only/,
    )
    expect(() => ClientHello.read(changed(50, -1))).toThrow(
      /body: .* is 191 bytes, but should be 192/,
    )
    expect(() => ClientHello.read(changed(3, -1))).toThrow(RangeError)
  })
})
