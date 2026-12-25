/**
 * @file A TLS 1.3 ClientHello (RFC 8446, 4.1.2), with the header of the handshake message that it
 *   is. It has four parts in a row that each start with their own length, so a hook places each at
 *   the end of the one before. The library is plain data, and what it needs of its environment,
 *   which JSON cannot hold, is beside it: `bind(tls, extend(standard, tlsEnvironment))`.
 */
import type { LayoutContext } from "#src/library-standard.ts"

/** The format, as data */
export const tls = {
  types: {
    ClientHello: {
      type: "struct",
      onLayout: "tls_client_hello_parts",
      fields: {
        type: { at: 0, type: "u8", value: 1 },
        length: { at: 1, type: "tls.u24be", readonly: true },
        legacy_version: { at: 4, type: "u16be", value: 0x0303 },
        random: { at: 6, type: "bytes", size: 32 },
        legacy_session_id: { at: 38, type: "Opaque" },
        cipher_suites: { type: "CipherSuites" },
        legacy_compression_methods: { type: "Opaque" },
        extensions: { type: "Extensions" },
      },
    },
    Opaque: {
      type: "struct",
      onLayout: "tls_vector",
      fields: {
        length: { at: 0, type: "u8", readonly: true },
        data: { type: "bytes" },
      },
    },
    CipherSuites: {
      type: "struct",
      onLayout: "tls_cipher_suites",
      fields: {
        length: { at: 0, type: "u16be", readonly: true },
        data: { type: "array", of: "u16be", stride: 2 },
      },
    },
    Extensions: {
      type: "struct",
      onLayout: "tls_vector",
      fields: {
        length: { at: 0, type: "u16be", readonly: true },
        data: { type: "sequence", of: "Extension" },
      },
    },
    Extension: {
      type: "struct",
      onLayout: "tls_vector",
      fields: {
        type: { at: 0, type: "u16be" },
        length: { at: 2, type: "u16be", readonly: true },
        data: { type: "bytes" },
      },
    },
  },
} as const

/** The type that is this format's own */
const types = {
  "tls.u24be": {
    size: 3,
    read: (dataView: DataView, byteOffset: number): number =>
      dataView.getUint8(byteOffset) * 0x10000 + dataView.getUint16(byteOffset + 1),
    write(dataView: DataView, byteOffset: number, value: number): void {
      dataView.setUint8(byteOffset, value >>> 16)
      dataView.setUint16(byteOffset + 1, value)
    },
  },
}

/** What `tls` needs of its environment, besides the standard types */
export const tlsEnvironment = {
  types,
  hooks: {
    /** Each part starts where the one before it ends, and the last fills the message */
    tls_client_hello_parts(c: LayoutContext<typeof tls, "ClientHello", typeof types>): {
      end: number
    } {
      const { length, legacy_session_id } = c.fields
      const { cipher_suites, legacy_compression_methods, extensions } = c.fields
      const end = length.end + length.value
      const suites = cipher_suites.place({ at: legacy_session_id.end })
      const methods = legacy_compression_methods.place({ at: suites.end })
      extensions.place({ at: methods.end, to: end })
      return { end }
    },
    /** What RFC 8446 calls a vector: a length in bytes, and then as many */
    tls_vector(c: LayoutContext<typeof tls, "Opaque" | "Extensions" | "Extension">): {
      end: number
    } {
      const { length, data } = c.fields
      return { end: data.place({ at: length.end, size: length.value }).end }
    },
    /** The same, of 2 bytes each */
    tls_cipher_suites(c: LayoutContext<typeof tls, "CipherSuites">): { end: number } {
      const { length, data } = c.fields
      return { end: data.place({ at: length.end, length: length.value / 2 }).end }
    },
  },
}
