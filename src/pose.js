/*
 * Pose library + blender for the traveller's skeleton.
 *
 * Pure logic — no three.js dependency, so the poses and the blend math can be
 * exercised in Node tests unchanged. It maps the animation controller's clip
 * weights (character.js) onto per-bone Euler rotations.
 *
 * Conventions (body-local space, feet at y=0, forward = +Z):
 *   - spine/chest/neck rx  : positive leans forward (bows)
 *   - head rx              : positive nods down
 *   - shoulder/arm rx      : negative swings the arm forward/up, positive back
 *   - shoulder/arm rz      : negative spreads the LEFT arm out, positive RIGHT
 *   - thigh/hip rx         : negative swings the leg forward, positive back
 *   - shin rx              : positive bends the knee (foot moves back)
 *   - foot rx              : negative = toes up, positive = toes down (plant)
 */

export const BONE_ORDER = [
  'root', 'hips', 'spine', 'chest', 'neck', 'head', 'hood',
  'shoulderL', 'upperArmL', 'foreArmL', 'handL',
  'shoulderR', 'upperArmR', 'foreArmR', 'handR',
  'thighL', 'shinL', 'footL',
  'thighR', 'shinR', 'footR',
  'capeL', 'capeTop', 'capeR'
];

export const BONE = {};
for (let i = 0; i < BONE_ORDER.length; i++) BONE[BONE_ORDER[i]] = i;
export const BONE_COUNT = BONE_ORDER.length;

const TWO_PI = Math.PI * 2;
const N = BONE_COUNT;

function set(out, b, x, y, z) {
  const i = b * 3;
  out[i] = x; out[i + 1] = y; out[i + 2] = z;
}
/* ------------------------------------------------------------------------- */
/* Cyclic gait (shared by walk and run)                                       */
/* ------------------------------------------------------------------------- */

function gait(out, ctx, amp) {
  const base = ctx.phase / TWO_PI;
  const A = amp;                       // hip pitch amplitude
  const kneeMax = 0.6 + amp * 1.4;     // peak knee lift
  const kneeBase = 0.08;
  const armA = 0.55 + amp * 0.6;       // arm swing amplitude
  const torsoTwist = 0.05 + amp * 0.08;

  for (const side of [-1, 1]) {
    const legPhase = base + (side < 0 ? 0.5 : 0.0);
    const hipPitch = Math.sin(TWO_PI * legPhase) * A;
    const lift = Math.max(0, Math.sin(TWO_PI * (legPhase - 0.25)));
    const kneeBend = kneeBase + lift * kneeMax;

    const thigh = side < 0 ? BONE.thighL : BONE.thighR;
    const shin = side < 0 ? BONE.shinL : BONE.shinR;
    const foot = side < 0 ? BONE.footL : BONE.footR;
    const shoulder = side < 0 ? BONE.shoulderL : BONE.shoulderR;
    const elbow = side < 0 ? BONE.foreArmL : BONE.foreArmR;

    set(out, thigh, -hipPitch, 0, side * 0.015);
    set(out, shin, kneeBend, 0, 0);
    set(out, foot, -lift * kneeMax * 0.32, 0, 0);

    // Arms swing opposite the same-side leg.
    const armPhase = legPhase + 0.5;
    const armSwing = Math.sin(TWO_PI * armPhase) * armA;
    set(out, shoulder, -armSwing, 0, side * 0.05);
    set(out, elbow, 0.32 + Math.max(0, Math.sin(TWO_PI * armPhase + 0.5)) * 0.4, 0, 0);
  }

  // Torso counter-rotation: shoulders twist opposite the hips.
  set(out, BONE.hips, 0, Math.sin(ctx.phase) * torsoTwist, Math.sin(ctx.phase) * 0.03);
  set(out, BONE.chest, 0, -Math.sin(ctx.phase) * torsoTwist, 0);
  set(out, BONE.head, 0, Math.sin(ctx.phase) * torsoTwist * 0.4, 0);
}

/* ------------------------------------------------------------------------- */
/* Clip poses                                                                */
/* ------------------------------------------------------------------------- */

