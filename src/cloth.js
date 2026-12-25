/*
 * Position-based / Verlet cloth for the traveller's cape and robe hem.
 *
 * Runs on the CPU in *body-local* space (the cloth mesh is a child of the
 * body group), so leaning, banking and yawing feed the cloth naturally
 * through the body quaternion. Each frame the world-space forces — gravity,
 * ambient wind (shared.uWindDir + shared.uWind), apparent wind from the
 * traveller's own velocity and acceleration — are transformed into body-local
 * space and integrated with Verlet integration, distance + bending
 * constraints, body-capsule collisions and velocity-dependent aerodynamics
 * (pressure drag along the local normal + tangential skin friction).
 *
 * Stable, allocation-free hot path: a fixed-timestep accumulator with
 * multiple substeps; every scratch buffer is pre-allocated.
 */

import * as THREE from 'three';
import { FOG_GLSL } from './glsl.js';
import { clamp, fbm2 } from './noise.js';

const GROUND_Y = 0.0; // keep fabric from clipping through the floor

/* ------------------------------------------------------------------------- */
/* Verlet core                                                               */
/* ------------------------------------------------------------------------- */

class VerletCloth {
  constructor(positions, pinned, structural, bending, opts = {}) {
    this.count = positions.length / 3;
    this.p = new Float32Array(positions);
    this.prev = new Float32Array(positions);
    this.pin = new Uint8Array(this.count);
    for (let i = 0; i < pinned.length; i++) this.pin[pinned[i]] = 1;
    this.structural = structural;
    this.bending = bending;
    this.stiffness = opts.stiffness ?? 0.9;
    this.bendStiffness = opts.bendStiffness ?? 0.55;
    this.iterations = opts.iterations ?? 3;
    this.damping = opts.damping ?? 0.985;
  }

  /* Move a pinned point (and its history) to a target — rigid attachment. */
  setPin(i, x, y, z) {
    this.p[i * 3] = x; this.p[i * 3 + 1] = y; this.p[i * 3 + 2] = z;
    this.prev[i * 3] = x; this.prev[i * 3 + 1] = y; this.prev[i * 3 + 2] = z;
  }

  simulate(dt, accel) {
    const dt2 = dt * dt;
    const { p, prev, pin, damping } = this;
    for (let i = 0; i < this.count; i++) {
      if (pin[i]) continue;
      const ix = i * 3, iy = ix + 1, iz = ix + 2;
      const ox = p[ix], oy = p[iy], oz = p[iz];
      const nx = ox + (ox - prev[ix]) * damping + accel[ix] * dt2;
      const ny = oy + (oy - prev[iy]) * damping + accel[iy] * dt2;
      const nz = oz + (oz - prev[iz]) * damping + accel[iz] * dt2;
      prev[ix] = ox; prev[iy] = oy; prev[iz] = oz;
      p[ix] = nx; p[iy] = ny; p[iz] = nz;
    }
    for (let it = 0; it < this.iterations; it++) {
      for (let k = 0; k < this.structural.length; k++) this.solve(this.structural[k], this.stiffness);
      for (let k = 0; k < this.bending.length; k++) this.solve(this.bending[k], this.bendStiffness);
    }
  }

