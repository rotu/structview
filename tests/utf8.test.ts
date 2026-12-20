import {
  softDecodeUtf8 as decode,
  softEncodeUtf8Into as encodeInto,
  utf8ByteLength,
} from "#src/utf8.ts"
import { defineStruct, string } from "#src/mod.ts"
import { describe, expect, test, vi } from "vitest"

const R = "�" // U+FFFD REPLACEMENT CHARACTER

// [bytes, decoded string]: what the Encoding Standard's UTF-8 decoder gives, as TextDecoder does
// with ignoreBOM
const DECODE_CASES: [bytes: number[], text: string][] = [
  [[], ""],
  [[0x41], "A"],
  [[0x00, 0x7f], "\u0000\u007f"],
  [[0xc2, 0x80], "\u0080"], // smallest 2-byte
  [[0xc3, 0xa9], "é"],
  [[0xdf, 0xbf], "߿"], // largest 2-byte
  [[0xe0, 0xa0, 0x80], "ࠀ"], // smallest 3-byte
  [[0xe2, 0x82, 0xac], "€"],
  [[0xef, 0xbf, 0xbf], "￿"], // largest 3-byte
  [[0xf0, 0x90, 0x80, 0x80], "\u{10000}"], // smallest 4-byte
  [[0xf0, 0x9f, 0x98, 0x80], "😀"],
  [[0xf4, 0x8f, 0xbf, 0xbf], "\u{10ffff}"], // largest code point
  // A byte order mark is kept, at the start too, so the bytes round-trip exactly
  [[0xef, 0xbb, 0xbf, 0x41], "\ufeffA"],
  [[0x41, 0xef, 0xbb, 0xbf], "A\ufeff"],
  [[0xef, 0xbb, 0xbf, 0xef, 0xbb, 0xbf], "\ufeff\ufeff"],
  // Overlong forms: each byte that can't continue the sequence is replaced on its own
  [[0xc0, 0x80], R + R],
  [[0xc1, 0xbf], R + R],
  [[0xe0, 0x80, 0x80], R + R + R],
  [[0xe0, 0x9f, 0xbf], R + R + R],
  [[0xf0, 0x80, 0x80, 0x80], R + R + R + R],
  [[0xf0, 0x8f, 0xbf, 0xbf], R + R + R + R],
  // Surrogates (D800-DFFF) encoded in UTF-8
  [[0xed, 0xa0, 0x80], R + R + R],
  [[0xed, 0xbf, 0xbf], R + R + R],
  [[0xed, 0x9f, 0xbf], "퟿"], // just below the surrogates: fine
  // Beyond U+10FFFF, and bytes that never start a sequence
  [[0xf4, 0x90, 0x80, 0x80], R + R + R + R],
  [[0xf5, 0x80, 0x80, 0x80], R + R + R + R],
  [[0xf8], R],
  [[0xfe, 0xff], R + R],
  // A sequence cut short: replaced once, then decoding resumes at the byte that interrupted it
  [[0xc3], R],
  [[0xe2, 0x82], R],
  [[0xf0, 0x9f, 0x98], R],
  [[0xe2, 0x82, 0x41], R + "A"],
  [[0xf0, 0x9f, 0x41, 0x42], R + "AB"],
  [[0xe2, 0xe2, 0x82, 0xac], R + "€"],
  // Continuation bytes with nothing to continue
  [[0x80], R],
  [[0xbf, 0x80], R + R],
  [[0xc3, 0xa9, 0x80, 0xe2, 0x82, 0xac], "é" + R + "€"],
]

// [string, encoded bytes]: what TextEncoder gives
const ENCODE_CASES: [text: string, bytes: number[]][] = [
  ["", []],
  ["A", [0x41]],
  ["\u0000", [0x00]],
  ["é", [0xc3, 0xa9]],
  ["߿", [0xdf, 0xbf]],
  ["ࠀ", [0xe0, 0xa0, 0x80]],
  ["€", [0xe2, 0x82, 0xac]],
  ["￿", [0xef, 0xbf, 0xbf]],
  ["\ufeffx", [0xef, 0xbb, 0xbf, 0x78]], // the encoder keeps a byte order mark
  ["😀", [0xf0, 0x9f, 0x98, 0x80]],
  ["\u{10ffff}", [0xf4, 0x8f, 0xbf, 0xbf]],
  // Lone surrogates become U+FFFD (EF BF BD)
  ["\ud800", [0xef, 0xbf, 0xbd]],
  ["\udc00", [0xef, 0xbf, 0xbd]],
  ["a\udc00b", [0x61, 0xef, 0xbf, 0xbd, 0x62]],
  ["\ud83dx", [0xef, 0xbf, 0xbd, 0x78]], // a high surrogate not followed by a low one
  ["\ude00\ud83d", [0xef, 0xbf, 0xbd, 0xef, 0xbf, 0xbd]], // in the wrong order
]