const CLIP_POSE = {
  /* Relaxed idle: soft knees, arms at sides, gentle life. */
  idle(out, ctx) {
    const breathe = Math.sin(ctx.time * 1.7) * 0.012;
    set(out, BONE.spine, -0.04 + breathe * 0.5, 0, 0);
    set(out, BONE.chest, 0.03, 0, 0);
    set(out, BONE.head, 0.02, 0, 0);
    set(out, BONE.shinL, 0.06, 0, 0);
    set(out, BONE.shinR, 0.06, 0, 0);
    set(out, BONE.shoulderL, 0.02, 0, -0.05);
    set(out, BONE.shoulderR, 0.02, 0, 0.05);
    set(out, BONE.foreArmL, 0.16, 0, 0);
    set(out, BONE.foreArmR, 0.16, 0, 0);
  },

  walk(out, ctx) { gait(out, ctx, 0.42); },
  run(out, ctx) {
    gait(out, ctx, 0.78);
    set(out, BONE.spine, 0.16, 0, 0);
    set(out, BONE.head, -0.03, 0, 0);
  },

  /* Powered ascent: wings spread, rhythmic beat, body reaching up. */
  ascent(out, ctx) {
    const beat = Math.sin(ctx.time * 3.1) * 0.32;
    const beat2 = Math.sin(ctx.time * 1.55) * 0.12;
    set(out, BONE.spine, -0.18, 0, 0);
    set(out, BONE.chest, -0.06, 0, 0);
    set(out, BONE.neck, -0.05, 0, 0);
    set(out, BONE.head, -0.12, 0, 0);
    set(out, BONE.shoulderL, -0.9 + beat, 0, -0.7);
    set(out, BONE.shoulderR, -0.9 + beat, 0, 0.7);
    set(out, BONE.foreArmL, 0.35, 0, 0);
    set(out, BONE.foreArmR, 0.35, 0, 0);
    set(out, BONE.thighL, 0.25, 0, -0.12);
    set(out, BONE.thighR, 0.25, 0, 0.12);
    set(out, BONE.shinL, 0.5 + beat2, 0, 0);
    set(out, BONE.shinR, 0.5 + beat2, 0, 0);
  },

  /* Horizontal glide: body extends into travel, arms become wings. */
  glide(out, ctx) {
    const s = ctx.speedNorm;              // 0..1.25
    const sweep = 1.35 + s * 0.25;        // how far the wings spread
    const back = 0.25 + s * 0.45;         // sweep-back grows with speed
    const lean = 0.22 + s * 0.38;
    set(out, BONE.spine, lean, 0, 0);
    set(out, BONE.chest, 0.1, 0, 0);
    set(out, BONE.neck, 0.12, 0, 0);
    set(out, BONE.head, -0.22, 0, 0);
    set(out, BONE.shoulderL, back, 0, -sweep);
    set(out, BONE.shoulderR, back, 0, sweep);
    set(out, BONE.foreArmL, 0.22, 0, 0);
    set(out, BONE.foreArmR, 0.22, 0, 0);
    set(out, BONE.thighL, 0.4, 0, -0.06);
    set(out, BONE.thighR, 0.4, 0, 0.06);
    set(out, BONE.shinL, 0.42, 0, 0);
    set(out, BONE.shinR, 0.42, 0, 0);
    set(out, BONE.footL, 0.35, 0, 0);
    set(out, BONE.footR, 0.35, 0, 0);
  },

  /* Dive: streamlined, arms swept back, legs straight, nose down. */
  dive(out, ctx) {
    set(out, BONE.spine, 0.85, 0, 0);
    set(out, BONE.chest, 0.2, 0, 0);
    set(out, BONE.neck, 0.3, 0, 0);
    set(out, BONE.head, 0.35, 0, 0);
    set(out, BONE.shoulderL, 1.55, 0, -0.25);
    set(out, BONE.shoulderR, 1.55, 0, 0.25);
    set(out, BONE.foreArmL, 0.75, 0, 0);
    set(out, BONE.foreArmR, 0.75, 0, 0);
    set(out, BONE.thighL, 0.15, 0, -0.03);
    set(out, BONE.thighR, 0.15, 0, 0.03);
    set(out, BONE.shinL, 0.05, 0, 0);
    set(out, BONE.shinR, 0.05, 0, 0);
    set(out, BONE.footL, -0.4, 0, 0);
    set(out, BONE.footR, -0.4, 0, 0);
  },

  /* Freefall: skydiver spread, knees soft. */
  freefall(out, ctx) {
    set(out, BONE.spine, -0.08, 0, 0);
    set(out, BONE.head, -0.18, 0, 0);
    set(out, BONE.shoulderL, -1.25, 0, -0.85);
    set(out, BONE.shoulderR, -1.25, 0, 0.85);
    set(out, BONE.foreArmL, 0.4, 0, 0);
    set(out, BONE.foreArmR, 0.4, 0, 0);
    set(out, BONE.thighL, 0.18, 0, -0.28);
    set(out, BONE.thighR, 0.18, 0, 0.28);
    set(out, BONE.shinL, 0.45, 0, 0);
    set(out, BONE.shinR, 0.45, 0, 0);
  },

  /* Turn (on foot): lean into the turn, head stays level. */
  turn(out, ctx) {
    const b = ctx.bank;
    set(out, BONE.hips, 0.03, 0, b * 0.4);
    set(out, BONE.spine, 0.08, 0, b * 0.5);
    set(out, BONE.chest, 0, 0, b * 0.5);
    set(out, BONE.head, 0, 0, -b * 0.4);
  },

  /* Bank left/right (in air): whole body rolls into the turn. */
  bankLeft(out, ctx) {
    set(out, BONE.spine, 0, 0, -0.5);
    set(out, BONE.chest, 0, 0, -0.55);
    set(out, BONE.hips, 0, 0, -0.5);
    set(out, BONE.head, 0, 0, 0.3);
    set(out, BONE.shoulderL, -0.1, 0, 0.3);
    set(out, BONE.shoulderR, -0.1, 0, -0.55);
  },
  bankRight(out, ctx) {
    set(out, BONE.spine, 0, 0, 0.5);
    set(out, BONE.chest, 0, 0, 0.55);
    set(out, BONE.hips, 0, 0, 0.5);
    set(out, BONE.head, 0, 0, -0.3);
    set(out, BONE.shoulderL, -0.1, 0, 0.55);
    set(out, BONE.shoulderR, -0.1, 0, -0.3);
  },

  /* Jump anticipation: crouch and load. */
  jumpAnticipation(out, ctx) {
    set(out, BONE.spine, 0.3, 0, 0);
    set(out, BONE.chest, 0.15, 0, 0);
    set(out, BONE.thighL, 0.5, 0, -0.12);
    set(out, BONE.thighR, 0.5, 0, 0.12);
    set(out, BONE.shinL, 1.05, 0, 0);
    set(out, BONE.shinR, 1.05, 0, 0);
    set(out, BONE.shoulderL, 0.6, 0, -0.12);
    set(out, BONE.shoulderR, 0.6, 0, 0.12);
    set(out, BONE.foreArmL, 0.4, 0, 0);
    set(out, BONE.foreArmR, 0.4, 0, 0);
  },

  /* Jump launch: extend up, arms thrown high. */
  jumpLaunch(out, ctx) {
    set(out, BONE.spine, -0.15, 0, 0);
    set(out, BONE.head, -0.15, 0, 0);
    set(out, BONE.thighL, -0.35, 0, 0);
    set(out, BONE.thighR, -0.35, 0, 0);
    set(out, BONE.shinL, 0.1, 0, 0);
    set(out, BONE.shinR, 0.1, 0, 0);
    set(out, BONE.shoulderL, -1.35, 0, -0.3);
    set(out, BONE.shoulderR, -1.35, 0, 0.3);
    set(out, BONE.foreArmL, 0.15, 0, 0);
    set(out, BONE.foreArmR, 0.15, 0, 0);
  },

  /* Landing anticipation: legs reach down, body braces. */
  landingAnticipation(out, ctx) {
    set(out, BONE.spine, -0.12, 0, 0);
    set(out, BONE.thighL, 0.25, 0, -0.1);
    set(out, BONE.thighR, 0.25, 0, 0.1);
    set(out, BONE.shinL, 0.55, 0, 0);
    set(out, BONE.shinR, 0.55, 0, 0);
    set(out, BONE.footL, -0.2, 0, 0);
    set(out, BONE.footR, -0.2, 0, 0);
    set(out, BONE.shoulderL, -0.9, 0, -0.4);
    set(out, BONE.shoulderR, -0.9, 0, 0.4);
  },

  /* Soft land: absorb, compress, recover. */
  softLand(out, ctx) {
    set(out, BONE.spine, 0.18, 0, 0);
    set(out, BONE.chest, 0.08, 0, 0);
    set(out, BONE.thighL, 0.45, 0, -0.1);
    set(out, BONE.thighR, 0.45, 0, 0.1);
    set(out, BONE.shinL, 0.95, 0, 0);
    set(out, BONE.shinR, 0.95, 0, 0);
    set(out, BONE.shoulderL, -0.25, 0, -0.1);
    set(out, BONE.shoulderR, -0.25, 0, 0.1);
  },

  /* Hard land: deep crouch, big squash. */
  hardLand(out, ctx) {
    set(out, BONE.spine, 0.3, 0, 0);
    set(out, BONE.chest, 0.15, 0, 0);
    set(out, BONE.head, 0.1, 0, 0);
    set(out, BONE.thighL, 0.7, 0, -0.16);
    set(out, BONE.thighR, 0.7, 0, 0.16);
    set(out, BONE.shinL, 1.35, 0, 0);
    set(out, BONE.shinR, 1.35, 0, 0);
    set(out, BONE.shoulderL, 0.2, 0, -0.2);
    set(out, BONE.shoulderR, 0.2, 0, 0.2);
  },

  /* Soul interaction: one arm reaches out gently. */
  soulInteraction(out, ctx) {
    set(out, BONE.spine, 0.12, 0, 0);
    set(out, BONE.head, 0.08, 0, 0.05);
    set(out, BONE.shoulderR, -0.75, 0, 0.25);
    set(out, BONE.foreArmR, 0.12, 0, 0);
    set(out, BONE.handR, 0, 0, 0.1);
  }
};

