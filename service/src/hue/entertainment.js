'use strict';

/**
 * Philips Hue Entertainment API v2 — streaming packet encoder.
 *
 * Wire format of a single UDP datagram sent to the bridge on port 2100 over
 * a DTLS-PSK connection ("HueStream" protocol, version 2.0):
 *
 *   Offset  Size  Field
 *   0       9     ASCII "HueStream"
 *   9       1     protocol version major = 0x02
 *   10      1     protocol version minor = 0x00
 *   11      1     sequence id (ignored by bridge; we send 0x00)
 *   12      2     reserved (0x00 0x00)
 *   14      1     color space: 0x00 = RGB, 0x01 = XY+brightness
 *   15      1     reserved (0x00)
 *   16      36    entertainment configuration id (ASCII uuid string)
 *   52..          per channel, 7 bytes each:
 *                   1  channel id (0..N-1)
 *                   2  R as uint16 big-endian
 *                   2  G as uint16 big-endian
 *                   2  B as uint16 big-endian
 *
 * 16-bit channels: an 8-bit value v maps to (v << 8) | v so that 0xFF -> 0xFFFF.
 *
 * Reference: Philips Hue Entertainment API documentation (developers.meethue.com).
 * NOTE: byte layout is implemented to spec; confirm against live bridge on the TV.
 */

const HEADER_LEN = 52;
const PER_CHANNEL_LEN = 7;
const COLOR_SPACE_RGB = 0x00;

function to16(v8) {
  const v = v8 < 0 ? 0 : v8 > 255 ? 255 : v8 | 0;
  return (v << 8) | v;
}

/**
 * Build a HueStream v2 datagram.
 * @param {string} configId  entertainment configuration id (36-char uuid)
 * @param {Array<[number,number,number]>} channels  RGB per channel, index = channel id
 * @param {object} [opts]
 * @param {number} [opts.sequence=0]
 * @returns {Buffer}
 */
function buildPacket(configId, channels, opts = {}) {
  if (typeof configId !== 'string' || configId.length !== 36) {
    throw new Error(`configId must be a 36-char uuid string, got length ${configId && configId.length}`);
  }
  if (!Array.isArray(channels)) {
    throw new Error('channels must be an array of [r,g,b]');
  }
  const buf = Buffer.alloc(HEADER_LEN + channels.length * PER_CHANNEL_LEN);

  buf.write('HueStream', 0, 'ascii'); // 0..8
  buf[9] = 0x02;                       // version major
  buf[10] = 0x00;                      // version minor
  buf[11] = (opts.sequence || 0) & 0xff;
  // 12,13 reserved already 0
  buf[14] = COLOR_SPACE_RGB;
  // 15 reserved already 0
  buf.write(configId, 16, 'ascii');    // 16..51

  let off = HEADER_LEN;
  for (let i = 0; i < channels.length; i++) {
    const c = channels[i] || [0, 0, 0];
    buf[off] = i & 0xff;
    buf.writeUInt16BE(to16(c[0]), off + 1);
    buf.writeUInt16BE(to16(c[1]), off + 3);
    buf.writeUInt16BE(to16(c[2]), off + 5);
    off += PER_CHANNEL_LEN;
  }
  return buf;
}

module.exports = { buildPacket, to16, HEADER_LEN, PER_CHANNEL_LEN };