  solve(c, stiffness) {
    const i = c[0], j = c[1], rest = c[2];
    const pi = this.pin[i], pj = this.pin[j];
    if (pi && pj) return;
    const ix = i * 3, iy = ix + 1, iz = ix + 2;
    const jx = j * 3, jy = jx + 1, jz = jx + 2;
    let dx = this.p[jx] - this.p[ix];
    let dy = this.p[jy] - this.p[iy];
    let dz = this.p[jz] - this.p[iz];
    let d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < 1e-6) d = 1e-6;
    const w = 1 / ((pi ? 0 : 1) + (pj ? 0 : 1));
    const s = (d - rest) * stiffness * w / d;
    if (!pi) { this.p[ix] += dx * s; this.p[iy] += dy * s; this.p[iz] += dz * s; }
    if (!pj) { this.p[jx] -= dx * s; this.p[jy] -= dy * s; this.p[jz] -= dz * s; }
  }

  /* Push points out of sphere / capsule collision shapes. */
  collide(shapes) {
    for (let i = 0; i < this.count; i++) {
      if (this.pin[i]) continue;
      const ix = i * 3;
      let x = this.p[ix], y = this.p[ix + 1], z = this.p[ix + 2];
      for (let k = 0; k < shapes.length; k++) {
        const s = shapes[k];
        if (s.type === 'sphere') {
          const dx = x - s.x, dy = y - s.y, dz = z - s.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < s.r * s.r && d2 > 1e-8) {
            const d = Math.sqrt(d2);
            const push = (s.r - d) / d;
            x += dx * push; y += dy * push; z += dz * push;
          }
        } else if (s.type === 'capsule') {
          const cy = clamp(y, s.y0, s.y1);
          const dx = x - s.x, dy = y - cy, dz = z - s.z;
          const d2 = dx * dx + dy * dy + dz * dz;
          if (d2 < s.r * s.r && d2 > 1e-8) {
            const d = Math.sqrt(d2);
            const push = (s.r - d) / d;
            x += dx * push; y += dy * push; z += dz * push;
          }
        }
      }
      if (y < GROUND_Y) y = GROUND_Y;
      this.p[ix] = x; this.p[ix + 1] = y; this.p[ix + 2] = z;
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Fabric material (shared shader, per-mesh vertex colours)                   */
/* ------------------------------------------------------------------------- */

function createFabricMaterial(shared, opts = {}) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: shared.uSunDir,
      uSunColor: shared.uSunColor,
      uSunIntensity: shared.uSunIntensity,
      uAmbient: shared.uAmbient,
      uAmbientColor: shared.uAmbientColor,
      uFogColor: shared.uFogColor,
      uFogDensity: shared.uFogDensity,
      uSheen: { value: opts.sheen ?? 0.35 },
      uRoughness: { value: opts.roughness ?? 0.5 },
      uFresnel: { value: opts.fresnel ?? 0.22 },
      uTipGlow: { value: opts.tipGlow ?? 0.18 }
    },
    vertexShader: /* glsl */ `
      precision highp float;
      attribute vec3 aCapeColor;
      attribute float aFold;
      varying vec3 vNormal;
      varying vec3 vColor;
      varying vec3 vView;
      varying float vFold;
      varying float vT;
      varying float vFog;
      ${FOG_GLSL}
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vNormal = normalize(mat3(modelMatrix) * normal);
        vColor = aCapeColor;
        vFold = aFold;
        vView = cameraPosition - world.xyz;
        vT = uv.x;
        vFog = skyfieldFog(length(vView));
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uSunIntensity, uAmbient, uSheen, uRoughness, uFresnel, uTipGlow;
      uniform vec3 uSunDir, uSunColor, uAmbientColor, uFogColor;
      varying vec3 vNormal;
      varying vec3 vColor;
      varying vec3 vView;
      varying float vFold;
      varying float vT;
      varying float vFog;
      void main() {
        vec3 n = normalize(vNormal);
        if (!gl_FrontFacing) n = -n;
        vec3 viewDir = normalize(vView);
        vec3 halfV = normalize(viewDir + uSunDir);
        float ndl = max(dot(n, uSunDir), 0.0);
        float translucency = pow(max(dot(-viewDir, uSunDir), 0.0), 2.2);
        vec3 ambient = uAmbientColor * (uAmbient * 0.6);
        vec3 sun = uSunColor * uSunIntensity * (ndl * 0.42 + translucency * 0.30 + 0.06);
        float foldDark = mix(1.0, 0.80, vFold);
        vec3 col = vColor * (ambient + sun) * foldDark;
        float fres = pow(1.0 - abs(dot(n, viewDir)), 2.2);
        col += uSunColor * uSunIntensity * fres * uFresnel * mix(0.45, 1.0, vFold);
        float sheen = pow(max(dot(n, halfV), 0.0), mix(6.0, 26.0, uRoughness));
        col += uSunColor * uSunIntensity * sheen * uSheen * (0.25 + 0.75 * vFold);
        col += vColor * vT * vT * uTipGlow * (0.4 + 0.6 * uAmbient);
        col = mix(col, uFogColor, vFog);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.DoubleSide,
    fog: false
  });
}

/* ------------------------------------------------------------------------- */
/* Grid builders                                                             */
/* ------------------------------------------------------------------------- */

function buildGrid(cols, rows) {
  const count = cols * rows;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const folds = new Float32Array(count);
  const uv = new Float32Array(count * 2);
  const indices = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      uv[i * 2] = r / (rows - 1);
      uv[i * 2 + 1] = c / (cols - 1);
    }
  }
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c, b = a + 1, d = a + cols, e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }
  const structural = [];
  const bending = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (c < cols - 1) structural.push([i, i + 1, 0]);
      if (r < rows - 1) structural.push([i, i + cols, 0]);
      if (c < cols - 2) bending.push([i, i + 2, 0]);
      if (r < rows - 2) bending.push([i, i + cols * 2, 0]);
    }
  }
  return { count, positions, colors, folds, uv, indices, structural, bending };
}

function buildRing(segments, rows) {
  const count = segments * rows;
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const folds = new Float32Array(count);
  const uv = new Float32Array(count * 2);
  const indices = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < segments; c++) {
      const i = r * segments + c;
      uv[i * 2] = r / (rows - 1);
      uv[i * 2 + 1] = c / segments;
    }
  }
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < segments; c++) {
      const a = r * segments + c;
      const b = r * segments + ((c + 1) % segments);
      const d = (r + 1) * segments + c;
      const e = (r + 1) * segments + ((c + 1) % segments);
      indices.push(a, d, b, b, d, e);
    }
  }
  const structural = [];
  const bending = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < segments; c++) {
      const i = r * segments + c;
      structural.push([i, r * segments + ((c + 1) % segments), 0]);
      if (r < rows - 1) structural.push([i, i + segments, 0]);
      bending.push([i, r * segments + ((c + 2) % segments), 0]);
      if (r < rows - 2) bending.push([i, i + segments * 2, 0]);
    }
  }
  return { count, positions, colors, folds, uv, indices, structural, bending };
}

function resolveRest(structural, positions) {
  for (let k = 0; k < structural.length; k++) {
    const c = structural[k];
    const i = c[0] * 3, j = c[1] * 3;
    const dx = positions[i] - positions[j];
    const dy = positions[i + 1] - positions[j + 1];
    const dz = positions[i + 2] - positions[j + 2];
    c[2] = Math.sqrt(dx * dx + dy * dy + dz * dz);
  }
}

/* ------------------------------------------------------------------------- */
/* Per-vertex normals (regular grid or ring)                                  */
/* ------------------------------------------------------------------------- */

const _norms = new Float32Array(4096 * 3);

function computeGridNormals(p, cols, rows, wrap) {
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const cl = c === 0 ? (wrap ? cols - 1 : 0) : c - 1;
      const cr = c === cols - 1 ? (wrap ? 0 : cols - 1) : c + 1;
      const ru = Math.max(0, r - 1), rd = Math.min(rows - 1, r + 1);
      const L = (r * cols + cl) * 3, R = (r * cols + cr) * 3;
      const U = (ru * cols + c) * 3, D = (rd * cols + c) * 3;
      const ux = p[R] - p[L], uy = p[R + 1] - p[L + 1], uz = p[R + 2] - p[L + 2];
      const vx = p[D] - p[U], vy = p[D + 1] - p[U + 1], vz = p[D + 2] - p[U + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      _norms[i * 3] = nx / len; _norms[i * 3 + 1] = ny / len; _norms[i * 3 + 2] = nz / len;
    }
  }
  return _norms;
}

function computeGridVertexNormals(geometry, p, cols, rows, wrap) {
  const normals = geometry.attributes.normal.array;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      const cl = c === 0 ? (wrap ? cols - 1 : 0) : c - 1;
      const cr = c === cols - 1 ? (wrap ? 0 : cols - 1) : c + 1;
      const ru = Math.max(0, r - 1), rd = Math.min(rows - 1, r + 1);
      const L = (r * cols + cl) * 3, R = (r * cols + cr) * 3;
      const U = (ru * cols + c) * 3, D = (rd * cols + c) * 3;
      const ux = p[R] - p[L], uy = p[R + 1] - p[L + 1], uz = p[R + 2] - p[L + 2];
      const vx = p[D] - p[U], vy = p[D + 1] - p[U + 1], vz = p[D + 2] - p[U + 2];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      const len = Math.hypot(nx, ny, nz) || 1;
      normals[i * 3] = nx / len; normals[i * 3 + 1] = ny / len; normals[i * 3 + 2] = nz / len;
    }
  }
  geometry.attributes.normal.needsUpdate = true;
}

/* ------------------------------------------------------------------------- */
/* Force assembly (world -> body-local), with wind + aerodynamics             */
/* ------------------------------------------------------------------------- */

const _inv = new THREE.Quaternion();
const _grav = new THREE.Vector3();
const _wind = new THREE.Vector3();
const _acc = new THREE.Vector3();
const _wv = new THREE.Vector3();

function assembleForces(sim, accel, env, time, norms, cols, rows, wrap, aero) {
  const bodyQuat = env.bodyQuat;
  const velocity = env.velocity;
  const acceleration = env.acceleration;
  const drag = env.drag ?? 1.8;
  const lift = env.lift ?? 0;
  const turbulence = env.turbulence ?? 0.3;
  const flutter = env.flutter ?? 0;
  const gravity = env.gravity ?? 9.2;
  const inertia = env.inertia ?? 1.0;
  const pressure = aero.pressure ?? 0.5;
  const skinFriction = aero.skinFriction ?? 1.2;

  _inv.copy(bodyQuat).invert();
  _grav.set(0, -gravity, 0).applyQuaternion(_inv);

  // Ambient + apparent wind, in world space.
  const wDir = env.windDir;   // THREE.Vector2 (world XZ)
  const wMag = env.windMag ?? 0;
  _wv.set(wDir ? wDir.x : 0, 0, wDir ? wDir.y : 0).multiplyScalar(wMag);
  _wind.copy(velocity).multiplyScalar(-1).add(_wv);
  if (env.wind) _wind.add(env.wind);
  _wind.applyQuaternion(_inv);

  if (acceleration) {
    _acc.copy(acceleration).multiplyScalar(-inertia).applyQuaternion(_inv);
  } else {
    _acc.set(0, 0, 0);
  }
  const maxInertia = env.maxAccel ?? 40;
  const aLen = _acc.length();
  if (aLen > maxInertia) _acc.multiplyScalar(maxInertia / aLen);

  const maxA = env.maxAccel ?? 60;
  const p = sim.p, prev = sim.prev;
  const invDt = 1 / Math.max(env.dt ?? 0.016, 1e-4);

  for (let i = 0; i < sim.count; i++) {
    const ix = i * 3, iy = ix + 1, iz = ix + 2;
    const n1 = fbm2(p[ix] * 1.3 + time * 1.1, p[iy] * 0.7 + time * 0.7, 2, 2, 0.5, 11);
    const gust = (n1 - 0.5) * 2.0 * turbulence;
    const wobble = Math.sin(time * (5.0 + 1.5) + i * 1.7) * flutter;

    const vx = (p[ix] - prev[ix]) * invDt;
    const vy = (p[iy] - prev[iy]) * invDt;
    const vz = (p[iz] - prev[iz]) * invDt;

    // Relative airflow against the particle (body-local).
    let rx = _wind.x - vx;
    let ry = _wind.y - vy;
    let rz = _wind.z - vz;

    // Aerodynamics: pressure drag along the surface normal + tangential drag.
    const nx = norms[ix], ny = norms[iy], nz = norms[iz];
    const along = rx * nx + ry * ny + rz * nz;      // airflow through the cloth
    let ax = _grav.x + _acc.x;
    let ay = _grav.y + _acc.y + lift;
    let az = _grav.z + _acc.z;
    if (along > 0) {
      // Wind blows against the cloth's front face: push it along the normal.
      const f = along * along * pressure;
      ax += nx * f; ay += ny * f; az += nz * f;
    }
    // Tangential skin friction (velocity damping along the cloth plane).
    const tx = rx - nx * along, ty = ry - ny * along, tz = rz - nz * along;
    ax += tx * skinFriction + gust;
    ay += ty * skinFriction + wobble;
    az += tz * skinFriction;

    if (ax > maxA) ax = maxA; else if (ax < -maxA) ax = -maxA;
    if (ay > maxA) ay = maxA; else if (ay < -maxA) ay = -maxA;
    if (az > maxA) az = maxA; else if (az < -maxA) az = -maxA;
    accel[ix] = ax; accel[iy] = ay; accel[iz] = az;
  }
}

/* ------------------------------------------------------------------------- */
/* Cape                                                                      */
/* ------------------------------------------------------------------------- */

const CAPE_COLS = 12;
const CAPE_ROWS = 20;

function capeColors(count, cols, rows, folds) {
  const colors = new Float32Array(count * 3);
  const c0 = [0.10, 0.075, 0.26]; // deep indigo
  const c1 = [0.44, 0.13, 0.27];  // magenta
  const c2 = [0.94, 0.56, 0.24];  // warm amber tip
  const mix = (a, b, t) => a + (b - a) * t;
  for (let r = 0; r < rows; r++) {
    const t = r / (rows - 1);
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      const i = r * cols + c;
      let col;
      if (t < 0.45) {
        const k = t / 0.45;
        col = [mix(c0[0], c1[0], k), mix(c0[1], c1[1], k), mix(c0[2], c1[2], k)];
      } else {
        const k = (t - 0.45) / 0.55;
        col = [mix(c1[0], c2[0], k), mix(c1[1], c2[1], k), mix(c1[2], c2[2], k)];
      }
      const fold = fbm2(u * 4.0 + 1.3, t * 6.0 + 2.1, 2, 2, 0.5, 5) * 0.8 + Math.abs(Math.sin(u * Math.PI * 3)) * 0.2;
      folds[i] = clamp(fold, 0, 1);
      colors[i * 3] = col[0];
      colors[i * 3 + 1] = col[1];
      colors[i * 3 + 2] = col[2];
    }
  }
  return colors;
}

export function createClothCape(shared, opts = {}) {
  const cols = opts.cols ?? CAPE_COLS;
  const rows = opts.rows ?? CAPE_ROWS;
  const grid = buildGrid(cols, rows);

  const positions = grid.positions;
  for (let r = 0; r < rows; r++) {
    const t = r / (rows - 1);
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      const halfW = 0.17 + t * 0.36;
      const i = (r * cols + c) * 3;
      positions[i] = (u - 0.5) * 2 * halfW;
      positions[i + 1] = 1.29 - t * 1.16 + t * t * 0.06;
      positions[i + 2] = -0.09 - t * 0.52 - (0.5 - Math.abs(u - 0.5)) * 0.24 * t;
    }
  }
  resolveRest(grid.structural, positions);
  resolveRest(grid.bending, positions);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(grid.count * 3), 3));
  geometry.setAttribute('aCapeColor', new THREE.BufferAttribute(capeColors(grid.count, cols, rows, grid.folds), 3));
  geometry.setAttribute('aFold', new THREE.BufferAttribute(grid.folds, 1));
  geometry.setAttribute('uv', new THREE.BufferAttribute(grid.uv, 2));
  geometry.setIndex(grid.indices);

  const material = createFabricMaterial(shared, {
    sheen: 0.4, roughness: 0.5, fresnel: 0.24, tipGlow: 0.22
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;

  const pinned = [];
  for (let c = 0; c < cols; c++) pinned.push(c);
  const sim = new VerletCloth(positions, pinned, grid.structural, grid.bending, {
    stiffness: 0.92, bendStiffness: 0.5, iterations: 3, damping: 0.985
  });

  const shapes = [
    { type: 'capsule', x: 0, z: 0, y0: 0.4, y1: 1.15, r: 0.17 },
    { type: 'sphere', x: 0, y: 1.3, z: -0.02, r: 0.16 }
  ];

  const accel = new Float32Array(grid.count * 3);

  function update(dt, env) {
    dt = clamp(dt, 0, 0.033);
    const time = env.time ?? 0;

    // Anchor the top row to the cloak-anchor bones (body-local positions).
    if (env.anchors) {
      for (let c = 0; c < cols; c++) {
        sim.setPin(c, env.anchors[c * 3], env.anchors[c * 3 + 1], env.anchors[c * 3 + 2]);
      }
    }

    computeGridNormals(sim.p, cols, rows, false);
    assembleForces(sim, accel, env, time, _norms, cols, rows, false, {
      pressure: env.pressure ?? 0.55,
      skinFriction: env.skinFriction ?? 1.4
    });

    const sub = dt > 0.018 ? 2 : 1;
    const sdt = dt / sub;
    for (let s = 0; s < sub; s++) sim.simulate(sdt, accel);
    sim.collide(shapes);

    geometry.attributes.position.array.set(sim.p);
    geometry.attributes.position.needsUpdate = true;
    computeGridVertexNormals(geometry, sim.p, cols, rows, false);
  }

  return { mesh, sim, update };
}

/* ------------------------------------------------------------------------- */
/* Robe hem (a short skirt ring that sways around the legs)                   */
/* ------------------------------------------------------------------------- */

const HEM_SEGMENTS = 24;
const HEM_ROWS = 3;

export function createClothHem(shared, opts = {}) {
  const segments = opts.segments ?? HEM_SEGMENTS;
  const rows = opts.rows ?? HEM_ROWS;
  const ring = buildRing(segments, rows);

  const positions = ring.positions;
  const topY = opts.topY ?? 0.52;
  const radius = opts.radius ?? 0.30;
  for (let r = 0; r < rows; r++) {
    const t = r / (rows - 1);
    const rr = radius * (1 + t * 0.16);
    const yy = topY - t * 0.20;
    for (let c = 0; c < segments; c++) {
      const a = (c / segments) * Math.PI * 2;
      const i = (r * segments + c) * 3;
      positions[i] = Math.cos(a) * rr;
      positions[i + 1] = yy;
      positions[i + 2] = Math.sin(a) * rr;
    }
  }
  resolveRest(ring.structural, positions);
  resolveRest(ring.bending, positions);

  const colors = ring.colors;
  const base = [0.72, 0.62, 0.48];
  for (let i = 0; i < ring.count; i++) {
    const fold = fbm2(ring.uv[i * 2] * 6.0 + 4.0, ring.uv[i * 2 + 1] * 5.0, 2, 2, 0.5, 31);
    ring.folds[i] = clamp(fold, 0, 1);
    const k = 0.9 + 0.1 * fold;
    colors[i * 3] = base[0] * k;
    colors[i * 3 + 1] = base[1] * k;
    colors[i * 3 + 2] = base[2] * k;
  }

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(ring.count * 3), 3));
  geometry.setAttribute('aCapeColor', new THREE.BufferAttribute(colors, 3));
  geometry.setAttribute('aFold', new THREE.BufferAttribute(ring.folds, 1));
  geometry.setAttribute('uv', new THREE.BufferAttribute(ring.uv, 2));
  geometry.setIndex(ring.indices);

  const material = createFabricMaterial(shared, {
    sheen: 0.2, roughness: 0.7, fresnel: 0.12, tipGlow: 0.0
  });
  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;

  const pinned = [];
  for (let c = 0; c < segments; c++) pinned.push(c);
  const sim = new VerletCloth(positions, pinned, ring.structural, ring.bending, {
    stiffness: 0.85, bendStiffness: 0.4, iterations: 3, damping: 0.98
  });

  const shapes = [
    { type: 'capsule', x: 0, z: 0, y0: 0.2, y1: 0.9, r: 0.15 },
    { type: 'capsule', x: 0.11, z: 0, y0: 0.0, y1: 0.5, r: 0.09 },
    { type: 'capsule', x: -0.11, z: 0, y0: 0.0, y1: 0.5, r: 0.09 }
  ];

  const accel = new Float32Array(ring.count * 3);

  function update(dt, env) {
    dt = clamp(dt, 0, 0.033);
    const time = env.time ?? 0;
    computeGridNormals(sim.p, segments, rows, true);
    assembleForces(sim, accel, env, time, _norms, segments, rows, true, {
      pressure: env.pressure ?? 0.3,
      skinFriction: env.skinFriction ?? 1.8
    });
    const sub = dt > 0.018 ? 2 : 1;
    const sdt = dt / sub;
    for (let s = 0; s < sub; s++) sim.simulate(sdt, accel);
    sim.collide(shapes);
    geometry.attributes.position.array.set(sim.p);
    geometry.attributes.position.needsUpdate = true;
    computeGridVertexNormals(geometry, sim.p, segments, rows, true);
  }

  return { mesh, sim, update };
}
