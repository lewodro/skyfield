/*
 * Atmosphere presets. Sun colour, ambient tint and wind come from Fieldwork's
 * LIGHTING table; the sky gradient, light levels, haze, clouds and grade are
 * tuned here for the game's filmic composite. Sun directions are true 3D
 * vectors pointing from the world toward the sun, so the opening view can
 * face the light.
 */
import core from './core.js';

const EXTRA = {
  morning: {
    sunDir: [-0.34, 0.50, 0.80],
    zenith: [0.03, 0.16, 0.48],
    mid: [0.22, 0.46, 0.70],
    horizon: [0.92, 0.64, 0.38],
    fog: [0.48, 0.55, 0.60],
    cloudLit: [1.15, 0.95, 0.78],
    cloudShade: [0.16, 0.26, 0.48],
    cloudCover: 0.04,
    sunScale: 2.15,
    ambient: 1.0,
    exposure: 1.0,
    saturation: 1.08,
    fogScale: 1.0,
    bloom: 0.52,
    rain: 0,
    fireflies: 0.06,
    lightning: 0
  },
  noon: {
    sunDir: [0.16, 0.86, 0.48],
    zenith: [0.025, 0.16, 0.54],
    mid: [0.22, 0.48, 0.82],
    horizon: [0.68, 0.84, 0.94],
    fog: [0.44, 0.64, 0.84],
    cloudLit: [1.15, 1.12, 1.06],
    cloudShade: [0.28, 0.42, 0.64],
    cloudCover: 0.0,
    sunScale: 2.1,
    ambient: 1.0,
    exposure: 0.94,
    saturation: 1.06,
    fogScale: 0.95,
    bloom: 0.4,
    rain: 0,
    fireflies: 0,
    lightning: 0
  },
  golden: {
    sunDir: [0.30, 0.20, 0.93],
    zenith: [0.02, 0.045, 0.20],
    mid: [0.11, 0.085, 0.28],
    horizon: [0.92, 0.30, 0.085],
    fog: [0.48, 0.20, 0.11],
    cloudLit: [1.0, 0.40, 0.14],
    cloudShade: [0.038, 0.032, 0.105],
    cloudCover: 0.15,
    sunScale: 2.35,
    ambient: 0.92,
    exposure: 1.0,
    saturation: 1.14,
    fogScale: 1.02,
    bloom: 0.7,
    rain: 0,
    fireflies: 0.18,
    lightning: 0
  },
  dawn: {
    sunDir: [-0.40, 0.18, 0.90],
    zenith: [0.018, 0.035, 0.16],
    mid: [0.10, 0.075, 0.27],
    horizon: [0.92, 0.28, 0.22],
    fog: [0.42, 0.19, 0.25],
    cloudLit: [0.96, 0.36, 0.29],
    cloudShade: [0.042, 0.035, 0.11],
    cloudCover: 0.14,
    sunScale: 1.9,
    ambient: 0.82,
    exposure: 0.98,
    saturation: 1.12,
    fogScale: 1.05,
    bloom: 0.62,
    rain: 0,
    fireflies: 0.35,
    lightning: 0
  },
  dusk: {
    sunDir: [0.44, 0.13, 0.89],
    zenith: [0.010, 0.016, 0.075],
    mid: [0.09, 0.055, 0.19],
    horizon: [0.86, 0.23, 0.10],
    fog: [0.32, 0.13, 0.16],
    cloudLit: [0.86, 0.27, 0.17],
    cloudShade: [0.03, 0.024, 0.085],
    cloudCover: 0.14,
    sunScale: 1.65,
    ambient: 0.72,
    exposure: 0.96,
    saturation: 1.12,
    fogScale: 1.08,
    bloom: 0.66,
    rain: 0,
    fireflies: 0.85,
    lightning: 0
  },
  night: {
    sunDir: [0.32, 0.54, 0.78],
    zenith: [0.0008, 0.0016, 0.007],
    mid: [0.0035, 0.0065, 0.024],
    horizon: [0.012, 0.018, 0.045],
    fog: [0.008, 0.012, 0.032],
    cloudLit: [0.075, 0.10, 0.20],
    cloudShade: [0.004, 0.006, 0.018],
    cloudCover: 0.13,
    sunScale: 0.34,
    ambient: 0.28,
    exposure: 1.06,
    saturation: 1.0,
    fogScale: 1.1,
    bloom: 0.85,
    rain: 0,
    fireflies: 1.0,
    lightning: 0
  },
  storm: {
    sunDir: [0.24, 0.48, 0.84],
    zenith: [0.028, 0.036, 0.05],
    mid: [0.085, 0.10, 0.12],
    horizon: [0.18, 0.20, 0.22],
    fog: [0.09, 0.11, 0.13],
    cloudLit: [0.36, 0.39, 0.43],
    cloudShade: [0.02, 0.026, 0.036],
    cloudCover: -0.12,
    sunScale: 0.52,
    ambient: 0.46,
    exposure: 0.92,
    saturation: 0.72,
    fogScale: 1.55,
    bloom: 0.3,
    rain: 1.0,
    fireflies: 0,
    lightning: 0.95
  }
};

