import { clamp, smoothstep } from './noise.js';

/*
 * Walking, jumping, gliding and flight. Pure simulation: no rendering or DOM,
 * so it runs in Node tests and in the browser unchanged.
 *
 * Heading convention: yaw 0 faces +Z; forward = (sin yaw, cos yaw),
 * screen-right = (-cos yaw, sin yaw).
 *
 * FLIGHT MODEL
 * ------------
 * Flight is a glider described by ONE continuous velocity vector built from
 * three state values: airspeed (m/s), flight-path pitch (rad, + up) and
 * heading (yaw, rad). Every frame:
 *
 *   vx = speed * cos(pitch) * sin(yaw)
 *   vy = speed * sin(pitch)
 *   vz = speed * cos(pitch) * cos(yaw)
 *
 * so releasing Space can never zero the horizontal velocity or drop the
 * character straight down. The four flight states all act on the same state:
 *
 *   powered  (Space)  pitch -> climbPitch, thrust adds energy, drains stamina
 *   glide    (none)   pitch -> trim glide angle (-atan(D/L)), drag balances
 *                     gravity along the path  =>  glide ratio = lift / drag
 *   dive     (Shift)  pitch -> divePitch, gravity accelerates the descent
 *   recover  (S)      pitch -> pullUpPitch, gravity trades speed for altitude
 *   W                 gentle nose-down
 *   A / D             banked turn (curved path, yaw rate = speed / turnRadius)
 *
 * Wind is optional and opt-in: game.js may attach
 *     player.wind = new WindField(terrain, seed)
 * and update() will sample it every frame. `new Player()` stays zero-arg and
 * windless (so tests run with no wind unless they attach one).
 */

/* Tunable flight parameters — exposed for the dev tuning panel (?tune=1). */
export const FLIGHT = {
  minSpeed: 8,          // minimum gliding airspeed (m/s)
  maxSpeed: 24,         // maximum airspeed (dive cap)
  gravity: 22,          // gravity (m/s^2)
  liftCoef: 0.1296,     // lift coefficient  (glide ratio = liftCoef / dragCoef)
  dragCoef: 0.0108,     // drag coefficient  (quadratic drag at trim speed)
  thrust: 15.0,         // powered climb acceleration (m/s^2)
  pitchResponse: 3.2,   // how fast pitch eases toward its target (1/s)
  speedRecovery: 1.0,   // how fast a steady glide recovers toward trim speed (1/s)
  bankResponse: 5.0,    // how fast turning / banking responds (1/s)
  turnRadius: 14,       // turn radius (m) — yaw rate = speed / turnRadius
  climbPitch: 0.62,     // powered climb flight-path angle (rad)
  divePitch: -0.72,     // Shift dive angle
  nosePitch: -0.30,     // W gentle nose-down angle
  pullUpPitch: 0.5,     // S pull-up angle
  updraftLift: 3.0,     // vertical lift per unit updraft (m/s)
  flareHeight: 2.6,     // landing flare begins this far above the ground (m)
  flarePitch: -0.035,   // shallow sink during the landing flare
  ceiling: 280
};

export const FLIGHT_MODES = {
  GROUND: 'ground',
  AIRBORNE: 'airborne',
  TAKEOFF: 'takeoff',
  POWERED: 'powered',
  GLIDE: 'glide',
  DIVE: 'dive',
  LANDING: 'landing'
};

