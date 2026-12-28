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
    const Extension = struct((e) => {
      const length = e.field(u16)
      return { fields: { type: u16, length, data: e.field(bytes, { size: length }) } }
    })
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
            legacy_session_id: e.field(bytes, { size: session_id_length }),
            cipher_suites_length,
            cipher_suites: e.field(array(u16), { size: cipher_suites_length }),
            compression_methods_length,
            legacy_compression_methods: e.field(bytes, { size: compression_methods_length }),
            extensions_length,
            extensions: e.field(sequence(Extension), { size: extensions_length }),
          },
        }
      },
      {
        init: () => ({ legacy_version: 0x0303 }),
        check: (hello) => ({ legacy_version: hello.legacy_version === 0x0303 }),
      },
    )
    const ClientHello = struct(
      (e) => {
        const length = e.field(u24)
        const body = e.field(Hello, { size: length })
        return {
          fields: { type: u8, length, body },
        }
      },
      { init: () => ({ type: 1 }), check: ({ type }) => ({ type: type === 1 }) },
    )
    return { ClientHello, Hello, Extension }
  },
)
