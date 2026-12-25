import { clamp, smoothstep } from './noise.js';

/*
 * Walking, jumping, gliding and flight. Pure simulation: no rendering or DOM,
 * so it runs in Node tests and in the browser unchanged.
 *
 * Heading convention: yaw 0 faces +Z; forward = (sin yaw, cos yaw),
 * screen-right = (-cos yaw, sin yaw).
 *
 * Flight is a momentum model, not a spectator hover:
 *   - gravity + wing lift + speed-dependent lift + drag set the vertical rate,
 *   - diving trades altitude for airspeed, releasing the dive turns that
 *     airspeed back into altitude (the "zoom climb" / soar),
 *   - banking comes from steering, wind currents drift and lift the glider,
 *   - powered climb (hold ascend) spends energy; ordinary gliding is free.
 *
 * Wind is optional and opt-in: game.js may attach
 *     player.wind = new WindField(terrain, seed)
 * and update() will sample it every frame. `new Player()` stays zero-arg and
 * windless (so tests run with no wind unless they attach one).
 */

export const PLAYER = {
  // grounded movement
  walkSpeed: 5.2,
  sprintSpeed: 8.1,
  groundAccel: 11,   // run acceleration (1/s)
  runDecel: 14,      // run deceleration when the stick is released (1/s)
  jumpSpeed: 7.4,
  gravity: 22,

  // flight trim speeds
  flySpeed: 12.5,        // cruise airspeed
  flyDiveSpeed: 19.5,    // dive target airspeed
  flyAscendSpeed: 8.2,   // climb target airspeed (climbing bleeds speed)
  flyClimb: 7.2,         // powered climb rate (m/s vertical)
  flySink: 1.95,         // cruise sink rate (m/s)
  flyDive: 11.5,         // dive sink rate (m/s)
  diveSpeedGain: 0.12,   // extra airspeed per m/s of descent while diving

  // momentum / aerodynamics
  wingLift: 16.15,       // base wing lift that offsets gravity at cruise (m/s^2)
  verticalDrag: 3.0,     // linear vertical drag (1/s)
  liftK: 5.0,            // dynamic lift per m/s of excess speed (the soar)
  climbAccel: 23.0,      // powered-climb control acceleration (m/s^2) — softened so a climb breathes in
  diveAccel: 24.0,       // dive control acceleration, nose-down (m/s^2) — softened so a dive builds gradually
  pullUpBleed: 1.2,      // speed -> altitude trade while soaring (1/s per m/s climb)
  stallSpeed: 4.0,       // below this airspeed the wing stalls (m/s)
  stallSink: 0.6,        // extra sink force while stalled (m/s^2)
  updraftLift: 14.0,     // vertical lift per unit updraft (m/s^2)
  glideRatio: 6.4,       // nominal lift/drag at cruise (informational)
  turnRate: 2.0,         // flight turn authority (1/s)
  glideDrag: 0.3,        // gentle airspeed decay while coasting above cruise (1/s) — a touch more momentum retention for the zoom-climb

  // wind coupling (only when player.wind is attached)
  windCarry: 1.0,        // fraction of horizontal wind added to ground velocity
  windThermalScale: 0.25,// wind.y (m/s) -> updraft units (0..~1)

  // energy / stamina
  energyDrain: 18,
  energyRegen: 15,
  energyStart: 100,
  maxEnergyCap: 180,
  moteEnergy: 34,
  baseMaxEnergy: 100,

  // world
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
    this.groundVX = 0;
    this.groundVZ = 0;
    this.updraft = 0;
    this.airTime = 0;
    this.jumpTime = 0;
    this.lastLanding = 0;
    this.events = [];
    this.lastYawChange = 0;

    // momentum / stamina state (read by game.js + UI, extended from the base)
    this.stamina = 1;        // normalized energy (0..1)
    this.airSpeed = 0;       // horizontal airspeed (m/s)
    this.diving = false;     // currently nose-down
    this.glideRatio = 0;     // horizontal speed / sink while gliding
    this.impact = 0;         // landing impact (m/s at touchdown)
    this.wind = null;        // optional WindField instance (set by game.js)
    this.windVec = null;     // last sampled wind vector { x, z, y }
    this.climbBlend = 0;     // smoothed climb-control authority (eases Space in/out)
    this.diveBlend = 0;      // smoothed dive-control authority

    this._wasDiving = false;
    this._wasStalled = false;
    this._wasSoaring = false;
    this._wasGliding = false;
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
    this.airSpeed = 0;
    this.diving = false;
    this.impact = 0;
    this.stamina = this.maxEnergy > 0 ? this.energy / this.maxEnergy : 0;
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
    this.airSpeed = 0;
    this.diving = false;
    this.impact = 0;
  }

  setLights(lights) {
    this.lights = Math.max(0, lights | 0);
    this.maxEnergy = maxEnergyForLights(this.lights);
    this.energy = Math.min(this.energy, this.maxEnergy);
    this.stamina = this.maxEnergy > 0 ? this.energy / this.maxEnergy : 0;
  }

  collectMote() {
    this.lights += 1;
    this.maxEnergy = maxEnergyForLights(this.lights);
    this.energy = Math.min(this.maxEnergy, this.energy + PLAYER.moteEnergy);
    this.stamina = this.maxEnergy > 0 ? this.energy / this.maxEnergy : 0;
  }

  addEnergy(amount) {
    this.energy = clamp(this.energy + amount, 0, this.maxEnergy);
    this.stamina = this.maxEnergy > 0 ? this.energy / this.maxEnergy : 0;
  }

  /*
   * controls: { forward, right, jump, ascend, descend, sprint, ... }
   * jump is an edge-triggered press this frame; ascend/descend/sprint are held.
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
      this.diving = false;
      this.airTime = 0;
      this.jumpTime = 0;

      const sprint = inputMag > 0.1 && (controls.sprint || false);
      const slopeFactor = clamp(1 - slope * 0.42, 0.48, 1);
      const targetSpeed = (sprint ? PLAYER.sprintSpeed : PLAYER.walkSpeed) * slopeFactor * inputMag;
      const tx = inputMag > 0.05 ? mx * targetSpeed : 0;
      const tz = inputMag > 0.05 ? mz * targetSpeed : 0;
      // Faster decel than accel so releasing the stick snaps you to a stop.
      const accelRate = inputMag > 0.05 ? PLAYER.groundAccel : PLAYER.runDecel;
      const k = 1 - Math.exp(-accelRate * dt);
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
            this.vy = Math.max(this.vy, 0.8);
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
        const altitude = this.y - groundY;

        // --- wind currents (optional) ---
        let wy = 0;
        if (this.wind) {
          this.windVec = this.wind.sample(this.x, this.z, time, altitude);
          wy = this.windVec.y || 0;
        } else {
          this.windVec = null;
        }

        // --- thermal updraft: sun-facing slopes lift a glider ---
        let slopeThermal = 0;
        if (altitude > 0.6 && altitude < 48) {
          const facing = normal[0] * sunDir[0] + normal[1] * sunDir[1] + normal[2] * sunDir[2];
          const face = clamp((facing - 0.38) * 2.8, 0, 1);
          const steep = clamp(slope * 4.4, 0, 1);
          slopeThermal = face * steep * (1 - smoothstep(22, 48, altitude)) * (1 - smoothstep(0.6, 2.5, altitude) * 0.25);
        }
        // Wind thermals blend with the sun-slope lift into one updraft signal.
        const windThermal = clamp(wy, 0, 6) * PLAYER.windThermalScale;
        this.updraft = clamp(slopeThermal + windThermal, 0, 2);
        const updraftForce = this.updraft * PLAYER.updraftLift;

        const speedBefore = Math.hypot(this.vx, this.vz);
        const climbing = ascendHeld && this.energy > 0;
        const diving = descendHeld && !climbing;
        this.diving = diving;

        // Smooth control authority: powered ascent / dive ease in and out
        // instead of snapping, so holding Space gives a graceful lift rather
        // than a vertical impulse.
        const blendRate = 1 - Math.exp(-6.0 * dt);
        this.climbBlend += ((climbing ? 1 : 0) - this.climbBlend) * blendRate;
        this.diveBlend += ((diving ? 1 : 0) - this.diveBlend) * blendRate;

        // --- horizontal steering (drag toward a target airspeed) ---
        let targetSpeed = PLAYER.flySpeed;
        if (diving) targetSpeed = PLAYER.flyDiveSpeed + PLAYER.diveSpeedGain * clamp(-this.vy, 0, PLAYER.flyDive);
        if (climbing) targetSpeed = PLAYER.flyAscendSpeed;

        let tx = this.vx;
        let tz = this.vz;
        if (forward < -0.2 && inputMag > 0.1) {
          // Airbrake: pull back to shed speed for a controlled approach.
          targetSpeed = speedBefore * 0.5;
          tx = mx * targetSpeed;
          tz = mz * targetSpeed;
        } else if (inputMag > 0.08) {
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

        // Momentum: while gliding above cruise (after a dive), the excess
        // airspeed is held with only gentle drag, so dynamic lift can convert
        // it back into altitude instead of it vanishing into the steering.
        let rate;
        if (!diving && !climbing && inputMag > 0.08 && speedBefore > PLAYER.flySpeed) {
          rate = PLAYER.glideDrag;
        } else {
          rate = diving ? 2.7 : PLAYER.turnRate;
        }
        this.vx += (tx - this.vx) * (1 - Math.exp(-rate * dt));
        this.vz += (tz - this.vz) * (1 - Math.exp(-rate * dt));

        // --- momentum vertical dynamics ---
        const sh = Math.hypot(this.vx, this.vz);
        // Excess speed beyond cruise becomes lift (the soar). Nose-down dives
        // shed lift so the dive stays steep, then releasing converts the dive
        // speed back into altitude.
        const dynamicLift = diving ? 0 : PLAYER.liftK * Math.max(0, sh - PLAYER.flySpeed);
        // A stalled wing sinks faster until airspeed recovers.
        const stallSink = clamp(PLAYER.stallSpeed - sh, 0, PLAYER.stallSpeed) * PLAYER.stallSink;

        const controlAccel = PLAYER.climbAccel * this.climbBlend - PLAYER.diveAccel * this.diveBlend;

        const ay = -PLAYER.gravity
          + PLAYER.wingLift
          + dynamicLift
          + updraftForce
          - stallSink
          + controlAccel
          - PLAYER.verticalDrag * this.vy;
        this.vy += ay * dt;

        // --- energy: powered climb drains, gliding and diving are free ---
        if (climbing) {
          this.energy = Math.max(0, this.energy - PLAYER.energyDrain * dt);
          if (this.energy <= 0) {
            this.energy = 0;
            this.events.push('exhausted');
          }
        }

        // --- speed -> altitude: while soaring (no power), bleed airspeed ---
        if (!climbing && !diving && this.vy > 0 && sh > PLAYER.flySpeed) {
          const bleed = PLAYER.pullUpBleed * this.vy * dt;
          const ux = this.vx / (sh || 1);
          const uz = this.vz / (sh || 1);
          this.vx -= ux * bleed;
          this.vz -= uz * bleed;
        }

        this._emitFlightEvents(climbing, diving, sh);

        // The sky has a soft ceiling.
        if (this.y > PLAYER.ceiling) {
          const over = this.y - PLAYER.ceiling;
          this.vy = Math.min(this.vy, -1.2 - over * 0.08);
        }
      }

      this.y += this.vy * dt;
      // If the terrain rose into us while flying or falling, land.
      const landingY = terrain.heightAt(this.x, this.z);
      if (this.y <= landingY + 0.02 && this.vy <= 0.6) {
        this._land(landingY);
      }
    }

    if (!this.flying) this.updraft = 0;

    // Horizontal wind carry: ground velocity = air velocity + wind. The glider
    // flies relative to the air (so lift still depends on airspeed), but the
    // moving air carries it over the ground.
    const windX = this.flying && this.windVec ? this.windVec.x * PLAYER.windCarry : 0;
    const windZ = this.flying && this.windVec ? this.windVec.z * PLAYER.windCarry : 0;
    this.groundVX = this.vx + windX;
    this.groundVZ = this.vz + windZ;

    // Horizontal position uses the pre-clamp velocity (state after integration).
    this.x += this.groundVX * dt;
    this.z += this.groundVZ * dt;

    // The ground may have changed under a grounded traveller.
    const newGround = terrain.heightAt(this.x, this.z);
    if (this.grounded) {
      this.y = newGround;
    } else if (this.y < newGround) {
      if (this.vy < 0) this._land(newGround);
      else this.y = newGround;
    }

    this.speed = Math.hypot(this.groundVX, this.vy, this.groundVZ);
    this.groundSpeed = Math.hypot(this.groundVX, this.groundVZ);
    this.airSpeed = Math.hypot(this.vx, this.vz);
    this.altitude = Math.max(0, this.y - newGround);
    this.stamina = this.maxEnergy > 0 ? clamp(this.energy / this.maxEnergy, 0, 1) : 0;
    this.glideRatio = this.flying && this.vy < 0 ? this.airSpeed / Math.max(0.1, -this.vy) : 0;

    // Face travel direction when moving.
    if (this.groundSpeed > 0.6) {
      const targetYaw = Math.atan2(this.groundVX, this.groundVZ);
      const rate = this.grounded ? 10 : 5.5;
      this.yaw = approachAngle(this.yaw, targetYaw, rate, dt);
      const rawYawChange = angleDelta(previousYaw, this.yaw) / Math.max(dt, 0.0001);
      // Low-pass the yaw rate so banking doesn't wobble on frame-to-frame noise.
      this.lastYawChange += (rawYawChange - this.lastYawChange) * (1 - Math.exp(-8 * dt));
    } else {
      this.lastYawChange *= Math.exp(-6 * dt);
    }

    // Lean into turns while flying (bank/roll), and a touch when strafing on foot.
    // Turning right (negative yaw delta) banks right (positive), matching the
    // strafe term so roll always tips toward the inside of the turn.
    const targetBank = this.flying
      ? clamp(-this.lastYawChange * 0.085 + right * 0.12, -0.55, 0.55)
      : clamp(-this.lastYawChange * 0.02, -0.12, 0.12);
    this.bank += (targetBank - this.bank) * (1 - Math.exp(-5.5 * dt));

    if (this.grounded && this.groundSpeed > 0.35) {
      this.walkPhase += this.groundSpeed * dt * 2.25;
    }

    if (!wasGrounded && this.grounded) {
      this.lastLanding = clamp(this.impact * 0.15, 0, 1);
    }
    return this.events;
  }

  /* Landing: soft touchdown that keeps some forward roll on gentle arrivals. */
  _land(groundY) {
    const impact = Math.max(0, -this.vy);
    this.y = groundY;
    this.vy = 0;
    this.grounded = true;
    const wasFlying = this.flying;
    this.flying = false;
    this.diving = false;
    this.updraft = 0;
    this.impact = impact;
    // Smooth rollout: gentle landings keep most of their speed.
    const keep = clamp(1 - impact * 0.05, 0.4, 1);
    this.vx *= keep;
    this.vz *= keep;
    if (wasFlying || this.airTime > 0.1 || impact > 2) {
      this.events.push('land');
      if (impact < 4) this.events.push('touchdown');
    }
  }

  /* Transitions for later wiring (audio, particles, camera). */
  _emitFlightEvents(climbing, diving, sh) {
    const stalled = sh < PLAYER.stallSpeed;
    const soaring = !climbing && !diving && this.vy > 1.5 && sh > PLAYER.flySpeed;
    const gliding = !climbing && !diving && !stalled && !soaring;
    if (diving && !this._wasDiving) this.events.push('dive');
    if (stalled && !this._wasStalled) this.events.push('stall');
    if (soaring && !this._wasSoaring) this.events.push('soar');
    if (gliding && !this._wasGliding) this.events.push('glide');
    this._wasDiving = diving;
    this._wasStalled = stalled;
    this._wasSoaring = soaring;
    this._wasGliding = gliding;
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
      bank: this.bank,
      stamina: this.stamina,
      airSpeed: this.airSpeed,
      diving: this.diving,
      glideRatio: this.glideRatio,
      impact: this.impact
    };
  }
}
