/**
 * @file Internal: UTF-8 for string fields. Uses `TextDecoder` and `TextEncoder` where they exist,
 *   and a pure-JS version where they don't (QuickJS, for example). The JS version follows the
 *   Encoding Standard's UTF-8 decoder and `encodeInto`, so both read and write the same bytes the
 *   same way: malformed input decodes to U+FFFD, a leading byte order mark is kept, a lone
 *   surrogate encodes as U+FFFD, and encoding stops before a character that does not fit.
 */

/** U+FFFD REPLACEMENT CHARACTER */
const REPLACEMENT = 0xfffd

/**
 * Decode UTF-8, like `new TextDecoder("utf-8", { ignoreBOM: true }).decode(bytes)`: each malformed
 * sequence becomes U+FFFD, as many times as the Encoding Standard's UTF-8 decoder says. A leading
 * byte order mark is kept, as U+FEFF.
 */
export function softDecodeUtf8(bytes: Uint8Array): string {
  const length = bytes.length
  let i = 0

  let result = ""
  let codePoint = 0
  let bytesNeeded = 0
  let bytesSeen = 0
  // The range the next continuation byte must be in. Narrower than 80..BF after E0, ED, F0, and F4,
  // which rules out overlong forms, surrogates, and code points above U+10FFFF.
  let lower = 0x80
  let upper = 0xbf

  while (i < length) {
    const byte = bytes[i]!
    if (bytesNeeded === 0) {
      i++
      if (byte < 0x80) {
        result += String.fromCharCode(byte)
      } else if (byte >= 0xc2 && byte <= 0xdf) {
        bytesNeeded = 1
        codePoint = byte & 0x1f
      } else if (byte >= 0xe0 && byte <= 0xef) {
        if (byte === 0xe0) lower = 0xa0
        else if (byte === 0xed) upper = 0x9f
        bytesNeeded = 2
        codePoint = byte & 0x0f
      } else if (byte >= 0xf0 && byte <= 0xf4) {
        if (byte === 0xf0) lower = 0x90
        else if (byte === 0xf4) upper = 0x8f
        bytesNeeded = 3
        codePoint = byte & 0x07
      } else {
        result += String.fromCharCode(REPLACEMENT)
      }
      continue
    }
    if (byte < lower || byte > upper) {
      // The sequence so far is malformed: replace it, and read this byte again as a new start
      codePoint = bytesNeeded = bytesSeen = 0
      lower = 0x80
      upper = 0xbf
      result += String.fromCharCode(REPLACEMENT)
      continue
    }
    i++
    lower = 0x80
    upper = 0xbf
    codePoint = (codePoint << 6) | (byte & 0x3f)
    bytesSeen++
    if (bytesSeen === bytesNeeded) {
      result += String.fromCodePoint(codePoint)
      codePoint = bytesNeeded = bytesSeen = 0
    }
  }
  // A sequence cut off by the end of the input
  if (bytesNeeded !== 0) result += String.fromCharCode(REPLACEMENT)
  return result
}

/**
 * Encode `value` as UTF-8 into `bytes`, like `new TextEncoder().encodeInto(value, bytes)`: a lone
 * surrogate becomes U+FFFD, and it stops before the first character whose encoding does not fit.
 * Bytes after the last one written are left as they were.
 */
export function softEncodeUtf8Into(value: string, bytes: Uint8Array): void {
  const capacity = bytes.length
  let written = 0
  for (let i = 0; i < value.length; i++) {
    let codePoint = value.charCodeAt(i)
    if (codePoint >= 0xd800 && codePoint <= 0xdfff) {
      const next = i + 1 < value.length ? value.charCodeAt(i + 1) : 0
      if (codePoint <= 0xdbff && next >= 0xdc00 && next <= 0xdfff) {
        // A surrogate pair: one code point
        codePoint = 0x10000 + ((codePoint - 0xd800) << 10) + (next - 0xdc00)
        i++
      } else {
        codePoint = REPLACEMENT
      }
    }

    if (codePoint < 0x80) {
      if (written + 1 > capacity) return
      bytes[written++] = codePoint
    } else if (codePoint < 0x800) {
      if (written + 2 > capacity) return
      bytes[written++] = 0xc0 | (codePoint >> 6)
      bytes[written++] = 0x80 | (codePoint & 0x3f)
    } else if (codePoint < 0x10000) {
      if (written + 3 > capacity) return
      bytes[written++] = 0xe0 | (codePoint >> 12)
      bytes[written++] = 0x80 | ((codePoint >> 6) & 0x3f)
      bytes[written++] = 0x80 | (codePoint & 0x3f)
    } else {
      if (written + 4 > capacity) return
      bytes[written++] = 0xf0 | (codePoint >> 18)
      bytes[written++] = 0x80 | ((codePoint >> 12) & 0x3f)
      bytes[written++] = 0x80 | ((codePoint >> 6) & 0x3f)
      bytes[written++] = 0x80 | (codePoint & 0x3f)
    }
  }
}

/** The number of bytes `value` takes in UTF-8, as `encodeUtf8Into` writes it */
export function utf8ByteLength(value: string): number {
  let length = 0
  for (let i = 0; i < value.length; i++) {
    const unit = value.charCodeAt(i)
    if (unit < 0x80) length += 1
    else if (unit < 0x800) length += 2
    else if (unit >= 0xd800 && unit <= 0xdbff && i + 1 < value.length) {
      const next = value.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        // A surrogate pair: one code point of 4 bytes
        length += 4
        i++
      } else {
        length += 3
      }
    } else {
      // Includes a lone surrogate, written as U+FFFD
      length += 3
    }
  }
  return length
}

// TextDecoder and TextEncoder, as much of them as this file uses, declared here so its types do not
// depend on them being in TypeScript's `lib` (`dom`), just as its code does not depend on them
// being there. `typeof` of a global that does not exist is "undefined", not a ReferenceError.
declare const TextDecoder:
  | (new (
      label: "utf-8",
      options: { ignoreBOM: boolean },
    ) => {
      decode(bytes: Uint8Array): string
    })
  | undefined
declare const TextEncoder:
  | (new () => { encodeInto(value: string, bytes: Uint8Array): unknown })
  | undefined

// ignoreBOM: keep a leading byte order mark (U+FEFF), so a field's bytes round-trip exactly
const nativeDecoder =
  typeof TextDecoder === "function" ? new TextDecoder("utf-8", { ignoreBOM: true }) : undefined
const nativeEncoder = typeof TextEncoder === "function" ? new TextEncoder() : undefined

/** Decode UTF-8, as `softDecodeUtf8` does. Native where `TextDecoder` exists. */
export const decodeUtf8: (bytes: Uint8Array) => string = nativeDecoder
  ? (bytes) => nativeDecoder.decode(bytes)
  : softDecodeUtf8

/**
 * Encode `value` as UTF-8 into `bytes`, as `softEncodeUtf8Into` does. Native where `TextEncoder`
 * exists.
 */
export const encodeUtf8Into: (value: string, bytes: Uint8Array) => void = nativeEncoder
  ? (value, bytes) => {
      nativeEncoder.encodeInto(value, bytes)
    }
  : softEncodeUtf8Into
