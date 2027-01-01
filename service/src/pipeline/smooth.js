'use strict';

/**
 * Temporal smoothing to avoid flicker. Exponential moving average per channel.
 * alpha in (0..1]: higher = snappier, lower = smoother. 0.3 ~ 150ms feel at 60fps.
 */
class Smoother {
  constructor(alpha = 0.3) {
    this.alpha = alpha;
    this.state = null; // Array<[r,g,b]>
  }

  reset() { this.state = null; }

  /** @param {Array<[number,number,number]>} target */
  step(target) {
    if (!this.state || this.state.length !== target.length) {
      this.state = target.map((c) => [c[0], c[1], c[2]]);
      return this.state.map((c) => [Math.round(c[0]), Math.round(c[1]), Math.round(c[2])]);
    }
    const a = this.alpha;
    for (let i = 0; i < target.length; i++) {
      const s = this.state[i];
      const t = target[i];
      s[0] += (t[0] - s[0]) * a;
      s[1] += (t[1] - s[1]) * a;
      s[2] += (t[2] - s[2]) * a;
    }
    return this.state.map((c) => [Math.round(c[0]), Math.round(c[1]), Math.round(c[2])]);
  }
}

module.exports = { Smoother };
