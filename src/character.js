/*
 * Animation controller for the traveller.
 *
 * Pure logic — no three.js dependency, so it runs in Node tests unchanged.
 *
 * It turns the raw character state (grounded / flying / speed / vertical
 * velocity / energy / bank / altitude) into two blended signals:
 *
 *   - BASE clips (normalized, one-hot-ish, cross-faded): the continuous
 *     locomotion states (idle / walk / run / ascent / glide / dive / freefall).
 *   - MODIFIER clips (0..1, layered on top): transient or directional
 *     impulses (turn, jump anticipation + launch, landing anticipation,
 *     soft/hard landing, bank left/right, soul interaction).
 *
 * Weights are exponentially smoothed toward their targets at per-clip rates,
 * so every transition cross-fades instead of snapping. Because it is momentum
 * aware (speed, vy, bank and the ground/air edges all feed it), the motion is
 * interruptible: a walk that turns into a jump into a glide blends cleanly.
 */

import { clamp, smoothstep } from './noise.js';

/* Frame-rate independent exponential damping toward a target. */
export function damp(current, target, rate, dt) {
  return current + (target - current) * (1 - Math.exp(-rate * dt));
}

/* The full clip list (spec §3). Names are the canonical keys used downstream. */
export const CLIPS = [
  'idle', 'walk', 'run', 'turn',
  'jumpAnticipation', 'jumpLaunch',
  'ascent', 'glide',
  'bankLeft', 'bankRight',
  'dive', 'freefall',
  'landingAnticipation', 'softLand', 'hardLand',
  'soulInteraction'
];

/* Continuous locomotion states — normalized so their weights sum to one. */
export const BASE_CLIPS = ['idle', 'walk', 'run', 'ascent', 'glide', 'dive', 'freefall'];

/* Layered transients / directional impulses — each independent 0..1. */
export const MODIFIER_CLIPS = [
  'turn', 'jumpAnticipation', 'jumpLaunch',
  'bankLeft', 'bankRight',
  'landingAnticipation', 'softLand', 'hardLand',
  'soulInteraction'
];

export class CharacterAnimator {
  constructor() {
    this.weights = {};
    this.targets = {};
    this.modifiers = {};
    for (const c of CLIPS) {
      this.weights[c] = 0;
      this.targets[c] = 0;
      this.modifiers[c] = 0;
    }
    this.weights.idle = 1;
    this.targets.idle = 1;

    // Phase (radians) and its smoothed speed — used by the cyclic clips.
    this.phase = 0;
    this.phaseSpeed = 0;
    this.speedNorm = 0;

    // Ground / air edge tracking.
    this.wasGrounded = true;
    this.airTime = 0;
    this.jumpAge = -1;       // -1 = not in a jump window
    this.landTimer = -1;     // -1 = not recovering from a landing
    this.landImpact = 0;
    this.hardLanding = false;
  }

  /* Pick the dominant base locomotion clip from the raw state. */
  classify(s) {
    if (s.grounded) {
      const gs = s.groundSpeed ?? 0;
      if (gs > 6.4) return 'run';
      if (gs > 0.7) return 'walk';
      return 'idle';
    }
    if (!s.flying) return 'freefall';
    const energy = s.energy ?? 1;
    const vy = s.vy ?? 0;
    if (energy > 0.05 && vy > 1.2) return 'ascent';
    if (s.diving || vy < -4.0) return 'dive';
    return 'glide';
  }

