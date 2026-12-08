/**
 * @file Internal: shared slabs, so that many small copies (decoded frames, records) share one
 *   ArrayBuffer rather than each having its own. Making an ArrayBuffer costs far more than copying
 *   a small piece into one. Not re-exported from mod.ts.
 */

const SLAB_BYTE_LENGTH = 64 * 1024

/**
 * Hands out pieces of shared slabs: one ArrayBuffer for many small frames. A piece stays valid; a
 * full slab is left to the frames in it, and a new one started.
 */
export class Slab {
  #buffer = new Uint8Array(0)
  #used = 0

  /** A new piece of `byteLength` bytes */
  take(byteLength: number): Uint8Array {
    if (byteLength > SLAB_BYTE_LENGTH / 4) return new Uint8Array(byteLength)
    if (this.#used + byteLength > this.#buffer.byteLength) {
      this.#buffer = new Uint8Array(SLAB_BYTE_LENGTH)
      this.#used = 0
    }
    const piece = this.#buffer.subarray(this.#used, this.#used + byteLength)
    this.#used += byteLength
    return piece
  }

  /** Give back the end of the piece taken last: it used only `used` of its bytes */
  shrinkLast(piece: Uint8Array, used: number): Uint8Array {
    if (
      piece.buffer === this.#buffer.buffer &&
      piece.byteOffset + piece.byteLength === this.#used
    ) {
      this.#used -= piece.byteLength - used
    }
    return piece.subarray(0, used)
  }
}
