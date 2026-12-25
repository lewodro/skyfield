import { clamp, fbm2, valueNoise } from './noise.js';

/*
 * Deterministic wind currents for Skyfield flight.
 *
 * Ambient wind is layered noise over the terrain and seed; "rivers" are
 * localized, temporary boost channels activated by gameplay (souls, dormant
 * landmarks, etc.). The flight system samples this field each frame so the
 * sky is never still and gliding has weather to read.
 *
 * The field has three stacked ingredients so it reads as weather rather than
 * static drift:
 *   - a slow "prevailing" layer that sets the broad direction of the sky,
 *   - a medium meander + a time-drifting gust field that wobbles it,
 *   - height dependence: wind strengthens with altitude and over ridge tops,
 *   - thermals: warm rising pockets that drift on the gust field (vertical y).
 *
 * Contract (do not rename these exports — player.js and souls.js rely on
 * them):
 *   sampleAmbientWind(terrain, seed, x, z, time[, altitude]) -> { x, z, y }
 *   class WindField {
 *     constructor(terrain, seed)
 *     sample(x, z, time[, altitude])   -> { x, z, y }   // world units/second
 *     activateRiver(cx, cz, radius, dirX, dirZ, strength, lifetime, updraft) -> id
 *     deactivateRiver(id)
 *     update(dt, time)
 *   }
 *   x/z are horizontal velocity, y is vertical (updraft, positive = up).
 */

export function sampleAmbientWind(terrain, seed, x, z, time, altitude) {
  const s = time || 0;
  // Ground elevation acts as a ridge/valley proxy; altitude is above-ground.
  const groundH = terrain && terrain.heightAt ? terrain.heightAt(x, z) : 0;
  const h = altitude !== undefined ? altitude : 0;

  // 1. Prevailing wind: a large, slow domain-warped direction.
  const prev = fbm2(x * 0.0019 + seed * 3.1, z * 0.0019 - seed * 1.3, 3, 2.0, 0.5, seed + 11);
  // 2. Medium meander.
  const meander = fbm2(x * 0.0073 + seed * 0.7, z * 0.0073 + seed * 2.9, 3, 2.1, 0.5, seed + 12);
  // 3. Small-scale detail.
  const detail = valueNoise(x * 0.027 - seed, z * 0.027 + seed, seed + 13);

  const angle = (prev - 0.5) * Math.PI * 2 + (meander - 0.5) * 2.4 + (detail - 0.5) * 0.9;
  const dirX = Math.sin(angle);
  const dirZ = Math.cos(angle);

  // Gusts: a pair of time-drifting noise layers make the wind breathe.
  const gust =
    valueNoise(x * 0.006 + s * 0.028, z * 0.006 - s * 0.021, seed + 77) * 1.0 +
    valueNoise(x * 0.0014 - s * 0.010, z * 0.0014 + s * 0.012, seed + 78) * 0.6;

  // Strength: base + gust + height dependence (altitude and ridges).
  const heightFactor = 1 + clamp(h / 55, 0, 2.0) + clamp(groundH / 130, 0, 1.3);
  const strength = (1.1 + gust * 1.9) * heightFactor;

  // Thermals: warm rising air that drifts with the gusts. Mostly gentle,
  // occasionally a strong pocket. A little sink elsewhere keeps it honest.
  const thermal = fbm2(x * 0.0052 + s * 0.006, z * 0.0052 - s * 0.005, 3, 2.2, 0.5, seed + 55);
  const pocket = Math.max(0, thermal - 0.56) * 7.0;
  const gustUp = (valueNoise(x * 0.02 + s * 0.05, z * 0.02 - s * 0.04, seed + 90) - 0.5) * 1.8;
  const y = clamp(pocket + gustUp, -3, 7);

  return {
    x: dirX * strength,
    z: dirZ * strength,
    y
  };
}

export class WindField {
  constructor(terrain, seed) {
    this.terrain = terrain;
    this.seed = seed;
    this.rivers = [];
    this._nextId = 1;
  }

  sample(x, z, time, altitude) {
    const ambient = sampleAmbientWind(this.terrain, this.seed, x, z, time, altitude);
    let xv = ambient.x;
    let zv = ambient.z;
    let yv = ambient.y;
    for (const river of this.rivers) {
      const dx = x - river.cx;
      const dz = z - river.cz;
      const d2 = dx * dx + dz * dz;
      const r2 = river.radius * river.radius;
      if (d2 > r2) continue;
      const d = Math.sqrt(d2) || 1e-4;
      const falloff = Math.pow(Math.max(0, 1 - d / river.radius), 2);
      xv += river.dirX * river.strength * falloff;
      zv += river.dirZ * river.strength * falloff;
      yv += river.updraft * falloff;
    }
    return { x: xv, z: zv, y: yv };
  }

  activateRiver(cx, cz, radius, dirX, dirZ, strength, lifetime = 20, updraft = 0) {
    const len = Math.hypot(dirX, dirZ) || 1;
    const river = {
      id: this._nextId++,
      cx,
      cz,
      radius,
      dirX: dirX / len,
      dirZ: dirZ / len,
      strength,
      updraft,
      life: lifetime,
      maxLife: lifetime
    };
    this.rivers.push(river);
    return river.id;
  }

  deactivateRiver(id) {
    const index = this.rivers.findIndex((river) => river.id === id);
    if (index >= 0) this.rivers.splice(index, 1);
  }

  update(dt) {
    for (let i = this.rivers.length - 1; i >= 0; i--) {
      const river = this.rivers[i];
      river.life -= dt;
      if (river.life <= 0) this.rivers.splice(i, 1);
    }
  }
}
