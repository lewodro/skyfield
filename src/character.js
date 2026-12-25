/*
 * Animation state machine for the traveller.
 *
 * Pure logic — no three.js dependency, so it can run in Node tests unchanged.
 * It turns the raw character state (grounded / flying / speed / vertical
 * velocity / energy / updraft) into a normalized set of smoothed pose
 * weights plus a transient "land" channel. Poses are blended downstream as a
 * weighted sum of those weights, and because the weights are exponentially
 * smoothed toward a one-hot target they cross-fade instead of snapping.
 */

import { clamp, smoothstep } from './noise.js';

export const STATES = [
  'idle', 'walk', 'run', 'jump', 'fall',
  'glide', 'climb', 'dive', 'stall'
];

/* Frame-rate independent exponential damping toward a target. */
export function damp(current, target, rate, dt) {
  return current + (target - current) * (1 - Math.exp(-rate * dt));
}

export class CharacterStateMachine {
  constructor() {
    this.weights = {};
    this.targets = {};
    for (const s of STATES) {
      this.weights[s] = 0;
      this.targets[s] = 0;
    }
    this.weights.idle = 1;
    this.dominant = 'idle';

    // Transient landing channel (not part of the normalized set).
    this.land = 0;       // 0..1 compression amount
    this.impact = 0;     // peak impact strength, decays over recovery
    this.airTime = 0;    // seconds spent airborne (our own tracking)
    this.wasGrounded = true;
    this.landTimer = 0;
    this.landDuration = 0.45;
  }

  /*
   * Pick the logical pose state. Mirrors game.js _stateLabel ordering so the
   * HUD label and the avatar agree, but tolerates any missing optional field.
   */
  classify(s) {
    if (s.grounded) {
      const gs = s.groundSpeed ?? 0;
      if (gs > 6.4) return 'run';
      if (gs > 0.7) return 'walk';
      return 'idle';
    }
    if (!s.flying) {
      return (s.vy ?? 0) >= 0 ? 'jump' : 'fall';
    }
    if ((s.energy ?? 1) <= 0.05) {
      return (s.vy ?? 0) < -4 ? 'dive' : 'stall';
    }
    if ((s.vy ?? 0) > 1.2) return 'climb';
    if ((s.vy ?? 0) < -4.5) return 'dive';
    return 'glide';
  }

  update(s, dt) {
    dt = clamp(dt, 0, 0.05);
    const grounded = !!s.grounded;

    // Detect the airborne -> grounded edge and trigger the land channel.
    if (!this.wasGrounded && grounded) {
      this.impact = clamp(s.lastLanding ?? Math.min(1, this.airTime * 0.6), 0, 1);
      this.land = this.impact;
      this.landTimer = 0;
      this.airTime = 0;
    }
    if (grounded) {
      this.airTime = 0;
    } else {
      this.airTime += dt;
    }
    this.wasGrounded = grounded;

    // Decay the landing compression over a short recovery window.
    if (this.land > 0.0001 || this.landTimer < this.landDuration) {
      this.landTimer += dt;
      const t = clamp(this.landTimer / this.landDuration, 0, 1);
      this.land = this.impact * (1 - smoothstep(0, 1, t)) * (1 - t * 0.5);
    } else {
      this.land = 0;
    }

    this.dominant = this.classify(s);

    // Smooth one-hot targets into cross-fading weights, then renormalize.
    for (const st of STATES) {
      this.targets[st] = st === this.dominant ? 1 : 0;
      this.weights[st] = damp(this.weights[st], this.targets[st], 14, dt);
    }
    let sum = 0;
    for (const st of STATES) sum += this.weights[st];
    if (sum > 0.0001) {
      for (const st of STATES) this.weights[st] /= sum;
    }
  }

  /* Smoothed weight for a named state. */
  w(name) {
    return this.weights[name] ?? 0;
  }
}
