'use strict';

/**
 * Offline solar-position helper — no network, no light sensor.
 *
 * Computes the sun's altitude above the horizon for a given instant and
 * location, so the app can tell whether the sun has set. The default threshold
 * is sunset itself — the sun's upper limb at the horizon, i.e. geometric centre
 * at -0.833° (34' atmospheric refraction + 16' solar semidiameter). Sunset is
 * when the room starts to dim, so most people need no manual correction; the
 * app's ± offset shifts it earlier/later (and mirrors at sunrise).
 *
 * Low-precision algorithm (NOAA / Astronomical Almanac "approximate" sun),
 * accurate to well under 1° — far more than enough to decide day vs night.
 */

var RAD = Math.PI / 180;
var DARK_ALT_DEG = -0.833; // sunset: sun's upper limb at the horizon

function norm360(x) { x = x % 360; return x < 0 ? x + 360 : x; }

/**
 * Sun altitude in degrees for a JS Date (UTC-based) at lat/lon (degrees,
 * east-positive longitude).
 */
function sunAltitudeDeg(date, latDeg, lonDeg) {
  // Julian day from the UTC epoch (tz-independent).
  var JD = date.getTime() / 86400000 + 2440587.5;
  var n = JD - 2451545.0; // days since J2000.0

  var L = norm360(280.460 + 0.9856474 * n);      // mean longitude
  var g = norm360(357.528 + 0.9856003 * n);      // mean anomaly
  var lambda = norm360(L + 1.915 * Math.sin(g * RAD) + 0.020 * Math.sin(2 * g * RAD)); // ecliptic long.
  var eps = 23.439 - 0.0000004 * n;              // obliquity of the ecliptic

  var sinLambda = Math.sin(lambda * RAD);
  var delta = Math.asin(Math.sin(eps * RAD) * sinLambda) / RAD; // declination (deg)
  var alpha = Math.atan2(Math.cos(eps * RAD) * sinLambda, Math.cos(lambda * RAD)) / RAD; // right ascension (deg)

  var GMST = norm360(280.46061837 + 360.98564736629 * n); // Greenwich mean sidereal time (deg)
  var LST = norm360(GMST + lonDeg);                        // local sidereal time
  var H = LST - alpha;                                     // hour angle
  H = ((H + 540) % 360) - 180;                             // normalize to -180..180

  var alt = Math.asin(
    Math.sin(latDeg * RAD) * Math.sin(delta * RAD) +
    Math.cos(latDeg * RAD) * Math.cos(delta * RAD) * Math.cos(H * RAD)
  ) / RAD;
  return alt;
}

/** True if it is dark outside (sun below the civil-twilight threshold). */
function isDark(date, latDeg, lonDeg) {
  return sunAltitudeDeg(date || new Date(), latDeg, lonDeg) < DARK_ALT_DEG;
}

/**
 * Offset-aware "should the lights be on" test.
 *
 * offsetMin shifts the dark window symmetrically: a POSITIVE value makes the
 * lights come on earlier in the evening AND stay on later in the morning (the
 * "on" window = [dusk - offset, dawn + offset]); a NEGATIVE value narrows it
 * (on later, off earlier). offsetMin 0 = exactly civil twilight, unchanged.
 *
 * Implemented by probing the plain isDark() check at now±|offset|, which keeps
 * the decision consistent across midnight without any date bookkeeping.
 */
function isDarkWithOffset(date, latDeg, lonDeg, offsetMin) {
  date = date || new Date();
  offsetMin = offsetMin || 0;
  var ms = Math.abs(offsetMin) * 60000;
  var ahead = isDark(new Date(date.getTime() + ms), latDeg, lonDeg);
  var behind = isDark(new Date(date.getTime() - ms), latDeg, lonDeg);
  return offsetMin >= 0 ? (ahead || behind) : (ahead && behind);
}

/**
 * Find the next instant after `start` when darkness begins (wantDark=true, i.e.
 * dusk) or ends (wantDark=false, i.e. dawn). Returns a Date, or null if there
 * is no such transition within 24h (polar day/night). Coarse 5-min scan then a
 * binary-search refine to ~1s.
 */
function nextEdge(start, latDeg, lonDeg, wantDark) {
  start = start || new Date();
  var step = 5 * 60000;
  var prev = isDark(start, latDeg, lonDeg);
  for (var t = step; t <= 24 * 3600000; t += step) {
    var hi = new Date(start.getTime() + t);
    var cur = isDark(hi, latDeg, lonDeg);
    if (cur !== prev && cur === wantDark) {
      var lo = new Date(hi.getTime() - step);
      for (var i = 0; i < 20; i++) {
        var mid = new Date((lo.getTime() + hi.getTime()) / 2);
        if (isDark(mid, latDeg, lonDeg) === wantDark) hi = mid; else lo = mid;
      }
      return hi;
    }
    prev = cur;
  }
  return null;
}

/**
 * Upcoming lights-on and lights-off instants given the offset, for display.
 * on  = next dusk - offset;  off = next dawn + offset.
 * Either can be null (polar day/night).
 */
function windowTimes(date, latDeg, lonDeg, offsetMin) {
  date = date || new Date();
  offsetMin = offsetMin || 0;
  var dusk = nextEdge(date, latDeg, lonDeg, true);
  var dawn = nextEdge(date, latDeg, lonDeg, false);
  return {
    on: dusk ? new Date(dusk.getTime() - offsetMin * 60000) : null,
    off: dawn ? new Date(dawn.getTime() + offsetMin * 60000) : null
  };
}

module.exports = { sunAltitudeDeg, isDark, isDarkWithOffset, nextEdge, windowTimes, DARK_ALT_DEG };
