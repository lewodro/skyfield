import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createTerrain,
  PALETTES,
  CHUNK_SIZE,
  GRASS_TILE,
  LOD_SEGMENTS,
  chunkLod
} from '../src/terrain.js';

test('terrain is deterministic per seed and varies between seeds', () => {
  const a = createTerrain({ seed: 371 });
  const b = createTerrain({ seed: 371 });
  const c = createTerrain({ seed: 372 });
  let differences = 0;
  for (let i = 0; i < 60; i++) {
    const x = (i * 97.3) % 1200 - 600;
    const z = (i * 53.9) % 1200 - 600;
    assert.equal(a.heightAt(x, z), b.heightAt(x, z));
    assert.equal(a.normalAt(x, z).join(','), b.normalAt(x, z).join(','));
    if (Math.abs(a.heightAt(x, z) - c.heightAt(x, z)) > 0.5) differences++;
  }
  assert.ok(differences > 20, 'different seeds should produce different hills');
});

test('heights are finite, bounded and continuous', () => {
  const terrain = createTerrain({ seed: 371 });
  let min = Infinity;
  let max = -Infinity;
  for (let x = -1200; x <= 1200; x += 60) {
    for (let z = -1200; z <= 1200; z += 60) {
      const h = terrain.heightAt(x, z);
      assert.ok(Number.isFinite(h), `non-finite height at ${x},${z}`);
      min = Math.min(min, h);
      max = Math.max(max, h);
    }
  }
  assert.ok(max - min > 40, 'the world should have dramatic elevation changes');
  assert.ok(min > -240 && max < 240, 'heights stay within a sane range');

  for (let i = 0; i < 80; i++) {
    const x = i * 13.7 - 500;
    const z = i * 7.9 - 300;
    const delta = Math.abs(terrain.heightAt(x + 0.5, z) - terrain.heightAt(x, z));
    assert.ok(delta < 6, `height step too large (${delta}) at ${x},${z}`);
  }
});

test('normals are unit length and slopes agree with them', () => {
  const terrain = createTerrain({ seed: 371 });
  for (let i = 0; i < 40; i++) {
    const x = i * 31.1 - 600;
    const z = i * 17.3 - 350;
    const n = terrain.normalAt(x, z);
    const length = Math.hypot(n[0], n[1], n[2]);
    assert.ok(Math.abs(length - 1) < 1e-9);
    assert.ok(n[1] > 0, 'normals point up');
    const slope = terrain.slopeAt(x, z);
    assert.ok(Math.abs(slope - Math.hypot(n[0], n[2]) / n[1]) < 1e-9);
    assert.ok(slope >= 0);
  }
});

test('biomes form a normalized, varied mix', () => {
  const terrain = createTerrain({ seed: 371 });
  const totals = { meadow: 0, gold: 0, heather: 0, wild: 0, rock: 0 };
  let dominantKinds = new Set();
  for (let x = -1200; x <= 1200; x += 80) {
    for (let z = -1200; z <= 1200; z += 80) {
      const h = terrain.heightAt(x, z);
      const slope = terrain.slopeAt(x, z);
      const b = terrain.biomeAt(x, z, h, slope);
      let sum = 0;
      let bestKey = 'meadow';
      let bestValue = -1;
      for (const key of Object.keys(totals)) {
        assert.ok(b[key] >= 0 && b[key] <= 1.0000001, `${key} weight out of range`);
        sum += b[key];
        totals[key] += b[key];
        if (b[key] > bestValue) { bestValue = b[key]; bestKey = key; }
      }
      assert.ok(Math.abs(sum - 1) < 1e-6, 'biome weights should sum to one');
      dominantKinds.add(bestKey);
      assert.ok(Math.abs(b.slope - terrain.slopeAt(x, z)) < 1e-9);
    }
  }
  assert.ok(dominantKinds.size >= 3, `expected several dominant biomes, got ${[...dominantKinds]}`);
  assert.ok(totals.meadow > 0 && totals.gold > 0 && totals.heather > 0 && totals.wild > 0);
});