// [string, destination size, bytes written]: encodeInto stops before a character that does not fit
const ENCODE_INTO_CASES: [text: string, size: number, bytes: number[]][] = [
  ["abc", 2, [0x61, 0x62]],
  ["é", 1, [0x00]],
  ["aé", 2, [0x61, 0x00]],
  ["a€", 3, [0x61, 0x00, 0x00]],
  ["€a", 3, [0xe2, 0x82, 0xac]],
  ["😀", 3, [0x00, 0x00, 0x00]],
  ["a😀b", 5, [0x61, 0xf0, 0x9f, 0x98, 0x80]],
  ["\ud800", 2, [0x00, 0x00]],
]

// The pure-JS decoder and encoder, which string fields use where TextDecoder and TextEncoder are
// missing
describe("pure-JS UTF-8", () => {
  test.each(DECODE_CASES)("decodes %j", (bytes, text) => {
    expect(decode(Uint8Array.from(bytes))).toBe(text)
  })

  test.each(ENCODE_CASES)("encodes %j", (text, bytes) => {
    const dest = new Uint8Array(bytes.length + 2).fill(0xaa)
    encodeInto(text, dest)
    // Writes exactly the encoding, and leaves the bytes after it alone
    expect([...dest]).toEqual([...bytes, 0xaa, 0xaa])
  })

  test.each(ENCODE_INTO_CASES)("encodes %j into %i bytes", (text, size, bytes) => {
    const dest = new Uint8Array(size)
    encodeInto(text, dest)
    expect([...dest]).toEqual(bytes)
  })

  test.each(ENCODE_CASES)("counts the UTF-8 bytes of %j", (text, bytes) => {
    expect(utf8ByteLength(text)).toBe(bytes.length)
  })

  test("decodes and encodes a long mixed string", () => {
    const text = "Grüße, 世界! 😀 ".repeat(50)
    const dest = new Uint8Array(text.length * 4)
    encodeInto(text, dest)
    const written = dest.indexOf(0)
    expect(decode(dest.subarray(0, written))).toBe(text)
  })
})

test("string fields keep a leading byte order mark, and stop at a character boundary", () => {
  // With whichever decoder and encoder are in use (TextDecoder and TextEncoder under Node)
  const S = defineStruct({ text: string(0, 6) })
  const bytes = new Uint8Array(6)
  const s = new S(bytes)
  bytes.set([0xef, 0xbb, 0xbf, 0x41])
  expect(s.text).toBe("\ufeffA")
  s.text = "ab€c" // exactly 6 bytes
  expect([...bytes]).toEqual([0x61, 0x62, 0xe2, 0x82, 0xac, 0x63])
  s.text = "abcd€" // the € would need bytes 5 to 7: left out
  expect([...bytes]).toEqual([0x61, 0x62, 0x63, 0x64, 0x00, 0x00])
})

test("string fields work without TextDecoder and TextEncoder", async () => {
  const { TextDecoder, TextEncoder } = globalThis
  // @ts-expect-error removing the globals, as in an environment without them (QuickJS)
  delete globalThis.TextDecoder
  // @ts-expect-error as above
  delete globalThis.TextEncoder
  try {
    vi.resetModules()
    const { defineStruct, string } = await import("#src/mod.ts")
    const S = defineStruct({ tag: string(0, 4), name: string(4, 8) })
    const bytes = new Uint8Array(12)
    const s = new S(bytes)
    s.tag = "ab"
    s.name = "héllo€" // 9 bytes in UTF-8: the € doesn't fit in 8 and is left out
    expect([...bytes]).toEqual([0x61, 0x62, 0, 0, 0x68, 0xc3, 0xa9, 0x6c, 0x6c, 0x6f, 0, 0])
    expect([s.tag, s.name]).toEqual(["ab", "héllo"])
    bytes.set([0xe2, 0x82, 0x41, 0, 0, 0, 0, 0], 4) // a malformed sequence, then "A"
    expect(s.name).toBe("�A")
  } finally {
    globalThis.TextDecoder = TextDecoder
    globalThis.TextEncoder = TextEncoder
    vi.resetModules()
  }
})
