import test from 'node:test';
import assert from 'node:assert/strict';
import { CharacterAnimator, BASE_CLIPS } from '../src/character.js';
import { blendPose, poseBuffer, BONE, BONE_COUNT } from '../src/pose.js';

const DT = 1 / 60;

function run(anim, state, seconds) {
  const frames = Math.max(1, Math.round(seconds / DT));
  for (let i = 0; i < frames; i++) anim.update(state, DT);
}

test('grounded locomotion blends idle, walk and run', () => {
  const anim = new CharacterAnimator();
  run(anim, { grounded: true, flying: false, groundSpeed: 0, speed: 0, vy: 0, bank: 0, altitude: 0 }, 0.4);
  assert.ok(anim.weights.idle > 0.7, `idle should dominate at rest, got ${anim.weights.idle}`);

  run(anim, { grounded: true, flying: false, groundSpeed: 4.2, speed: 4.2, vy: 0, bank: 0, altitude: 0, walkPhase: 1 }, 0.4);
  assert.ok(anim.weights.walk > 0.6, `walk should dominate while walking, got ${anim.weights.walk}`);

  run(anim, { grounded: true, flying: false, groundSpeed: 7.4, speed: 7.4, vy: 0, bank: 0, altitude: 0, walkPhase: 2 }, 0.4);
  assert.ok(anim.weights.run > 0.6, `run should dominate while sprinting, got ${anim.weights.run}`);
});

test('airborne poses cover jump, glide, dive and landing', () => {
  const anim = new CharacterAnimator();
  run(anim, { grounded: true, flying: false, groundSpeed: 0, speed: 0, vy: 0, bank: 0, altitude: 0 }, 0.2);
  run(anim, { grounded: false, flying: false, groundSpeed: 2, speed: 6, vy: 5, bank: 0, altitude: 1.2 }, 0.2);
  assert.ok(anim.weights.freefall > 0.4, 'a jump without wings uses the freefall pose');

  run(anim, { grounded: false, flying: true, groundSpeed: 12, speed: 13, vy: -1, bank: 0.3, altitude: 18, energy: 80 }, 0.5);
  assert.ok(anim.weights.glide > 0.6, `glide pose, got ${anim.weights.glide}`);
  assert.ok(anim.modifiers.bankRight > 0.15, 'right bank layers onto the glide');

  run(anim, { grounded: false, flying: true, groundSpeed: 18, speed: 20, vy: -9, bank: 0, altitude: 12, energy: 80, diving: true }, 0.4);
  assert.ok(anim.weights.dive > 0.5, `dive pose, got ${anim.weights.dive}`);

  run(anim, { grounded: true, flying: false, groundSpeed: 3, speed: 3, vy: 0, bank: 0, altitude: 0, lastLanding: 0.7 }, 0.12);
  assert.ok(anim.modifiers.hardLand > 0.2 || anim.modifiers.softLand > 0.2, 'landing plays a recovery pose');
});

test('pose blender writes a full bone buffer for every base clip', () => {
  const anim = new CharacterAnimator();
  const out = poseBuffer();
  assert.equal(out.length, BONE_COUNT * 3);
  for (const clip of BASE_CLIPS) {
    for (const c of BASE_CLIPS) anim.weights[c] = c === clip ? 1 : 0;
    blendPose(anim, { phase: 0.8, time: 1.2, speedNorm: 0.7, bank: 0.2 }, out);
    let mag = 0;
    for (let i = 0; i < out.length; i++) mag += Math.abs(out[i]);
    assert.ok(mag > 0.05, `${clip} should produce a non-zero pose`);
    assert.ok(Number.isFinite(out[BONE.spine * 3]));
  }
});
