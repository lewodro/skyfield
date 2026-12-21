import test from 'node:test';
import assert from 'node:assert/strict';
import { InteractionField, INTERACTION_DEFAULTS, SPLAT_COUNT } from '../src/interaction.js';

test('defaults cover a persistent, springy interaction', () => {
  assert.ok(SPLAT_COUNT >= 8 && SPLAT_COUNT <= 24);
  assert.ok(INTERACTION_DEFAULTS.strength > 0);
  assert.ok(INTERACTION_DEFAULTS.radius > 0);
  assert.ok(INTERACTION_DEFAULTS.stiffness > 0);
  assert.ok(INTERACTION_DEFAULTS.damping > 0);
  assert.equal(INTERACTION_DEFAULTS.softness, 0.85);
});

test('spring response is normalized, damped and sign-aware', () => {
  const field = new InteractionField();
  assert.equal(field.response(-0.1), 0);
  assert.ok(Math.abs(field.response(0) - 1) < 1e-12);
  assert.ok(Math.abs(field.response(1) - Math.exp(-2.5) * Math.cos(Math.sqrt(9.75))) < 1e-9);
  for (const age of [0.25, 0.75, 1.5, 3]) {
    assert.ok(Math.abs(field.response(age)) < 1);
  }
  assert.ok(Math.abs(field.response(4)) < 0.02, 'the spring settles back down');

  // Overdamped parameters must stay real and decay.
  const stiff = field.response(0.5, 6, 8);
  assert.ok(Number.isFinite(stiff) && Math.abs(stiff) < 1);
  assert.ok(Math.abs(field.response(3, 6, 8)) < Math.abs(stiff));
});

test('speed scales touch strength and clamps absurd values', () => {
  const field = new InteractionField();
  const p = field.params;
  assert.ok(Math.abs(field.strengthForSpeed(0) - p.strength * 0.42) < 1e-12);
  assert.ok(field.strengthForSpeed(4) > field.strengthForSpeed(0));
  assert.ok(Math.abs(field.strengthForSpeed(50) - field.strengthForSpeed(12)) < 1e-12);
  assert.ok(Math.abs(field.strengthForSpeed(-5) - field.strengthForSpeed(0)) < 1e-12);
});

test('emit stores splats in absolute coordinates and normalizes direction', () => {
  const field = new InteractionField();
  const index = field.emit(12, -4, 3, 4, 2.5, 6);
  assert.equal(index, 0);
  assert.equal(field.posTime[0], 12);
  assert.equal(field.posTime[1], -4);
  assert.ok(Math.abs(field.posTime[2] - 2.5) < 1e-6);
  assert.ok(Math.abs(field.posTime[3] - 0.65 * (0.42 + 0.5 * 0.12 * 6)) < 1e-6);
  assert.ok(Math.abs(field.dirRadius[0] - 0.6) < 1e-6);
  assert.ok(Math.abs(field.dirRadius[1] - 0.8) < 1e-6);
  assert.ok(Math.abs(field.dirRadius[2] - field.params.radius) < 1e-6);
  assert.ok(Math.abs(field.dirRadius[3] - 7.0) < 1e-6);
  assert.equal(field.active[0], 1);
  assert.equal(field.lastEmit, 2.5);
  assert.deepEqual(field.births, [2.5]);

  const zero = field.emit(0, 0, 0, 0, 3, 2, 0.5);
  assert.equal(zero, 1);
  assert.ok(Math.abs(field.dirRadius[4] - 1) < 1e-6);
  assert.ok(Math.abs(field.dirRadius[5]) < 1e-6);
  assert.ok(Math.abs(field.posTime[7] - 0.65 * (0.42 + 0.5 * 0.12 * 2) * 0.5) < 1e-6);
});

test('splat ring wraps and never grows past its capacity', () => {
  const field = new InteractionField();
  for (let i = 0; i < SPLAT_COUNT + 3; i++) {
    assert.equal(field.emit(i, 0, 1, 0, i, 3), i % SPLAT_COUNT);
  }
  assert.equal(field.next, 3);
  // Slots 0, 1 and 2 were overwritten by the last three emissions; slot 8 keeps its original.
  assert.equal(field.posTime[0], SPLAT_COUNT);
  assert.equal(field.posTime[1 * 4], SPLAT_COUNT + 1);
  assert.equal(field.posTime[2 * 4], SPLAT_COUNT + 2);
  assert.equal(field.posTime[8 * 4], 8);
  assert.ok(field.births.length <= SPLAT_COUNT * 2);
  assert.ok(field.active.every((v) => v === 1));
});

test('singing sends a ring of splats around the traveller', () => {
  const field = new InteractionField();
  field.sing(10, 20, 5);
  const active = Array.from(field.active).filter(Boolean).length;
  assert.equal(active, 8);
  for (let i = 0; i < 8; i++) {
    const dx = field.posTime[i * 4] - 10;
    const dz = field.posTime[i * 4 + 1] - 20;
    const distance = Math.hypot(dx, dz);
    assert.ok(distance > 2.1 && distance < 3.9, `ring radius ${distance}`);
    assert.ok(field.posTime[i * 4 + 2] >= 5, 'birth time includes the ripple delay');
    assert.ok(field.posTime[i * 4 + 3] > 0.1);
    assert.ok(Math.abs(Math.hypot(field.dirRadius[i * 4], field.dirRadius[i * 4 + 1]) - 1) < 1e-5);
  }
});

test('push writes a direct disturbance and update expires old splats', () => {
  const field = new InteractionField();
  field.push(1, 2, 0, 1, 10, 0.4);
  assert.equal(field.active[0], 1);
  assert.ok(Math.abs(field.posTime[3] - 0.4) < 1e-6);
  assert.equal(field.lastEmit, 10);
  assert.equal(field.update(12), true);
  assert.equal(field.active[0], 1);
  assert.equal(field.update(17.01), false);
  assert.equal(field.active[0], 0);
  assert.equal(field.posTime[3], 0);

  field.emit(0, 0, 1, 0, 20, 4);
  field.clear();
  assert.equal(field.active.some(Boolean), false);
  assert.equal(field.posTime[2], -1000);
  assert.equal(field.response(0.2), new InteractionField().response(0.2));
});

test('runtime tuning updates emission parameters', () => {
  const field = new InteractionField();
  field.setParams({ strength: 1.1, radius: 2.6, stiffness: 22, damping: 3 });
  const index = field.emit(0, 0, 1, 0, 0, 10);
  assert.equal(index, 0);
  assert.ok(Math.abs(field.dirRadius[2] - 2.6) < 1e-6);
  assert.ok(Math.abs(field.posTime[3] - 1.1 * (0.42 + 0.5 * 0.12 * 10)) < 1e-6);
  assert.ok(Math.abs(field.response(0.5) - new InteractionField({ stiffness: 22, damping: 3 }).response(0.5)) < 1e-12);
});
