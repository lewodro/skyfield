import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Player,
  PLAYER,
  forwardVector,
  rightVector,
  angleDelta,
  maxEnergyForLights
} from '../src/player.js';
import { WindField, sampleAmbientWind } from '../src/windfield.js';

const SUN = [0.2, 0.6, 0.75];
const FLAT = { heightAt: () => 0, normalAt: () => [0, 1, 0] };
const DT = 1 / 60;

function makePlayer(overrides = {}) {
  const player = new Player();
  player.spawn({ x: 0, y: 0, z: 0 });
  Object.assign(player, overrides);
  return player;
}

function step(player, seconds, controls = {}, terrain = FLAT, cameraYaw = 0) {
  const events = [];
  const frames = Math.max(1, Math.round(seconds / DT));
  for (let i = 0; i < frames; i++) {
    const ev = player.update(DT, {
      forward: 0, right: 0, jump: false, ascend: false, descend: false, sprint: false,
      ...controls
    }, cameraYaw, terrain, SUN, i * DT);
    events.push(...ev);
  }
  return events;
}

/* Take off and start flying with a held jump press. */
function takeOff(player, terrain = FLAT) {
  const events = step(player, 0.05, { jump: true, ascend: true }, terrain);
  events.push(...step(player, 0.2, { ascend: true }, terrain));
  return events;
}

test('walking follows the camera, faces travel and reaches walk speed', () => {
  const p = makePlayer();
  step(p, 2, { forward: 1 });
  assert.equal(p.grounded, true);
  assert.equal(p.flying, false);
  assert.ok(p.z > 8, `expected to travel forward, z=${p.z}`);
  assert.ok(Math.abs(p.x) < 0.01);
  assert.ok(p.speed > PLAYER.walkSpeed * 0.92 && p.speed < PLAYER.walkSpeed * 1.02);
  assert.ok(Math.abs(angleDelta(p.yaw, 0)) < 0.05);
  assert.ok(p.walkPhase > 1);
  assert.equal(p.energy, 100);

  // Camera yaw rotates the walking basis.
  const q = makePlayer();
  step(q, 2, { forward: 1 }, FLAT, Math.PI / 2);
  assert.ok(q.x > 8 && Math.abs(q.z) < 0.05, `expected +X travel, got ${q.x},${q.z}`);
  assert.ok(Math.abs(angleDelta(q.yaw, Math.PI / 2)) < 0.05);

  // D strafes to the camera's right, which is -X when looking down +Z.
  const r = makePlayer();
  step(r, 1.2, { right: 1 }, FLAT, 0);
  assert.ok(r.x < -3 && Math.abs(r.z) < 0.05);
});

test('sprinting is faster and uphill slopes slow you down', () => {
  const walk = makePlayer();
  step(walk, 2, { forward: 1 });
  const run = makePlayer();
  step(run, 2, { forward: 1, sprint: true });
  assert.ok(run.z > walk.z * 1.3);
  assert.ok(run.speed > PLAYER.sprintSpeed * 0.9);

  const slopeNormal = [0.8, 1, 0];
  const len = Math.hypot(...slopeNormal);
  const steep = { heightAt: () => 0, normalAt: () => slopeNormal.map((v) => v / len) };
  const uphill = makePlayer();
  step(uphill, 2, { forward: 1, sprint: true }, steep);
  assert.ok(uphill.speed < run.speed * 0.85, 'steep slopes should slow a runner');
  assert.ok(uphill.speed > 1);
});

test('idle energy regenerates on the ground and caps at max', () => {
  const p = makePlayer({ energy: 20 });
  step(p, 2);
  assert.ok(p.energy > 45 && p.energy <= 100);
  step(p, 10);
  assert.equal(p.energy, 100);
});

test('a quick jump lands again without taking off', () => {
  const p = makePlayer();
  const jumpEvents = step(p, DT, { jump: true, ascend: true });
  assert.ok(jumpEvents.includes('jump'));
  assert.equal(p.grounded, false);
  assert.equal(p.flying, false);
  const apex = p.y;
  assert.ok(apex > 0);
  const events = step(p, 1.2, {});
  assert.ok(!events.includes('fly'), 'releasing jump early must not start flight');
  assert.ok(events.includes('land'));
  assert.equal(p.grounded, true);
  assert.equal(p.flying, false);
  assert.equal(p.y, 0);
  assert.ok(p.altitude === 0);
});

test('holding jump after takeoff starts flight; a second tap also works', () => {
  const held = makePlayer();
  const events = takeOff(held);
  assert.ok(events.includes('fly'));
  assert.equal(held.flying, true);
  assert.equal(held.grounded, false);
  assert.ok(held.energy < 100);

  const tapped = makePlayer();
  step(tapped, DT, { jump: true });
  step(tapped, 0.06, {});
  step(tapped, DT, { jump: true });
  assert.equal(tapped.flying, true);
  assert.ok(tapped.energy <= 100);
});

