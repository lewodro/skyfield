import { clamp, smoothstep } from './noise.js';

/*
 * Walking, jumping, gliding and flight. Pure simulation: no rendering or DOM,
 * so it runs in Node tests and in the browser unchanged.
 *
 * Heading convention: yaw 0 faces +Z; forward = (sin yaw, cos yaw),
 * screen-right = (-cos yaw, sin yaw).
 */

export const PLAYER = {
  walkSpeed: 5.2,
  sprintSpeed: 8.1,
  groundAccel: 11,
  jumpSpeed: 7.4,
  gravity: 22,
  flySpeed: 12.5,
  flyDiveSpeed: 19.5,
  flyAscendSpeed: 8.2,
  flyClimb: 7.2,
  flySink: 1.95,
  flyDive: 11.5,
  energyDrain: 18,
  energyRegen: 15,
  energyStart: 100,
  maxEnergyCap: 180,
  moteEnergy: 34,
  baseMaxEnergy: 100,
  ceiling: 280,
  walkRadius: 0.42,
  snapDrop: 0.62
};

export function forwardVector(yaw) {
  return [Math.sin(yaw), Math.cos(yaw)];
}

export function rightVector(yaw) {
  return [-Math.cos(yaw), Math.sin(yaw)];
}

export function angleDelta(from, to) {
  let d = (to - from) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return d;
}

export function maxEnergyForLights(lights) {
  return Math.min(PLAYER.maxEnergyCap, PLAYER.baseMaxEnergy + Math.floor(Math.max(0, lights) / 5) * 10);
}

function approachAngle(current, target, rate, dt) {
  return current + angleDelta(current, target) * (1 - Math.exp(-rate * dt));
}

export class Player {
  constructor() {
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.yaw = 0;
    this.grounded = true;
    this.flying = false;
    this.energy = PLAYER.energyStart;
    this.lights = 0;
    this.maxEnergy = PLAYER.baseMaxEnergy;
    this.walkPhase = 0;
    this.bank = 0;
    this.speed = 0;
    this.groundSpeed = 0;
    this.altitude = 0;
    this.slope = 0;
    this.updraft = 0;
    this.airTime = 0;
    this.jumpTime = 0;
    this.events = [];
    this.lastYawChange = 0;
  }

  spawn(point) {
    this.x = point.x;
    this.z = point.z;
    this.y = point.y;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.grounded = true;
    this.flying = false;
    this.updraft = 0;
    this.walkPhase = 0;
    this.bank = 0;
    this.airTime = 0;
    this.speed = 0;
  }

  teleport(x, z, terrain) {
    this.x = x;
    this.z = z;
    this.y = terrain.heightAt(x, z);
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.grounded = true;
    this.flying = false;
    this.updraft = 0;
  }

  setLights(lights) {
    this.lights = Math.max(0, lights | 0);
    this.maxEnergy = maxEnergyForLights(this.lights);
    this.energy = Math.min(this.energy, this.maxEnergy);
  }

  collectMote() {
    this.lights += 1;
    this.maxEnergy = maxEnergyForLights(this.lights);
    this.energy = Math.min(this.maxEnergy, this.energy + PLAYER.moteEnergy);
  }

  addEnergy(amount) {
    this.energy = clamp(this.energy + amount, 0, this.maxEnergy);
  }