function normalize(v) {
  const length = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / length, v[1] / length, v[2] / length];
}

function mix3(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

function build(key) {
  const light = core.LIGHTING[key];
  const extra = EXTRA[key];
  const zenith = extra.zenith.slice();
  const horizon = extra.horizon.slice();
  const sunColor = light.sunColor.slice();
  return {
    key,
    label: light.label,
    zenith,
    horizon,
    mid: extra.mid.slice(),
    sunColor,
    sunDir: normalize(extra.sunDir),
    sunIntensity: extra.sunScale,
    ambient: extra.ambient,
    ambientColor: mix3(light.zenith, light.air, 0.56),
    groundColor: light.hill.slice(),
    fogColor: extra.fog.slice(),
    fogDensity: 0.0017 * extra.fogScale,
    exposure: extra.exposure,
    saturation: extra.saturation,
    bloom: extra.bloom,
    cloudLit: extra.cloudLit.slice(),
    cloudShade: extra.cloudShade.slice(),
    cloudCover: extra.cloudCover,
    stars: light.stars,
    wind: key === 'storm' ? 1.45 : key === 'night' ? 0.7 : 1.0,
    rain: extra.rain,
    fireflies: extra.fireflies,
    lightning: extra.lightning
  };
}

export const MOODS = Object.fromEntries(Object.keys(core.LIGHTING).map((key) => [key, build(key)]));
export const MOOD_ORDER = ['dawn', 'morning', 'golden', 'dusk', 'night', 'noon', 'storm'];

export function blendMood(a, b, t) {
  const mix = (x, y) => x + (y - x) * t;
  const mixArr = (x, y) => [mix(x[0], y[0]), mix(x[1], y[1]), mix(x[2], y[2])];
  const out = {
    key: t < 0.5 ? a.key : b.key,
    label: t < 0.5 ? a.label : b.label,
    zenith: mixArr(a.zenith, b.zenith),
    horizon: mixArr(a.horizon, b.horizon),
    mid: mixArr(a.mid, b.mid),
    sunColor: mixArr(a.sunColor, b.sunColor),
    sunDir: normalize([mix(a.sunDir[0], b.sunDir[0]), mix(a.sunDir[1], b.sunDir[1]), mix(a.sunDir[2], b.sunDir[2])]),
    sunIntensity: mix(a.sunIntensity, b.sunIntensity),
    ambient: mix(a.ambient, b.ambient),
    ambientColor: mixArr(a.ambientColor, b.ambientColor),
    groundColor: mixArr(a.groundColor, b.groundColor),
    fogColor: mixArr(a.fogColor, b.fogColor),
    fogDensity: mix(a.fogDensity, b.fogDensity),
    exposure: mix(a.exposure, b.exposure),
    saturation: mix(a.saturation, b.saturation),
    bloom: mix(a.bloom, b.bloom),
    cloudLit: mixArr(a.cloudLit, b.cloudLit),
    cloudShade: mixArr(a.cloudShade, b.cloudShade),
    cloudCover: mix(a.cloudCover, b.cloudCover),
    stars: mix(a.stars, b.stars),
    wind: mix(a.wind, b.wind),
    rain: mix(a.rain, b.rain),
    fireflies: mix(a.fireflies, b.fireflies),
    lightning: mix(a.lightning, b.lightning)
  };
  return out;
}