  update(s, dt) {
    dt = clamp(dt, 0, 0.05);
    const grounded = !!s.grounded;
    const flying = !!s.flying;
    const speed = s.speed ?? 0;
    const groundSpeed = s.groundSpeed ?? 0;
    const vy = s.vy ?? 0;
    const bank = s.bank ?? 0;
    const altitude = s.altitude ?? 0;

    // Advance the gait phase only while moving on the ground (mirrors player).
    if (grounded && groundSpeed > 0.35) {
      this.phase += groundSpeed * dt * 2.25;
    }
    this.phaseSpeed = damp(this.phaseSpeed, grounded ? groundSpeed : 0, 8, dt);
    this.speedNorm = clamp(speed / 12, 0, 1.25);

    /* --- Transient ground/air edges ---------------------------------- */
    if (!this.wasGrounded && grounded) {
      // Landing: strength scales with the reported impact.
      this.landImpact = clamp(s.lastLanding ?? Math.min(1, this.airTime * 0.6), 0, 1);
      this.hardLanding = this.landImpact > 0.45;
      this.landTimer = 0;
      this.airTime = 0;
    }
    if (this.wasGrounded && !grounded) {
      this.jumpAge = 0;   // a fresh take-off (jump or step off a ledge)
    }
    if (grounded) {
      this.airTime = 0;
      if (this.jumpAge >= 0) this.jumpAge = -1;
    } else {
      this.airTime += dt;
      if (this.jumpAge >= 0) this.jumpAge += dt;
    }
    this.wasGrounded = grounded;

    /* --- Base weights: one-hot target, cross-faded, renormalized ------ */
    const dominant = this.classify(s);
    for (const c of BASE_CLIPS) {
      this.targets[c] = c === dominant ? 1 : 0;
      this.weights[c] = damp(this.weights[c], this.targets[c], 12, dt);
    }
    // Keep non-base clips' "weights" (legacy field) zeroed for clarity.
    for (const c of MODIFIER_CLIPS) this.weights[c] = 0;
    let sum = 0;
    for (const c of BASE_CLIPS) sum += this.weights[c];
    if (sum > 0.0001) {
      for (const c of BASE_CLIPS) this.weights[c] /= sum;
    }

    /* --- Modifier strengths ------------------------------------------- */
    // Jump anticipation + launch: a tuck-then-extend envelope after take-off.
    let jumpAnticipation = 0;
    let jumpLaunch = 0;
    if (this.jumpAge >= 0) {
      const t = clamp(this.jumpAge / 0.55, 0, 1);
      jumpAnticipation = smoothstep(0, 0.12, t) * (1 - smoothstep(0.12, 0.34, t));
      jumpLaunch = smoothstep(0.05, 0.28, t) * (1 - smoothstep(0.30, 1.0, t));
    }

    // Landing recovery: soft vs hard.
    let softLand = 0;
    let hardLand = 0;
    if (this.landTimer >= 0) {
      this.landTimer += dt;
      const dur = this.hardLanding ? 0.85 : 0.5;
      const t = clamp(this.landTimer / dur, 0, 1);
      const env = (1 - smoothstep(0, 1, t)) * (1 - t * 0.35);
      if (this.hardLanding) hardLand = env * clamp(this.landImpact, 0.5, 1);
      else softLand = env * clamp(0.4 + this.landImpact * 0.6, 0.4, 1);
      if (t >= 1) this.landTimer = -1;
    }

    // Landing anticipation: falling quickly toward the ground.
    const fallSpeed = Math.max(0, -vy);
    const landingAnticipation = (grounded ? 0 : 1) *
      smoothstep(4.5, 1.6, altitude) *
      smoothstep(2.0, 5.0, fallSpeed);

    // Turn (on foot) and bank (in air): directional lean.
    const turn = grounded ? clamp(Math.abs(bank) * 1.6, 0, 1) : 0;
    const bankRight = grounded ? 0 : clamp(bank, 0, 1);
    const bankLeft = grounded ? 0 : clamp(-bank, 0, 1);

    // Soul interaction: optional external reach signal (0..1), documented.
    const soulInteraction = clamp(s.soulInteraction ?? 0, 0, 1);

    const targets = {
      turn,
      jumpAnticipation,
      jumpLaunch,
      bankLeft,
      bankRight,
      landingAnticipation,
      softLand,
      hardLand,
      soulInteraction
    };
    // Per-clip smoothing rates: transients are fast, banking is responsive.
    const rates = {
      turn: 10,
      jumpAnticipation: 26,
      jumpLaunch: 22,
      bankLeft: 14,
      bankRight: 14,
      landingAnticipation: 8,
      softLand: 18,
      hardLand: 16,
      soulInteraction: 6
    };
    for (const c of MODIFIER_CLIPS) {
      this.modifiers[c] = damp(this.modifiers[c], targets[c], rates[c], dt);
      if (this.modifiers[c] < 1e-4) this.modifiers[c] = 0;
    }

    // Expose a combined "landing" and "impact" channel for downstream squash.
    this.landing = Math.max(softLand, hardLand);
    this.impact = this.landImpact;
  }

  w(name) {
    return this.weights[name] ?? 0;
  }
}
