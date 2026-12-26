import * as THREE from 'three';
import { clamp } from './noise.js';
import { angleDelta } from './player.js';

/*
 * Camera director for Skyfield.
 *
 * The rig no longer hard-codes a single follow behaviour. Instead it resolves a
 * *director mode* every frame from the traveller's state and applies a distinct
 * framing, offset, FOV and damping recipe for that mode, all sharing one set of
 * persistent, exponentially-smoothed values (distance, focus, roll, FOV) so
 * transitions between modes are always gentle — never snappy or disorienting.
 *
 * Director modes (see DIRECTOR_MODES):
 *   ground       relaxed third-person exploration; respects the player's orbit
 *   running      leads a little, opens the FOV, eases in behind travel
 *   takeoff      looks up at the rising traveller, quick but soft
 *   highGlide    wide and majestic, leads far ahead, slow stable damping
 *   lowGlide     tighter and closer to the ground for a sense of speed
 *   diving       looks down, biggest FOV kick, heavier roll
 *   landing      brief low-angle beat on touchdown
 *   soul         a gentle push-in for a soul discovery
 *   awakening    a slow pull-back / reveal for an environmental awakening
 *   photo        fully manual orbit with no auto-follow, roll or FOV kick
 *   cinematic    a keyframed showcase path (promo footage / entrance)
 *
 * Public API (existing, unchanged so game.js keeps working):
 *   new CameraRig(camera, terrain)
 *   setYaw(yaw)  rotate(dx, dy, sensitivity)  addZoom(delta)  recenter()
 *   update(dt, player, origin)
 *   fields: baseFov, yaw, pitch, smoothFocus, position, focus, forward
 *
 * New director API (wire from game.js when convenient):
 *   rig.mode                     — current director mode string (read-only)
 *   rig.cinematic                — true while a showcase path plays
 *   rig.setPhoto(on)             — enter/leave photo mode
 *   rig.setMoment(mode, seconds) — force a mode for a short beat (soul/awakening)
 *   rig.clearMoment()            — end a moment early
 *   rig.playShowcase(name, t?, anchor?) — play a named SHOWCASE_PATHS entry
 *   rig.stopShowcase()           — stop a showcase and resume the director
 *   rig.enterCinematic(keyframes, opts) — play arbitrary keyframed path
 *   rig.exitCinematic()          — alias of stopShowcase()
 *
 * Showcase path format (see SHOWCASE_PATHS below):
 *   { loop?: boolean, curve?: 'smooth'|'catmull', duration?: seconds,
 *     keyframes: [ { t, pos:[x,y,z], look:[x,y,z], fov? }, ... ] }
 *   pos/look are world-space offsets from an anchor {x,y,z} (usually the
 *   traveller's ground point). `curve:'catmull'` (default) gives a smooth
 *   spline through keyframes; `'smooth'` eases between them as held poses.
 */

export const DIRECTOR_MODES = {
  GROUND: 'ground',
  RUNNING: 'running',
  TAKEOFF: 'takeoff',
  HIGH_GLIDE: 'highGlide',
  LOW_GLIDE: 'lowGlide',
  DIVING: 'diving',
  LANDING: 'landing',
  SOUL: 'soul',
  AWAKENING: 'awakening',
  PHOTO: 'photo',
  CINEMATIC: 'cinematic'
};

/* ------------------------------------------------------------------ */
/* Showcase paths                                                      */
/* ------------------------------------------------------------------ */

