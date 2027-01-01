'use strict';
var assert = require('assert');
var { sunAltitudeDeg, isDark, isDarkWithOffset, nextEdge, windowTimes } = require('../src/sun');

// Warsaw
var LAT = 52.2297, LON = 21.0122;

function approxDay(dateIso) { return sunAltitudeDeg(new Date(dateIso), LAT, LON); }

// Winter (Jan 1): sunrise ~06:45 UTC, sunset ~14:45 UTC in Warsaw.
assert.ok(approxDay('2027-01-01T12:00:00Z') > 5, 'winter midday: sun should be up');
assert.ok(isDark(new Date('2027-01-01T17:00:00Z'), LAT, LON), 'winter 18:00 local: dark');
assert.ok(isDark(new Date('2027-01-01T02:00:00Z'), LAT, LON), 'night: dark');
assert.ok(!isDark(new Date('2027-01-01T12:00:00Z'), LAT, LON), 'winter midday: not dark');

// Summer (Jun 21): long days, high midday sun.
var summerNoon = approxDay('2027-06-21T10:00:00Z'); // ~12:00 local
assert.ok(summerNoon > 55 && summerNoon < 65, 'summer midday altitude ~60, got ' + summerNoon.toFixed(1));
assert.ok(!isDark(new Date('2027-06-21T18:00:00Z'), LAT, LON), 'summer 20:00 local: still light');
assert.ok(isDark(new Date('2027-06-21T23:30:00Z'), LAT, LON), 'summer 01:30 local: dark');

// Sanity: altitude is continuous & bounded
for (var h = 0; h < 24; h++) {
  var a = sunAltitudeDeg(new Date('2027-03-21T' + String(h).padStart(2, '0') + ':00:00Z'), LAT, LON);
  assert.ok(a >= -90 && a <= 90, 'altitude in range at h=' + h);
}

// ---- offset window (Katowice, winter afternoon just before civil dusk) ----
var KLAT = 50.2649, KLON = 19.0238;
var preDusk = new Date('2027-01-01T14:45:00Z'); // ~15:45 local, still light (before sunset ~15:55)
assert.ok(!isDark(preDusk, KLAT, KLON), 'pre-dusk: not yet dark at 0 offset');
assert.ok(isDarkWithOffset(preDusk, KLAT, KLON, 60), '+60 offset: on earlier -> dark');
assert.ok(!isDarkWithOffset(preDusk, KLAT, KLON, 0), '0 offset: unchanged');
assert.ok(!isDarkWithOffset(preDusk, KLAT, KLON, -60), '-60 offset: on later -> not dark');
// offset 0 equals plain isDark across the day
for (var hh = 0; hh < 24; hh++) {
  var d = new Date('2027-01-01T' + String(hh).padStart(2, '0') + ':00:00Z');
  assert.strictEqual(isDarkWithOffset(d, KLAT, KLON, 0), isDark(d, KLAT, KLON), 'offset 0 == isDark at h=' + hh);
}
// windowTimes: +45 shifts the on-time exactly 45 min earlier than +0
var w0 = windowTimes(preDusk, KLAT, KLON, 0);
var w45 = windowTimes(preDusk, KLAT, KLON, 45);
assert.ok(w0.on && w45.on, 'have dusk times');
assert.strictEqual(Math.round((w0.on - w45.on) / 60000), 45, '+45 on-time is 45 min earlier');
assert.ok(nextEdge(preDusk, KLAT, KLON, true) > preDusk, 'next dusk is after now');

console.log('sun.test.js OK');
