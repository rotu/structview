/**
 * @file A TLS 1.3 ClientHello (RFC 8446, 4.1.2), with the header of the handshake message that it
 *   is. It ends with four parts in a row that each start with their own size.
 */
import { namespace } from "#src/library.ts"
import { be } from "#src/library-tools.ts"

export const { ClientHello, Extension } = namespace(
  be,
  ({ struct, basic, array, sequence, sized, u8, u16, bytes }) => {
    const u24 = basic({
      size: 3,
      get: (dataView: DataView, at: number): number =>
        dataView.getUint8(at) * 0x10000 + dataView.getUint16(at + 1),
      set(dataView: DataView, at: number, value: number): void {
        dataView.setUint8(at, value >>> 16)
        dataView.setUint16(at + 1, value)
      },
    })
    const opaque = sized(u8, bytes)
    const Extension = struct(() => ({ fields: { type: u16, data: sized(u16, bytes) } }))
    const ClientHello = struct(
      (e) => ({
        fields: {
          type: e.field(u8, { value: 1 }),
          length: u24,
          legacy_version: e.field(u16, { value: 0x0303 }),
          random: e.field(bytes, { size: 32 }),
          legacy_session_id: opaque,
          cipher_suites: sized(u16, array(u16)),
          legacy_compression_methods: opaque,
          extensions: sized(u16, sequence(Extension)),
        },
      }),
      {
        /** What follows it */
        finish: (_hello, message) => ({ length: message.length - 4 }),
      },
    )
    return { ClientHello, Extension }
  },
)