export const SHOWCASE_PATHS = {
  /* A slow, majestic orbit around the anchor. Closes on itself. */
  orbit: {
    loop: true,
    curve: 'catmull',
    keyframes: [
      { t: 0, pos: [16, 5.5, 0], look: [0, 1.2, 0], fov: 52 },
      { t: 6, pos: [0, 5.5, 16], look: [0, 1.2, 0], fov: 52 },
      { t: 12, pos: [-16, 5.5, 0], look: [0, 1.2, 0], fov: 52 },
      { t: 18, pos: [0, 5.5, -16], look: [0, 1.2, 0], fov: 52 },
      { t: 24, pos: [16, 5.5, 0], look: [0, 1.2, 0], fov: 52 }
    ]
  },

  /* Push in from high and far to a gentle close-up. */
  reveal: {
    loop: false,
    curve: 'smooth',
    keyframes: [
      { t: 0, pos: [0, 30, 46], look: [0, 0, 0], fov: 46 },
      { t: 10, pos: [0, 4, 10], look: [0, 1.4, 0], fov: 56 }
    ]
  },

  /* Low, fast sweeping pass that skims the field. */
  flythrough: {
    loop: true,
    curve: 'catmull',
    keyframes: [
      { t: 0, pos: [-30, 2.4, 26], look: [0, 1.0, 0], fov: 62 },
      { t: 4, pos: [0, 1.7, 0], look: [0, 1.0, 0], fov: 58 },
      { t: 8, pos: [30, 2.4, 26], look: [0, 1.0, 0], fov: 62 },
      { t: 12, pos: [0, 1.7, 0], look: [0, 1.0, 0], fov: 58 },
      { t: 16, pos: [-30, 2.4, 26], look: [0, 1.0, 0], fov: 62 }
    ]
  },

  /* Rise from the grass up above the field, looking down over it. */
  ascent: {
    loop: false,
    curve: 'smooth',
    keyframes: [
      { t: 0, pos: [0, 1.8, 8], look: [0, 2.0, 0], fov: 58 },
      { t: 12, pos: [0, 40, 8], look: [0, 0, 0], fov: 50 }
    ]
  }
};

function smoothstep01(t) {
  t = clamp(t, 0, 1);
  return t * t * (3 - 2 * t);
}

function lerp(a, b, t) {
  return a + (b - a) * t;
}

