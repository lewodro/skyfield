import test from 'node:test';
import assert from 'node:assert/strict';
import core from '../src/core.js';
import { MOODS, MOOD_ORDER, blendMood } from '../src/moods.js';
import { QUALITY, QUALITY_ORDER, pickInitialQuality } from '../src/quality.js';

test('core loads the vendored Fieldwork engine', () => {
  assert.equal(core.VERSION, '2.0.0');
  assert.equal(typeof core.terrainHeight, 'function');
  assert.equal(typeof core.LIGHTING, 'object');
});

test('every Fieldwork lighting preset becomes a complete mood', () => {
  assert.deepEqual([...MOOD_ORDER].sort(), Object.keys(core.LIGHTING).sort());
  assert.equal(new Set(MOOD_ORDER).size, MOOD_ORDER.length);
  for (const key of MOOD_ORDER) {
    const mood = MOODS[key];
    assert.ok(mood, `missing mood ${key}`);
    assert.equal(mood.key, key);
    assert.equal(mood.label, core.LIGHTING[key].label);
    assert.deepEqual(mood.sunColor, core.LIGHTING[key].sunColor);
    const dirLength = Math.hypot(...mood.sunDir);
    assert.ok(Math.abs(dirLength - 1) < 1e-9);
    assert.ok(mood.sunDir[1] > 0, 'the sun or moon must be above the horizon');
    assert.ok(mood.sunDir[2] > 0, 'opening views look toward the light');
    for (const channel of ['zenith', 'horizon', 'mid', 'fogColor', 'ambientColor', 'groundColor']) {
      assert.equal(mood[channel].length, 3);
      assert.ok(mood[channel].every((v) => Number.isFinite(v) && v >= 0 && v <= 1.05), `${key}.${channel}`);
    }
    for (const channel of ['cloudLit', 'cloudShade']) {
      assert.ok(mood[channel].every((v) => Number.isFinite(v) && v >= 0 && v <= 1.5), `${key}.${channel}`);
    }
    assert.ok(mood.fogDensity > 0 && mood.fogDensity < 0.006);
    assert.ok(mood.sunIntensity > 0 && mood.sunIntensity < 3.5);
    assert.ok(mood.ambient > 0 && mood.ambient <= 1.05);
    assert.ok(mood.exposure > 0.8 && mood.exposure < 1.5);
    assert.ok(mood.saturation > 0.5 && mood.saturation <= 1.3);
    assert.ok(mood.bloom > 0 && mood.bloom <= 1);
    assert.ok(mood.wind > 0);
    assert.ok(mood.stars >= 0 && mood.stars <= 1);
    for (const channel of ['rain', 'fireflies', 'lightning']) {
      assert.ok(Number.isFinite(mood[channel]) && mood[channel] >= 0 && mood[channel] <= 1, `${key}.${channel}`);
    }
  }
});

test('moods have distinct characters: night is dark, noon is bright and storm is grey', () => {
  const lum = (c) => c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
  assert.ok(lum(MOODS.night.horizon) < lum(MOODS.noon.horizon) * 0.2);
  assert.ok(lum(MOODS.night.fogColor) < lum(MOODS.golden.fogColor) * 0.2);
  assert.ok(MOODS.night.stars > 0.9);
  assert.equal(MOODS.noon.stars, 0);
  assert.ok(MOODS.night.sunIntensity < MOODS.noon.sunIntensity * 0.3, 'moonlight is much weaker than noon sun');
  assert.ok(MOODS.storm.wind > MOODS.noon.wind);
  assert.ok(MOODS.storm.saturation < MOODS.noon.saturation, 'storm is graded greyer');
  assert.ok(MOODS.storm.fogDensity > MOODS.noon.fogDensity);
  assert.ok(MOODS.golden.cloudCover > MOODS.noon.cloudCover, 'golden hour keeps more blue sky open');
  assert.ok(MOODS.storm.cloudCover < MOODS.noon.cloudCover, 'storm fills the sky with cloud');
  assert.equal(MOODS.storm.rain, 1);
  assert.ok(MOODS.storm.lightning > 0.8);
  assert.equal(MOODS.noon.rain, 0);
  assert.equal(MOODS.golden.rain, 0);
  assert.equal(MOODS.storm.fireflies, 0);
  assert.ok(MOODS.night.fireflies > MOODS.dusk.fireflies);
  assert.ok(MOODS.dusk.fireflies > MOODS.dawn.fireflies);
  assert.ok(MOODS.dawn.fireflies > MOODS.golden.fireflies);
  assert.equal(MOODS.noon.fireflies, 0);
  assert.equal(MOODS.night.lightning, 0);
});

