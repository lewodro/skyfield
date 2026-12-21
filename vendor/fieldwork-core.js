/*
 * Fieldwork Core 2.0
 * Engine-agnostic scene schema, wind physics, terrain math and exporters.
 *
 * The browser renderer (meadow.js) and this file implement the same field
 * model. This file is the reference implementation: it runs in Node, in the
 * browser and in any CommonJS/ESM runtime without dependencies.
 *
 * MIT License — Copyright (c) 2026 Fieldwork contributors
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else if (typeof define === 'function' && define.amd) define(factory);
  else root.Fieldwork = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const VERSION = '2.0.0';
  const SCENE_VERSION = 2;

  const FLORA_ORDER = ['grass', 'wheat', 'lavender', 'reeds', 'fern', 'wildflowers'];

  /*
   * A flora profile is the data behind a plant. The renderer and the baker
   * both read the same fields. Colours are linear-ish 0..1 triples.
   */
  const FLORA = {
    grass: {
      label: 'Grass',
      root: [0.042, 0.105, 0.063],
      tipA: [0.25, 0.46, 0.19],
      tipB: [0.85, 0.93, 0.32],
      tipMode: 1,
      flowerA: [0.39, 0.20, 0.66],
      flowerB: [0.88, 0.64, 1.0],
      flowerOn: 0,
      flowerScale: 0,
      head: 0,
      headStart: 0.7,
      headEnd: 1.0,
      flowerStart: 0.48,
      flowerEnd: 0.75,
      grain: 0,
      width: 1,
      height: 1,
      arch: 1,
      spread: 1,
      glow: [1.0, 0.88, 0.54],
      defaultLight: 'morning'
    },
    wheat: {
      label: 'Wheat',
      root: [0.23, 0.105, 0.031],
      tipA: [0.72, 0.39, 0.13],
      tipB: [1.0, 0.89, 0.46],
      tipMode: 1,
      flowerA: [0.86, 0.62, 0.24],
      flowerB: [1.0, 0.92, 0.60],
      flowerOn: 0,
      flowerScale: 1,
      head: 2.7,
      headStart: 0.68,
      headEnd: 0.98,
      flowerStart: 0.48,
      flowerEnd: 0.75,
      grain: 0.16,
      width: 1,
      height: 1,
      arch: 1,
      spread: 1,
      glow: [1.0, 0.88, 0.54],
      defaultLight: 'golden'
    },
    lavender: {
      label: 'Lavender',
      root: [0.055, 0.055, 0.13],
      tipA: [0.32, 0.44, 0.36],
      tipB: [0.32, 0.44, 0.36],
      tipMode: 0,
      flowerA: [0.30, 0.14, 0.54],
      flowerB: [0.76, 0.52, 0.94],
      flowerOn: 1,
      flowerScale: 1,
      head: 2.7,
      headStart: 0.68,
      headEnd: 0.98,
      flowerStart: 0.48,
      flowerEnd: 0.75,
      grain: 0.16,
      width: 1,
      height: 1,
      arch: 1,
      spread: 1,
      glow: [0.86, 0.74, 0.48],
      defaultLight: 'dusk'
    },
    reeds: {
      label: 'Reeds',
      root: [0.075, 0.10, 0.045],
      tipA: [0.20, 0.30, 0.12],
      tipB: [0.46, 0.58, 0.26],
      tipMode: 1,
      flowerA: [0.26, 0.15, 0.07],
      flowerB: [0.54, 0.36, 0.17],
      flowerOn: 1,
      flowerScale: 1,
      head: 5.0,
      headStart: 0.56,
      headEnd: 0.9,
      flowerStart: 0.56,
      flowerEnd: 0.9,
      grain: 0.12,
      width: 0.4,
      height: 2.1,
      arch: 0.25,
      spread: 0.15,
      glow: [1.0, 0.90, 0.60],
      defaultLight: 'dawn'
    },
    fern: {
      label: 'Fern',
      root: [0.02, 0.07, 0.04],
      tipA: [0.10, 0.34, 0.14],
      tipB: [0.34, 0.62, 0.22],
      tipMode: 1,
      flowerA: [0.20, 0.50, 0.22],
      flowerB: [0.55, 0.78, 0.30],
      flowerOn: 0,
      flowerScale: 0,
      head: 0,
      headStart: 0.7,
      headEnd: 1.0,
      flowerStart: 0.48,
      flowerEnd: 0.75,
      grain: 0,
      width: 10,
      height: 0.58,
      arch: 2.4,
      spread: 2.6,
      glow: [0.60, 1.0, 0.50],
      defaultLight: 'noon'
    },
    wildflowers: {
      label: 'Wildflowers',
      root: [0.04, 0.10, 0.05],
      tipA: [0.16, 0.42, 0.16],
      tipB: [0.42, 0.68, 0.26],
      tipMode: 1,
      flowerA: [0.86, 0.34, 0.72],
      flowerB: [0.98, 0.92, 0.72],
      flowerOn: 1,
      flowerScale: 1,
      head: 3.2,
      headStart: 0.55,
      headEnd: 0.9,
      flowerStart: 0.35,
      flowerEnd: 0.68,
      grain: 0.10,
      width: 1.1,
      height: 0.85,
      arch: 1.1,
      spread: 1.2,
      glow: [1.0, 0.90, 0.58],
      defaultLight: 'morning'
    }
  };

  const LIGHT_ORDER = ['morning', 'noon', 'golden', 'dawn', 'dusk', 'night', 'storm'];

  /*
   * A lighting preset is the whole atmosphere: sky gradient, hill tint, sun
   * colour and position, ambient exposure, fog and stars. `sun` is [x, y] in
   * the same screen-space convention as the shader.
   */
  const LIGHTING = {
    morning: {
      label: 'Morning',
      air: [1.0, 0.90, 0.68],
      zenith: [0.20, 0.50, 0.66],
      hill: [0.055, 0.21, 0.20],
      sun: [0.21, 0.768],
      sunColor: [1.0, 0.71, 0.36],
      sunI: 1.0,
      ambient: 1.0,
      fog: 1.0,
      stars: 0
    },
    noon: {
      label: 'Noon',
      air: [0.88, 0.94, 0.97],
      zenith: [0.12, 0.36, 0.68],
      hill: [0.10, 0.26, 0.21],
      sun: [0.58, 0.88],
      sunColor: [1.0, 0.95, 0.80],
      sunI: 0.9,
      ambient: 1.0,
      fog: 0.8,
      stars: 0
    },
    golden: {
      label: 'Golden hour',
      air: [1.0, 0.80, 0.52],
      zenith: [0.28, 0.44, 0.64],
      hill: [0.10, 0.17, 0.13],
      sun: [0.28, 0.70],
      sunColor: [1.0, 0.56, 0.22],
      sunI: 1.15,
      ambient: 1.0,
      fog: 1.1,
      stars: 0
    },
    dawn: {
      label: 'Dawn',
      air: [0.98, 0.82, 0.78],
      zenith: [0.32, 0.40, 0.66],
      hill: [0.14, 0.17, 0.28],
      sun: [0.18, 0.70],
      sunColor: [1.0, 0.62, 0.44],
      sunI: 0.9,
      ambient: 0.9,
      fog: 1.2,
      stars: 0.15
    },
    dusk: {
      label: 'Dusk',
      air: [0.98, 0.75, 0.74],
      zenith: [0.30, 0.32, 0.60],
      hill: [0.18, 0.14, 0.30],
      sun: [0.16, 0.74],
      sunColor: [1.0, 0.55, 0.40],
      sunI: 0.9,
      ambient: 0.8,
      fog: 1.1,
      stars: 0.25
    },
    night: {
      label: 'Night',
      air: [0.16, 0.22, 0.34],
      zenith: [0.015, 0.025, 0.08],
      hill: [0.02, 0.04, 0.07],
      sun: [0.68, 0.86],
      sunColor: [0.72, 0.80, 1.0],
      sunI: 0.55,
      ambient: 0.3,
      fog: 1.3,
      stars: 1.0
    },
    storm: {
      label: 'Storm',
      air: [0.58, 0.63, 0.65],
      zenith: [0.20, 0.24, 0.28],
      hill: [0.07, 0.11, 0.10],
      sun: [0.50, 0.82],
      sunColor: [0.85, 0.90, 0.95],
      sunI: 0.35,
      ambient: 0.55,
      fog: 1.7,
      stars: 0
    }
  };

  const PRESETS = [
    {
      slug: 'morning-meadow',
      name: 'Morning meadow',
      scene: {
        name: 'Morning meadow', flora: 'grass', seed: 42, wind: 0.85, density: 0.9,
        height: 1, terrain: { hills: 1, roughness: 1 }, light: 'morning', sun: 0.768
      }
    },
    {
      slug: 'golden-wheat',
      name: 'Golden wheat',
      scene: {
        name: 'Golden wheat', flora: 'wheat', seed: 71, wind: 1.1, density: 0.86,
        height: 1.04, terrain: { hills: 1, roughness: 1 }, light: 'golden', sun: 0.70
      }
    },
    {
      slug: 'lavender-dusk',
      name: 'Lavender dusk',
      scene: {
        name: 'Lavender dusk', flora: 'lavender', seed: 18, wind: 0.45, density: 0.94,
        height: 1.16, terrain: { hills: 1, roughness: 1 }, light: 'dusk', sun: 0.74
      }
    },
    {
      slug: 'windswept-hills',
      name: 'Windswept hills',
      scene: {
        name: 'Windswept hills', flora: 'grass', seed: 902, wind: 1.8, density: 0.72,
        height: 0.83, terrain: { hills: 1.6, roughness: 1.25 }, light: 'golden', sun: 0.70
      }
    },
    {
      slug: 'reed-marsh',
      name: 'Reed marsh',
      scene: {
        name: 'Reed marsh', flora: 'reeds', seed: 305, wind: 0.6, density: 1,
        height: 0.95, terrain: { hills: 0.35, roughness: 0.8 }, light: 'dawn', sun: 0.70
      }
    },
    {
      slug: 'fern-hollow',
      name: 'Fern hollow',
      scene: {
        name: 'Fern hollow', flora: 'fern', seed: 812, wind: 0.35, density: 1,
        height: 0.7, terrain: { hills: 1.4, roughness: 1.5 }, light: 'noon', sun: 0.88
      }
    },
    {
      slug: 'wildflower-rise',
      name: 'Wildflower rise',
      scene: {
        name: 'Wildflower rise', flora: 'wildflowers', seed: 64, wind: 0.7, density: 0.95,
        height: 0.9, terrain: { hills: 0.8, roughness: 1 }, light: 'morning', sun: 0.768
      }
    },
    {
      slug: 'moonlit-field',
      name: 'Moonlit field',
      scene: {
        name: 'Moonlit field', flora: 'grass', seed: 517, wind: 0.5, density: 0.8,
        height: 1, terrain: { hills: 1.2, roughness: 1 }, light: 'night', sun: 0.86
      }
    },
    {
      slug: 'quiet-pond',
      name: 'Quiet pond',
      scene: {
        name: 'Quiet pond', flora: 'grass', seed: 12345, wind: 0.5, density: 0.92,
        height: 1.02, terrain: { hills: 1, roughness: 1 }, light: 'morning', sun: 0.768,
        water: 0.85
      }
    },
    {
      slug: 'mountain-falls',
      name: 'Mountain falls',
      scene: {
        name: 'Mountain falls', flora: 'grass', seed: 2025, wind: 0.6, density: 0.9,
        height: 1, terrain: { hills: 1, roughness: 1 }, light: 'morning', sun: 0.768,
        water: 0.92, fall: 0.9
      }
    }
  ];

  const DEFAULTS = {
    seed: 42,
    wind: 0.85,
    density: 0.9,
    height: 1,
    hills: 1,
    roughness: 1,
    water: 0,
    fall: 0,
    interaction: {
      strength: 0.65,
      radius: 1.5,
      recovery: 1.2,
      stiffness: 16,
      damping: 5,
      secondary: 0.15,
      softness: 0.85,
      velocity: 0.5
    },
    sun: null,
    time: 0
  };

  /*
   * The pond and its waterfall. `water` and `fall` are 0..1 scene values; at 0
   * the terrain is untouched. The basin, escarpment and stream are carved from
   * the same functions the shader and the baker use, so exported geometry and
   * the studio agree.
   */
  const POND = { x: 0.15, z: 4.05, rx: 2.5, rz: 1.75, depth: 1.35, fallLift: 1.3 };

  function pondMask(x, z) {
    const qx = (x - POND.x) / POND.rx;
    const qz = (z - POND.z) / POND.rz;
    return 1 - smoothstep(0.45, 1, Math.sqrt(qx * qx + qz * qz));
  }

  function cliffLine(x) {
    const dx = x - POND.x;
    return POND.z + 1.15 + 0.28 * Math.sin(dx * 1.3 + 0.5) + 0.10 * Math.sin(dx * 3.1 + 1.2);
  }

  function cliffT(x, z) {
    return z - cliffLine(x);
  }

  function plateauX(x) {
    return 1 - smoothstep(2.4, 4.4, Math.abs(x - POND.x));
  }

  function plateau(x, z) {
    return smoothstep(-0.32, 0.34, cliffT(x, z)) * plateauX(x);
  }

  function streamX(z) {
    return POND.x + 0.22 * Math.sin((z - cliffLine(POND.x)) * 1.6);
  }

  function streamMask(x, z) {
    const d = z - (cliffLine(POND.x) + 0.30);
    const band = smoothstep(0, 0.25, d) * (1 - smoothstep(3, 3.6, d));
    return band * (1 - smoothstep(0.16, 0.34, Math.abs(x - streamX(z))));
  }

  function impactZ() {
    return cliffLine(POND.x) - 0.42;
  }

  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  function fract(value) {
    return value - Math.floor(value);
  }

  function mix(a, b, t) {
    return a + (b - a) * t;
  }

  function mix3(a, b, t) {
    return [mix(a[0], b[0], t), mix(a[1], b[1], t), mix(a[2], b[2], t)];
  }

  function smoothstep(edge0, edge1, value) {
    const t = clamp((value - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function number(value, min, max, fallback) {
    if (value === null || value === undefined || value === '') return fallback;
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n)) return fallback;
    return clamp(n, min, max);
  }

  function integer(value, min, max, fallback) {
    const n = number(value, min, max, fallback);
    return Math.round(n);
  }

  function slugify(value) {
    return String(value || 'fieldwork-scene')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60) || 'fieldwork-scene';
  }

  function findPreset(name) {
    const key = String(name || '').toLowerCase().replace(/\s+/g, '-');
    return PRESETS.find((preset) =>
      preset.slug === key || preset.name.toLowerCase().replace(/\s+/g, '-') === key
    ) || null;
  }

  function fromLegacy(value) {
    if (!Array.isArray(value) || value.length < 5) return {};
    return {
      mode: value[0],
      seed: value[1],
      wind: value[2],
      density: value[3],
      height: value[4],
      time: value[5],
      water: value[6],
      fall: value[7]
    };
  }

  function defaultLightFor(flora) {
    return (FLORA[flora] && FLORA[flora].defaultLight) || 'morning';
  }

  /*
   * Accepts a scene object, a legacy [mode, seed, wind, density, height, time]
   * array, or a preset slug. Unknown values fall back to safe defaults and are
   * reported in `warnings`. The result is always a fresh canonical scene.
   */
  function normalizeScene(input) {
    const warnings = [];
    let source = input;

    if (typeof source === 'string') {
      const preset = findPreset(source);
      source = preset ? preset.scene : {};
    }
    if (Array.isArray(source)) source = fromLegacy(source);
    if (!source || typeof source !== 'object') source = {};

    const floraRaw = source.flora !== undefined ? source.flora
      : source.mode !== undefined ? source.mode
      : source.plant;
    const flora = Object.prototype.hasOwnProperty.call(FLORA, floraRaw) ? String(floraRaw) : 'grass';
    if (floraRaw !== undefined && flora !== floraRaw) {
      warnings.push('Unknown flora "' + floraRaw + '"; using grass.');
    }

    const seed = integer(source.seed, 1, 99999, DEFAULTS.seed);
    const wind = number(source.wind, 0, 2, DEFAULTS.wind);
    const density = number(source.density, 0.2, 1, DEFAULTS.density);
    const height = number(source.height, 0.5, 1.5, DEFAULTS.height);

    const terrainSource = source.terrain && typeof source.terrain === 'object' ? source.terrain : {};
    const hills = number(
      source.hills !== undefined ? source.hills : terrainSource.hills,
      0, 2, DEFAULTS.hills
    );
    const roughness = number(
      source.roughness !== undefined ? source.roughness
        : source.rough !== undefined ? source.rough
        : terrainSource.roughness,
      0, 2, DEFAULTS.roughness
    );

    const lightRaw = source.light !== undefined ? source.light : source.lighting;
    let light = Object.prototype.hasOwnProperty.call(LIGHTING, lightRaw) ? String(lightRaw) : defaultLightFor(flora);
    if (lightRaw !== undefined && light !== lightRaw) {
      warnings.push('Unknown light "' + lightRaw + '"; using ' + light + '.');
    }

    const sun = number(source.sun !== undefined ? source.sun : source.sunHeight, 0.3, 0.95, LIGHTING[light].sun[1]);
    const time = number(source.time !== undefined ? source.time : source.t, 0, 1e7, DEFAULTS.time);
    const water = number(source.water, 0, 1, DEFAULTS.water);
    const fall = number(source.fall, 0, 1, DEFAULTS.fall);

    const interactionSource = source.interaction && typeof source.interaction === 'object' ? source.interaction : {};
    const interactionValue = (short, key) => interactionSource[key] !== undefined ? interactionSource[key] : source[short];
    const interaction = {
      strength: number(interactionValue('ist', 'strength'), 0, 4, DEFAULTS.interaction.strength),
      radius: number(interactionValue('ira', 'radius'), 0.2, 12, DEFAULTS.interaction.radius),
      recovery: number(interactionValue('ire', 'recovery'), 0.1, 12, DEFAULTS.interaction.recovery),
      stiffness: number(interactionValue('isk', 'stiffness'), 1, 160, DEFAULTS.interaction.stiffness),
      damping: number(interactionValue('ida', 'damping'), 0.1, 60, DEFAULTS.interaction.damping),
      secondary: number(interactionValue('ise', 'secondary'), 0, 1, DEFAULTS.interaction.secondary),
      softness: number(interactionValue('iso', 'softness'), 0, 1, DEFAULTS.interaction.softness),
      velocity: number(interactionValue('ive', 'velocity'), 0, 3, DEFAULTS.interaction.velocity)
    };

    const name = typeof source.name === 'string' && source.name.trim()
      ? source.name.trim().slice(0, 80)
      : FLORA[flora].label + ' field';

    return {
      scene: {
        version: SCENE_VERSION,
        name,
        flora,
        seed,
        wind,
        density,
        height,
        terrain: { hills, roughness },
        light,
        sun,
        water,
        fall,
        interaction,
        time
      },
      warnings
    };
  }

  function validateScene(input) {
    const result = normalizeScene(input);
    return {
      ok: true,
      scene: result.scene,
      warnings: result.warnings,
      errors: []
    };
  }

  function presetScene(name) {
    const preset = findPreset(name) || PRESETS[0];
    return normalizeScene(preset.scene).scene;
  }

  function hash2(x, y) {
    const ax0 = fract(x * 0.1031);
    const ay0 = fract(y * 0.1030);
    const az0 = fract(x * 0.0973);
    const dot = ax0 * (ay0 + 33.33) + ay0 * (az0 + 33.33) + az0 * (ax0 + 33.33);
    const ax = ax0 + dot;
    const ay = ay0 + dot;
    const az = az0 + dot;
    return fract((ax + ay) * az);
  }

  function noise2(x, y) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    let fx = fract(x);
    let fy = fract(y);
    fx = fx * fx * (3 - 2 * fx);
    fy = fy * fy * (3 - 2 * fy);
    const a = hash2(ix, iy);
    const b = hash2(ix + 1, iy);
    const c = hash2(ix, iy + 1);
    const d = hash2(ix + 1, iy + 1);
    return mix(mix(a, b, fx), mix(c, d, fx), fy);
  }

  function terrainHeight(x, z, seed, terrain, water, fall) {
    const hills = terrain && terrain.hills !== undefined ? terrain.hills : 1;
    const roughness = terrain && terrain.roughness !== undefined ? terrain.roughness : 1;
    let value = hills * (
      0.10 * Math.sin(x * 1.15 + z * 0.5 + seed) +
      0.14 * Math.sin(0.47 * x - 0.59 * z) +
      z * (
        0.049 * Math.sin(0.28 * x + 0.106 * z + seed) +
        0.032 * Math.cos(0.19 * x - 0.24 * z + seed)
      )
    );
    value += (roughness - 1) * 0.035 * Math.sin(x * 2.7 + z * 3.1 + seed);
    const level = number(water, 0, 1, 0);
    if (level > 0) value -= POND.depth * level * pondMask(x, z);
    const falling = number(fall, 0, 1, 0);
    if (falling > 0) value += POND.fallLift * falling * plateau(x, z);
    return value;
  }

  function pondLevel(x, z, seed, terrain, water) {
    const level = number(water, 0, 1, 0);
    if (level <= 0) return -Infinity;
    const cx = x !== undefined ? x : POND.x;
    const cz = z !== undefined ? z : POND.z;
    const base = terrainHeight(cx, cz, seed, terrain, 0, 0);
    return base - 0.10 * level;
  }

  /*
   * The wind model. `phase` is the travelling wave; `gust` is the local
   * envelope. Both the WebGL shader and the headless baker use these constants.
   */
  function windSample(scene, seconds) {
    const t = number(seconds, 0, 1e7, 0);
    const phase = -t * (1.65 + 0.63 * scene.wind);
    const gust = Math.sin(phase) + 0.42 * Math.sin(phase * 1.85 + t);
    return { t, phase, gust };
  }

  function prepareBlades(scene, options) {
    const count = Math.max(64, Math.min(200000, Math.round(options.blades || 12000)));
    const aspect = clamp(number(options.aspect, 0.25, 4, 16 / 9), 0.25, 4);
    const seed = scene.seed;
    const blades = new Array(count);

    for (let id = 0; id < count; id++) {
      const kx = (id % 317) + seed;
      const ky = Math.floor(id / 317) + seed * 0.163;
      const r = hash2(kx, ky);
      const s = hash2(kx + 13.5, ky + 13.5);
      const a = hash2(kx - 9.2, ky - 9.2);
      const b = hash2(kx + 4.9, ky + 4.9);
      const z = 1.05 * Math.exp(3.65 * s);
      const px = (r - 0.5) * (aspect * z / 1.08 + 1.8);
      const py = terrainHeight(px, z, seed, scene.terrain, scene.water, scene.fall);
      const patchiness = noise2(px * 0.51 + seed, z * 0.8 + seed);
      blades[id] = { id, px, py, z, a, b, patchiness };
    }

    return { scene, blades, aspect, count };
  }

  function bladeColor(profile, light, scene, shade, gust, a, b, v, z) {
    const tip = profile.tipMode
      ? mix3(profile.tipA, profile.tipB, smoothstep(0.25, 0.91, shade))
      : profile.tipA;
    let color = mix3(profile.root, tip, Math.pow(v, 0.8));
    const flower = b >= 0.48;

    if (profile.flowerOn && flower) {
      const flowerColor = mix3(profile.flowerA, profile.flowerB, a);
      color = mix3(color, flowerColor, smoothstep(profile.flowerStart, profile.flowerEnd, v));
    }

    const tint = 0.71 + 0.36 * b + 0.14 * a + 0.22 * Math.max(0, gust) * v * scene.wind;
    color = [color[0] * tint, color[1] * tint, color[2] * tint];

    const glow = Math.pow(v, 4) * Math.pow(a, 8) * 0.59;
    color = [
      color[0] + profile.glow[0] * glow,
      color[1] + profile.glow[1] * glow,
      color[2] + profile.glow[2] * glow
    ];

    const exposure = 0.54 + 0.74 * shade;
    color = [color[0] * exposure * light.ambient, color[1] * exposure * light.ambient, color[2] * exposure * light.ambient];

    const fog = 0.64 * light.fog * smoothstep(4, 42, z);
    color = mix3(color, light.air, fog);

    return [clamp(color[0], 0, 1), clamp(color[1], 0, 1), clamp(color[2], 0, 1)];
  }

  function buildBladeMesh(prepared, seconds, options) {
    const scene = prepared.scene;
    const profile = FLORA[scene.flora];
    const light = LIGHTING[scene.light];
    const segments = Math.max(1, Math.min(8, Math.round(options.segments || 4)));
    const levels = segments + 1;
    const perBlade = levels * 2;
    const count = prepared.count;
    const vertexCount = count * perBlade;
    const positions = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const indices = new Uint32Array(count * segments * 6);
    const seed = scene.seed;

    let indexOffset = 0;

    for (let i = 0; i < count; i++) {
      const blade = prepared.blades[i];
      const phase = blade.px * 1.52 + blade.z * 0.97
        - seconds * (1.65 + 0.63 * scene.wind) + blade.patchiness * 2.7;
      const gust = Math.sin(phase) + 0.42 * Math.sin(phase * 1.85 + blade.z * 0.5 + seconds);
      const shade = 0.22 + 0.63 * noise2(blade.px * 0.21 + seed, blade.z * 0.34 + seed)
        + 0.24 * blade.patchiness + 0.10 * gust * scene.wind;
      const flower = blade.b >= 0.48 ? 1 : 0;
      const bend = (blade.b - 0.48) * 0.95 + scene.wind * (
        0.34 + 0.24 * gust + 0.09 * Math.sin(seconds * 5 + blade.a * 15 + blade.px * 4)
      );

      let h = (0.22 + 0.23 * blade.a + 0.105 * blade.patchiness) * scene.height * profile.height;
      if (profile.flowerScale > 0) h *= 0.92 + flower * 0.32;

      const base = i * perBlade;

      for (let level = 0; level < levels; level++) {
        const v = level / segments;
        let width = (0.004 + 0.006 * blade.b + 0.00065 * blade.z) * (1 - v * v) * profile.width;
        if (profile.head > 0) {
          width *= 1 + flower * profile.head
            * smoothstep(profile.headStart, profile.headStart + 0.12, v)
            * (1 - smoothstep(profile.headEnd - 0.12, profile.headEnd, v));
        }

        for (let sideIndex = 0; sideIndex < 2; sideIndex++) {
          const side = sideIndex === 0 ? -1 : 1;
          const vertex = (base + level * 2 + sideIndex) * 3;

          positions[vertex] = blade.px + side * width + h * (bend * v * v + 0.10 * v * (blade.a - 0.5));
          positions[vertex + 1] = blade.py + h * v * (1 - Math.min(0.68, 0.19 * bend * bend * profile.arch) * v * v);
          positions[vertex + 2] = blade.z + h * (blade.a - 0.5) * v * v * 0.6 * profile.spread;

          const color = bladeColor(profile, light, scene, shade, gust, blade.a, blade.b, v, blade.z);
          colors[vertex] = color[0];
          colors[vertex + 1] = color[1];
          colors[vertex + 2] = color[2];
        }
      }

      for (let level = 0; level < segments; level++) {
        const a = base + level * 2;
        const b = a + 1;
        const c = a + 2;
        const d = a + 3;
        indices[indexOffset++] = a;
        indices[indexOffset++] = b;
        indices[indexOffset++] = c;
        indices[indexOffset++] = b;
        indices[indexOffset++] = d;
        indices[indexOffset++] = c;
      }
    }

    accumulateNormals(positions, indices, normals);
    return { positions, colors, normals, indices, count: vertexCount };
  }

  function buildGround(scene, options) {
    if (options.ground === false) return null;

    const profile = FLORA[scene.flora];
    const light = LIGHTING[scene.light];
    const water = number(scene.water, 0, 1, 0);
    const fall = number(scene.fall, 0, 1, 0);
    const time = number(options.time, 0, 1e7, 0);
    const detailed = water > 0 || fall > 0;
    const cols = detailed ? 72 : 48;
    const rows = detailed ? 96 : 48;
    const x0 = -14;
    const x1 = 14;
    const z0 = 1.05;
    const z1 = 26;
    const count = (cols + 1) * (rows + 1);
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const normals = new Float32Array(count * 3);
    const indices = new Uint32Array(cols * rows * 6);
    const level = water > 0 ? pondLevel(undefined, undefined, scene.seed, scene.terrain, water) : -Infinity;
    const seed = scene.seed;

    for (let row = 0; row <= rows; row++) {
      const z = detailed
        ? z0 * Math.exp(3.22 * (row / rows))
        : mix(z0, z1, row / rows);
      for (let col = 0; col <= cols; col++) {
        const x = mix(x0, x1, col / cols);
        const y = terrainHeight(x, z, seed, scene.terrain, water, fall);
        const index = (row * (cols + 1) + col) * 3;
        positions[index] = x;
        positions[index + 1] = y;
        positions[index + 2] = z;

        const shade = noise2(x * 0.21 + seed, z * 0.34 + seed);
        let color = mix3(profile.root, [0.10, 0.16, 0.09], 0.35 + 0.35 * shade);

        if (fall > 0) {
          const ct = cliffT(x, z);
          const px = plateauX(x);
          const rockMask = px * (1 - smoothstep(0.10, 0.56, Math.abs(ct))) * smoothstep(0.005, 0.12, fall);
          if (rockMask > 0.001) {
            const rpY = y * 1.15;
            const rn = noise2(x * 5 + seed * 0.37, rpY * 6.2 + seed * 0.37) * 0.45
              + noise2(x * 12, rpY * 14) * 0.3
              + noise2(x * 27, rpY * 31) * 0.25;
            const crack = Math.abs(noise2(x * 4.6 + z * 0.7 + 4, y * 0.8 + 4) - 0.5);
            const strata = noise2(y * 12 + Math.sin(x * 2.4) * 0.7, x * 0.4);
            let rock = mix3([0.25, 0.235, 0.22], [0.74, 0.70, 0.62], rn * 0.78 + 0.22 * strata);
            const crackK = 1 - 0.32 * smoothstep(0, 0.06, crack);
            rock = [rock[0] * crackK, rock[1] * crackK, rock[2] * crackK];
            const strataK = smoothstep(0.52, 0.78, strata) * 0.55;
            rock = mix3(rock, [rock[0] * 0.62, rock[1] * 0.60, rock[2] * 0.57], strataK);
            const mossK = smoothstep(0.74, 0.93, noise2(x * 1.6 + 7, rpY * 2.2 + 7)) * 0.30;
            rock = mix3(rock, [0.17, 0.25, 0.11], mossK);
            const rockShade = (0.62 + 0.5 * smoothstep(0.1, 0.9, rn)) * mix(0.55, 1, smoothstep(-0.5, 0.5, -ct));
            rock = [rock[0] * rockShade, rock[1] * rockShade, rock[2] * rockShade];
            color = mix3(color, rock, rockMask);
          }
          const sm = streamMask(x, z) * smoothstep(0.02, 0.25, fall);
          if (sm > 0.001) {
            const wetStream = 1 - 0.42 * sm;
            color = [color[0] * wetStream, color[1] * wetStream, color[2] * wetStream];
            color = mix3(color, [color[0] * 0.6, color[1] * 0.72, color[2] * 0.76], sm * 0.7);
          }
        }

        if (water > 0 && pondMask(x, z) > 0.001) {
          const pm = pondMask(x, z);
          const d = y - level;
          if (d >= 0) {
            const wet = pm * (1 - smoothstep(0, 0.085, d));
            color = [color[0] * (1 - 0.24 * wet), color[1] * (1 - 0.24 * wet), color[2] * (1 - 0.24 * wet)];
            color = mix3(color, [color[0] * 0.72, color[1] * 0.82, color[2] * 0.88], wet * 0.6);
          } else {
            const depth = -d;
            const tintK = pm * clamp(depth * 1.5, 0, 1);
            color = mix3(color, [color[0] * 0.5, color[1] * 0.68, color[2] * 0.62], tintK);
            const ca = noise2(x * 2.1 * 0.85 + time * 0.22, (z + seed) * 2.1 * 0.85 - time * 0.17);
            const cb = noise2(x * 2.1 * 1.15 - time * 0.19, (z + seed) * 2.1 * 1.15 + time * 0.25);
            const cs = Math.pow(clamp(1 - Math.min(Math.abs(ca - 0.5) * 2, Math.abs(cb - 0.5) * 2), 0, 1), 4);
            const glow = cs * (0.32 + 0.25 * scene.wind) * smoothstep(0, 0.12, depth) * pm;
            color = [color[0] + 0.9 * glow, color[1] + 0.95 * glow, color[2] + 0.75 * glow];
          }
        }

        const exposure = (0.54 + 0.74 * (0.25 + 0.6 * shade)) * light.ambient;
        color = [color[0] * exposure, color[1] * exposure, color[2] * exposure];
        colors[index] = clamp(color[0], 0, 1);
        colors[index + 1] = clamp(color[1], 0, 1);
        colors[index + 2] = clamp(color[2], 0, 1);
      }
    }

    let offset = 0;
    function addTriangle(a, b, c) {
      const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
      const bx = positions[b * 3], by = positions[b * 3 + 1], bz = positions[b * 3 + 2];
      const cx = positions[c * 3], cy = positions[c * 3 + 1], cz = positions[c * 3 + 2];
      const abx = bx - ax, aby = by - ay, abz = bz - az;
      const acx = cx - ax, acy = cy - ay, acz = cz - az;
      const ny = abz * acx - abx * acz;
      if (ny < 0) {
        indices[offset++] = a;
        indices[offset++] = c;
        indices[offset++] = b;
      } else {
        indices[offset++] = a;
        indices[offset++] = b;
        indices[offset++] = c;
      }
    }

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const a = row * (cols + 1) + col;
        const b = a + 1;
        const c = a + cols + 1;
        const d = c + 1;
        addTriangle(a, b, c);
        addTriangle(b, d, c);
      }
    }

    accumulateNormals(positions, indices, normals);
    return { positions, colors, normals, indices, count };
  }

  function accumulateNormals(positions, indices, normals) {
    for (let i = 0; i < indices.length; i += 3) {
      const ia = indices[i] * 3;
      const ib = indices[i + 1] * 3;
      const ic = indices[i + 2] * 3;
      const abx = positions[ib] - positions[ia];
      const aby = positions[ib + 1] - positions[ia + 1];
      const abz = positions[ib + 2] - positions[ia + 2];
      const acx = positions[ic] - positions[ia];
      const acy = positions[ic + 1] - positions[ia + 1];
      const acz = positions[ic + 2] - positions[ia + 2];
      const nx = aby * acz - abz * acy;
      const ny = abz * acx - abx * acz;
      const nz = abx * acy - aby * acx;
      normals[ia] += nx; normals[ia + 1] += ny; normals[ia + 2] += nz;
      normals[ib] += nx; normals[ib + 1] += ny; normals[ib + 2] += nz;
      normals[ic] += nx; normals[ic + 1] += ny; normals[ic + 2] += nz;
    }
    for (let i = 0; i < normals.length; i += 3) {
      const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
      if (length > 0) {
        normals[i] /= length;
        normals[i + 1] /= length;
        normals[i + 2] /= length;
      } else {
        normals[i] = 0;
        normals[i + 1] = 1;
        normals[i + 2] = 0;
      }
    }
  }

  function clampColor(color) {
    return [clamp(color[0], 0, 1), clamp(color[1], 0, 1), clamp(color[2], 0, 1)];
  }

  function waterBaseLevel(scene) {
    const cx = POND.x;
    const cz = POND.z;
    return terrainHeight(cx, cz, scene.seed, scene.terrain, 0, 0) - 0.10 * number(scene.water, 0, 1, 0);
  }

  /*
   * The pond surface. Only cells inside the carved basin at the water level are
   * kept, so the shoreline matches the carved ground. Colours deepen with
   * depth and follow the scene's lighting exposure.
   */
  function buildPondMesh(scene) {
    if (!(scene.water > 0)) return null;
    const cols = 56;
    const rows = 44;
    const water = number(scene.water, 0, 1, 0);
    const level = pondLevel(undefined, undefined, scene.seed, scene.terrain, water);
    const light = LIGHTING[scene.light] || LIGHTING.morning;
    const shallow = [0.17, 0.46, 0.42];
    const deep = [0.03, 0.12, 0.15];
    const exposure = clamp(0.72 + 0.46 * light.ambient, 0.4, 1.25);
    const positions = [];
    const normals = [];
    const colors = [];
    const indices = [];
    const lookup = new Int32Array((cols + 1) * (rows + 1)).fill(-1);

    for (let row = 0; row <= rows; row++) {
      for (let col = 0; col <= cols; col++) {
        const x = POND.x + (col / cols - 0.5) * POND.rx * 2;
        const z = POND.z + (row / rows - 0.5) * POND.rz * 2;
        if (pondMask(x, z) <= 0.001) continue;
        const y = terrainHeight(x, z, scene.seed, scene.terrain, water, scene.fall);
        const depth = level - y;
        if (depth <= 0.002) continue;
        const d = clamp(depth / 0.55, 0, 1);
        const base = mix3(shallow, deep, d);
        const shimmer = 0.06 + 0.10 * d;
        const color = clampColor([
          (base[0] + shimmer) * exposure,
          (base[1] + shimmer + 0.05) * exposure,
          (base[2] + shimmer + 0.05) * exposure
        ]);
        lookup[row * (cols + 1) + col] = positions.length / 3;
        positions.push(x, level, z);
        normals.push(0, 1, 0);
        colors.push(color[0], color[1], color[2]);
      }
    }

    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const a = lookup[row * (cols + 1) + col];
        const b = lookup[row * (cols + 1) + col + 1];
        const d = lookup[(row + 1) * (cols + 1) + col];
        const e = lookup[(row + 1) * (cols + 1) + col + 1];
        if (a < 0 || b < 0 || d < 0 || e < 0) continue;
        indices.push(a, d, b, b, d, e);
      }
    }

    if (!indices.length) return null;
    return {
      positions: new Float32Array(positions),
      normals: new Float32Array(normals),
      colors: new Float32Array(colors),
      indices: new Uint32Array(indices),
      count: positions.length / 3
    };
  }

  /* The stream ribbon that feeds the lip of the waterfall. */
  function buildStreamMesh(scene, time) {
    if (!(scene.fall > 0)) return null;
    const cols = 12;
    const rows = 20;
    const speed = 1.8 + 0.7 * scene.wind;
    const deep = [0.05, 0.19, 0.21];
    const pale = [0.86, 0.94, 0.96];
    const positions = [];
    const normals = [];
    const colors = [];
    const indices = [];
    for (let row = 0; row <= rows; row++) {
      for (let col = 0; col <= cols; col++) {
        const u = col / cols;
        const v = row / rows;
        const z = cliffLine(POND.x) + 0.32 + v * 3.3;
        const x = streamX(z) + (u - 0.5) * 0.60;
        const y = terrainHeight(x, z, scene.seed, scene.terrain, scene.water, scene.fall) + 0.03;
        const n = noise2(u * 8 + Math.sin(v * 4 + time) * 0.25, v * 7 + time * speed) * 0.6
          + noise2(u * 19 - 3, v * 15 + time * speed * 1.5) * 0.4;
        const color = clampColor(mix3(deep, pale, smoothstep(0.40, 0.78, n) * 0.55));
        positions.push(x, y, z);
        normals.push(0, 1, 0);
        colors.push(color[0], color[1], color[2]);
      }
    }
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const a = row * (cols + 1) + col;
        const b = a + 1;
        const d = a + cols + 1;
        const e = d + 1;
        indices.push(a, d, b, b, d, e);
      }
    }
    return {
      positions: new Float32Array(positions),
      normals: new Float32Array(normals),
      colors: new Float32Array(colors),
      indices: new Uint32Array(indices),
      count: positions.length / 3
    };
  }

  /* The falling sheet, from the escarpment lip down into the pond. */
  function buildWaterfallMesh(scene, time) {
    if (!(scene.fall > 0)) return null;
    const cols = 23;
    const rows = 32;
    const cx = POND.x;
    const zTop = cliffLine(cx) + 0.34;
    const zBase = impactZ();
    const topY = terrainHeight(cx, zTop, scene.seed, scene.terrain, scene.water, scene.fall) + 0.03;
    const level = waterBaseLevel(scene);
    const drop = topY - (level - 0.03);
    const speed = 3.0 + 0.9 * scene.wind;
    const tint = [0.10, 0.32, 0.36];
    const white = [0.93, 0.97, 1.0];
    const nl = Math.hypot(0.92, 0.39);
    const ny = 0.92 / nl;
    const nz = 0.39 / nl;
    const positions = [];
    const normals = [];
    const colors = [];
    const indices = [];
    for (let row = 0; row <= rows; row++) {
      for (let col = 0; col <= cols; col++) {
        const u = col / cols;
        const v = row / rows;
        const tt = Math.sqrt(v);
        const z = mix(zTop, zBase, tt) + 0.025 * Math.sin(u * 6.283 + tt * 5);
        const width = mix(0.68, 1.38, Math.pow(v, 0.8));
        const x = cx + (u - 0.5) * width + 0.035 * Math.sin(v * 9 + u * 3);
        const y = topY - drop * Math.pow(v, 1.25) + 0.012 * Math.sin(u * 9 + time * 7);
        const n = noise2(u * 13 + Math.sin(v * 6 + time) * 0.35, v * 3 - time * speed) * 0.5
          + noise2(u * 29 - 1.7, v * 7.5 - time * speed * 1.7) * 0.3
          + noise2(u * 8 + Math.sin(v * 12 + time * 2) * 0.5, v * 11 - time * speed * 1.25 + 3) * 0.2;
        const whiteness = smoothstep(0.28, 0.92, v);
        const k = clamp(
          smoothstep(0.40, 0.70, n) * (0.30 + 0.55 * whiteness)
          + whiteness * 0.42
          + (1 - smoothstep(0, 0.09, v)) * 0.35,
          0, 1
        );
        const color = clampColor(mix3(tint, white, k));
        positions.push(x, y, z);
        normals.push(0, ny, nz);
        colors.push(color[0], color[1], color[2]);
      }
    }
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const a = row * (cols + 1) + col;
        const b = a + 1;
        const d = a + cols + 1;
        const e = d + 1;
        indices.push(a, d, b, b, d, e);
      }
    }
    return {
      positions: new Float32Array(positions),
      normals: new Float32Array(normals),
      colors: new Float32Array(colors),
      indices: new Uint32Array(indices),
      count: positions.length / 3
    };
  }

  /*
   * Bake a scene into CPU-side geometry. Pass `frames` to sample the wind over
   * time for animated glTF morph targets. The ground is a separate mesh so it
   * can stay static while the blades move.
   */
  function bakeScene(input, options) {
    const settings = options || {};
    const scene = normalizeScene(input).scene;
    const bladesOption = settings.blades !== undefined
      ? settings.blades
      : settings.frames ? 2000 : 12000;
    const prepared = prepareBlades(scene, {
      blades: bladesOption,
      aspect: settings.aspect
    });
    const meshOptions = { segments: settings.segments };
    const baseTime = number(settings.time, 0, 1e7, scene.time || 0);
    const base = buildBladeMesh(prepared, baseTime, meshOptions);
    const ground = buildGround(scene, { ground: settings.ground !== false, time: baseTime });
    const water = buildPondMesh(scene);
    const stream = buildStreamMesh(scene, baseTime);
    const waterfall = buildWaterfallMesh(scene, baseTime);
    let frames = null;

    const frameCount = Math.max(0, Math.min(120, Math.round(settings.frames || 0)));
    if (frameCount > 0) {
      const duration = number(settings.duration, 0.1, 30, 2);
      const fps = number(settings.fps, 1, 60, 12);
      const count = frameCount > 1
        ? frameCount
        : Math.max(2, Math.min(120, Math.round(duration * fps) + 1));
      frames = [];
      for (let i = 0; i < count; i++) {
        const time = baseTime + duration * (i / (count - 1));
        frames.push({ time, mesh: buildBladeMesh(prepared, time, meshOptions) });
      }
    }

    const solids = [base, ground, water, stream, waterfall].filter(Boolean);
    return {
      scene,
      blades: base,
      ground,
      water,
      stream,
      waterfall,
      frames,
      time: baseTime,
      meta: {
        blades: prepared.count,
        segments: meshOptions.segments,
        aspect: prepared.aspect,
        vertices: solids.reduce((sum, mesh) => sum + mesh.count, 0),
        triangles: solids.reduce((sum, mesh) => sum + mesh.indices.length, 0) / 3,
        water: Boolean(water),
        stream: Boolean(stream),
        waterfall: Boolean(waterfall),
        frames: frames ? frames.length : 0
      }
    };
  }

  function mergeMeshes(meshes) {
    const list = meshes.filter(Boolean);
    const vertexCount = list.reduce((sum, mesh) => sum + mesh.count, 0);
    const indexCount = list.reduce((sum, mesh) => sum + mesh.indices.length, 0);
    const positions = new Float32Array(vertexCount * 3);
    const normals = new Float32Array(vertexCount * 3);
    const colors = new Float32Array(vertexCount * 3);
    const indices = new Uint32Array(indexCount);
    let vertexOffset = 0;
    let indexOffset = 0;

    for (const mesh of list) {
      positions.set(mesh.positions, vertexOffset * 3);
      normals.set(mesh.normals, vertexOffset * 3);
      colors.set(mesh.colors, vertexOffset * 3);
      for (let i = 0; i < mesh.indices.length; i++) {
        indices[indexOffset + i] = mesh.indices[i] + vertexOffset;
      }
      vertexOffset += mesh.count;
      indexOffset += mesh.indices.length;
    }

    return { positions, normals, colors, indices, count: vertexCount };
  }

  function fmt(value) {
    return (Math.round(value * 100000) / 100000).toString();
  }

  function buildOBJ(baked) {
    const mesh = mergeMeshes([baked.blades, baked.ground, baked.water, baked.stream, baked.waterfall]);
    const lines = [
      '# Fieldwork ' + VERSION + ' — ' + baked.scene.name,
      '# ' + baked.meta.blades + ' blades, ' + mesh.count + ' vertices, ' + (mesh.indices.length / 3) + ' triangles',
      '# Vertex colours: v x y z r g b',
      ''
    ];

    for (let i = 0; i < mesh.count; i++) {
      const p = i * 3;
      lines.push('v ' + fmt(mesh.positions[p]) + ' ' + fmt(mesh.positions[p + 1]) + ' ' + fmt(mesh.positions[p + 2])
        + ' ' + fmt(mesh.colors[p]) + ' ' + fmt(mesh.colors[p + 1]) + ' ' + fmt(mesh.colors[p + 2]));
    }
    for (let i = 0; i < mesh.count; i++) {
      const p = i * 3;
      lines.push('vn ' + fmt(mesh.normals[p]) + ' ' + fmt(mesh.normals[p + 1]) + ' ' + fmt(mesh.normals[p + 2]));
    }
    for (let i = 0; i < mesh.indices.length; i += 3) {
      const a = mesh.indices[i] + 1;
      const b = mesh.indices[i + 1] + 1;
      const c = mesh.indices[i + 2] + 1;
      lines.push('f ' + a + '//' + a + ' ' + b + '//' + b + ' ' + c + '//' + c);
    }

    return lines.join('\n') + '\n';
  }

  function buildPLY(baked) {
    const mesh = mergeMeshes([baked.blades, baked.ground, baked.water, baked.stream, baked.waterfall]);
    const faces = mesh.indices.length / 3;
    const header = [
      'ply',
      'format binary_little_endian 1.0',
      'comment Fieldwork ' + VERSION + ' — ' + baked.scene.name,
      'element vertex ' + mesh.count,
      'property float x',
      'property float y',
      'property float z',
      'property float nx',
      'property float ny',
      'property float nz',
      'property uchar red',
      'property uchar green',
      'property uchar blue',
      'element face ' + faces,
      'property list uchar int vertex_indices',
      'end_header',
      ''
    ].join('\n');
    const headerBytes = new TextEncoder().encode(header);
    const vertexStride = 27;
    const faceStride = 13;
    const total = headerBytes.length + mesh.count * vertexStride + faces * faceStride;
    const out = new Uint8Array(total);
    out.set(headerBytes, 0);

    const view = new DataView(out.buffer);
    let offset = headerBytes.length;

    for (let i = 0; i < mesh.count; i++) {
      const p = i * 3;
      view.setFloat32(offset, mesh.positions[p], true);
      view.setFloat32(offset + 4, mesh.positions[p + 1], true);
      view.setFloat32(offset + 8, mesh.positions[p + 2], true);
      view.setFloat32(offset + 12, mesh.normals[p], true);
      view.setFloat32(offset + 16, mesh.normals[p + 1], true);
      view.setFloat32(offset + 20, mesh.normals[p + 2], true);
      view.setUint8(offset + 24, Math.round(mesh.colors[p] * 255));
      view.setUint8(offset + 25, Math.round(mesh.colors[p + 1] * 255));
      view.setUint8(offset + 26, Math.round(mesh.colors[p + 2] * 255));
      offset += vertexStride;
    }

    for (let i = 0; i < mesh.indices.length; i += 3) {
      view.setUint8(offset, 3);
      view.setInt32(offset + 1, mesh.indices[i], true);
      view.setInt32(offset + 5, mesh.indices[i + 1], true);
      view.setInt32(offset + 9, mesh.indices[i + 2], true);
      offset += faceStride;
    }

    return out;
  }

  function createBufferBuilder() {
    const chunks = [];
    let length = 0;

    function pad4() {
      const padding = (4 - (length % 4)) % 4;
      if (padding) {
        chunks.push(new Uint8Array(padding));
        length += padding;
      }
    }

    return {
      add(bytes) {
        pad4();
        const offset = length;
        chunks.push(bytes);
        length += bytes.byteLength;
        return offset;
      },
      finish() {
        const out = new Uint8Array(length);
        let offset = 0;
        for (const chunk of chunks) {
          out.set(chunk, offset);
          offset += chunk.length;
        }
        return out;
      },
      get byteLength() {
        return length;
      }
    };
  }

  function bytesOf(array) {
    return new Uint8Array(array.buffer, array.byteOffset, array.byteLength);
  }

  function minMaxVec3(array) {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < array.length; i += 3) {
      for (let c = 0; c < 3; c++) {
        if (array[i + c] < min[c]) min[c] = array[i + c];
        if (array[i + c] > max[c]) max[c] = array[i + c];
      }
    }
    return { min, max };
  }

  function minMaxScalar(array) {
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < array.length; i++) {
      if (array[i] < min) min = array[i];
      if (array[i] > max) max = array[i];
    }
    return { min: [min], max: [max] };
  }

  function waterMaterial(name, alpha, roughness) {
    return {
      name,
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, alpha],
        metallicFactor: 0,
        roughnessFactor: roughness
      },
      alphaMode: 'BLEND',
      doubleSided: true
    };
  }

  function buildGLTFDocument(baked, embed) {
    const builder = createBufferBuilder();
    const bufferViews = [];
    const accessors = [];
    const materials = [{
      name: 'Fieldwork vertex colours',
      pbrMetallicRoughness: {
        baseColorFactor: [1, 1, 1, 1],
        metallicFactor: 0,
        roughnessFactor: 0.88
      },
      doubleSided: true
    }];

    function accessor(array, type, componentType, count, target, bounds) {
      const bytes = bytesOf(array);
      const byteOffset = builder.add(bytes);
      const view = { buffer: 0, byteOffset, byteLength: bytes.byteLength };
      if (target) view.target = target;
      bufferViews.push(view);
      const entry = {
        bufferView: bufferViews.length - 1,
        componentType,
        count,
        type
      };
      if (bounds) {
        entry.min = bounds.min;
        entry.max = bounds.max;
      }
      accessors.push(entry);
      return accessors.length - 1;
    }

    function primitive(mesh, material, withTargets) {
      const position = accessor(mesh.positions, 'VEC3', 5126, mesh.count, 34962, minMaxVec3(mesh.positions));
      const normal = accessor(mesh.normals, 'VEC3', 5126, mesh.count, 34962);
      const color = accessor(mesh.colors, 'VEC3', 5126, mesh.count, 34962);
      const useShort = mesh.count <= 65535;
      const indices = useShort ? new Uint16Array(mesh.indices) : new Uint32Array(mesh.indices);
      const index = accessor(indices, 'SCALAR', useShort ? 5123 : 5125, indices.length, 34963);
      const result = {
        attributes: { POSITION: position, NORMAL: normal, COLOR_0: color },
        indices: index,
        material
      };

      if (withTargets && baked.frames && baked.frames.length) {
        result.targets = baked.frames.map((frame) => {
          const delta = new Float32Array(mesh.positions.length);
          for (let i = 0; i < delta.length; i++) {
            delta[i] = frame.mesh.positions[i] - mesh.positions[i];
          }
          return {
            POSITION: accessor(delta, 'VEC3', 5126, mesh.count, 34962, minMaxVec3(delta))
          };
        });
      }

      return result;
    }

    const primitives = [primitive(baked.blades, 0, true)];
    if (baked.ground) primitives.push(primitive(baked.ground, 0, false));
    const extra = [
      [baked.water, 'Fieldwork water', 0.86, 0.08],
      [baked.stream, 'Fieldwork stream', 0.88, 0.12],
      [baked.waterfall, 'Fieldwork waterfall', 0.90, 0.35]
    ];
    for (const [part, name, alpha, roughness] of extra) {
      if (!part) continue;
      primitives.push(primitive(part, materials.length, false));
      materials.push(waterMaterial(name, alpha, roughness));
    }

    const animated = Boolean(baked.frames && baked.frames.length);
    const meshes = [];
    const nodes = [];
    const animations = [];

    if (!animated) {
      meshes.push({ name: baked.scene.name, primitives });
      nodes.push({ mesh: 0, name: baked.scene.name });
    } else {
      // glTF requires every primitive in a mesh to share the same number of
      // morph targets. Keep the animated blades on node 0 and give each static
      // part its own mesh and node so the file stays valid.
      const labels = ['Ground', 'Water', 'Stream', 'Waterfall'];
      meshes.push({ name: baked.scene.name, primitives: [primitives[0]] });
      nodes.push({ mesh: 0, name: baked.scene.name });
      for (let i = 1; i < primitives.length; i++) {
        const label = labels[i - 1] || 'Part ' + i;
        meshes.push({ name: label, primitives: [primitives[i]] });
        nodes.push({ mesh: i, name: label });
      }
      const targets = baked.frames.length;
      meshes[0].weights = new Array(targets).fill(0);
      const times = new Float32Array(targets);
      const weights = new Float32Array(targets * targets);
      for (let i = 0; i < targets; i++) {
        times[i] = baked.frames[i].time;
        for (let j = 0; j < targets; j++) {
          weights[i * targets + j] = i === j ? 1 : 0;
        }
      }
      const input = accessor(times, 'SCALAR', 5126, times.length, null, minMaxScalar(times));
      const output = accessor(weights, 'SCALAR', 5126, weights.length);
      animations.push({
        name: 'Wind',
        samplers: [{ input, output, interpolation: 'STEP' }],
        channels: [{ sampler: 0, target: { node: 0, path: 'weights' } }]
      });
    }

    const bin = builder.finish();
    const buffer = embed
      ? { byteLength: bin.length, uri: 'data:application/octet-stream;base64,' + bytesToBase64(bin) }
      : { byteLength: bin.length };

    const document = {
      asset: { version: '2.0', generator: 'Fieldwork ' + VERSION },
      scene: 0,
      scenes: [{ nodes: nodes.map((node, index) => index), name: baked.scene.name }],
      nodes,
      meshes,
      materials,
      accessors,
      bufferViews,
      buffers: [buffer]
    };

    if (animations.length) document.animations = animations;
    return { document, bin };
  }

  function buildGLTF(baked, options) {
    const settings = options || {};
    const result = buildGLTFDocument(baked, settings.embed !== false);
    return result.document;
  }

  function buildGLB(baked) {
    const { document, bin } = buildGLTFDocument(baked, false);
    const json = new TextEncoder().encode(JSON.stringify(document));
    const jsonPadding = (4 - (json.length % 4)) % 4;
    const binPadding = (4 - (bin.length % 4)) % 4;
    const total = 12 + 8 + json.length + jsonPadding + 8 + bin.length + binPadding;
    const out = new Uint8Array(total);
    const view = new DataView(out.buffer);

    view.setUint32(0, 0x46546c67, true);
    view.setUint32(4, 2, true);
    view.setUint32(8, total, true);
    view.setUint32(12, json.length + jsonPadding, true);
    view.setUint32(16, 0x4e4f534a, true);
    out.set(json, 20);
    for (let i = 0; i < jsonPadding; i++) out[20 + json.length + i] = 0x20;

    let offset = 20 + json.length + jsonPadding;
    view.setUint32(offset, bin.length + binPadding, true);
    view.setUint32(offset + 4, 0x004e4942, true);
    out.set(bin, offset + 8);
    return out;
  }

  function bytesToBase64(bytes) {
    if (typeof Buffer !== 'undefined') {
      return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64');
    }
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function buildSceneJSON(scene) {
    return JSON.stringify(normalizeScene(scene).scene, null, 2);
  }

  function buildWindJSON(input, options) {
    const settings = options || {};
    const scene = normalizeScene(input).scene;
    const count = Math.max(2, Math.min(600, Math.round(settings.frames || 60)));
    const duration = number(settings.duration, 0.1, 60, 2);
    const samples = [];
    for (let i = 0; i < count; i++) {
      const time = duration * (i / (count - 1));
      const sample = windSample(scene, time);
      samples.push({
        t: Number(time.toFixed(4)),
        phase: Number(sample.phase.toFixed(5)),
        gust: Number(sample.gust.toFixed(5))
      });
    }
    return JSON.stringify({
      version: SCENE_VERSION,
      model: 'fieldwork-wind-v1',
      scene,
      parameters: {
        speed: 1.65 + 0.63 * scene.wind,
        amplitude: scene.wind,
        gustRatio: 0.42,
        phaseX: 1.52,
        phaseZ: 0.97,
        patchiness: 2.7
      },
      sampling: { frames: count, duration, fps: Number((count / duration).toFixed(3)) },
      samples
    }, null, 2);
  }

  function hashMesh(mesh) {
    let hash = 0x811c9dc5;
    for (let i = 0; i < mesh.positions.length; i++) {
      const value = Math.round(mesh.positions[i] * 10000) | 0;
      hash ^= value;
      hash = Math.imul(hash, 0x01000193);
    }
    return ('00000000' + (hash >>> 0).toString(16)).slice(-8);
  }

  function buildStandaloneHTML(input, options) {
    const settings = options || {};
    const scene = normalizeScene(input).scene;
    const time = number(settings.time, 0, 1e7, scene.time || 0);
    const renderer = settings.rendererSource;
    if (!renderer) throw new Error('buildStandaloneHTML needs rendererSource.');

    const license = [
      '/* MIT License',
      '',
      'Copyright (c) 2026 Fieldwork contributors',
      '',
      'Permission is hereby granted, free of charge, to any person obtaining a copy',
      'of this software and associated documentation files (the "Software"), to deal',
      'in the Software without restriction, including without limitation the rights',
      'to use, copy, modify, merge, publish, distribute, sublicense, and/or sell',
      'copies of the Software, and to permit persons to whom the Software is',
      'furnished to do so, subject to the following conditions:',
      '',
      'The above copyright notice and this permission notice shall be included in all',
      'copies or substantial portions of the Software.',
      '',
      'THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR',
      'IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,',
      'FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE',
      'AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER',
      'LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,',
      'OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE',
      'SOFTWARE. */'
    ].join('\n');

    return '<!doctype html>\n<html lang="en">\n<meta charset="utf-8">\n'
      + '<meta name="viewport" content="width=device-width,initial-scale=1">\n'
      + '<title>' + scene.name + ' • Fieldwork</title>\n'
      + '<style>html,body{margin:0;height:100%;background:#0b1410}canvas{display:block;width:100vw;height:100vh}main{color:#e8f0e4;font:16px/1.5 Arial,sans-serif;max-width:640px;margin:12vh auto;padding:24px}a{color:#9fd18a}</style>\n'
      + '<canvas aria-label="' + scene.name + ' — animated Fieldwork scene"></canvas>\n'
      + '<script>\n' + license + '\n' + renderer + '\n<\/script>\n'
      + '<script>\n'
      + 'const canvas=document.querySelector("canvas");\n'
      + 'let render;\n'
      + 'try{render=window.meadow(canvas)}catch(error){\n'
      + '  document.body.innerHTML="<main><h1>Fieldwork</h1><p>This scene needs WebGL 2 and hardware acceleration. Try another browser or enable graphics acceleration.</p><p><a href=\\"https://github.com/lewodro/fieldwork\\">Get the editor</a></p></main>";\n'
      + '  throw error;\n'
      + '}\n'
      + 'const scene=' + JSON.stringify(scene) + ';\n'
      + 'let time=' + time + ',last=0;\n'
      + 'const reduced=matchMedia("(prefers-reduced-motion: reduce)");\n'
      + 'function resize(){const scale=Math.min(devicePixelRatio,1.5,1920/innerWidth);canvas.width=Math.round(innerWidth*scale);canvas.height=Math.round(innerHeight*scale);render(scene,time)}\n'
      + 'onresize=resize;resize();\n'
      + 'function tick(ms){if(!reduced.matches){if(last)time+=Math.min(.1,(ms-last)/1000);render(scene,time)}last=ms;requestAnimationFrame(tick)}\n'
      + 'requestAnimationFrame(tick);\n'
      + '<\/script>\n</html>\n';
  }

  function sceneToQuery(input, time) {
    const scene = normalizeScene(input).scene;
    const query = new URLSearchParams();
    query.set('flora', scene.flora);
    query.set('seed', String(scene.seed));
    query.set('wind', String(scene.wind));
    query.set('density', String(scene.density));
    query.set('height', String(scene.height));
    if (scene.terrain.hills !== 1) query.set('hills', String(scene.terrain.hills));
    if (scene.terrain.roughness !== 1) query.set('rough', String(scene.terrain.roughness));
    if (scene.water > 0) query.set('water', String(scene.water));
    if (scene.fall > 0) query.set('fall', String(scene.fall));
    const interaction = scene.interaction || {};
    const defaults = DEFAULTS.interaction;
    const interactionKeys = [
      ['ist', 'strength'], ['ira', 'radius'], ['ire', 'recovery'], ['isk', 'stiffness'],
      ['ida', 'damping'], ['ise', 'secondary'], ['iso', 'softness'], ['ive', 'velocity']
    ];
    for (const [param, key] of interactionKeys) {
      if (interaction[key] !== defaults[key]) query.set(param, String(interaction[key]));
    }
    query.set('light', scene.light);
    if (scene.sun !== LIGHTING[scene.light].sun[1]) query.set('sun', String(scene.sun));
    const seconds = time !== undefined ? time : scene.time;
    if (seconds) query.set('t', String(Math.round(seconds * 100) / 100));
    return query.toString();
  }

  return {
    VERSION,
    SCENE_VERSION,
    FLORA,
    FLORA_ORDER,
    LIGHTING,
    LIGHT_ORDER,
    PRESETS,
    DEFAULTS,
    clamp,
    fract,
    mix,
    mix3,
    smoothstep,
    number,
    integer,
    slugify,
    findPreset,
    fromLegacy,
    normalizeScene,
    validateScene,
    presetScene,
    hash2,
    noise2,
    terrainHeight,
    pondMask,
    pondLevel,
    cliffLine,
    streamMask,
    impactZ,
    POND,
    windSample,
    prepareBlades,
    buildBladeMesh,
    buildGround,
    buildPondMesh,
    buildStreamMesh,
    buildWaterfallMesh,
    bakeScene,
    mergeMeshes,
    buildOBJ,
    buildPLY,
    buildGLTF,
    buildGLB,
    buildSceneJSON,
    buildWindJSON,
    buildStandaloneHTML,
    hashMesh,
    bytesToBase64,
    sceneToQuery
  };
});
