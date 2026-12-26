/**
 * @file A TLS 1.3 ClientHello (RFC 8446, 4.1.2), with the header of the handshake message that it
 *   is. It ends with four parts in a row that each start with their own size.
 */
import { library } from "#src/library-types.ts"
import { be } from "#src/library-tools.ts"

export const { ClientHello, Extension } = library(
  be,
  ({ struct, basic, array, sequence, prefixed, u8, u16, bytes }) => {
    const u24 = basic({
      size: 3,
      get: (dataView: DataView, at: number): number =>
        dataView.getUint8(at) * 0x10000 + dataView.getUint16(at + 1),
      set(dataView: DataView, at: number, value: number): void {
        dataView.setUint8(at, value >>> 16)
        dataView.setUint16(at + 1, value)
      },
    })
    const opaque = prefixed(u8, bytes)
    const Extension = struct({
      fields: { type: u16({ at: 0 }), data: prefixed(u16, bytes)({ at: 2 }) },
      layout: ({ fields: { data } }) => data,
    })
    const ClientHello = struct({
      fields: {
        type: u8({ at: 0, value: 1 }),
        length: u24({ at: 1 }),
        legacy_version: u16({ at: 4, value: 0x0303 }),
        random: bytes({ at: 6, size: 32 }),
        legacy_session_id: opaque({ at: 38 }),
        cipher_suites: prefixed(u16, array(u16)),
        legacy_compression_methods: opaque,
        extensions: prefixed(u16, sequence(Extension)),
      },
      layout({
        fields: { legacy_session_id, cipher_suites, legacy_compression_methods, extensions },
      }) {
        const suites = cipher_suites.place({ at: legacy_session_id.end })
        const methods = legacy_compression_methods.place({ at: suites.end })
        return extensions.place({ at: methods.end })
      },
      /** What follows it */
      finish: (_hello, message) => ({ length: message.length - 4 }),
    })
    return { ClientHello, Extension }
  },
)