/* ------------------------------------------------------------------------- */
/* Blender                                                                   */
/* ------------------------------------------------------------------------- */

const _tmp = new Float32Array(N * 3);

/*
 * Blend all active clips into a flat bone-rotation buffer `out`
 * (Float32Array of length BONE_COUNT * 3, x/y/z per bone, radians).
 * `anim` is a CharacterAnimator; `ctx` carries phase / time / speed / bank.
 */
export function blendPose(anim, ctx, out) {
  out.fill(0);

  // Base clips (normalized).
  for (const c of ['idle', 'walk', 'run', 'ascent', 'glide', 'dive', 'freefall']) {
    const w = anim.weights[c];
    if (w < 1e-4) continue;
    _tmp.fill(0);
    CLIP_POSE[c](_tmp, ctx);
    for (let i = 0; i < N * 3; i++) out[i] += _tmp[i] * w;
  }

  // Modifier clips (layered).
  for (const c of ['turn', 'jumpAnticipation', 'jumpLaunch', 'bankLeft', 'bankRight',
    'landingAnticipation', 'softLand', 'hardLand', 'soulInteraction']) {
    const s = anim.modifiers[c];
    if (s < 1e-4) continue;
    _tmp.fill(0);
    CLIP_POSE[c](_tmp, ctx);
    for (let i = 0; i < N * 3; i++) out[i] += _tmp[i] * s;
  }

  return out;
}

/* Expose a preallocated result buffer for allocation-free use. */
export function poseBuffer() {
  return new Float32Array(N * 3);
}