test('blending moods interpolates every visual parameter', () => {
  const a = MOODS.golden;
  const b = MOODS.night;
  const start = blendMood(a, b, 0);
  const end = blendMood(a, b, 1);
  const mid = blendMood(a, b, 0.5);
  assert.equal(start.key, 'golden');
  assert.equal(end.key, 'night');
  assert.equal(blendMood(a, b, 0.49).key, 'golden');
  assert.equal(blendMood(a, b, 0.5).key, 'night');
  for (const key of ['fogDensity', 'exposure', 'sunIntensity', 'ambient', 'bloom', 'saturation', 'cloudCover', 'stars', 'wind', 'rain', 'fireflies', 'lightning']) {
    assert.ok(Math.abs(mid[key] - (a[key] + b[key]) / 2) < 1e-12, key);
  }
  for (const key of ['zenith', 'horizon', 'mid', 'sunColor', 'fogColor', 'cloudLit', 'cloudShade']) {
    for (let i = 0; i < 3; i++) {
      assert.ok(Math.abs(mid[key][i] - (a[key][i] + b[key][i]) / 2) < 1e-12, `${key}[${i}]`);
    }
  }
  assert.ok(Math.abs(Math.hypot(...mid.sunDir) - 1) < 1e-9);
  assert.ok(Math.abs(Math.hypot(...end.sunDir) - 1) < 1e-9);
  // Blending with itself is stable.
  const same = blendMood(a, a, 0.5);
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(same.sunDir[i] - a.sunDir[i]) < 1e-12);
  assert.ok(Math.abs(same.fogDensity - a.fogDensity) < 1e-12);
});

test('quality presets scale from featherlight to lush', () => {
  assert.deepEqual(QUALITY_ORDER, ['low', 'medium', 'high']);
  for (const key of QUALITY_ORDER) {
    const q = QUALITY[key];
    assert.equal(q.key, key);
    assert.ok(q.label.length > 0);
    assert.ok(q.terrainRadius >= 3 && q.terrainRadius <= 10);
    assert.ok(q.grassRadius >= 2 && q.grassRadius <= 5);
    assert.ok(q.blades >= 800);
    assert.ok(q.flowers >= 0);
    assert.ok(q.pixelRatio >= 1 && q.pixelRatio <= 2.5);
    assert.ok(q.clouds >= 1 && q.clouds <= 3);
    assert.ok(q.islands >= 4 && q.islands <= 8);
    assert.equal(q.bladeSegments, 10);
  }
  assert.ok(QUALITY.low.blades < QUALITY.medium.blades && QUALITY.medium.blades < QUALITY.high.blades);
  assert.ok(QUALITY.low.terrainRadius < QUALITY.medium.terrainRadius && QUALITY.medium.terrainRadius < QUALITY.high.terrainRadius);
  assert.ok(QUALITY.low.pixelRatio < QUALITY.medium.pixelRatio && QUALITY.medium.pixelRatio < QUALITY.high.pixelRatio);
  assert.equal(QUALITY.low.bloom, false);
  assert.equal(QUALITY.medium.bloom, true);
  assert.ok(QUALITY_ORDER.includes(pickInitialQuality()));
});
