/**
 * @file A TLS 1.3 ClientHello (RFC 8446, 4.1.2), with the header of the handshake message that it
 *   is. It ends with four parts in a row that each have their own size before them.
 */
import { namespace } from "#src/library.ts"
import { be } from "#src/library-tools.ts"

export const { ClientHello, Hello, Extension } = namespace(
  be,
  ({ struct, basic, array, sequence, u8, u16, bytes }) => {
    const u24 = basic({
      size: 3,
      get: (dataView: DataView, at: number): number =>
        dataView.getUint8(at) * 0x10000 + dataView.getUint16(at + 1),
      set: (dataView: DataView, at: number, value: number): void => {
        dataView.setUint8(at, value >>> 16)
        dataView.setUint16(at + 1, value)
      },
    })
    const Extension = struct(
      (e) => {
        const length = e.field(u16)
        return { fields: { type: u16, length, ...e.par({ size: length }, { data: bytes }) } }
      },
      { init: ({ data = new Uint8Array() }) => ({ length: data.length }) },
    )
    /** What the message holds */
    const Hello = struct(
      (e) => {
        const session_id_length = e.field(u8)
        const cipher_suites_length = e.field(u16)
        const compression_methods_length = e.field(u8)
        const extensions_length = e.field(u16)
        return {
          fields: {
            legacy_version: u16,
            random: e.field(bytes, { size: 32 }),
            session_id_length,
            ...e.par({ size: session_id_length }, { legacy_session_id: bytes }),
            cipher_suites_length,
            ...e.par({ size: cipher_suites_length }, { cipher_suites: array(u16) }),
            compression_methods_length,
            ...e.par({ size: compression_methods_length }, { legacy_compression_methods: bytes }),
            extensions_length,
            ...e.par({ size: extensions_length }, { extensions: sequence(Extension) }),
          },
        }
      },
      {
        init: ({
          legacy_session_id = new Uint8Array(),
          cipher_suites = [],
          legacy_compression_methods = new Uint8Array(),
          extensions = [],
        }) => ({
          legacy_version: 0x0303,
          session_id_length: legacy_session_id.length,
          cipher_suites_length: 2 * cipher_suites.length,
          compression_methods_length: legacy_compression_methods.length,
          extensions_length: [...extensions].reduce(
            (sum, each) => sum + Extension.encode(each).length,
            0,
          ),
        }),
        check: (hello) => ({ legacy_version: hello.legacy_version === 0x0303 }),
      },
    )
    const ClientHello = struct(
      (e) => {
        const length = e.field(u24)
        return {
          fields: { type: u8, length, ...e.par({ size: length }, { body: Hello }) },
        }
      },
      {
        init: ({ body = {} }) => ({ type: 1, length: Hello.encode(body).length }),
        check: ({ type }) => ({ type: type === 1 }),
      },
    )
    return { ClientHello, Hello, Extension }
  },
)