  /*
   * controls: { forward, right, ascend, descend, jump }
   * jump is an edge-triggered press this frame; ascend is held.
   */
  update(dt, controls, cameraYaw, terrain, sunDir, time) {
    dt = clamp(dt, 0, 0.05);
    this.events.length = 0;
    const forward = clamp(controls.forward || 0, -1, 1);
    const right = clamp(controls.right || 0, -1, 1);
    const ascendHeld = !!controls.ascend;
    const descendHeld = !!controls.descend;
    const jumpPressed = !!controls.jump;

    const f = forwardVector(cameraYaw);
    const r = rightVector(cameraYaw);
    let mx = f[0] * forward + r[0] * right;
    let mz = f[1] * forward + r[1] * right;
    const inputLength = Math.hypot(mx, mz);
    if (inputLength > 1) {
      mx /= inputLength;
      mz /= inputLength;
    }
    const inputMag = Math.min(1, inputLength);

    const groundY = terrain.heightAt(this.x, this.z);
    const normal = terrain.normalAt(this.x, this.z);
    const slope = Math.hypot(normal[0], normal[2]) / Math.max(0.001, normal[1]);
    this.slope = slope;

    const wasGrounded = this.grounded;
    const previousYaw = this.yaw;
    let jumpedThisFrame = false;

    if (this.grounded) {
      this.y = groundY;
      this.vy = 0;
      this.flying = false;
      this.airTime = 0;
      this.jumpTime = 0;

      const sprint = inputMag > 0.1 && (controls.sprint || false);
      const slopeFactor = clamp(1 - slope * 0.42, 0.48, 1);
      const targetSpeed = (sprint ? PLAYER.sprintSpeed : PLAYER.walkSpeed) * slopeFactor * inputMag;
      const tx = inputMag > 0.05 ? mx * targetSpeed : 0;
      const tz = inputMag > 0.05 ? mz * targetSpeed : 0;
      const k = 1 - Math.exp(-PLAYER.groundAccel * dt);
      this.vx += (tx - this.vx) * k;
      this.vz += (tz - this.vz) * k;

      if (jumpPressed) {
        this.grounded = false;
        this.vy = PLAYER.jumpSpeed;
        this.jumpTime = 0;
        this.airTime = 0;
        jumpedThisFrame = true;
        this.events.push('jump');
      } else {
        this.energy = Math.min(this.maxEnergy, this.energy + PLAYER.energyRegen * dt);
      }
    }

    if (!this.grounded) {
      this.jumpTime += dt;
      this.airTime += dt;

      if (!this.flying) {
        // Ballistic jump or fall. Hold jump (or press it again) to take wing.
        if ((jumpPressed && !jumpedThisFrame) || (ascendHeld && this.jumpTime > 0.16)) {
          if (this.energy > 1 || this.airTime < 0.3) {
            this.flying = true;
            this.vy = Math.max(this.vy, 2.3);
            this.energy = Math.max(0, this.energy - 2);
            this.events.push('fly');
          }
        } else {
          this.vy = Math.max(-40, this.vy - PLAYER.gravity * dt);
          const rate = 1 - Math.exp(-2.4 * dt);
          const tx = inputMag > 0.05 ? mx * PLAYER.walkSpeed : 0;
          const tz = inputMag > 0.05 ? mz * PLAYER.walkSpeed : 0;
          this.vx += (tx - this.vx) * rate;
          this.vz += (tz - this.vz) * rate;
        }
      }

      if (this.flying) {
        // Updrafts: sun-facing slopes lift a glider.
        const altitude = this.y - groundY;
        let lift = 0;
        if (altitude > 0.6 && altitude < 48) {
          const facing = normal[0] * sunDir[0] + normal[1] * sunDir[1] + normal[2] * sunDir[2];
          const face = clamp((facing - 0.38) * 2.8, 0, 1);
          const steep = clamp(slope * 4.4, 0, 1);
          lift = face * steep * (1 - smoothstep(22, 48, altitude)) * (1 - smoothstep(0.6, 2.5, altitude) * 0.25);
        }
        this.updraft = lift;

        const speedBefore = Math.hypot(this.vx, this.vz);
        const climbing = ascendHeld && this.energy > 0;
        const diving = descendHeld && !climbing;

        let targetSpeed = PLAYER.flySpeed;
        if (diving) targetSpeed = PLAYER.flyDiveSpeed;
        if (climbing) targetSpeed = PLAYER.flyAscendSpeed;
        if (forward < -0.2 && inputMag > 0.1) targetSpeed *= 0.55;

        let tx = this.vx;
        let tz = this.vz;
        if (inputMag > 0.08) {
          tx = mx * targetSpeed;
          tz = mz * targetSpeed;
        } else if (speedBefore < 5.4) {
          // Gentle forward drift so a glide always feels like flying.
          tx = f[0] * 4.6;
          tz = f[1] * 4.6;
        } else {
          const keep = diving ? 1.12 : 0.985;
          tx = this.vx * keep;
          tz = this.vz * keep;
        }
        const rate = 1 - Math.exp(-(diving ? 2.7 : 2.0) * dt);
        this.vx += (tx - this.vx) * rate;
        this.vz += (tz - this.vz) * rate;

        let targetVy;
        if (climbing) {
          targetVy = PLAYER.flyClimb;
          this.energy = Math.max(0, this.energy - PLAYER.energyDrain * dt);
          if (this.energy <= 0) this.events.push('exhausted');
        } else if (diving) {
          targetVy = -PLAYER.flyDive;
        } else {
          targetVy = -PLAYER.flySink + lift * 5.9;
        }
        const vyRate = 1 - Math.exp(-(climbing ? 4.5 : diving ? 3.6 : 3.0) * dt);
        this.vy += (targetVy - this.vy) * vyRate;

        // Exhausted wings still glide; they just stop lifting.
        if (this.energy <= 0 && climbing) this.vy = Math.min(this.vy, -0.6);

        if (this.y > PLAYER.ceiling) {
          const over = this.y - PLAYER.ceiling;
          this.vy = Math.min(this.vy, -1.2 - over * 0.08);
        }
      }

      this.y += this.vy * dt;
      // If the terrain rose into us while flying or falling, land.
      const landingY = terrain.heightAt(this.x, this.z);
      if (this.y <= landingY + 0.02 && this.vy <= 0.6) {
        const impact = -this.vy;
        this.y = landingY;
        this.vy = 0;
        this.grounded = true;
        if (this.flying || this.airTime > 0.1 || impact > 2) {
          this.events.push('land');
        }
        this.flying = false;
        this.updraft = 0;
        this.vx *= 0.55;
        this.vz *= 0.55;
      }
    }

    if (!this.flying) this.updraft = 0;

    // Horizontal position uses the pre-clamp velocity (state after integration).
    this.x += this.vx * dt;
    this.z += this.vz * dt;

    // The ground may have changed under a grounded traveller.
    const newGround = terrain.heightAt(this.x, this.z);
    if (this.grounded) {
      this.y = newGround;
    } else if (this.y < newGround) {
      this.y = newGround;
      if (this.vy < 0) {
        this.grounded = true;
        this.flying = false;
        this.vy = 0;
        this.updraft = 0;
        this.events.push('land');
      }
    }

    this.speed = Math.hypot(this.vx, this.vy, this.vz);
    this.groundSpeed = Math.hypot(this.vx, this.vz);
    this.altitude = Math.max(0, this.y - newGround);

    // Face travel direction when moving.
    if (this.groundSpeed > 0.6) {
      const targetYaw = Math.atan2(this.vx, this.vz);
      const rate = this.grounded ? 10 : 5.5;
      this.yaw = approachAngle(this.yaw, targetYaw, rate, dt);
      this.lastYawChange = angleDelta(previousYaw, this.yaw) / Math.max(dt, 0.0001);
    } else {
      this.lastYawChange *= 0.9;
    }

    // Lean into turns while flying, and a touch when strafing on foot.
    const targetBank = this.flying
      ? clamp(this.lastYawChange * 0.075 + right * 0.16, -0.5, 0.5)
      : clamp(this.lastYawChange * 0.02, -0.12, 0.12);
    this.bank += (targetBank - this.bank) * (1 - Math.exp(-6 * dt));

    if (this.grounded && this.groundSpeed > 0.35) {
      this.walkPhase += this.groundSpeed * dt * 2.25;
    }

    // A small landing puff event is useful for splats and sound.
    if (!wasGrounded && this.grounded) {
      const impact = Math.max(0, Math.min(1, this.airTime * 0.6));
      this.lastLanding = impact;
    }
    return this.events;
  }

  snapshot() {
    return {
      x: this.x,
      y: this.y,
      z: this.z,
      vx: this.vx,
      vy: this.vy,
      vz: this.vz,
      yaw: this.yaw,
      grounded: this.grounded,
      flying: this.flying,
      energy: this.energy,
      maxEnergy: this.maxEnergy,
      lights: this.lights,
      altitude: this.altitude,
      speed: this.speed,
      updraft: this.updraft,
      walkPhase: this.walkPhase,
      bank: this.bank
    };
  }
}