test('climbing drains energy, gliding is free and diving is fast', () => {
  const p = makePlayer();
  takeOff(p);
  const energyAfterTakeoff = p.energy;
  step(p, 1.4, { forward: 1, ascend: true });
  assert.equal(p.flying, true);
  assert.ok(p.vy > 5, `expected a climb, vy=${p.vy}`);
  assert.ok(p.energy < energyAfterTakeoff - 15, 'climbing should drain energy');
  assert.ok(p.y > 4, 'climber should gain height');
  assert.ok(p.altitude > 4);
  const climbY = p.y;
  const glideEnergy = p.energy;
  step(p, 1.6, { forward: 1 });
  assert.equal(p.flying, true);
  assert.ok(Math.abs(p.vy + PLAYER.flySink) < 0.25, `glide sink should approach ${PLAYER.flySink}, vy=${p.vy}`);
  assert.ok(Math.abs(p.energy - glideEnergy) < 0.001, 'gliding must not spend energy');
  assert.ok(Math.abs(p.y - climbY) < 4, 'glide is gentle');
  assert.ok(p.groundSpeed > 11 && p.groundSpeed < 14);
  const diveEnergy = p.energy;
  step(p, 1.0, { forward: 1, descend: true });
  assert.ok(p.vy < -8, `expected a dive, vy=${p.vy}`);
  assert.ok(p.groundSpeed > PLAYER.flySpeed + 2);
  assert.ok(Math.abs(p.energy - diveEnergy) < 0.001, 'diving must not spend energy');
});

test('flight without direction input still drifts forward gently', () => {
  const p = makePlayer();
  takeOff(p);
  p.y = 40;
  const z0 = p.z;
  step(p, 1.5, {});
  assert.equal(p.flying, true);
  assert.ok(p.z - z0 > 4, 'a glide should drift forward');
  assert.ok(p.groundSpeed < 8);
});

test('exhausted wings stop climbing but keep gliding', () => {
  const p = makePlayer({ energy: 1 });
  p.y = 40;
  p.grounded = false;
  p.flying = true;
  p.vy = 0;
  const events = step(p, 0.6, { forward: 1, ascend: true });
  assert.ok(events.includes('exhausted'));
  assert.equal(p.energy, 0);
  assert.equal(p.flying, true);
  step(p, 0.6, { forward: 1, ascend: true });
  assert.equal(p.energy, 0);
  assert.ok(p.vy <= 0, `no lift without energy, vy=${p.vy}`);
  assert.equal(p.grounded, false);
});

test('landing ends flight and returns the player to the ground', () => {
  const p = makePlayer();
  takeOff(p);
  p.y = 0.6;
  p.vy = -2;
  p.energy = 50;
  const events = step(p, 0.7, { forward: 1 });
  assert.ok(events.includes('land'));
  assert.equal(p.grounded, true);
  assert.equal(p.flying, false);
  assert.equal(p.y, 0);
  assert.ok(p.energy > 50, 'energy regenerates again once grounded');
  assert.equal(p.updraft, 0);
});

test('sun-facing slopes create updrafts that let a glider rise for free', () => {
  // Terrain descending toward +Z: its upward normal leans toward the sun.
  const slope = { heightAt: (x, z) => -0.5 * z, normalAt: () => [0, 1, 0.5] };
  const len = Math.hypot(0, 1, 0.5);
  slope.normalAt = () => [0, 1 / len, 0.5 / len];
  const glider = makePlayer();
  glider.y = 8;
  glider.grounded = false;
  glider.flying = true;
  glider.vy = 0;
  glider.energy = 77;
  step(glider, 0.7, { forward: 1 }, slope);
  assert.ok(glider.updraft > 0.4, `expected an updraft, got ${glider.updraft}`);
  assert.ok(glider.vy > 0.5, `updraft should lift the glider, vy=${glider.vy}`);
  assert.equal(glider.energy, 77, 'riding lift is free');

  const flatGlider = makePlayer();
  flatGlider.y = 8;
  flatGlider.grounded = false;
  flatGlider.flying = true;
  flatGlider.vy = 0;
  step(flatGlider, 0.7, { forward: 1 });
  assert.equal(flatGlider.updraft, 0);
  assert.ok(flatGlider.vy < 0, 'no lift over flat ground');
});

test('the sky has a soft ceiling', () => {
  const p = makePlayer();
  p.y = 286;
  p.grounded = false;
  p.flying = true;
  p.vy = 6;
  p.energy = 100;
  step(p, 0.4, { ascend: true });
  assert.ok(p.vy < 0, 'ceiling should push the flyer back down');
  assert.ok(p.y < 292);
});