/* Catmull-Rom through keyframe positions: continuous, smooth camera motion. */
function catmullPoint(kfs, i, u) {
  const n = kfs.length;
  const p0 = i > 0 ? kfs[i - 1].pos : kfs[i].pos;
  const p1 = kfs[i].pos;
  const p2 = kfs[i + 1].pos;
  const p3 = i + 2 < n ? kfs[i + 2].pos : kfs[i + 1].pos;
  const u2 = u * u;
  const u3 = u2 * u;
  const out = [0, 0, 0];
  for (let k = 0; k < 3; k++) {
    out[k] = 0.5 * (
      (2 * p1[k]) +
      (-p0[k] + p2[k]) * u +
      (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * u2 +
      (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * u3
    );
  }
  return out;
}

/* Find the segment (index, local u) containing time tt, clamped to the path. */
function locateKeyframe(kfs, tt) {
  const n = kfs.length;
  if (n === 0) return { i: -1, u: 0 };
  if (n === 1) return { i: 0, u: 0 };
  if (tt <= kfs[0].t) return { i: 0, u: 0 };
  for (let i = 0; i < n - 1; i++) {
    if (tt <= kfs[i + 1].t) {
      const span = kfs[i + 1].t - kfs[i].t;
      return { i, u: span > 0 ? (tt - kfs[i].t) / span : 0 };
    }
  }
  return { i: n - 2, u: 1 };
}

/*
 * Sample a showcase path at time `t` (seconds) into world-space `out`:
 *   out.pos = [x, y, z], out.look = [x, y, z], out.fov = number
 * `anchor` is { x, y, z }; pos/look offsets are added to it.
 */
export function sampleShowcasePath(path, t, anchor, out = {}) {
  const kfs = path.keyframes;
  const duration = path.duration || (kfs.length ? kfs[kfs.length - 1].t : 1) || 1;
  const ax = anchor ? anchor.x : 0;
  const ay = anchor ? anchor.y : 0;
  const az = anchor ? anchor.z : 0;

  let tt = clamp(t, 0, duration);
  if (path.loop) tt = ((t % duration) + duration) % duration;

  const { i, u } = locateKeyframe(kfs, tt);
  const a = kfs[i];
  const b = kfs[Math.min(i + 1, kfs.length - 1)];

  let pos;
  if (path.curve === 'smooth') {
    const s = smoothstep01(u);
    pos = [lerp(a.pos[0], b.pos[0], s), lerp(a.pos[1], b.pos[1], s), lerp(a.pos[2], b.pos[2], s)];
  } else {
    pos = catmullPoint(kfs, i, u);
  }

  const s = smoothstep01(u);
  const look = [lerp(a.look[0], b.look[0], s), lerp(a.look[1], b.look[1], s), lerp(a.look[2], b.look[2], s)];
  const fov = lerp(a.fov, b.fov, s);

  out.pos = [ax + pos[0], ay + pos[1], az + pos[2]];
  out.look = [ax + look[0], ay + look[1], az + look[2]];
  out.fov = fov;
  return out;
}

/* ------------------------------------------------------------------ */
/* CameraRig                                                           */
/* ------------------------------------------------------------------ */

export class CameraRig {
  constructor(camera, terrain) {
    this.camera = camera;
    this.terrain = terrain;
    this.yaw = 0;
    this.pitch = 0.2;
    this.zoom = 0;
    this.distance = 7.4;
    this.currentDistance = 7.4;
    this.manualTimer = 0;
    this.baseFov = 58;
    this.position = new THREE.Vector3();
    this.focus = new THREE.Vector3();
    this.forward = new THREE.Vector3(0, 0, 1);
    this.roll = 0;          // bank/roll feel while gliding (radians)
    this.pitchBias = 0;     // dive/climb framing bias (radians)
    this.tuneDamping = 1;   // dev tuning multiplier (set by the flight tuner)
    this.tuneLookAhead = 1; // dev tuning multiplier

    // Director state.
    this.mode = DIRECTOR_MODES.GROUND;
    this.cinematic = false;
    this.photo = false;
    this._cinematic = null;   // active showcase/entered path
    this._moment = null;      // { mode, until } temporary beat override
    this._clock = 0;          // cumulative local time (seconds)
    this._landingTimer = 0;
    this._takeoffTimer = 0;
    this._wasFlying = false;
    this._wasGrounded = true;
    this._sample = {};
    this._lastWorldFocus = new THREE.Vector3();
    this._pitchOffset = 0;   // smoothed per-mode pitch offset (continuous across modes)
    this._lookAhead = 0;     // smoothed look-ahead seconds
  }

  setYaw(yaw) {
    this.yaw = yaw;
    this.manualTimer = 0;
  }

  rotate(dx, dy, sensitivity = 1) {
    this.yaw -= dx * 0.0034 * sensitivity;
    this.pitch = clamp(this.pitch + dy * 0.0028 * sensitivity, -0.35, 1.2);
    this.manualTimer = 1.4;
  }

  addZoom(delta) {
    this.zoom = clamp(this.zoom + delta, -2.6, 5.5);
  }

  /* Immediately allow the camera to swing in behind the traveller again. */
  recenter() {
    this.manualTimer = 0;
  }

  /* ------------------------------------------------------------------ */
  /* Director controls                                                   */
  /* ------------------------------------------------------------------ */

  /* Enter/leave photo mode: a fully manual orbit with no follow, roll or kick. */
  setPhoto(on) {
    this.photo = !!on;
    if (on) this.manualTimer = 1.4;
  }

  /* Force a director mode for a short beat, e.g. setMoment('soul', 2.5). */
  setMoment(mode, seconds = 2) {
    this._moment = { mode, until: this._clock + Math.max(0, seconds) };
    this.mode = mode;
  }

  clearMoment() {
    this._moment = null;
  }

  /*
   * Play a keyframed cinematic. `keyframes` uses the showcase format;
   * `options` may carry { loop, curve, duration, anchor }.
   */
  enterCinematic(keyframes, options = {}) {
    const path = {
      keyframes,
      loop: !!options.loop,
      curve: options.curve || 'catmull',
      duration: options.duration
    };
    this._cinematic = {
      path,
      anchor: options.anchor || this._anchorFromFocus(),
      t: 0
    };
    this.cinematic = true;
    this.mode = DIRECTOR_MODES.CINEMATIC;
    return true;
  }

  exitCinematic() {
    this._cinematic = null;
    this.cinematic = false;
    this.manualTimer = 0;
  }

  /*
   * Play a named SHOWCASE_PATHS entry. `t` is the starting time offset
   * (seconds, default 0) so footage can begin mid-path. `anchor` is an
   * optional { x, y, z } world point; defaults to the current focus.
   */
  playShowcase(name, t = 0, anchor = null) {
    const def = SHOWCASE_PATHS[name];
    if (!def) return false;
    this.enterCinematic(def.keyframes, {
      loop: def.loop,
      curve: def.curve,
      duration: def.duration,
      anchor: anchor || undefined
    });
    this._cinematic.t = t;
    return true;
  }

  stopShowcase() {
    this.exitCinematic();
  }

  _anchorFromFocus() {
    return {
      x: this._lastWorldFocus.x,
      y: this._lastWorldFocus.y,
      z: this._lastWorldFocus.z
    };
  }

  /* ------------------------------------------------------------------ */
  /* Per-frame director                                                  */
  /* ------------------------------------------------------------------ */

  update(dt, player, origin) {
    dt = clamp(dt, 0, 0.05);
    this._clock += dt;
    this.manualTimer = Math.max(0, this.manualTimer - dt);

    const events = player.events || [];
    if (events.includes('land') || events.includes('touchdown')) this._landingTimer = 1.0;
    else this._landingTimer = Math.max(0, this._landingTimer - dt);

    if (!this._wasFlying && player.flying) this._takeoffTimer = 1.3;
    else this._takeoffTimer = Math.max(0, this._takeoffTimer - dt);

    // Active showcase path takes over completely.
    if (this._cinematic) {
      this._cinematic.t += dt;
      this._applyCinematic(player, origin);
      this._wasFlying = player.flying;
      this._wasGrounded = player.grounded;
      return;
    }

    const mode = this._resolveMode(player);
    const p = this._modeParams(mode, player);
    this.mode = mode;

    const speed = Math.hypot(player.vx, player.vz);
    const flyBlend = player.flying ? 1 : 0;

    // Swing in behind the traveller when the mode wants it and the player
    // isn't steering the camera by hand.
    if (p.followYaw && this.manualTimer <= 0 && (flyBlend || player.groundSpeed > 3)) {
      const desired = player.yaw;
      const rate = p.yawRate + clamp((speed - 8) * (flyBlend ? 0.02 : 0.05), 0, 0.6);
      this.yaw += angleDelta(this.yaw, desired) * (1 - Math.exp(-rate * dt));
    }

    const aspect = this.camera.aspect || 1.6;
    const portrait = aspect < 1 ? 1 - aspect : 0;
    const baseDistance = (p.distance + this.zoom) * (1 + portrait * 0.9);
    this.distance = clamp(baseDistance, 3.6, 24);
    this.currentDistance += (this.distance - this.currentDistance) * (1 - Math.exp(-5 * dt));
    const dist = this.currentDistance;

    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    this.forward.set(fx, 0, fz);

    // Camera anchor: the smoothed player position with NO look-ahead. The
    // lead is applied only to the look target below, so the camera never
    // drifts onto the traveller at speed (the old bug pulled the camera onto
    // the character during a dive and made it vanish).
    const focusY = player.y + p.focusHeight;
    this.smoothFocus = this.smoothFocus || new THREE.Vector3(player.x, focusY, player.z);
    const ease = p.damping * this.tuneDamping;
    const fEase = p.focusDamping * this.tuneDamping;
    this.smoothFocus.x += (player.x - this.smoothFocus.x) * (1 - Math.exp(-ease * dt));
    this.smoothFocus.y += (focusY - this.smoothFocus.y) * (1 - Math.exp(-fEase * dt));
    this.smoothFocus.z += (player.z - this.smoothFocus.z) * (1 - Math.exp(-ease * dt));
    const sfx = this.smoothFocus.x;
    const sfy = this.smoothFocus.y;
    const sfz = this.smoothFocus.z;

    // Dive/climb framing: a faint look-down while diving, look-up while climbing.
    const targetPitchBias = flyBlend * clamp(player.vy * p.climbPitch, -p.pitchBiasClamp, p.pitchBiasClamp);
    this.pitchBias += (targetPitchBias - this.pitchBias) * (1 - Math.exp(-3 * dt));

    // The per-mode pitch offset and look-ahead are the only camera parameters
    // that were applied raw; smooth them so crossing a mode boundary
    // (ground -> takeoff -> glide) never snaps the framing.
    this._pitchOffset += (p.pitchOffset - this._pitchOffset) * (1 - Math.exp(-6 * dt));
    this._lookAhead += (p.lookAhead * this.tuneLookAhead - this._lookAhead) * (1 - Math.exp(-6 * dt));

    const cosPitch = Math.cos(this.pitch + this._pitchOffset);
    const sinPitch = Math.sin(this.pitch + this._pitchOffset);
    const horizontal = cosPitch * dist;
    let camAbsX = sfx - fx * horizontal;
    let camAbsZ = sfz - fz * horizontal;
    let camY = sfy + (sinPitch + this.pitchBias) * dist + 0.35;

    // Keep the camera above the terrain, including between it and the player.
    const groundAtCam = this.terrain.heightAt(camAbsX, camAbsZ);
    camY = Math.max(camY, groundAtCam + 1.1);
    for (const k of [0.35, 0.65]) {
      const sx = sfx + (camAbsX - sfx) * k;
      const sz = sfz + (camAbsZ - sfz) * k;
      const sy = sfy + (camY - sfy) * k;
      const ground = this.terrain.heightAt(sx, sz);
      if (sy < ground + 0.85) camY += (ground + 0.85 - sy) * 1.15;
    }

    this.position.set(camAbsX - origin.x, camY, camAbsZ - origin.z);
    this.camera.position.copy(this.position);

    // Look target leads along the travel direction (capped so the traveller
    // stays comfortably in frame), while the camera keeps its full distance.
    const leadDist = clamp(this._lookAhead * speed, 0, 5);
    const dirX = speed > 0.5 ? player.vx / speed : fx;
    const dirZ = speed > 0.5 ? player.vz / speed : fz;
    const lookX = sfx + dirX * leadDist + fx * 1.2;
    const lookY = sfy + 0.25 + this.pitchBias * 0.5;
    const lookZ = sfz + dirZ * leadDist + fz * 1.2;
    this.focus.set(lookX - origin.x, lookY, lookZ - origin.z);
    this.camera.lookAt(this.focus);

    // Roll into turns while flying for a banking feel (smooth, subtle).
    const targetRoll = flyBlend * clamp(player.bank * p.rollGain, -0.34, 0.34);
    this.roll += (targetRoll - this.roll) * (1 - Math.exp(-4.2 * dt));
    if (Math.abs(this.roll) > 1e-4) this.camera.rotateZ(this.roll);

    // Speed-dependent FOV: opens with airspeed, more in a dive, eases back
    // as the glide settles so the horizon never snaps.
    const air = player.airSpeed || speed;
    const diveKick = player.diving ? clamp((-player.vy - 4) * 0.35, 1.5, 4.5) : 0;
    const speedKick = flyBlend
      ? clamp((air - 8) * 0.55, 0, 7.5) + diveKick
      : clamp((player.groundSpeed - 6) * 0.5, 0, 2.5);
    const targetFov = this.baseFov + portrait * 18 + p.fovAdd + speedKick;
    this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-2.4 * dt));
    this.camera.updateProjectionMatrix();

    this._lastWorldFocus.set(sfx, sfy, sfz);
    this._wasFlying = player.flying;
    this._wasGrounded = player.grounded;
  }

  _resolveMode(player) {
    // Temporary beats (soul discovery, awakening) win while their timer runs.
    if (this._moment && this._clock < this._moment.until) return this._moment.mode;
    if (this._moment) this._moment = null;

    if (this.photo) return DIRECTOR_MODES.PHOTO;

    const flying = player.flying;

    if (!flying) {
      if (this._landingTimer > 0) return DIRECTOR_MODES.LANDING;
      if (player.grounded && player.groundSpeed > 6.2) return DIRECTOR_MODES.RUNNING;
      return DIRECTOR_MODES.GROUND;
    }

    if (this._takeoffTimer > 0) return DIRECTOR_MODES.TAKEOFF;
    if (player.diving && player.vy < -3) return DIRECTOR_MODES.DIVING;
    if (player.altitude > 34) return DIRECTOR_MODES.HIGH_GLIDE;
    return DIRECTOR_MODES.LOW_GLIDE;
  }

  _modeParams(mode, player) {
    const base = {
      distance: 7.4,
      focusHeight: 1.55,
      pitchOffset: 0,
      fovAdd: 0,
      lookAhead: 0,
      followYaw: false,
      yawRate: 3,
      rollGain: 0.45,
      damping: 18,
      focusDamping: 9,
      climbPitch: 0.018,
      pitchBiasClamp: 0.14
    };

    switch (mode) {
      case DIRECTOR_MODES.RUNNING:
        return { ...base, distance: 8.0, focusHeight: 1.5, pitchOffset: -0.04, fovAdd: 2, lookAhead: 0.12, followYaw: true, yawRate: 2.2, damping: 16 };
      case DIRECTOR_MODES.TAKEOFF:
        return { ...base, distance: 8.5, focusHeight: 1.6, pitchOffset: -0.24, fovAdd: 4, lookAhead: 0.18, followYaw: true, yawRate: 3.4, damping: 20, climbPitch: 0.02, pitchBiasClamp: 0.16 };
      case DIRECTOR_MODES.HIGH_GLIDE:
        return { ...base, distance: 9.6, focusHeight: 1.9, pitchOffset: -0.08, fovAdd: 6, lookAhead: 0.34, followYaw: true, yawRate: 1.8, damping: 11, focusDamping: 6, rollGain: 0.5 };
      case DIRECTOR_MODES.LOW_GLIDE:
        return { ...base, distance: 7.6, focusHeight: 1.4, pitchOffset: -0.14, fovAdd: 3, lookAhead: 0.22, followYaw: true, yawRate: 2.4, damping: 16, focusDamping: 8 };
      case DIRECTOR_MODES.DIVING:
        return { ...base, distance: 8.0, focusHeight: 1.8, pitchOffset: 0.16, fovAdd: 10, lookAhead: 0.3, followYaw: true, yawRate: 2.6, damping: 20, rollGain: 0.55, climbPitch: 0.03, pitchBiasClamp: 0.2 };
      case DIRECTOR_MODES.LANDING:
        return { ...base, distance: 7.8, focusHeight: 1.4, pitchOffset: 0.06, fovAdd: 1, lookAhead: 0.08, followYaw: true, yawRate: 3.0, damping: 22 };
      case DIRECTOR_MODES.SOUL:
        return { ...base, distance: 6.4, focusHeight: 2.1, pitchOffset: -0.1, fovAdd: -4, lookAhead: 0, followYaw: false, damping: 6, focusDamping: 5, rollGain: 0 };
      case DIRECTOR_MODES.AWAKENING:
        return { ...base, distance: 10.5, focusHeight: 2.6, pitchOffset: -0.34, fovAdd: 9, lookAhead: 0, followYaw: false, damping: 4, focusDamping: 4, rollGain: 0 };
      case DIRECTOR_MODES.PHOTO:
        return { ...base, distance: 7.4, focusHeight: 1.55, pitchOffset: 0, fovAdd: 0, lookAhead: 0, followYaw: false, damping: 5, focusDamping: 5, rollGain: 0, climbPitch: 0, pitchBiasClamp: 0 };
      case DIRECTOR_MODES.GROUND:
      default:
        return base;
    }
  }

  _applyCinematic(player, origin) {
    const c = this._cinematic;
    const sample = sampleShowcasePath(c.path, c.t, c.anchor, this._sample);
    const wx = sample.pos[0];
    const wy = sample.pos[1];
    const wz = sample.pos[2];
    const lx = sample.look[0];
    const ly = sample.look[1];
    const lz = sample.look[2];

    const ground = this.terrain.heightAt(wx, wz);
    const camY = Math.max(wy, ground + 1.1);

    this.position.set(wx - origin.x, camY, wz - origin.z);
    this.camera.position.copy(this.position);
    this.focus.set(lx - origin.x, ly, lz - origin.z);
    this.camera.lookAt(this.focus);
    this.camera.fov = sample.fov != null ? sample.fov : this.baseFov;
    this.camera.updateProjectionMatrix();
    this.roll = 0;
    this.pitchBias = 0;
    this._lastWorldFocus.set(lx, ly, lz);
  }
}
