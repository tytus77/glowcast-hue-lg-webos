'use strict';

/**
 * Capture source abstraction.
 *
 * The genuinely hard, reverse-engineered part — grabbing the on-screen picture
 * on webOS — is already solved by the webosbrew `hyperion-webos` native binary
 * (backends: libvtcapture for webOS 5 / GX, libhalgal/libgm, libdile_vt).
 * Re-implementing that from scratch would duplicate years of work and cannot be
 * tested without the TV, so this app REUSES that binary as its capture engine
 * and consumes its frames locally, then maps them straight to Hue.
 *
 * Two integration modes are planned:
 *   1) 'spawn'  — our service launches the hyperion-webos binary configured to
 *                 stream raw frames to a local UDP/unix socket we listen on.
 *   2) 'extern' — hyperion-webos (or PicCap) runs separately and sends frames
 *                 to our local receiver; we just consume.
 *
 * A FrameSource emits 'frame' events: { data:Buffer, width, height, channels }.
 * The RawUdpSource below is a concrete, testable receiver for raw RGB frames
 * prefixed with a small header; the exact wire format is finalized once we
 * confirm hyperion-webos's local output on the TV.
 */

const dgram = require('dgram');
const { EventEmitter } = require('events');

/**
 * Receives raw frames over UDP. Each datagram: 12-byte header
 *   [0..3]  magic 'HSG0'
 *   [4..5]  width  (uint16 BE)
 *   [6..7]  height (uint16 BE)
 *   [8]     channels (3 or 4)
 *   [9..11] reserved
 * followed by width*height*channels bytes of pixel data (small, downscaled
 * frames only — e.g. 64x36 — which is all an ambilight needs).
 */
class RawUdpSource extends EventEmitter {
  constructor(port = 19445, host = '127.0.0.1') {
    super();
    this.port = port;
    this.host = host;
    this.sock = null;
  }

  start() {
    this.sock = dgram.createSocket('udp4');
    this.sock.on('message', (msg) => {
      const frame = RawUdpSource.parse(msg);
      if (frame) this.emit('frame', frame);
    });
    this.sock.on('error', (e) => this.emit('error', e));
    this.sock.bind(this.port, this.host);
    return this;
  }

  stop() {
    if (this.sock) { this.sock.close(); this.sock = null; }
  }

  static parse(msg) {
    if (msg.length < 12 || msg.toString('ascii', 0, 4) !== 'HSG0') return null;
    const width = msg.readUInt16BE(4);
    const height = msg.readUInt16BE(6);
    const channels = msg[8];
    const need = 12 + width * height * channels;
    if (channels !== 3 && channels !== 4) return null;
    if (msg.length < need) return null;
    return { data: msg.subarray(12, need), width, height, channels };
  }
}

module.exports = { RawUdpSource };