test('palette selection and ground colours are valid', () => {
  const terrain = createTerrain({ seed: 9001 });
  const keys = new Set(Object.keys(PALETTES));
  for (let i = 0; i < 60; i++) {
    const x = i * 71 - 1800;
    const z = i * 43 - 900;
    const weights = terrain.biomeAt(x, z);
    const palette = terrain.paletteAt(x, z, weights, terrain.tileRandom(i, i + 3, 5));
    assert.ok(keys.has(palette.key));
    assert.equal(palette.key, terrain.paletteAt(x, z, weights, terrain.tileRandom(i, i + 3, 5)).key);
    const color = terrain.groundColor(x, z, terrain.heightAt(x, z), terrain.normalAt(x, z), weights);
    assert.equal(color.length, 3);
    for (const channel of color) {
      assert.ok(Number.isFinite(channel) && channel >= 0 && channel < 4, `odd ground colour ${channel}`);
    }
  }
  for (const palette of Object.values(PALETTES)) {
    for (const channel of ['root', 'tip', 'tipB', 'flower', 'accent', 'ground']) {
      assert.equal(palette[channel].length, 3);
      assert.ok(palette[channel].every((v) => Number.isFinite(v) && v >= 0 && v <= 1.2));
    }
  }
});

test('hills and roughness parameters scale relief', () => {
  const gentle = createTerrain({ seed: 371, hills: 0.45, roughness: 0.3 });
  const wild = createTerrain({ seed: 371, hills: 1.8, roughness: 2 });
  const spread = (terrain) => {
    let min = Infinity;
    let max = -Infinity;
    for (let x = -500; x <= 500; x += 50) {
      for (let z = -500; z <= 500; z += 50) {
        const h = terrain.heightAt(x, z);
        min = Math.min(min, h);
        max = Math.max(max, h);
      }
    }
    return max - min;
  };
  assert.ok(spread(wild) > spread(gentle) * 1.6);
});

test('spawn points are gentle, scenic and deterministic', () => {
  for (const seed of [371, 9001, 1444]) {
    const a = createTerrain({ seed });
    const b = createTerrain({ seed });
    const spawn = a.spawnPoint();
    const again = b.spawnPoint();
    assert.deepEqual(spawn, again);
    assert.ok(Math.hypot(spawn.x, spawn.z) <= 421, 'spawn stays near the origin');
    assert.equal(spawn.y, a.heightAt(spawn.x, spawn.z));
    assert.ok(a.slopeAt(spawn.x, spawn.z) < 0.5, 'spawn should be walkable');
  }
  const terrain = createTerrain({ seed: 371 });
  const spawn = terrain.spawnPoint();
  const sun = [0.3, 0.2, 0.93];
  const yaw = terrain.viewYaw(spawn.x, spawn.z, [sun[0], sun[2]]);
  assert.ok(Number.isFinite(yaw) && yaw >= 0 && yaw <= Math.PI * 2);
  assert.equal(yaw, terrain.viewYaw(spawn.x, spawn.z, [sun[0], sun[2]]));
  const dx = Math.sin(yaw);
  const dz = Math.cos(yaw);
  assert.ok(terrain.heightAt(spawn.x + dx * 360, spawn.z + dz * 360) < spawn.y, 'opening view should look downhill');
});

test('tile random generators are independent and deterministic', () => {
  const terrain = createTerrain({ seed: 371 });
  const a = terrain.tileRandom(2, -3, 1);
  const b = terrain.tileRandom(2, -3, 1);
  const c = terrain.tileRandom(2, -2, 1);
  const d = terrain.tileRandom(2, -3, 7);
  const seqA = [a(), a(), a()];
  const seqB = [b(), b(), b()];
  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, [c(), c(), c()]);
  assert.notDeepEqual(seqA, [d(), d(), d()]);
  for (const value of seqA) assert.ok(value >= 0 && value < 1);
});

test('streaming constants pick sensible LODs', () => {
  assert.equal(CHUNK_SIZE, 128);
  assert.equal(GRASS_TILE, 16);
  assert.deepEqual(LOD_SEGMENTS, [64, 32, 16]);
  assert.equal(chunkLod(0), 0);
  assert.equal(chunkLod(1), 0);
  assert.equal(chunkLod(2), 1);
  assert.equal(chunkLod(3), 2);
  assert.equal(chunkLod(9), 2);
});
