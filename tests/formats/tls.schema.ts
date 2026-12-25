/**
 * @file A TLS 1.3 ClientHello (RFC 8446, 4.1.2), with the header of the handshake message that it
 *   is. It has four parts in a row that each start with their own length, so each has a hook that
 *   places it at the end of the one before. The library is plain data, and what it needs of its
 *   environment, which JSON cannot hold, is beside it: `bind(tls, extend(standard,
 *   tlsEnvironment))`.
 */
import type { FieldsOf } from "#src/library-standard.ts"

/** The format, as data */
export const tls = {
  types: {
    ClientHello: {
      type: "struct",
      onSize: "tls_message_size",
      fields: {
        type: { at: 0, type: "u8", value: 1 },
        length: { at: 1, type: "tls.u24be", readonly: true },
        legacy_version: { at: 4, type: "u16be", value: 0x0303 },
        random: { at: 6, type: "bytes", size: 32 },
        legacy_session_id: { at: 38, type: "Opaque" },
        cipher_suites: { type: "CipherSuites", onPlace: "tls_cipher_suites" },
        legacy_compression_methods: { type: "Opaque", onPlace: "tls_compression_methods" },
        extensions: { type: "Extensions", onPlace: "tls_extensions" },
      },
    },
    Opaque: {
      type: "struct",
      onSize: "tls_vector_size",
      fields: {
        length: { at: 0, type: "u8", readonly: true },
        data: { type: "bytes", onPlace: "tls_vector" },
      },
    },
    CipherSuites: {
      type: "struct",
      onSize: "tls_vector_size",
      fields: {
        length: { at: 0, type: "u16be", readonly: true },
        data: { type: "array", of: "u16be", stride: 2, onPlace: "tls_vector_of_u16" },
      },
    },
    Extensions: {
      type: "struct",
      onSize: "tls_vector_size",
      fields: {
        length: { at: 0, type: "u16be", readonly: true },
        data: { type: "sequence", of: "Extension", onPlace: "tls_vector" },
      },
    },
    Extension: {
      type: "struct",
      onSize: "tls_vector_size",
      fields: {
        type: { at: 0, type: "u16be" },
        length: { at: 2, type: "u16be", readonly: true },
        data: { type: "bytes", onPlace: "tls_vector" },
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

type HelloFields = FieldsOf<typeof tls, "ClientHello", typeof types>
type VectorFields = FieldsOf<typeof tls, "Opaque" | "Extensions" | "Extension">

/** What `tls` needs of its environment, besides the standard types */
export const tlsEnvironment = {
  types,
  hooks: {
    tls_cipher_suites: ({ legacy_session_id }: HelloFields): { at: number } => ({
      at: legacy_session_id.end,
    }),
    tls_compression_methods: ({ cipher_suites }: HelloFields): { at: number } => ({
      at: cipher_suites.end,
    }),
    /** They fill the message */
    tls_extensions: ({
      length,
      legacy_compression_methods,
    }: HelloFields): { at: number; to: number } => ({
      at: legacy_compression_methods.end,
      to: length.end + length.value,
    }),
    tls_message_size: ({ length }: HelloFields): number => length.end + length.value,

    /** What RFC 8446 calls a vector: a length in bytes, and then as many */
    tls_vector: ({ length }: VectorFields): { at: number; size: number } => ({
      at: length.end,
      size: length.value,
    }),
    /** The same, of 2 bytes each */
    tls_vector_of_u16: ({
      length,
    }: FieldsOf<typeof tls, "CipherSuites">): { at: number; length: number } => ({
      at: length.end,
      length: length.value / 2,
    }),
    tls_vector_size: ({ data }: VectorFields | FieldsOf<typeof tls, "CipherSuites">): number =>
      data.end,
  },
}
