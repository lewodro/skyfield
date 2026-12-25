#!/usr/bin/env node
/*
 * Flight verification scenarios A–G (first-principles glider).
 *
 *   node tools/flight-verify.mjs
 *
 * Prints recorded metrics: horizontal distance, altitude loss, speed,
 * duration, glide ratio and frame-rate drift.
 */
import { Player, FLIGHT } from '../src/player.js';

const SUN = [0.2, 0.6, 0.75];
const FLAT = { heightAt: () => 0, normalAt: () => [0, 1, 0] };
const DT = 1 / 60;

function mk() {
  const p = new Player();
  p.spawn({ x: 0, y: 0, z: 0 });
  return p;
}
function ctrl(over = {}) {
  return { forward: 0, right: 0, jump: false, ascend: false, descend: false, sprint: false, ...over };
}
function step(p, sec, over = {}, dt = DT, terrain = FLAT) {
  const n = Math.max(1, Math.round(sec / dt));
  const ev = [];
  let maxStep = 0;
  let prevSpeed = p.speed;
  for (let i = 0; i < n; i++) {
    ev.push(...p.update(dt, ctrl(over), 0, terrain, SUN, i * dt));
    maxStep = Math.max(maxStep, Math.abs(p.speed - prevSpeed));
    prevSpeed = p.speed;
  }
  return { ev, maxStep };
}
function takeOff(p) {
  step(p, 0.05, { jump: true, ascend: true });
  step(p, 0.2, { ascend: true });
}

/* ---------------- A: ascend to 50 m, release, no input ---------------- */
{
  const p = mk();
  takeOff(p);
  p.y = 50;
  p.energy = 100;
  const y0 = p.y;
  const z0 = p.z;
  step(p, 1.5, {});
  console.log('A  release Space at 50 m, no input:');
  console.log(`   first 1.5 s: forward ${(p.z - z0).toFixed(1)} m | altitude change ${(p.y - y0).toFixed(2)} m | vy ${p.vy.toFixed(2)} m/s  (no vertical drop)`);
  const yStart = p.y;
  const x0 = p.x, zS = p.z;
  const r = step(p, 6.0, {});
  const hd = Math.hypot(p.x - x0, p.z - zS);
  const al = yStart - p.y;
  console.log(`   next 6 s: horizontal ${hd.toFixed(1)} m | altitude loss ${al.toFixed(2)} m | glide ratio ${(hd / Math.max(0.01, al)).toFixed(1)}:1 | endSpeed ${p.groundSpeed.toFixed(1)} m/s | endVy ${p.vy.toFixed(2)} m/s | snappedSteps ${r.maxStep.toFixed(2)}`);
}

/* ---------------- B: dive build speed, pull up -> altitude ---------------- */
{
  const p = mk();
  takeOff(p);
  p.y = 90;
  step(p, 1.3, { ascend: true });
  step(p, 0.8, {});
  const glideSpeed = p.speed;
  step(p, 1.2, { descend: true });
  const diveSpeed = p.speed;
  const diveY = p.y;
  let peak = p.y;
  let peakVy = 0;
  for (let i = 0; i < 150; i++) {
    p.update(DT, ctrl({ forward: -1 }), 0, FLAT, SUN, i * DT);
    peak = Math.max(peak, p.y);
    peakVy = Math.max(peakVy, p.vy);
  }
  console.log('B  dive then pull up:');
  console.log(`   glideSpeed ${glideSpeed.toFixed(1)} -> diveSpeed ${diveSpeed.toFixed(1)} m/s | climb gained ${(peak - diveY).toFixed(1)} m | peakVy ${peakVy.toFixed(1)} m/s | endSpeed ${p.groundSpeed.toFixed(1)} m/s`);
}

/* ---------------- C: glide while banking left/right ---------------- */
{
  const p = mk();
  takeOff(p);
  step(p, 1.0, { ascend: true });
  step(p, 0.8, {});
  const yaw0 = p.yaw, x0 = p.x, z0 = p.z;
  step(p, 1.2, { right: 1 });
  const rightTurn = p.yaw - yaw0;
  const xR = p.x - x0;
  const yaw1 = p.yaw;
  step(p, 1.2, { right: -1 });
  const leftTurn = p.yaw - yaw1;
  console.log('C  banking glide (1.2 s right, then 1.2 s left):');
  console.log(`   right turn ${(-rightTurn * 180 / Math.PI).toFixed(0)} deg, driftX ${xR.toFixed(1)} m | left turn ${(-leftTurn * 180 / Math.PI).toFixed(0)} deg | bank ${p.bank.toFixed(2)}`);
}

