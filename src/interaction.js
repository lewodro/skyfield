/*
 * Persistent grass interaction for the game.
 *
 * The studio renderer keeps a GPU ping-pong texture. In an infinite world a
 * small ring of world-space splats is a better fit: each splat remembers where
 * the traveller disturbed the grass, which way they were moving and when.
 * The grass shader replays a damped spring for every splat, so the field has
 * real memory while costing only a few uniform updates on the CPU.
 */

export const INTERACTION_DEFAULTS = {
  strength: 0.65,
  radius: 1.5,
  recovery: 1.2,
  stiffness: 16,
  damping: 5,
  secondary: 0.15,
  softness: 0.85,
  velocity: 0.5
};

export const SPLAT_COUNT = 12;
const SPLAT_LIFETIME = 7.0;

export class InteractionField {
  constructor(params = {}) {
    this.params = { ...INTERACTION_DEFAULTS, ...params };
    this.posTime = new Float32Array(SPLAT_COUNT * 4);
    this.dirRadius = new Float32Array(SPLAT_COUNT * 4);
    this.active = new Uint8Array(SPLAT_COUNT);
    this.next = 0;
    this.lastEmit = -1;
    this.births = [];
    this._clear();
  }

  _clear() {
    for (let i = 0; i < SPLAT_COUNT; i++) {
      this.posTime[i * 4 + 2] = -1000;
      this.posTime[i * 4 + 3] = 0;
    }
  }

  setParams(params) {
    Object.assign(this.params, params);
  }

  /* Analytic underdamped spring response, used by tests and the shader. */
  response(age, stiffness = this.params.stiffness, damping = this.params.damping) {
    if (age < 0) return 0;
    const decay = Math.exp(-0.5 * damping * age);
    const under = stiffness - 0.25 * damping * damping;
    if (under >= 0) {
      return decay * Math.cos(Math.sqrt(under) * age);
    }
    const root = Math.sqrt(-under);
    const slow = Math.exp(-root * age);
    const fast = Math.exp(root * age);
    return decay * 0.5 * (slow + fast);
  }

  strengthForSpeed(speed) {
    const p = this.params;
    const clamped = Math.min(Math.max(speed, 0), 12);
    return p.strength * (0.42 + p.velocity * 0.12 * clamped);
  }

  emit(x, z, dirX, dirZ, time, speed, scale = 1) {
    const length = Math.hypot(dirX, dirZ);
    let dx = length > 1e-5 ? dirX / length : 1;
    let dz = length > 1e-5 ? dirZ / length : 0;
    if (!Number.isFinite(dx) || !Number.isFinite(dz)) {
      dx = 1;
      dz = 0;
    }
    const strength = this.strengthForSpeed(speed) * scale;
    if (strength <= 0.0001) return -1;
    const i = this.next;
    this.next = (this.next + 1) % SPLAT_COUNT;
    this.posTime[i * 4] = x;
    this.posTime[i * 4 + 1] = z;
    this.posTime[i * 4 + 2] = time;
    this.posTime[i * 4 + 3] = strength;
    this.dirRadius[i * 4] = dx;
    this.dirRadius[i * 4 + 1] = dz;
    this.dirRadius[i * 4 + 2] = this.params.radius;
    this.dirRadius[i * 4 + 3] = SPLAT_LIFETIME;
    this.active[i] = 1;
    this.lastEmit = time;
    this.births.push(time);
    if (this.births.length > SPLAT_COUNT * 2) this.births.shift();
    return i;
  }

  /* A circular burst used when the traveller sings to the field. */
  sing(x, z, time) {
    const count = 8;
    for (let i = 0; i < count; i++) {
      const angle = (i / count) * Math.PI * 2 + 0.35;
      const radius = 2.2 + (i % 2) * 1.6;
      const dx = Math.cos(angle);
      const dz = Math.sin(angle);
      this.emit(x + dx * radius, z + dz * radius, dx, dz, time + i * 0.012, 6.5, 0.62);
    }
  }

  /* Move dragged grass immediately (landing, footsteps with no travel). */
  push(x, z, dirX, dirZ, time, strength = 0.22) {
    const i = this.next;
    this.next = (this.next + 1) % SPLAT_COUNT;
    this.posTime[i * 4] = x;
    this.posTime[i * 4 + 1] = z;
    this.posTime[i * 4 + 2] = time;
    this.posTime[i * 4 + 3] = strength;
    this.dirRadius[i * 4] = dirX;
    this.dirRadius[i * 4 + 1] = dirZ;
    this.dirRadius[i * 4 + 2] = this.params.radius;
    this.dirRadius[i * 4 + 3] = SPLAT_LIFETIME;
    this.active[i] = 1;
    this.lastEmit = time;
    return i;
  }

  update(time) {
    let any = false;
    for (let i = 0; i < SPLAT_COUNT; i++) {
      if (!this.active[i]) continue;
      const age = time - this.posTime[i * 4 + 2];
      if (age > SPLAT_LIFETIME) {
        this.active[i] = 0;
        this.posTime[i * 4 + 3] = 0;
      } else {
        any = true;
      }
    }
    return any;
  }

  clear() {
    this.active.fill(0);
    this._clear();
    this.births.length = 0;
  }
}