export const PLAYER = {
  // grounded movement
  walkSpeed: 5.2,
  sprintSpeed: 8.1,
  groundAccel: 11,   // run acceleration (1/s)
  runDecel: 14,      // run deceleration when the stick is released (1/s)
  jumpSpeed: 7.4,
  gravity: 22,

  // flight constants kept for compatibility/readouts
  flySpeed: 13,          // nominal trim glide speed (m/s)
  flyDiveSpeed: 24,      // dive cap
  flyAscendSpeed: 12.2,  // nominal climb speed
  flyClimb: 7.2,         // nominal powered climb rate
  flySink: 1.08,         // nominal trim sink rate (speed / 12:1 glide ratio)
  flyDive: 11.5,         // nominal dive sink rate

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

function wrapAngle(a) {
  a = a % (Math.PI * 2);
  if (a > Math.PI) a -= Math.PI * 2;
  if (a < -Math.PI) a += Math.PI * 2;
  return a;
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

    // momentum / stamina state (read by game.js + UI)
    this.stamina = 1;        // normalized energy (0..1)
    this.airSpeed = 0;       // horizontal airspeed (m/s)
    this.diving = false;     // currently nose-down (Shift held)
    this.glideRatio = 0;     // horizontal speed / sink while gliding
    this.impact = 0;         // landing impact (m/s at touchdown)
    this.wind = null;        // optional WindField instance (set by game.js)
    this.windVec = null;     // last sampled wind vector { x, z, y }

    // glider state: airspeed, flight-path pitch, yaw rate
    this._flActive = false;
    this._flSpeed = 0;
    this._flPitch = 0;
    this._flYawRate = 0;
    this.pitch = 0;          // last flight-path pitch (readout)

    this._wasDiving = false;
    this._wasStalled = false;
    this._wasSoaring = false;
    this._wasGliding = false;
    this.mode = FLIGHT_MODES.GROUND;
    this._takeoffAge = 0;
    this._flare = 0;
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
    this._flActive = false;
    this._flSpeed = 0;
    this._flPitch = 0;
    this._flYawRate = 0;
    this.mode = FLIGHT_MODES.GROUND;
    this._takeoffAge = 0;
    this._flare = 0;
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
    this._flActive = false;
    this._flSpeed = 0;
    this._flPitch = 0;
    this._flYawRate = 0;
    this.mode = FLIGHT_MODES.GROUND;
    this._takeoffAge = 0;
    this._flare = 0;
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

  /* Enter flight from a jump/fall: seed the glider state from the current
   * velocity so momentum is preserved (a fall becomes forward speed). */
  _enterFlight() {
    this._flActive = true;
    const hs = Math.hypot(this.vx, this.vz);
    let s = Math.hypot(this.vx, this.vy, this.vz);
    s = clamp(s, FLIGHT.minSpeed, FLIGHT.maxSpeed);
    this._flSpeed = s;
    let pitch;
    if (hs > 0.8) pitch = Math.atan2(this.vy, hs);
    else if (this.vy > 0.8) pitch = FLIGHT.climbPitch;
    else pitch = -Math.atan2(FLIGHT.dragCoef, FLIGHT.liftCoef);
    this._flPitch = clamp(pitch, -1.1, 1.1);
    if (hs > 0.8) this.yaw = Math.atan2(this.vx, this.vz);
    this._flYawRate = 0;
  }

  /*
   * controls: { forward, right, jump, ascend, descend, sprint, ... }
   * On the ground: forward/right walk & strafe.
   * In flight: forward = pitch (W nose-down, S pull-up), right = bank/turn,
   * ascend = powered lift, descend = dive. jump is edge-triggered.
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
      this._flActive = false;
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
            this._takeoffAge = 0;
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
        if (!this._flActive) this._enterFlight();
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
        const windThermal = clamp(wy, 0, 6) * PLAYER.windThermalScale;
        this.updraft = clamp(slopeThermal + windThermal, 0, 2);

        // --- control intents ---
        const powered = ascendHeld && this.energy > 0;
        const diving = descendHeld && !powered;
        this.diving = diving;
        const noseDown = forward > 0.2 && !powered && !diving;
        const pullUp = forward < -0.2 && !powered && !diving;
        const turnIn = right;

        // --- pitch: ease toward the target flight-path angle ---
        const L = FLIGHT.liftCoef;
        const D = FLIGHT.dragCoef;
        const trimPitch = -Math.atan2(D, Math.max(1e-4, L));
        let targetPitch = trimPitch;
        if (powered) targetPitch = FLIGHT.climbPitch;
        else if (diving) targetPitch = FLIGHT.divePitch;
        else if (noseDown) targetPitch = FLIGHT.nosePitch;
        else if (pullUp) targetPitch = FLIGHT.pullUpPitch;
        // Stall guard: a slow wing cannot hold a climb — ease back to a glide.
        if (!powered && this._flSpeed < FLIGHT.minSpeed * 1.08 && targetPitch > trimPitch) {
          targetPitch = trimPitch;
        }
        // Landing flare: near the ground, raise the nose so a fast glide
        // settles instead of slamming in. Momentum stays forward.
        this._flare = 0;
        if (!powered && !diving && altitude < FLIGHT.flareHeight && this._flSpeed > 6) {
          this._flare = 1 - smoothstep(0.35, FLIGHT.flareHeight, altitude);
          targetPitch = targetPitch + (FLIGHT.flarePitch - targetPitch) * this._flare * 0.72;
          // Keep the path descending so a flare never turns into a hover.
          targetPitch = Math.min(targetPitch, -0.025);
        }

        this._flPitch += (targetPitch - this._flPitch) * (1 - Math.exp(-FLIGHT.pitchResponse * dt));

        // --- speed: gravity along the path + quadratic drag + powered thrust ---
        let accel = -FLIGHT.gravity * Math.sin(this._flPitch) - D * this._flSpeed * this._flSpeed;
        if (powered) accel += FLIGHT.thrust;
        // A steady glide eases toward trim speed. The recovery is deliberately
        // slower than the pitch change so releasing Space keeps the climb's
        // forward momentum and the path arcs into a glide instead of stalling.
        if (!powered && !diving && !pullUp) {
          const trimSpeed = Math.sqrt(
            (FLIGHT.gravity * Math.sin(Math.atan2(D, Math.max(1e-4, L)))) / Math.max(1e-5, D)
          );
          accel += (trimSpeed - this._flSpeed) * FLIGHT.speedRecovery;
        }
        this._flSpeed += accel * dt;

        // Never stall into a vertical drop while gliding, and never exceed
        // the dive speed cap. The floor eases in so speed still feels inertial.
        if (!diving && this._flSpeed < FLIGHT.minSpeed) {
          this._flSpeed += (FLIGHT.minSpeed - this._flSpeed) * (1 - Math.exp(-6 * dt));
        }
        if (this._flSpeed > FLIGHT.maxSpeed) this._flSpeed = FLIGHT.maxSpeed;

        // --- energy: powered climb drains stamina; glide/dive/recovery free ---
        if (powered) {
          this.energy = Math.max(0, this.energy - PLAYER.energyDrain * dt);
          if (this.energy <= 0) {
            this.energy = 0;
            this.events.push('exhausted');
          }
        }

        // --- steering: banked turns with angular damping (curved path) ---
        const turnRateMax = clamp(this._flSpeed / Math.max(2, FLIGHT.turnRadius), 0.35, 2.2);
        const wantYawRate = -turnIn * turnRateMax;
        this._flYawRate += (wantYawRate - this._flYawRate) * (1 - Math.exp(-FLIGHT.bankResponse * dt));
        this.yaw = wrapAngle(this.yaw + this._flYawRate * dt);

        // --- derive the single continuous velocity vector from (speed, pitch, yaw) ---
        const cosP = Math.cos(this._flPitch);
        const sinP = Math.sin(this._flPitch);
        this.vx = this._flSpeed * cosP * Math.sin(this.yaw);
        this.vz = this._flSpeed * cosP * Math.cos(this.yaw);
        this.vy = this._flSpeed * sinP + this.updraft * FLIGHT.updraftLift;

        // --- soft ceiling ---
        if (this.y > FLIGHT.ceiling) {
          const over = this.y - FLIGHT.ceiling;
          this._flPitch = Math.min(this._flPitch, -0.2 - over * 0.03);
          this.vy = Math.min(this.vy, -1.2 - over * 0.08);
        }

        this.pitch = this._flPitch;
        this._takeoffAge += dt;

        // State-transition events for audio/camera.
        this._emitFlightEvents(powered, diving, this._flSpeed);
      }
      this.pitch = this._flPitch;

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

    // Face travel direction when moving on the ground. In flight the heading is
    // the glider's own steering state (don't chase the wind-blown ground track).
    if (!this.flying && this.groundSpeed > 0.6) {
      const targetYaw = Math.atan2(this.groundVX, this.groundVZ);
      const rate = this.grounded ? 10 : 5.5;
      this.yaw = approachAngle(this.yaw, targetYaw, rate, dt);
      const rawYawChange = angleDelta(previousYaw, this.yaw) / Math.max(dt, 0.0001);
      // Low-pass the yaw rate so banking doesn't wobble on frame-to-frame noise.
      this.lastYawChange += (rawYawChange - this.lastYawChange) * (1 - Math.exp(-8 * dt));
    } else if (this.flying) {
      this.lastYawChange = this._flYawRate;
    } else {
      this.lastYawChange *= Math.exp(-6 * dt);
    }

    // Lean into turns while flying (bank/roll), and a touch when strafing on foot.
    // Turning right (negative yaw delta) banks right (positive).
    const targetBank = this.flying
      ? clamp(-this._flYawRate * 0.55, -0.6, 0.6)
      : clamp(-this.lastYawChange * 0.02, -0.12, 0.12);
    const bankRate = this.flying ? FLIGHT.bankResponse : 5.5;
    this.bank += (targetBank - this.bank) * (1 - Math.exp(-bankRate * dt));

    if (this.grounded && this.groundSpeed > 0.35) {
      this.walkPhase += this.groundSpeed * dt * 2.25;
    }

    if (!wasGrounded && this.grounded) {
      this.lastLanding = clamp(this.impact * 0.15, 0, 1);
    }

    this.mode = this._resolveMode();
    return this.events;
  }

  _resolveMode() {
    if (this.grounded) return FLIGHT_MODES.GROUND;
    if (!this.flying) return FLIGHT_MODES.AIRBORNE;
    if (this._flare > 0.35) return FLIGHT_MODES.LANDING;
    if (this._takeoffAge < 0.45) return FLIGHT_MODES.TAKEOFF;
    if (this.diving) return FLIGHT_MODES.DIVE;
    if (this.vy > 1.2) return FLIGHT_MODES.POWERED;
    return FLIGHT_MODES.GLIDE;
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
    this._flActive = false;
    this._flare = 0;
    this._takeoffAge = 0;
    this.mode = FLIGHT_MODES.GROUND;
    // Smooth rollout: gentle landings keep most of their speed.
    const keep = clamp(1 - impact * 0.045, 0.48, 1);
    this.vx *= keep;
    this.vz *= keep;
    if (wasFlying || this.airTime > 0.1 || impact > 2) {
      this.events.push('land');
      if (impact < 4) this.events.push('touchdown');
    }
  }

  /* Transitions for audio/camera. */
  _emitFlightEvents(powered, diving, speed) {
    const stalled = speed < FLIGHT.minSpeed * 0.95;
    const soaring = !powered && !diving && this.vy > 1.5 && speed > FLIGHT.minSpeed;
    const gliding = !powered && !diving && !stalled && !soaring;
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
      impact: this.impact,
      pitch: this.pitch,
      mode: this.mode,
      flare: this._flare
    };
  }
}
