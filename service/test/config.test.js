'use strict';

const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = path.join(os.tmpdir(), 'hsg-cfg-' + process.pid + '.cfg');
process.env.HSG_CONFIG_TXT = tmp;
const { writeNativeConfig } = require('../src/main');
const { regionsFromPositions } = require('../src/pipeline/zones');

const positions = [{ id: 0, x: -1, y: 0 }, { id: 1, x: 1, y: 0 }, { id: 2, x: 0, y: -1 }];
const regions = regionsFromPositions(positions);
writeNativeConfig({ host: '10.0.0.5', appKey: 'KEY', clientKey: 'deadbeef', configId: 'id-'.repeat(12).slice(0, 36), fps: 50, alpha: 0.3, captureStep: 2 }, positions, regions);

const txt = fs.readFileSync(tmp, 'utf8');
assert.ok(txt.includes('HOST=10.0.0.5'));
assert.ok(txt.includes('IDENTITY=KEY'));
assert.ok(txt.includes('PSKHEX=deadbeef'));
assert.ok(/CONFIGID=.{36}\n/.test(txt), 'configid 36 chars');
assert.ok(txt.includes('CHANNELS=3'));
const chLines = txt.trim().split('\n').filter((l) => /^\d+ /.test(l));
assert.strictEqual(chLines.length, 3, 'three channel lines');
// each channel line: id x0 y0 x1 y1
chLines.forEach((l) => assert.ok(l.split(' ').length === 5, 'channel line has 5 fields'));
assert.ok(chLines[0].startsWith('0 '), 'channel id 0 first');
assert.ok(chLines[1].startsWith('1 '));
fs.unlinkSync(tmp);
console.log('config.test.js OK');