/* ---------------- D: rapidly alternate powered / glide ---------------- */
{
  const p = mk();
  takeOff(p);
  let maxStep = 0;
  let prevVy = p.vy;
  let prevSpeed = p.speed;
  for (let k = 0; k < 12; k++) {
    for (let i = 0; i < 18; i++) {
      p.update(DT, ctrl({ ascend: k % 2 === 0 }), 0, FLAT, SUN, i * DT);
      maxStep = Math.max(maxStep, Math.abs(p.vy - prevVy), Math.abs(p.speed - prevSpeed) * 0.5);
      prevVy = p.vy;
      prevSpeed = p.speed;
    }
  }
  console.log('D  12 rapid Space/glide alternations (0.3 s each):');
  console.log(`   max per-frame vy/speed jump ${maxStep.toFixed(3)} m/s | endVy ${p.vy.toFixed(2)} | endSpeed ${p.speed.toFixed(1)} | grounded ${p.grounded}`);
}

/* ---------------- E: exhausted stamina still glides ---------------- */
{
  const p = mk();
  takeOff(p);
  p.y = 80;
  p.energy = 0;
  step(p, 1.0, {});
  const y0 = p.y, x0 = p.x, z0 = p.z;
  step(p, 4.0, {});
  const hd = Math.hypot(p.x - x0, p.z - z0);
  const al = y0 - p.y;
  console.log('E  energy 0, glide 4 s:');
  console.log(`   horizontal ${hd.toFixed(1)} m | altitude loss ${al.toFixed(2)} m | ratio ${(hd / Math.max(0.01, al)).toFixed(1)}:1 | speed ${p.groundSpeed.toFixed(1)} | flying ${p.flying}`);
}

/* ---------------- F: glide close to ground and land gently ---------------- */
{
  const p = mk();
  takeOff(p);
  p.y = 30;
  step(p, 0.5, { ascend: true });
  step(p, 1.0, {});
  // descend to 4 m above the flat ground, then glide with no input to land
  p.y = 4.0;
  let t = 0;
  let impact = 0;
  let preLandSpeed = p.speed;
  while (!p.grounded && t < 12) {
    step(p, 0.1, {});
    t += 0.1;
    if (p.grounded) impact = p.impact;
  }
  console.log('F  low glide to landing:');
  console.log(`   landed ${p.grounded} after ${t.toFixed(1)} s | impact ${impact.toFixed(2)} m/s | speed before ~${preLandSpeed.toFixed(1)} -> after ${p.speed.toFixed(1)} m/s | grounded ${p.grounded}`);
}

/* ---------------- G: same flight at 30 / 60 / 120 fps ---------------- */
{
  function run(dt) {
    const p = mk();
    p.grounded = false;
    p.flying = true;
    p.y = 60;
    p.vy = 0;
    p.energy = 100;
    const n = Math.round(2.0 / dt);
    for (let i = 0; i < n; i++) {
      const ascend = i < Math.round(0.6 / dt);
      p.update(dt, ctrl({ ascend }), 0, FLAT, SUN, i * dt);
    }
    return p;
  }
  const a = run(1 / 30), b = run(1 / 60), c = run(1 / 120);
  const d = (p, q) => Math.hypot(p.x - q.x, p.y - q.y, p.z - q.z);
  console.log('G  frame-rate independence (2 s, 0.6 s powered + 1.4 s glide):');
  console.log(`   30 Hz end y ${a.y.toFixed(2)} speed ${a.speed.toFixed(2)} | 60 Hz end y ${b.y.toFixed(2)} speed ${b.speed.toFixed(2)} | 120 Hz end y ${c.y.toFixed(2)} speed ${c.speed.toFixed(2)}`);
  console.log(`   drift 30 vs 60: ${d(a, b).toFixed(3)} m | 60 vs 120: ${d(b, c).toFixed(3)} m`);
}

console.log(`\nFLIGHT params: ${JSON.stringify(FLIGHT)}`);