test('light gifts raise the energy ceiling and motes refill energy', () => {
  assert.equal(maxEnergyForLights(-3), 100);
  assert.equal(maxEnergyForLights(0), 100);
  assert.equal(maxEnergyForLights(4), 100);
  assert.equal(maxEnergyForLights(5), 110);
  assert.equal(maxEnergyForLights(14), 120);
  assert.equal(maxEnergyForLights(40), PLAYER.maxEnergyCap);
  assert.equal(maxEnergyForLights(400), 180);

  const p = makePlayer();
  p.setLights(4);
  assert.equal(p.maxEnergy, 100);
  p.energy = 80;
  p.collectMote();
  assert.equal(p.lights, 5);
  assert.equal(p.maxEnergy, 110);
  assert.equal(p.energy, 110, 'energy tops up and reaches the new ceiling');

  p.setLights(12);
  assert.equal(p.maxEnergy, 120);
  assert.ok(p.energy <= 120);
  p.energy = 118;
  p.addEnergy(50);
  assert.equal(p.energy, 120);
  p.addEnergy(-500);
  assert.equal(p.energy, 0);
});

test('yaw helpers and snapshots behave', () => {
  assert.deepEqual(forwardVector(0).map((v) => +v.toFixed(6)), [0, 1]);
  assert.deepEqual(rightVector(0).map((v) => +v.toFixed(6)), [-1, 0]);
  assert.ok(Math.abs(angleDelta(0.1, 2 * Math.PI - 0.1) + 0.2) < 1e-9);
  assert.ok(Math.abs(angleDelta(2 * Math.PI - 0.1, 0.1) - 0.2) < 1e-9);
  assert.ok(Math.abs(angleDelta(0, Math.PI) - Math.PI) < 1e-9);

  const p = makePlayer();
  step(p, 0.5, { forward: 1 });
  const snap = p.snapshot();
  for (const key of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'yaw', 'grounded', 'flying', 'energy', 'maxEnergy', 'lights', 'altitude', 'speed', 'updraft', 'walkPhase', 'bank']) {
    assert.ok(key in snap, `snapshot missing ${key}`);
  }
  assert.equal(snap.grounded, true);
  assert.equal(snap.flying, false);
});

/* ---- New momentum / stamina / wind / banking behaviour ---- */

test('diving then pulling up converts speed into altitude', () => {
  const p = makePlayer();
  p.grounded = false;
  p.flying = true;
  p.y = 40;
  p.vy = 0;
  p.energy = 100;

  // Dive: trade altitude for airspeed.
  step(p, 1.2, { forward: 1, descend: true });
  const speedAfterDive = p.groundSpeed;
  assert.ok(speedAfterDive > 16, `a dive should build speed, got ${speedAfterDive}`);
  assert.ok(p.vy < -8, `a dive should descend steeply, vy=${p.vy}`);

  // Pull up: release the dive and let excess speed become lift.
  let trough = p.y;
  let peak = p.y;
  let peakVy = 0;
  for (let i = 0; i < 120; i++) {
    p.update(DT, { forward: 1, right: 0, jump: false, ascend: false, descend: false, sprint: false }, 0, FLAT, SUN, i * DT);
    if (p.y < trough) trough = p.y;
    if (p.y > peak) peak = p.y;
    if (p.vy > peakVy) peakVy = p.vy;
  }
  assert.ok(peakVy > 2, `excess speed should become climb, peak vy=${peakVy.toFixed(2)}`);
  assert.ok(peak - trough > 2, `glider should soar ${(peak - trough).toFixed(2)}m from converted speed`);
  assert.ok(p.groundSpeed < speedAfterDive, 'speed trades off for altitude');
});

test('powered climb drains stamina, ordinary gliding is free', () => {
  const climber = makePlayer();
  climber.grounded = false;
  climber.flying = true;
  climber.y = 40;
  climber.vy = 0;
  climber.energy = 100;
  step(climber, 1.0, { forward: 1, ascend: true });
  assert.ok(climber.energy < 83, `climbing drains energy, got ${climber.energy}`);
  assert.ok(climber.stamina < 0.85, `stamina falls while climbing, got ${climber.stamina}`);

  const glider = makePlayer();
  glider.grounded = false;
  glider.flying = true;
  glider.y = 40;
  glider.vy = 0;
  glider.energy = 60;
  step(glider, 1.0, { forward: 1 });
  assert.equal(glider.energy, 60, 'gliding must not spend energy');
  assert.equal(glider.stamina, 0.6, 'stamina mirrors energy/maxEnergy');
});

