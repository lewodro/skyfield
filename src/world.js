import * as THREE from 'three';
import { CHUNK_SIZE, GRASS_TILE, LOD_SEGMENTS, chunkLod } from './terrain.js';
import { createGrassMaterials, buildGrassTile, buildFernTile, buildFlowerTile } from './grass.js';
import { FOG_GLSL, NOISE_GLSL } from './glsl.js';
import { QUALITY } from './quality.js';

/* Vegetation LOD factor per quality tier. Higher = fuller grass and less
 * aggressive distance thinning in the shader. */
const DETAIL = { minimal: 0.35, low: 0.5, medium: 0.72, high: 1.0 };

/* Showcase density multiplier, applied to `quality.blades` per tile so the
 * near field reads dense and continuous (still scaled by quality). Minimal is
 * left at 1 so the CI smoke test on software WebGL stays tiny. */
const DENSITY = { minimal: 1.0, low: 1.8, medium: 2.0, high: 2.4 };
/* Ferns are sparse accents; this is the cap fraction of the per-tile blade
 * count that buildFernTile is offered (most attempts are rejected by biome). */
const FERN_FRACTION = 0.06;

/* Sparse halo of grass tiles beyond the dense ring, so the distance LOD fades
 * out over real blades instead of stopping at a hard circle (§6.2). Halo tiles
 * carry a fixed, much lower blade count (HALO_SCALE) so they never rebuild as
 * the player moves within them. */
const HALO = { minimal: 0, low: 1, medium: 1, high: 1 };
const HALO_SCALE = 0.32;
/* Deterministic per-tile density dither: each tile's blade/flower count is
 * scaled 0.8..1.2 and the dense→halo boundary ring is coin-flipped per tile,
 * so the transition reads as a natural meadow patchwork rather than a straight
 * density line. Fixed in world space (depends only on tile coords), so it
 * never rebuilds tiles as the player moves. */
const DITHER_SALT = 50;

/*
 * Streaming world: terrain chunks at three LODs plus a dense ring of grass
 * tiles. Everything is generated from the terrain seed; nothing is stored.
 */

