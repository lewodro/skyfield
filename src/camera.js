import * as THREE from 'three';
import { clamp } from './noise.js';
import { angleDelta } from './player.js';

/*
 * Third-person orbit camera. Drag to look, wheel/pinch to zoom. While flying
 * it drifts in behind the traveller; on foot it stays where you put it.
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
    if (player.flying && speed > 5 && this.manualTimer <= 0) {
      const desired = player.yaw;
      const rate = 1 - Math.exp(-1.35 * dt);
      this.yaw += angleDelta(this.yaw, desired) * rate;
    }

    const flyBlend = player.flying ? 1 : 0;
    const aspect = this.camera.aspect || 1.6;
    const portrait = aspect < 1 ? 1 - aspect : 0;
    const baseDistance = (7.4 + flyBlend * 1.5 + this.zoom) * (1 + portrait * 0.9);
    this.distance = clamp(baseDistance, 3.6, 21);
    this.currentDistance += (this.distance - this.currentDistance) * (1 - Math.exp(-5 * dt));
    const dist = this.currentDistance;

    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    this.forward.set(fx, 0, fz);

    const focusX = player.x;
    const focusY = player.y + 1.55 + flyBlend * 0.25;
    const focusZ = player.z;
    this.smoothFocus = this.smoothFocus || new THREE.Vector3(focusX, focusY, focusZ);
    this.smoothFocus.x += (focusX - this.smoothFocus.x) * (1 - Math.exp(-18 * dt));
    this.smoothFocus.y += (focusY - this.smoothFocus.y) * (1 - Math.exp(-9 * dt));
    this.smoothFocus.z += (focusZ - this.smoothFocus.z) * (1 - Math.exp(-18 * dt));

    const cosPitch = Math.cos(this.pitch);
    const sinPitch = Math.sin(this.pitch);
    const horizontal = cosPitch * dist;
    let camAbsX = focusX - fx * horizontal;
    let camAbsZ = focusZ - fz * horizontal;
    let camY = focusY + sinPitch * dist + 0.35;

    // Keep the camera above the terrain, including between it and the player.
    const groundAtCam = this.terrain.heightAt(camAbsX, camAbsZ);
    camY = Math.max(camY, groundAtCam + 1.1);
    for (const k of [0.35, 0.65]) {
      const sx = focusX + (camAbsX - focusX) * k;
      const sz = focusZ + (camAbsZ - focusZ) * k;
      const sy = focusY + (camY - focusY) * k;
      const ground = this.terrain.heightAt(sx, sz);
      if (sy < ground + 0.85) camY += (ground + 0.85 - sy) * 1.15;
    }

    // A tiny lift when flying fast so the horizon opens up.
    camY += Math.sin(this.pitch) * 0.0;
    const shake = player.flying ? Math.min(1, speed / 22) : 0;
    const tx = player.time || 0;
    camY += Math.sin(tx * 7.1) * 0.012 * shake;
    camAbsX += Math.cos(tx * 5.3) * 0.01 * shake;

    this.position.set(camAbsX - origin.x, camY, camAbsZ - origin.z);
    this.camera.position.copy(this.position);
    const lookX = focusX + fx * 1.5;
    const lookY = focusY + 0.25;
    const lookZ = focusZ + fz * 1.5;
    this.focus.set(lookX - origin.x, lookY, lookZ - origin.z);
    this.camera.lookAt(this.focus);

    const targetFov = this.baseFov + portrait * 18 + (player.flying ? clamp((speed - 8) * 0.55, 0, 7) : 0);
    this.camera.fov += (targetFov - this.camera.fov) * (1 - Math.exp(-3 * dt));
    this.camera.updateProjectionMatrix();
  }
}
