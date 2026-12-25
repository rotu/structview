/**
 * @file A TLS 1.3 ClientHello (RFC 8446, 4.1.2), with the header of the handshake message that it
 *   is. It has four parts in a row that each start with their own length, so a hook goes through
 *   them to find where each is. The library is plain data, and its hook and its own type, which
 *   JSON cannot hold, are beside it. It needs no imports. Bind it to an environment whose `types`
 *   include `tlsTypes`, and whose `hooks` are `tlsHooks`.
 */

/** The format, as data */
export const tls = {
  types: {
    u8: { size: 1 },
    u16be: { size: 2 },
    "tls.u24be": { size: 3 },
    bytes: {},
    ClientHello: {
      type: "struct",
      vars: ["$length", "$cipher_suites_at", "$compression_methods_at", "$extensions_at", "$end"],
      onLayout: "tls_client_hello_parts",
      fields: {
        type: { at: 0, type: "u8", value: 1 },
        length: { at: 1, type: "tls.u24be", value: "$length" },
        legacy_version: { at: 4, type: "u16be", value: 0x0303 },
        random: { at: 6, type: "bytes", size: 32 },
        legacy_session_id: { at: 38, type: "Opaque" },
        cipher_suites: { at: "$cipher_suites_at", type: "CipherSuites" },
        legacy_compression_methods: { at: "$compression_methods_at", type: "Opaque" },
        extensions: { at: "$extensions_at", to: "$end", type: "Extensions" },
      },
    },
    Opaque: {
      type: "struct",
      vars: ["$length"],
      fields: {
        length: { at: 0, type: "u8", value: "$length" },
        data: { at: 1, type: "bytes", size: "$length" },
      },
    },
    CipherSuites: {
      type: "struct",
      vars: ["$size"],
      fields: {
        size: { at: 0, type: "u16be", value: "$size" },
        items: { at: 2, size: "$size", type: "array", of: "u16be" },
      },
    },
    Extensions: {
      type: "struct",
      vars: ["$size"],
      fields: {
        size: { at: 0, type: "u16be", value: "$size" },
        items: { at: 2, size: "$size", type: "array", of: "Extension" },
      },
    },
    Extension: {
      type: "struct",
      vars: ["$length"],
      fields: {
        type: { at: 0, type: "u16be" },
        length: { at: 2, type: "u16be", value: "$length" },
        data: { at: 4, type: "bytes", size: "$length" },
      },
    },
  },
} as const

/** The type that is this format's own */
export const tlsTypes = {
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

/** The hook that `tls` names */
export const tlsHooks = {
  /** Each part starts where the one before it ends, which its length says */
  tls_client_hello_parts(
    vars: { readonly $length: number },
    data: DataView,
  ): {
    $cipher_suites_at: number
    $compression_methods_at: number
    $extensions_at: number
    $end: number
  } {
    const $cipher_suites_at = 38 + 1 + data.getUint8(38)
    const $compression_methods_at = $cipher_suites_at + 2 + data.getUint16($cipher_suites_at)
    const $extensions_at = $compression_methods_at + 1 + data.getUint8($compression_methods_at)
    return { $cipher_suites_at, $compression_methods_at, $extensions_at, $end: 4 + vars.$length }
  },
}
