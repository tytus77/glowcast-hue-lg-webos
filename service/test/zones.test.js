'use strict';

const assert = require('assert');
const { regionsFromPositions, averageRegion, frameToChannels } = require('../src/pipeline/zones');
const { Smoother } = require('../src/pipeline/smooth');

// regions from positions: left (x=-1) centres near 0, right (x=1) near 1
const regions = regionsFromPositions([{ x: -1, y: 0 }, { x: 1, y: 0 }]);
assert.ok(regions[0].x1 <= 0.3, 'left strip near left edge');
assert.ok(regions[1].x0 >= 0.7, 'right strip near right edge');

// Build a 4x2 RGB frame: left half red, right half blue
const W = 4, H = 2, C = 3;
const frame = Buffer.alloc(W * H * C);
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * C;
    if (x < 2) { frame[i] = 255; } else { frame[i + 2] = 255; }
  }
}
// left region -> red
const left = averageRegion(frame, W, H, C, { x0: 0, y0: 0, x1: 0.5, y1: 1 }, 1);
assert.deepStrictEqual(left, [255, 0, 0], 'left avg red');
const right = averageRegion(frame, W, H, C, { x0: 0.5, y0: 0, x1: 1, y1: 1 }, 1);
assert.deepStrictEqual(right, [0, 0, 255], 'right avg blue');

// frameToChannels returns one color per region
const cols = frameToChannels(frame, W, H, C, [{ x0: 0, y0: 0, x1: 0.5, y1: 1 }, { x0: 0.5, y0: 0, x1: 1, y1: 1 }], 1);
assert.strictEqual(cols.length, 2);
assert.deepStrictEqual(cols[0], [255, 0, 0]);
assert.deepStrictEqual(cols[1], [0, 0, 255]);

// empty region -> black, no crash
assert.deepStrictEqual(averageRegion(frame, W, H, C, { x0: 0.5, y0: 0, x1: 0.5, y1: 0 }, 1), [0, 0, 0]);

// smoother: first step returns target; converges toward target
const s = new Smoother(0.5);
assert.deepStrictEqual(s.step([[100, 100, 100]]), [[100, 100, 100]], 'first = target');
const out = s.step([[0, 0, 0]]);
assert.ok(out[0][0] > 0 && out[0][0] < 100, 'eases toward 0');

console.log('zones.test.js OK');
