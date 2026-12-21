/*
 * The endless field.
 *
 * Skyfield layers enormous domain-warped hills over Fieldwork's small-scale
 * terrain, then paints them with the same flora palettes the studio uses.
 * Every function is deterministic from a seed, so the world can stream forever
 * without storing it.
 */
import { clamp, fbm2, mix, mulberry32, ridge2, seedFrom, smoothstep, valueNoise } from './noise.js';

export const CHUNK_SIZE = 128;
export const GRASS_TILE = 16;
export const LOD_SEGMENTS = [64, 32, 16];

/* Which terrain mesh resolution a chunk gets, by ring distance from the player. */
export function chunkLod(distance) {
  if (distance <= 1) return 0;
  if (distance <= 2) return 1;
  return 2;
}

/* Linear-ish colours, tuned for the filmic composite at the end. */
export const PALETTES = {
  meadow: {
    key: 'meadow',
    root: [0.032, 0.090, 0.034],
    tip: [0.25, 0.54, 0.14],
    tipB: [0.70, 0.78, 0.24],
    flower: [0.98, 0.82, 0.42],
    accent: [0.96, 0.48, 0.54],
    ground: [0.070, 0.135, 0.055]
  },
  gold: {
    key: 'gold',
    root: [0.115, 0.072, 0.022],
    tip: [0.82, 0.58, 0.17],
    tipB: [0.98, 0.84, 0.42],
    flower: [1.0, 0.86, 0.50],
    accent: [0.95, 0.48, 0.18],
    ground: [0.185, 0.130, 0.050]
  },
  heather: {
    key: 'heather',
    root: [0.032, 0.052, 0.042],
    tip: [0.31, 0.22, 0.56],
    tipB: [0.78, 0.44, 0.90],
    flower: [0.90, 0.56, 0.96],
    accent: [0.62, 0.44, 0.92],
    ground: [0.068, 0.082, 0.062]
  },
  wild: {
    key: 'wild',
    root: [0.032, 0.082, 0.038],
    tip: [0.28, 0.50, 0.16],
    tipB: [0.90, 0.70, 0.34],
    flower: [1.0, 0.60, 0.54],
    accent: [0.98, 0.84, 0.50],
    ground: [0.078, 0.125, 0.060]
  },
  rock: {
    key: 'rock',
    root: [0.072, 0.074, 0.068],
    tip: [0.29, 0.30, 0.25],
    tipB: [0.48, 0.46, 0.37],
    flower: [0.78, 0.74, 0.60],
    accent: [0.52, 0.54, 0.44],
    ground: [0.125, 0.125, 0.11]
  }
};

const PALETTE_LIST = [PALETTES.meadow, PALETTES.gold, PALETTES.heather, PALETTES.wild];