export function createTerrainMaterial(shared) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: shared.uTime,
      uSunDir: shared.uSunDir,
      uSunColor: shared.uSunColor,
      uSunIntensity: shared.uSunIntensity,
      uAmbient: shared.uAmbient,
      uAmbientColor: shared.uAmbientColor,
      uFogColor: shared.uFogColor,
      uFogDensity: shared.uFogDensity,
      uOrigin: shared.uOrigin,
      uWind: shared.uWind
    },
    vertexShader: /* glsl */ `
      precision highp float;
      attribute vec3 aColor;
      uniform vec2 uOrigin;
      varying vec3 vAbs;
      varying vec3 vView;
      varying vec3 vNormal;
      varying vec3 vColor;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vView = world.xyz - cameraPosition;
        vAbs = world.xyz + vec3(uOrigin.x, 0.0, uOrigin.y);
        vNormal = normalize(mat3(modelMatrix) * normal);
        vColor = aColor;
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vAbs;
      varying vec3 vView;
      varying vec3 vNormal;
      varying vec3 vColor;
      uniform float uSunIntensity, uAmbient, uTime, uWind;
      uniform vec3 uSunDir, uSunColor, uAmbientColor;
      ${NOISE_GLSL}
      ${FOG_GLSL}
      void main() {
        vec3 n = normalize(vNormal);
        float dist = length(vView);
        float diff = max(dot(n, uSunDir), 0.0);
        float fine = vnoise(vAbs.xz * 0.9) * 0.44 + vnoise(vAbs.xz * 3.7 + 11.0) * 0.34 + vnoise(vAbs.xz * 8.3 - 4.0) * 0.22;
        float tuft = vnoise(vAbs.xz * 2.2 + 7.0) * 0.6 + vnoise(vAbs.xz * 5.3 + 1.0) * 0.4;
        float midA = vnoise(vAbs.xz * 0.045 + 11.0) * 0.6 + vnoise(vAbs.xz * 0.11 - 4.0) * 0.4;
        float midB = vnoise(vAbs.xz * 0.23 + 3.0) * 0.55 + vnoise(vAbs.xz * 0.50 - 9.0) * 0.45;
        float broad = vnoise(vAbs.xz * 0.031 + 5.0);
        float drift = vnoise(vAbs.xz * 0.013 + 3.0);
        float detail = mix(0.25, 1.0, 1.0 - smoothstep(28.0, 160.0, dist));
        vec3 detailCol = vColor * (0.70 + 0.52 * fine) * (0.82 + 0.24 * broad) * (0.86 + 0.26 * tuft);
        vec3 base = mix(vColor * (0.84 + 0.20 * broad), detailCol, detail);
        base *= mix(vec3(0.88, 1.08, 0.82), vec3(1.16, 1.06, 0.72), smoothstep(0.36, 0.68, midA));
        base *= 0.86 + 0.28 * midB;
        base *= mix(vec3(0.92, 1.04, 0.90), vec3(1.06, 1.02, 0.92), drift);

        // distant flower flecks, only strong where the ground is not rocky
        float fleck = smoothstep(0.935, 0.992, vnoise(vAbs.xz * 1.9 + 7.0));
        float gentle = smoothstep(0.72, 0.95, n.y) * (1.0 - smoothstep(16.0, 70.0, dist) * 0.55);
        base = mix(base, vec3(0.92, 0.84, 0.62) * (0.72 + 0.3 * fine), fleck * gentle * 0.42);

        // slow cloud shadows drifting over the hills
        float cloud = fbm(vAbs.xz * 0.0021 + vec2(uTime * 0.0045 * uWind, uTime * 0.0018 * uWind));
        float shadow = smoothstep(0.47, 0.64, cloud);
        float sun = diff * (1.0 - 0.42 * shadow);

        vec3 ambient = uAmbientColor * uAmbient * (0.74 + 0.20 * n.y);
        vec3 lit = uSunColor * uSunIntensity * sun * 0.46;
        vec3 col = base * (ambient + lit);
        col += base * uSunColor * uSunIntensity * 0.06 * diff * (1.0 - smoothstep(0.6, 0.95, n.y));

        float fog = skyfieldFog(dist);
        col = mix(col, uFogColor, fog);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.DoubleSide,
    fog: false
  });
}

function buildChunkGeometry(terrain, tx, tz, lod) {
  const segments = LOD_SEGMENTS[lod];
  const n = segments + 1;
  const step = CHUNK_SIZE / segments;
  const x0 = tx * CHUNK_SIZE;
  const z0 = tz * CHUNK_SIZE;
  const gridCount = n * n;
  const total = gridCount + 4 * n;
  const positions = new Float32Array(total * 3);
  const normals = new Float32Array(total * 3);
  const colors = new Float32Array(total * 3);
  const heights = new Float32Array(gridCount);

  for (let iz = 0; iz < n; iz++) {
    const z = z0 + iz * step;
    for (let ix = 0; ix < n; ix++) {
      heights[iz * n + ix] = terrain.heightAt(x0 + ix * step, z);
    }
  }

  for (let iz = 0; iz < n; iz++) {
    for (let ix = 0; ix < n; ix++) {
      const index = iz * n + ix;
      const x = x0 + ix * step;
      const z = z0 + iz * step;
      const h = heights[index];
      const hl = heights[iz * n + Math.max(0, ix - 1)];
      const hr = heights[iz * n + Math.min(segments, ix + 1)];
      const hd = heights[Math.max(0, iz - 1) * n + ix];
      const hu = heights[Math.min(segments, iz + 1) * n + ix];
      const dx = (hr - hl) / (2 * step);
      const dz = (hu - hd) / (2 * step);
      const len = Math.hypot(dx, 1, dz) || 1;
      const nx = -dx / len;
      const ny = 1 / len;
      const nz = -dz / len;

      positions[index * 3] = ix * step;
      positions[index * 3 + 1] = h;
      positions[index * 3 + 2] = iz * step;
      normals[index * 3] = nx;
      normals[index * 3 + 1] = ny;
      normals[index * 3 + 2] = nz;

      const slope = Math.hypot(dx, dz);
      const weights = terrain.biomeAt(x, z, h, slope);
      const color = terrain.groundColor(x, z, h, [nx, ny, nz], weights);
      colors[index * 3] = color[0];
      colors[index * 3 + 1] = color[1];
      colors[index * 3 + 2] = color[2];
    }
  }

  // Skirts hide cracks where chunks of different LOD meet.
  const skirt = Math.max(1.6, step * 0.72);
  const edgeVertices = (edge, i) => {
    switch (edge) {
      case 0: return i; // south, iz = 0
      case 1: return (n - 1) * n + i; // north
      case 2: return i * n; // west
      default: return i * n + (n - 1); // east
    }
  };
  for (let edge = 0; edge < 4; edge++) {
    for (let i = 0; i < n; i++) {
      const top = edgeVertices(edge, i);
      const target = gridCount + edge * n + i;
      positions[target * 3] = positions[top * 3];
      positions[target * 3 + 1] = positions[top * 3 + 1] - skirt;
      positions[target * 3 + 2] = positions[top * 3 + 2];
      normals[target * 3] = normals[top * 3];
      normals[target * 3 + 1] = normals[top * 3 + 1];
      normals[target * 3 + 2] = normals[top * 3 + 2];
      colors[target * 3] = colors[top * 3] * 0.55;
      colors[target * 3 + 1] = colors[top * 3 + 1] * 0.55;
      colors[target * 3 + 2] = colors[top * 3 + 2] * 0.55;
    }
  }

  const indexCount = segments * segments * 6 + 4 * segments * 6;
  const indices = new Uint32Array(indexCount);
  let cursor = 0;
  for (let iz = 0; iz < segments; iz++) {
    for (let ix = 0; ix < segments; ix++) {
      const a = iz * n + ix;
      const b = a + 1;
      const c = a + n;
      const d = c + 1;
      indices[cursor++] = a; indices[cursor++] = c; indices[cursor++] = b;
      indices[cursor++] = b; indices[cursor++] = c; indices[cursor++] = d;
    }
  }
  for (let edge = 0; edge < 4; edge++) {
    for (let i = 0; i < segments; i++) {
      const t0 = edgeVertices(edge, i);
      const t1 = edgeVertices(edge, i + 1);
      const b0 = gridCount + edge * n + i;
      const b1 = b0 + 1;
      indices[cursor++] = t0; indices[cursor++] = b0; indices[cursor++] = t1;
      indices[cursor++] = t1; indices[cursor++] = b0; indices[cursor++] = b1;
    }
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(new THREE.BufferAttribute(indices, 1));
  geometry.computeBoundingSphere();
  return geometry;
}

export class World {
  constructor({ scene, terrain, shared, interaction, quality = 'medium' }) {
    this.scene = scene;
    this.terrain = terrain;
    this.shared = shared;
    this.interaction = interaction;
    this.qualityKey = quality;
    this.quality = QUALITY[quality] || QUALITY.medium;
    this.origin = { x: 0, z: 0 };
    this.chunks = new Map();
    this.grassTiles = new Map();
    this.pendingChunks = [];
    this.pendingGrass = [];
    this.terrainMaterial = createTerrainMaterial(shared);
    this.grassMaterials = createGrassMaterials(shared, interaction);
    this.grassMaterials.common.uDetail.value = DETAIL[quality] ?? DETAIL.medium;
    this.stats = { chunks: 0, grassTiles: 0, denseTiles: 0, haloTiles: 0, blades: 0, flowers: 0, pending: 0, built: 0, drawCalls: 0, triangles: 0 };
    this.lastChunkKey = '';
    this.lastGrassKey = '';
  }

  setQuality(key) {
    if (!QUALITY[key] || key === this.qualityKey) return false;
    this.qualityKey = key;
    this.quality = QUALITY[key];
    this.grassMaterials.common.uDetail.value = DETAIL[key] ?? DETAIL.medium;
    this.lastChunkKey = '';
    this.lastGrassKey = '';
    return true;
  }

  setOrigin(x, z) {
    this.origin.x = x;
    this.origin.z = z;
    this.shared.uOrigin.value.set(x, z);
    for (const chunk of this.chunks.values()) {
      chunk.mesh.position.x = chunk.tx * CHUNK_SIZE - x;
      chunk.mesh.position.z = chunk.tz * CHUNK_SIZE - z;
      chunk.mesh.updateMatrix();
    }
    // Grass is drawn with the origin subtracted in the shader and keeps its
    // identity world matrix, so its per-tile bounding spheres (used for
    // frustum culling) must be recentred whenever the origin moves.
    for (const tile of this.grassTiles.values()) this._setTileBounds(tile);
  }

  chunkKey(tx, tz) {
    return tx + ',' + tz;
  }

  _refreshDesired(playerX, playerZ) {
    const cx = Math.floor(playerX / CHUNK_SIZE);
    const cz = Math.floor(playerZ / CHUNK_SIZE);
    const chunkKey = cx + ',' + cz;
    const radius = this.quality.terrainRadius;
    if (chunkKey !== this.lastChunkKey) {
      this.lastChunkKey = chunkKey;
      const desired = new Map();
      for (let dz = -radius; dz <= radius; dz++) {
        for (let dx = -radius; dx <= radius; dx++) {
          const tx = cx + dx;
          const tz = cz + dz;
          const d = Math.max(Math.abs(dx), Math.abs(dz));
          desired.set(this.chunkKey(tx, tz), { tx, tz, lod: chunkLod(d), distance: d });
        }
      }
      for (const [key, chunk] of this.chunks) {
        const want = desired.get(key);
        if (!want) {
          this._removeChunk(key);
        } else if (want.lod !== chunk.lod) {
          this._removeChunk(key);
        }
      }
      const queue = [];
      for (const [key, want] of desired) {
        if (!this.chunks.has(key)) queue.push({ key, ...want });
      }
      queue.sort((a, b) => a.distance - b.distance);
      this.pendingChunks = queue;
    }

    const gx = Math.floor(playerX / GRASS_TILE);
    const gz = Math.floor(playerZ / GRASS_TILE);
    const grassKey = gx + ',' + gz;
    if (grassKey !== this.lastGrassKey) {
      this.lastGrassKey = grassKey;
      const grassRadius = this.quality.grassRadius;
      const haloRing = HALO[this.qualityKey] ?? 1;
      const total = grassRadius + haloRing;
      const haloBlades = Math.max(1, Math.round(this.quality.blades * HALO_SCALE));
      const haloFlowers = Math.max(0, Math.round(this.quality.flowers * HALO_SCALE));
      const desired = new Map();
      for (let dz = -total; dz <= total; dz++) {
        for (let dx = -total; dx <= total; dx++) {
          const tx = gx + dx;
          const tz = gz + dz;
          const d = Math.max(Math.abs(dx), Math.abs(dz));
          const rnd = this.terrain.tileRandom(tx, tz, DITHER_SALT);
          const dither = 0.8 + 0.4 * rnd();
          // The ring exactly on the dense/halo boundary is coin-flipped so the
          // transition is ragged, not a straight line.
          let isHalo = d > grassRadius;
          if (d === grassRadius && rnd() < 0.5) isHalo = true;
          const density = DENSITY[this.qualityKey] ?? 1;
          const bladeCount = Math.max(1, Math.round((isHalo ? haloBlades : this.quality.blades) * dither * density));
          const flowerCount = Math.max(0, Math.round((isHalo ? haloFlowers : this.quality.flowers) * dither));
          const fernCount = Math.max(0, Math.round(bladeCount * FERN_FRACTION));
          desired.set(this.chunkKey(tx, tz), {
            tx, tz, d,
            count: bladeCount,
            flowers: flowerCount,
            ferns: fernCount,
            halo: isHalo
          });
        }
      }
      for (const [key, tile] of this.grassTiles) {
        const want = desired.get(key);
        if (!want || want.count !== tile.count || want.flowers !== tile.flowers || want.ferns !== tile.ferns) this._removeGrassTile(key);
      }
      const queue = [];
      for (const [key, want] of desired) {
        if (!this.grassTiles.has(key)) queue.push({ key, ...want });
      }
      queue.sort((a, b) => a.d - b.d);
      this.pendingGrass = queue;
    }
  }

  _removeChunk(key) {
    const chunk = this.chunks.get(key);
    if (!chunk) return;
    this.scene.remove(chunk.mesh);
    chunk.geometry.dispose();
    this.chunks.delete(key);
  }

  _removeGrassTile(key) {
    const tile = this.grassTiles.get(key);
    if (!tile) return;
    for (const mesh of tile.meshes) {
      this.scene.remove(mesh);
      mesh.geometry.dispose();
    }
    this.grassTiles.delete(key);
  }

  _buildChunk(job) {
    const geometry = buildChunkGeometry(this.terrain, job.tx, job.tz, job.lod);
    const mesh = new THREE.Mesh(geometry, this.terrainMaterial);
    mesh.matrixAutoUpdate = false;
    mesh.position.set(job.tx * CHUNK_SIZE - this.origin.x, 0, job.tz * CHUNK_SIZE - this.origin.z);
    mesh.updateMatrix();
    this.scene.add(mesh);
    this.chunks.set(job.key, { key: job.key, tx: job.tx, tz: job.tz, lod: job.lod, mesh, geometry });
  }

  _buildGrass(job) {
    const meshes = [];
    const bladeGeometry = buildGrassTile(this.terrain, job.tx, job.tz, job.count);
    const blades = bladeGeometry.instanceCount;
    const bladeTris = blades * (bladeGeometry.index ? bladeGeometry.index.count / 3 : 5);
    const bladeMesh = new THREE.Mesh(bladeGeometry, this.grassMaterials.grass);
    bladeMesh.frustumCulled = true;
    bladeMesh.matrixAutoUpdate = false;
    this.scene.add(bladeMesh);
    meshes.push(bladeMesh);

    let ferns = 0;
    let fernTris = 0;
    if (job.ferns > 0) {
      const fernGeometry = buildFernTile(this.terrain, job.tx, job.tz, job.ferns);
      ferns = fernGeometry.instanceCount;
      if (ferns > 0) {
        fernTris = ferns * (fernGeometry.index ? fernGeometry.index.count / 3 : 12);
        const fernMesh = new THREE.Mesh(fernGeometry, this.grassMaterials.grass);
        fernMesh.frustumCulled = true;
        fernMesh.matrixAutoUpdate = false;
        this.scene.add(fernMesh);
        meshes.push(fernMesh);
      } else {
        fernGeometry.dispose();
      }
    }

    let flowers = 0;
    if (job.flowers > 0) {
      const flowerGeometry = buildFlowerTile(this.terrain, job.tx, job.tz, job.flowers);
      flowers = flowerGeometry.instanceCount;
      if (flowers > 0) {
        const flowerMesh = new THREE.Mesh(flowerGeometry, this.grassMaterials.flower);
        flowerMesh.frustumCulled = true;
        flowerMesh.matrixAutoUpdate = false;
        this.scene.add(flowerMesh);
        meshes.push(flowerMesh);
      } else {
        flowerGeometry.dispose();
      }
    }
    const flowerTris = flowers * 2;
    const tile = {
      key: job.key,
      tx: job.tx,
      tz: job.tz,
      count: job.count,
      halo: !!job.halo,
      meshes,
      blades,
      ferns,
      flowers,
      triangles: bladeTris + fernTris + flowerTris
    };
    tile.cy = this.terrain.heightAt(job.tx * GRASS_TILE + GRASS_TILE / 2, job.tz * GRASS_TILE + GRASS_TILE / 2);
    this.grassTiles.set(job.key, tile);
    this._setTileBounds(tile);
  }

  /*
   * Per-tile frustum-culling bounds. Grass meshes live at the identity matrix
   * (the shader subtracts the origin), so the bounding sphere is centred in
   * origin-relative space and updated whenever the origin rebases.
   */
  _setTileBounds(tile) {
    const cx = tile.tx * GRASS_TILE + GRASS_TILE / 2 - this.origin.x;
    const cz = tile.tz * GRASS_TILE + GRASS_TILE / 2 - this.origin.z;
    for (const mesh of tile.meshes) {
      if (!mesh.geometry.boundingSphere) mesh.geometry.boundingSphere = new THREE.Sphere();
      mesh.geometry.boundingSphere.center.set(cx, tile.cy + 0.5, cz);
      mesh.geometry.boundingSphere.radius = 20;
    }
  }

  /*
   * Advance streaming. `budgetMs` bounds generation time per call; pass a
   * larger number while the loading veil is up.
   */
  update(playerX, playerZ, budgetMs = 6) {
    this._refreshDesired(playerX, playerZ);
    // Continuous LOD (§6.2): blades stay full out to uDenseRadius and fade to
    // nothing across the halo to uFieldRadius, so tiles never have to be
    // rebuilt as the player crosses a tile boundary. The fade zone is always at
    // least one tile wide so the shader's smoothstep stays well-defined.
    const haloRing = HALO[this.qualityKey] ?? 1;
    this.grassMaterials.common.uFieldCenter.value.set(playerX, playerZ);
    this.grassMaterials.common.uDenseRadius.value = this.quality.grassRadius * GRASS_TILE;
    this.grassMaterials.common.uFieldRadius.value = (this.quality.grassRadius + Math.max(1, haloRing)) * GRASS_TILE;
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
    let built = 0;

    while (this.pendingChunks.length && now() - start < budgetMs) {
      const job = this.pendingChunks.shift();
      if (this.chunks.has(job.key)) continue;
      this._buildChunk(job);
      built++;
    }
    // Grass is more visible than far terrain, so give it half the budget.
    const grassStart = now();
    const grassBudget = Math.max(0.8, budgetMs * 0.55);
    while (this.pendingGrass.length && now() - grassStart < grassBudget) {
      const job = this.pendingGrass.shift();
      if (this.grassTiles.has(job.key)) continue;
      this._buildGrass(job);
      built++;
    }

    let blades = 0;
    let flowers = 0;
    let ferns = 0;
    let triangles = 0;
    let drawCalls = 0;
    let denseTiles = 0;
    let haloTiles = 0;
    for (const tile of this.grassTiles.values()) {
      blades += tile.blades;
      flowers += tile.flowers;
      ferns += tile.ferns;
      triangles += tile.triangles;
      drawCalls += tile.meshes.length;
      if (tile.halo) haloTiles++; else denseTiles++;
    }
    const pending = this.pendingChunks.length + this.pendingGrass.length;
    this.stats = {
      chunks: this.chunks.size,
      grassTiles: this.grassTiles.size,
      denseTiles,
      haloTiles,
      blades,
      ferns,
      flowers,
      pending,
      built,
      drawCalls,
      triangles
    };
    return this.stats;
  }

  /* Fraction of the initial neighbourhood that is ready. */
  progress() {
    const wantChunks = (this.quality.terrainRadius * 2 + 1) ** 2;
    const haloRing = HALO[this.qualityKey] ?? 1;
    const wantGrass = (this.quality.grassRadius * 2 + 1 + haloRing * 2) ** 2;
    const chunkPart = Math.min(1, this.chunks.size / wantChunks);
    const grassPart = Math.min(1, this.grassTiles.size / wantGrass);
    return Math.min(1, chunkPart * 0.45 + grassPart * 0.55);
  }

  /*
   * Environment response for the souls milestone (§6.4). Optional — game.js /
   * souls.js call this to "awaken" a patch of the field: grass inside `radius`
   * shifts toward a warm luminous gold and wildflowers grow and brighten,
   * animated by the game clock. Pure GPU uniform blend; no tile rebuilds.
   *
   *   world.awakenRegion(x, z, radius, strength)  -> region count
   *   world.clearAwaken()                          -> void
   *
   * Up to 4 regions are remembered (ring buffer); `strength` is 0..1.
   */
  awakenRegion(x, z, radius, strength = 1) {
    return this.grassMaterials.common.awakenRegion(x, z, radius, strength);
  }

  clearAwaken() {
    this.grassMaterials.common.clearAwaken();
  }

  dispose() {
    for (const key of [...this.chunks.keys()]) this._removeChunk(key);
    for (const key of [...this.grassTiles.keys()]) this._removeGrassTile(key);
    this.terrainMaterial.dispose();
    this.grassMaterials.grass.dispose();
    this.grassMaterials.flower.dispose();
  }
}