test('running out of energy causes a controlled descent, not a fall', () => {
  const p = makePlayer();
  p.grounded = false;
  p.flying = true;
  p.y = 30;
  p.vy = 0;
  p.energy = 0;
  step(p, 1.0, { forward: 1, ascend: true }); // try to climb with no energy
  assert.equal(p.grounded, false, 'still airborne, never an instant failure');
  assert.ok(p.vy > -4 && p.vy < 1, `controlled sink, not a plummet, vy=${p.vy.toFixed(2)}`);
  assert.ok(p.y < 30 && p.y > 25, `gentle descent, y=${p.y.toFixed(2)}`);
});

test('wind currents drift and lift a glider', () => {
  // Tailwind carries the glider over the ground; a thermal lifts it.
  const assist = makePlayer();
  assist.grounded = false;
  assist.flying = true;
  assist.y = 30;
  assist.vy = 0;
  assist.energy = 100;
  assist.wind = { sample: () => ({ x: 0, z: 6, y: 3 }) };
  const z0 = assist.z;
  const y0 = assist.y;
  step(assist, 1.5, { forward: 1 });
  assert.ok(assist.z - z0 > 14, `tailwind should carry the glider, dz=${(assist.z - z0).toFixed(1)}`);
  assert.ok(assist.y > y0 + 0.5, `thermal lift should raise the glider, dy=${(assist.y - y0).toFixed(2)}`);
  assert.ok(assist.airSpeed < assist.groundSpeed, 'ground speed includes the wind');

  // Crosswind pushes the glider sideways.
  const cross = makePlayer();
  cross.grounded = false;
  cross.flying = true;
  cross.y = 30;
  cross.vy = 0;
  cross.energy = 100;
  cross.wind = { sample: () => ({ x: 9, z: 0, y: 0 }) };
  const x0 = cross.x;
  step(cross, 1.5, { forward: 0 });
  assert.ok(Math.abs(cross.x - x0) > 2, `crosswind should drift the glider, dx=${(cross.x - x0).toFixed(2)}`);
});

test('a glider banks into turns while flying', () => {
  const right = makePlayer();
  right.grounded = false;
  right.flying = true;
  right.y = 40;
  right.vy = 0;
  right.energy = 100;
  step(right, 0.8, { forward: 1 });
  step(right, 0.5, { right: 1 });
  assert.ok(right.bank > 0.1, `steering right should bank right, bank=${right.bank.toFixed(3)}`);

  const left = makePlayer();
  left.grounded = false;
  left.flying = true;
  left.y = 40;
  left.vy = 0;
  left.energy = 100;
  step(left, 0.8, { forward: 1 });
  step(left, 0.5, { right: -1 });
  assert.ok(left.bank < -0.1, `steering left should bank left, bank=${left.bank.toFixed(3)}`);
});

test('wind field is deterministic, seeded and has finite currents', () => {
  const a = new WindField(FLAT, 42);
  const b = new WindField(FLAT, 42);
  const c = new WindField(FLAT, 99);
  let same = true;
  let varies = false;
  for (let i = 0; i < 200; i++) {
    const sa = a.sample(i * 3.7, i * 1.3, i * 0.1, 20);
    const sb = b.sample(i * 3.7, i * 1.3, i * 0.1, 20);
    const sc = c.sample(i * 3.7, i * 1.3, i * 0.1, 20);
    if (sa.x !== sb.x || sa.z !== sb.z || sa.y !== sb.y) same = false;
    if (sa.x !== sc.x || sa.z !== sc.z || sa.y !== sc.y) varies = true;
    assert.ok([sa.x, sa.z, sa.y].every(Number.isFinite), 'wind must stay finite');
  }
  assert.equal(same, true, 'same seed and inputs give identical wind');
  assert.equal(varies, true, 'different seeds give different wind');

  // A river adds a localized, deactivatable boost on top of ambient wind.
  const id = a.activateRiver(0, 0, 20, 1, 0, 8, 5, 4);
  const boosted = a.sample(5, 0, 0, 10);
  assert.ok(boosted.x > sampleAmbientWind(FLAT, 42, 5, 0, 0, 10).x, 'a river should boost the wind');
  a.deactivateRiver(id);
  assert.equal(a.sample(5, 0, 0, 10).x, sampleAmbientWind(FLAT, 42, 5, 0, 0, 10).x, 'deactivating a river restores ambient wind');
});

test('snapshot exposes the new momentum and stamina fields', () => {
  const p = makePlayer();
  step(p, 0.5, { forward: 1 });
  const snap = p.snapshot();
  for (const key of ['stamina', 'airSpeed', 'diving', 'glideRatio', 'impact']) {
    assert.ok(key in snap, `snapshot missing ${key}`);
  }
});