export function createTerrain(options = {}) {
  const seed = (Number(options.seed) || 1) | 0;
  const hills = clamp(Number(options.hills) || 1, 0, 2);
  const roughness = clamp(Number(options.roughness) || 1, 0, 2);

  function heightAt(x, z) {
    const wx = x + 74 * (fbm2(x * 0.00092 + 31.7, z * 0.00092 - 12.4, 3, 2, 0.5, seed + 1) - 0.5);
    const wz = z + 74 * (fbm2(x * 0.00092 - 7.1, z * 0.00092 + 27.9, 3, 2, 0.5, seed + 2) - 0.5);

    let h = 0;
    h += 72 * hills * (fbm2(wx * 0.00128, wz * 0.00128, 5, 2, 0.5, seed + 3) - 0.5) * 2;
    h += 21 * hills * (fbm2(wx * 0.0046 + 9.3, wz * 0.0046 - 3.8, 4, 2, 0.5, seed + 4) - 0.5) * 2;
    h += 5.2 * (fbm2(wx * 0.019 - 4.2, wz * 0.019 + 6.6, 3, 2, 0.5, seed + 5) - 0.5) * 2;

    const ridge = ridge2(wx * 0.00072 + 4.1, wz * 0.00072 - 8.7, 4, 2, 0.5, seed + 6);
    h += 34 * Math.pow(ridge, 2.6) * smoothstep(0.38, 0.68, fbm2(x * 0.0011, z * 0.0011, 2, 2, 0.5, seed + 7));

    const valley = fbm2(x * 0.00062 + 99.1, z * 0.00062 - 33.4, 3, 2, 0.5, seed + 8);
    h -= 26 * smoothstep(0.52, 0.76, valley);

    h += 1.7 * roughness * (fbm2(x * 0.036 + 2.3, z * 0.036 - 7.9, 3, 2, 0.5, seed + 9) - 0.5) * 2;
    h += 0.42 * roughness * (valueNoise(x * 0.16, z * 0.16, seed + 10) - 0.5) * 2;
    return h;
  }

  function normalAt(x, z) {
    const e = 0.65;
    const hl = heightAt(x - e, z);
    const hr = heightAt(x + e, z);
    const hd = heightAt(x, z - e);
    const hu = heightAt(x, z + e);
    const nx = hl - hr;
    const nz = hd - hu;
    const ny = 2 * e;
    const length = Math.hypot(nx, ny, nz) || 1;
    return [nx / length, ny / length, nz / length];
  }

  function slopeAt(x, z) {
    const n = normalAt(x, z);
    return Math.sqrt(n[0] * n[0] + n[2] * n[2]) / Math.max(0.001, n[1]);
  }

  function biomeAt(x, z, height = heightAt(x, z), slope = slopeAt(x, z)) {
    const warmth = fbm2(x * 0.00135 + 13.2, z * 0.00135 - 8.4, 3, 2, 0.5, seed + 21);
    const moisture = fbm2(x * 0.00182 - 5.7, z * 0.00182 + 17.3, 3, 2, 0.5, seed + 22);
    const detail = fbm2(x * 0.008 + 3.3, z * 0.008 - 2.2, 2, 2, 0.5, seed + 23);

    let gold = smoothstep(0.42, 0.54, warmth) * (1 - smoothstep(0.40, 0.50, moisture));
    let heather = smoothstep(0.50, 0.62, moisture) * (1 - smoothstep(0.36, 0.46, warmth));
    let wild = smoothstep(0.54, 0.72, detail) * (1 - gold) * (1 - heather);
    let meadow = Math.max(0, 1 - gold - heather - wild);

    const rock = clamp(smoothstep(27, 48, height) * 0.85 + smoothstep(0.58, 1.0, slope), 0, 1);
    const keep = 1 - rock;
    gold *= keep;
    heather *= keep;
    wild *= keep;
    meadow *= keep;

    const total = gold + heather + wild + meadow + rock || 1;
    return {
      meadow: meadow / total,
      gold: gold / total,
      heather: heather / total,
      wild: wild / total,
      rock: rock / total,
      slope,
      warmth,
      moisture
    };
  }

  function blendPalette(weights, channel) {
    let r = 0;
    let g = 0;
    let b = 0;
    for (let i = 0; i < PALETTE_LIST.length; i++) {
      const palette = PALETTE_LIST[i];
      const weight = weights[palette.key] || 0;
      const color = palette[channel];
      r += color[0] * weight;
      g += color[1] * weight;
      b += color[2] * weight;
    }
    const rock = weights.rock || 0;
    const rockColor = PALETTES.rock[channel];
    return [r + rockColor[0] * rock, g + rockColor[1] * rock, b + rockColor[2] * rock];
  }

  /* Pick one flora community for a blade, weighted by the local biome. */
  function paletteAt(x, z, weights = biomeAt(x, z), random = Math.random) {
    const total = weights.meadow + weights.gold + weights.heather + weights.wild + weights.rock;
    let pick = random() * total;
    if (pick < weights.meadow) return PALETTES.meadow;
    pick -= weights.meadow;
    if (pick < weights.gold) return PALETTES.gold;
    pick -= weights.gold;
    if (pick < weights.heather) return PALETTES.heather;
    pick -= weights.heather;
    if (pick < weights.wild) return PALETTES.wild;
    return PALETTES.rock;
  }

  function groundColor(x, z, height, normal, weights) {
    const root = blendPalette(weights, 'root');
    const tip = blendPalette(weights, 'tip');
    const tipB = blendPalette(weights, 'tipB');
    const ground = blendPalette(weights, 'ground');
    const grain = valueNoise(x * 0.23, z * 0.23, seed + 40);
    const broad = valueNoise(x * 0.045 + 5, z * 0.045 - 3, seed + 41);
    const steep = smoothstep(0.62, 1.25, weights.slope);
    const high = smoothstep(38, 62, height);

    const lit = 0.92 + grain * 0.26 + broad * 0.20;
    const baseR = mix(ground[0], root[0], 0.25) * lit;
    const baseG = mix(ground[1], root[1], 0.25) * lit;
    const baseB = mix(ground[2], root[2], 0.25) * lit;
    const tipMix = 0.44 + high * 0.14 + broad * 0.08;
    const tipR = mix(tip[0], tipB[0], grain * 0.55) * 1.14;
    const tipG = mix(tip[1], tipB[1], grain * 0.55) * 1.14;
    const tipB2 = mix(tip[2], tipB[2], grain * 0.55) * 1.14;
    let r = mix(baseR, tipR, tipMix);
    let g = mix(baseG, tipG, tipMix);
    let b = mix(baseB, tipB2, tipMix);

    const rock = PALETTES.rock.ground;
    const rockLit = 0.80 + grain * 0.38 + broad * 0.14;
    r = mix(r, rock[0] * rockLit, steep);
    g = mix(g, rock[1] * rockLit, steep);
    b = mix(b, rock[2] * rockLit, steep);
    return [r, g, b];
  }

  /*
   * A gentle, high starting point with a view and a mix of flora around it.
   * The first pass is cheap; the most promising spots are then checked for
   * open sight lines and nearby biome variety.
   */
  function spawnPoint() {
    const shortlist = [];
    for (let radius = 0; radius <= 420; radius += 24) {
      const steps = radius === 0 ? 1 : Math.max(8, Math.round(radius * 0.42));
      for (let i = 0; i < steps; i++) {
        const angle = (i / steps) * Math.PI * 2 + radius * 0.37;
        const x = Math.cos(angle) * radius;
        const z = Math.sin(angle) * radius;
        const y = heightAt(x, z);
        const slope = slopeAt(x, z);
        if (slope >= 0.46) continue;
        const b = biomeAt(x, z, y, slope);
        const flora = b.meadow + b.gold * 0.9 + b.wild * 0.95 + b.heather * 0.5 - b.rock * 1.6;
        const score = y - slope * 16 - radius * 0.008 + flora * 9;
        shortlist.push({ x, z, y, slope, score, radius });
      }
    }
    shortlist.sort((a, b) => b.score - a.score);
    let best = { x: 0, z: 0, y: heightAt(0, 0), score: -Infinity };
    for (const c of shortlist.slice(0, 36)) {
      let ahead = 0;
      const seen = new Set();
      for (let k = 0; k < 8; k++) {
        const angle = (k / 8) * Math.PI * 2;
        const dx = Math.cos(angle);
        const dz = Math.sin(angle);
        ahead += heightAt(c.x + dx * 70, c.z + dz * 70) * 0.55 + heightAt(c.x + dx * 160, c.z + dz * 160) * 0.45;
        if (k < 4) {
          const far = biomeAt(c.x + dx * 70, c.z + dz * 70);
          for (const key of ['meadow', 'gold', 'heather', 'wild']) {
            if (far[key] > 0.2) seen.add(key);
          }
        }
      }
      ahead /= 8;
      const here = biomeAt(c.x, c.z, c.y, c.slope);
      for (const key of ['meadow', 'gold', 'heather', 'wild']) {
        if (here[key] > 0.2) seen.add(key);
      }
      const vantage = (c.y - ahead) * 0.6;
      const diversity = (seen.size - 1) * 2.6;
      const score = c.score + vantage + diversity;
      if (score > best.score) best = { x: c.x, z: c.z, y: c.y, score };
    }
    return best;
  }

  /* The most open, downhill-facing view from a spot; used for the opening shot. */
  function viewYaw(x, z, preferred = null) {
    let best = 0;
    let bestScore = Infinity;
    const count = 48;
    for (let i = 0; i < count; i++) {
      const yaw = (i / count) * Math.PI * 2;
      const dx = Math.sin(yaw);
      const dz = Math.cos(yaw);
      let score = 0;
      for (const dist of [22, 48, 90, 150, 240, 360]) {
        score += heightAt(x + dx * dist, z + dz * dist) * (dist > 100 ? 0.65 : 1);
      }
      if (preferred) score -= 95 * (dx * preferred[0] + dz * preferred[1]);
      if (score < bestScore) {
        bestScore = score;
        best = yaw;
      }
    }
    return best;
  }

  /* Deterministic per-tile generator for blades, flowers and stones. */
  function tileRandom(tx, tz, salt = 0) {
    return mulberry32(seedFrom(tx, tz, seed + salt));
  }

  return {
    seed,
    hills,
    roughness,
    heightAt,
    normalAt,
    slopeAt,
    biomeAt,
    paletteAt,
    groundColor,
    spawnPoint,
    viewYaw,
    tileRandom
  };
}
