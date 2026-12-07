import { defineStruct, string } from "#src/mod.ts"
import { expect, test } from "vitest"

test("string fields keep a leading byte order mark, and stop at a character boundary", () => {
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
