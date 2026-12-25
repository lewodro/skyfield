import * as THREE from 'three';
import { clamp } from './noise.js';
import { angleDelta } from './player.js';

/*
 * Third-person orbit camera. Drag to look, wheel/pinch to zoom. While flying
 * it drifts in behind the traveller; on foot it stays where you put it.
 *
 * Momentum-aware follow: the focus point looks a little ahead along the
 * traveller's velocity so fast glides lead the frame instead of jerking it,
 * and it eases more slowly at speed. Flying adds a subtle speed FOV kick and a
 * gentle roll into turns so a glide banks like an aircraft, with a faint
 * dive/climb pitch bias — no aggressive shake.
 */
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
  }

  setYaw(yaw) {
    this.yaw = yaw;
    this.manualTimer = 0;
  }

  rotate(dx, dy, sensitivity = 1) {
    this.yaw -= dx * 0.0034 * sensitivity;
    this.pitch = clamp(this.pitch + dy * 0.0028 * sensitivity, -0.28, 1.12);
    this.manualTimer = 1.4;
  }

  addZoom(delta) {
    this.zoom = clamp(this.zoom + delta, -2.6, 5.5);
  }

  /* Immediately allow the camera to swing in behind the traveller again. */
  recenter() {
    this.manualTimer = 0;
  }

  update(dt, player, origin) {
    dt = clamp(dt, 0, 0.05);
    this.manualTimer = Math.max(0, this.manualTimer - dt);

    const speed = Math.hypot(player.vx, player.vz);
    const flyBlend = player.flying ? 1 : 0;

    // Swing in behind the traveller while gliding, unless the player is
    // steering the camera by hand.
    if (player.flying && speed > 5 && this.manualTimer <= 0) {
      const desired = player.yaw;
      // Faster flights relax the follow so fast turns don't snap.
      const rate = 1.35 + clamp((speed - 8) * 0.03, 0, 0.6);
      this.yaw += angleDelta(this.yaw, desired) * (1 - Math.exp(-rate * dt));
    }

    const aspect = this.camera.aspect || 1.6;
    const portrait = aspect < 1 ? 1 - aspect : 0;
    const baseDistance = (7.4 + flyBlend * 1.5 + this.zoom) * (1 + portrait * 0.9);
    this.distance = clamp(baseDistance, 3.6, 21);
    this.currentDistance += (this.distance - this.currentDistance) * (1 - Math.exp(-5 * dt));
    const dist = this.currentDistance;

    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    this.forward.set(fx, 0, fz);

    // Momentum-aware focus: look a little ahead along the velocity so a fast
    // glide leads the frame; ease more gently the faster we go.
    const lookAhead = flyBlend * clamp(speed * 0.16, 0, 4.2);
    const focusX = player.x + player.vx * lookAhead * 0.06;
    const focusY = player.y + 1.55 + flyBlend * 0.25;
    const focusZ = player.z + player.vz * lookAhead * 0.06;
    this.smoothFocus = this.smoothFocus || new THREE.Vector3(focusX, focusY, focusZ);
    const ease = 18 - flyBlend * clamp(speed * 0.4, 0, 9);
    this.smoothFocus.x += (focusX - this.smoothFocus.x) * (1 - Math.exp(-ease * dt));
    this.smoothFocus.y += (focusY - this.smoothFocus.y) * (1 - Math.exp(-9 * dt));
    this.smoothFocus.z += (focusZ - this.smoothFocus.z) * (1 - Math.exp(-ease * dt));
    const sfx = this.smoothFocus.x;
    const sfy = this.smoothFocus.y;
    const sfz = this.smoothFocus.z;

    // Dive/climb framing: a faint look-down while diving, look-up while climbing.
    const targetPitchBias = flyBlend * clamp(player.vy * 0.018, -0.14, 0.14);
    this.pitchBias += (targetPitchBias - this.pitchBias) * (1 - Math.exp(-3 * dt));

    const cosPitch = Math.cos(this.pitch);
    const sinPitch = Math.sin(this.pitch);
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

    // Aim slightly above the focus so the horizon opens up.
    const lookX = sfx + fx * 1.5;
    const lookY = sfy + 0.25 + this.pitchBias * 0.5;
    const lookZ = sfz + fz * 1.5;
    this.focus.set(lookX - origin.x, lookY, lookZ - origin.z);
    this.camera.lookAt(this.focus);

    // Roll into turns while flying for a banking feel (smooth, subtle).
    const targetRoll = flyBlend * clamp(player.bank * 0.9, -0.34, 0.34);
    this.roll += (targetRoll - this.roll) * (1 - Math.exp(-5 * dt));
    if (Math.abs(this.roll) > 1e-4) this.camera.rotateZ(this.roll);

    // Subtle speed-dependent FOV: opens up with speed, a touch more in a dive.
    const speedKick = flyBlend * clamp((speed - 8) * 0.55, 0, 8) + flyBlend * (player.diving ? 2.5 : 0);
    const targetFov = this.baseFov + portrait * 18 + speedKick;
    this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-3 * dt));
    this.camera.updateProjectionMatrix();
  }
}
