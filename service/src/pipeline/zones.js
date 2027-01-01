'use strict';

/**
 * Frame -> per-channel RGB mapping.
 *
 * Hue Entertainment v2 channels each carry a position {x,y} in [-1..1]
 * (x: left..right, y: back..front; we use x and treat y as depth we ignore).
 * For an ambilight we sample a rectangular region of the captured frame near
 * each channel's horizontal position and average its pixels.
 *
 * Default (zero-config) behaviour: build the sampling regions automatically
 * from the channel positions reported by the bridge, so the user does not have
 * to lay anything out by hand. A channel at x maps to a vertical strip centred
 * at (x+1)/2 of the frame width; channels in the upper half (y<0) also bias
 * toward the top edge. This keeps setup to zero steps while staying reasonable.
 */

function clamp01(v) { return v < 0 ? 0 : v > 1 ? 1 : v; }

/**
 * Build sampling regions (normalized x0,y0,x1,y1) from channel positions.
 * @param {Array<{x:number,y:number}>} positions
 * @param {object} [opts]
 * @param {number} [opts.stripW=0.18] width of each sampled strip (fraction)
 * @param {number} [opts.edge=0.5] vertical height of the sampled band (fraction)
 */
function regionsFromPositions(positions, opts = {}) {
  const stripW = opts.stripW != null ? opts.stripW : 0.18;
  const edge = opts.edge != null ? opts.edge : 0.5;
  return positions.map((p) => {
    const cx = clamp01((p.x + 1) / 2);
    const x0 = clamp01(cx - stripW / 2);
    const x1 = clamp01(cx + stripW / 2);
    // y<0 = upper area -> sample top band; y>=0 -> sample a centred/lower band
    const top = p.y < 0;
    const y0 = top ? 0 : clamp01(1 - edge);
    const y1 = top ? edge : 1;
    return { x0, y0, x1, y1 };
  });
}

/**
 * Average a frame region.
 * @param {Buffer|Uint8Array} data pixel data
 * @param {number} width
 * @param {number} height
 * @param {number} channels 3 (RGB) or 4 (RGBA/BGRA — order handled by caller)
 * @param {{x0,y0,x1,y1}} region normalized [0..1]
 * @param {number} [step=4] pixel stride for speed (sample every Nth pixel)
 * @returns {[number,number,number]} averaged RGB 0..255
 */
function averageRegion(data, width, height, channels, region, step = 4) {
  const px0 = Math.max(0, Math.floor(region.x0 * width));
  const px1 = Math.min(width, Math.ceil(region.x1 * width));
  const py0 = Math.max(0, Math.floor(region.y0 * height));
  const py1 = Math.min(height, Math.ceil(region.y1 * height));
  let r = 0, g = 0, b = 0, n = 0;
  for (let y = py0; y < py1; y += step) {
    for (let x = px0; x < px1; x += step) {
      const i = (y * width + x) * channels;
      r += data[i];
      g += data[i + 1];
      b += data[i + 2];
      n++;
    }
  }
  if (n === 0) return [0, 0, 0];
  return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
}

/**
 * Map a whole frame to per-channel RGB using precomputed regions.
 */
function frameToChannels(data, width, height, channels, regions, step = 4) {
  return regions.map((reg) => averageRegion(data, width, height, channels, reg, step));
}

module.exports = { regionsFromPositions, averageRegion, frameToChannels, clamp01 };
