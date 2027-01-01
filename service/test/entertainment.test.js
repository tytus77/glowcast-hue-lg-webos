'use strict';

const assert = require('assert');
const { buildPacket, to16, HEADER_LEN } = require('../src/hue/entertainment');

const UUID = 'abcdef01-2345-6789-abcd-ef0123456789'; // 36 chars

// to16 expands 8-bit to 16-bit correctly
assert.strictEqual(to16(0), 0);
assert.strictEqual(to16(255), 0xffff);
assert.strictEqual(to16(0x12), 0x1212);
assert.strictEqual(to16(300), 0xffff, 'clamps high');
assert.strictEqual(to16(-5), 0, 'clamps low');

// packet header
const pkt = buildPacket(UUID, [[255, 0, 0], [0, 255, 0], [0, 0, 255]]);
assert.strictEqual(pkt.toString('ascii', 0, 9), 'HueStream');
assert.strictEqual(pkt[9], 0x02, 'version major');
assert.strictEqual(pkt[10], 0x00, 'version minor');
assert.strictEqual(pkt[14], 0x00, 'color space RGB');
assert.strictEqual(pkt.toString('ascii', 16, 52), UUID, 'config id');
assert.strictEqual(pkt.length, HEADER_LEN + 3 * 7, 'length = header + 3 channels');

// channel 0 = red
assert.strictEqual(pkt[52], 0, 'channel 0 id');
assert.strictEqual(pkt.readUInt16BE(53), 0xffff, 'ch0 R');
assert.strictEqual(pkt.readUInt16BE(55), 0x0000, 'ch0 G');
assert.strictEqual(pkt.readUInt16BE(57), 0x0000, 'ch0 B');
// channel 1 = green
assert.strictEqual(pkt[59], 1, 'channel 1 id');
assert.strictEqual(pkt.readUInt16BE(60), 0x0000, 'ch1 R');
assert.strictEqual(pkt.readUInt16BE(62), 0xffff, 'ch1 G');
// channel 2 = blue id
assert.strictEqual(pkt[66], 2, 'channel 2 id');
assert.strictEqual(pkt.readUInt16BE(67), 0x0000, 'ch2 R');
assert.strictEqual(pkt.readUInt16BE(69), 0x0000, 'ch2 G');
assert.strictEqual(pkt.readUInt16BE(71), 0xffff, 'ch2 B');

// bad config id rejected
assert.throws(() => buildPacket('short', [[0, 0, 0]]), /36-char/);

console.log('entertainment.test.js OK');
