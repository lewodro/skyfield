/*
 * The traveller's skeleton + a single continuous, skinned body mesh.
 *
 * One THREE.SkinnedMesh drives the whole figure. The body is authored as
 * procedural surfaces of revolution (lathes / sweeps) along the skeleton
 * axes and merged into ONE BufferGeometry, so the torso, limbs, hood, boots,
 * scarf and accents are a single weighted surface with no part seams. Every
 * vertex carries skinIndex + skinWeight (1-3 bones, normalized) and a
 * material index (robe / tunic / hood / skin / leather / gold / scarf),
 * emitted as geometry groups against a small array of ShaderMaterials that
 * all share the skyfield light/fog uniforms (Fresnel + sheen + translucency
 * + fold-AO).
 *
 * The bones live as children of the SkinnedMesh ("attached" bind mode), so
 * the skeleton inherits the body group's yaw/lean/bank automatically.
 */

import * as THREE from 'three';
import { FOG_GLSL } from './glsl.js';
import { BONE, BONE_ORDER } from './pose.js';
import { fbm2, clamp } from './noise.js';

const MATERIALS = ['robe', 'tunic', 'hood', 'skin', 'leather', 'gold', 'scarf'];
const MAT = {};
for (let i = 0; i < MATERIALS.length; i++) MAT[MATERIALS[i]] = i;
const FABRIC = { robe: 1, tunic: 1, hood: 1, scarf: 1 };

const TWO_PI = Math.PI * 2;

/* ------------------------------------------------------------------------- */
/* Skeleton                                                                  */
/* ------------------------------------------------------------------------- */

function createSkeleton() {
  const bones = {};
  const make = (name) => { const b = new THREE.Bone(); b.name = name; bones[name] = b; return b; };

  const root = make('root');
  const hips = make('hips'); root.add(hips); hips.position.set(0, 0.92, 0);
  const spine = make('spine'); hips.add(spine); spine.position.set(0, 0.14, 0);
  const chest = make('chest'); spine.add(chest); chest.position.set(0, 0.15, 0);
  const neck = make('neck'); chest.add(neck); neck.position.set(0, 0.15, 0);
  const head = make('head'); neck.add(head); head.position.set(0, 0.16, 0);
  const hood = make('hood'); head.add(hood); hood.position.set(0, 0.02, -0.02);

  for (const side of [-1, 1]) {
    const s = side < 0 ? 'L' : 'R';
    const shoulder = make('shoulder' + s); chest.add(shoulder); shoulder.position.set(side * 0.21, 0.03, 0);
    const upperArm = make('upperArm' + s); shoulder.add(upperArm);
    const foreArm = make('foreArm' + s); upperArm.add(foreArm); foreArm.position.set(0, -0.31, 0);
    const hand = make('hand' + s); foreArm.add(hand); hand.position.set(0, -0.27, 0);

    const thigh = make('thigh' + s); hips.add(thigh); thigh.position.set(side * 0.105, -0.04, 0);
    const shin = make('shin' + s); thigh.add(shin); shin.position.set(0, -0.44, 0);
    const foot = make('foot' + s); shin.add(foot); foot.position.set(0, -0.35, 0);
  }

  // Cloak-anchor bones (cloth pins follow these).
  const capeL = make('capeL'); chest.add(capeL); capeL.position.set(-0.17, 0.06, -0.08);
  const capeTop = make('capeTop'); chest.add(capeTop); capeTop.position.set(0, 0.10, -0.10);
  const capeR = make('capeR'); chest.add(capeR); capeR.position.set(0.17, 0.06, -0.08);

  const list = BONE_ORDER.map((n) => bones[n]);
  return { root, bones, list, skeleton: new THREE.Skeleton(list) };
}

/* ------------------------------------------------------------------------- */
/* Geometry accumulation                                                     */
/* ------------------------------------------------------------------------- */

function createAccum() {
  return { pos: [], tris: [], skinIdx: [], skinW: [], mat: [], fold: [], uv: [] };
}

/* Merge duplicate / zero skin pairs, keep the strongest three, normalize. */
function packSkin(pairs) {
  const w = new Map();
  for (const [idx, weight] of pairs) {
    if (weight > 1e-4) w.set(idx, (w.get(idx) || 0) + weight);
  }
  const entries = [...w.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
  const sum = entries.reduce((a, e) => a + e[1], 0) || 1;
  const idx = [0, 0, 0, 0];
  const wt = [0, 0, 0, 0];
  for (let i = 0; i < entries.length; i++) {
    idx[i] = entries[i][0];
    wt[i] = entries[i][1] / sum;
  }
  return { idx, wt };
}

function addVertex(acc, x, y, z, skinPairs, mat) {
  const i = acc.pos.length / 3;
  acc.pos.push(x, y, z);
  const { idx, wt } = packSkin(skinPairs);
  acc.skinIdx.push(idx[0], idx[1], idx[2], idx[3]);
  acc.skinW.push(wt[0], wt[1], wt[2], wt[3]);
  acc.mat.push(mat);
  acc.fold.push(FABRIC[MATERIALS[mat]] ? clamp(fbm2(x * 1.4 + 1.7, z * 1.4 + 0.3, 3, 2, 0.5, 7) * 0.55, 0, 0.5) : 0);
  return i;
}

function tri(acc, a, b, c, mat) {
  acc.tris.push([a, b, c, mat]);
}

/* 3-bone weighting along [parent, mid, child]; t in 0..1 along `mid`. */
function skin3(parent, mid, child, t, spread = 0.34) {
  // t = 0 at the parent end, t = 1 at the child end. Near each end the
  // adjacent bone takes half the weight so joints bend without seams.
  const pW = (1 - THREE.MathUtils.smoothstep(t, 0, spread)) * 0.5;
  const cW = (1 - THREE.MathUtils.smoothstep(1 - t, 0, spread)) * 0.5;
  const mW = Math.max(0, 1 - pW - cW);
  return [[parent, pW], [mid, mW], [child, cW]];
}

/* ------------------------------------------------------------------------- */
/* Surface of revolution (lathe) around the local Y axis                      */
/* ------------------------------------------------------------------------- */

function lathe(acc, profile, opts) {
  const { cx = 0, cz = 0, radial = 10, skinAt, matAt, capBottom = false, capTop = false } = opts;
  const slices = profile.length;
  const rings = [];
  for (let i = 0; i < slices; i++) {
    const y = profile[i][0];
    const r = Math.max(0, profile[i][1]);
    const cxx = typeof cx === 'function' ? cx(y) : cx;
    const czz = typeof cz === 'function' ? cz(y) : cz;
    const t = slices > 1 ? i / (slices - 1) : 0;
    const skin = skinAt(y, t);
    const mat = matAt(y, t);
    const ring = [];
    for (let k = 0; k < radial; k++) {
      const a = (k / radial) * TWO_PI;
      ring.push(addVertex(acc, cxx + Math.cos(a) * r, y, czz + Math.sin(a) * r, skin, mat));
    }
    if (i > 0) {
      const prev = rings[i - 1];
      for (let k = 0; k < radial; k++) {
        const k2 = (k + 1) % radial;
        tri(acc, prev[k], ring[k], prev[k2], mat);
        tri(acc, ring[k], ring[k2], prev[k2], mat);
      }
    }
    rings.push(ring);
  }
  if (capBottom && rings.length) {
    const c = addVertex(acc, typeof cx === 'function' ? cx(profile[0][0]) : cx, profile[0][0], typeof cz === 'function' ? cz(profile[0][0]) : cz, skinAt(profile[0][0], 0), matAt(profile[0][0], 0));
    const ring = rings[0];
    for (let k = 0; k < radial; k++) tri(acc, c, ring[k], ring[(k + 1) % radial], matAt(profile[0][0], 0));
  }
  if (capTop && rings.length) {
    const top = profile[slices - 1];
    const c = addVertex(acc, typeof cx === 'function' ? cx(top[0]) : cx, top[0], typeof cz === 'function' ? cz(top[0]) : cz, skinAt(top[0], 1), matAt(top[0], 1));
    const ring = rings[slices - 1];
    for (let k = 0; k < radial; k++) tri(acc, c, ring[(k + 1) % radial], ring[k], matAt(top[0], 1));
  }
  return rings;
}

/* A tapered tube between two arbitrary points (thumb, hood tip, accents). */
function tube(acc, from, to, r0, r1, radial, skinPairs, mat, capEnd = false) {
  const ax = to[0] - from[0], ay = to[1] - from[1], az = to[2] - from[2];
  const len = Math.hypot(ax, ay, az) || 1e-4;
  const ux = ax / len, uy = ay / len, uz = az / len;
  // Orthonormal basis perpendicular to the axis.
  let bx = 0, by = 0, bz = 0;
  if (Math.abs(uy) < 0.9) { bx = -uz; bz = ux; by = 0; }
  else { bx = 1; by = 0; bz = 0; }
  const bl = Math.hypot(bx, by, bz) || 1;
  bx /= bl; by /= bl; bz /= bl;
  // c = u x b
  const cxv = uy * bz - uz * by, cyv = uz * bx - ux * bz, czv = ux * by - uy * bx;
  const ringA = [], ringB = [];
  for (let k = 0; k < radial; k++) {
    const a = (k / radial) * TWO_PI;
    const ca = Math.cos(a), sa = Math.sin(a);
    ringA.push(addVertex(acc, from[0] + (bx * ca + cxv * sa) * r0, from[1] + (by * ca + cyv * sa) * r0, from[2] + (bz * ca + czv * sa) * r0, skinPairs, mat));
    ringB.push(addVertex(acc, to[0] + (bx * ca + cxv * sa) * r1, to[1] + (by * ca + cyv * sa) * r1, to[2] + (bz * ca + czv * sa) * r1, skinPairs, mat));
  }
  for (let k = 0; k < radial; k++) {
    const k2 = (k + 1) % radial;
    tri(acc, ringA[k], ringB[k], ringA[k2], mat);
    tri(acc, ringB[k], ringB[k2], ringA[k2], mat);
  }
  if (capEnd) {
    const c = addVertex(acc, to[0], to[1], to[2], skinPairs, mat);
    for (let k = 0; k < radial; k++) tri(acc, c, ringB[k], ringB[(k + 1) % radial], mat);
  }
}

/* A torus ring (scarf collar) around the Y axis. */
function torus(acc, { y, R, r, ringSeg = 20, tubeSeg = 9, skinPairs, mat }) {
  const grid = [];
  for (let i = 0; i < ringSeg; i++) {
    const th = (i / ringSeg) * TWO_PI;
    const cx = Math.cos(th) * R, cz = Math.sin(th) * R;
    const row = [];
    for (let j = 0; j < tubeSeg; j++) {
      const ph = (j / tubeSeg) * TWO_PI;
      const x = cx + Math.cos(th) * Math.cos(ph) * r;
      const yy = y + Math.sin(ph) * r;
      const z = cz + Math.sin(th) * Math.cos(ph) * r;
      row.push(addVertex(acc, x, yy, z, skinPairs, mat));
    }
    grid.push(row);
  }
  for (let i = 0; i < ringSeg; i++) {
    const i2 = (i + 1) % ringSeg;
    for (let j = 0; j < tubeSeg; j++) {
      const j2 = (j + 1) % tubeSeg;
      const a = grid[i][j], b = grid[i][j2], c = grid[i2][j], d = grid[i2][j2];
      tri(acc, a, b, c, mat);
      tri(acc, b, d, c, mat);
    }
  }
}

/* ------------------------------------------------------------------------- */
/* Body authoring                                                            */
/* ------------------------------------------------------------------------- */

function lerpKeys(keys, y) {
  if (y <= keys[0][0]) return keys[0][1];
  for (let i = 1; i < keys.length; i++) {
    if (y <= keys[i][0]) {
      const [y0, r0] = keys[i - 1];
      const [y1, r1] = keys[i];
      const t = (y - y0) / (y1 - y0);
      return r0 + (r1 - r0) * t;
    }
  }
  return keys[keys.length - 1][1];
}

function torsoSkin(y) {
  if (y < 1.02) return skin3(BONE.hips, BONE.hips, BONE.spine, (y - 0.55) / (1.02 - 0.55), 0.5);
  if (y < 1.18) return skin3(BONE.hips, BONE.spine, BONE.chest, (y - 1.02) / (1.18 - 1.02), 0.4);
  return skin3(BONE.spine, BONE.chest, BONE.neck, (y - 1.18) / (1.42 - 1.18), 0.4);
}

/* Sample a smooth radius profile into `slices` evenly-spaced lathe rings. */
function profileSlices(y0, y1, slices, radiusFn) {
  const out = [];
  for (let i = 0; i < slices; i++) {
    const y = y0 + (y1 - y0) * (i / (slices - 1));
    out.push([y, radiusFn(y)]);
  }
  return out;
}

function buildBody(acc) {
  const R = 12; // limb radial resolution

  /* --- Torso + robe skirt + tunic (one continuous lathe) --- */
  const TORSO_KEYS = [
    [0.55, 0.30], [0.66, 0.255], [0.78, 0.175], [0.88, 0.19],
    [0.96, 0.195], [1.06, 0.168], [1.18, 0.178], [1.28, 0.162],
    [1.36, 0.10], [1.42, 0.085]
  ];
  lathe(acc, profileSlices(0.55, 1.42, 17, (y) => lerpKeys(TORSO_KEYS, y)), {
    radial: 16,
    skinAt: (y) => torsoSkin(y),
    matAt: (y) => (y < 0.90 ? MAT.robe : MAT.tunic),
    capTop: false, capBottom: false
  });

  /* --- Belt + gold buckle --- */
  lathe(acc, [[0.885, 0.19], [0.95, 0.188]], {
    radial: 16,
    skinAt: () => [[BONE.hips, 1]],
    matAt: () => MAT.leather
  });
  lathe(acc, [[1.03, 0.032], [1.045, 0.032]], {
    radial: 8,
    cx: 0, cz: 0.19,
    skinAt: () => [[BONE.hips, 1]],
    matAt: () => MAT.gold,
    capBottom: true, capTop: true
  });

  /* --- Legs (thigh, shin, boot) --- */
  for (const side of [-1, 1]) {
    const s = side < 0 ? 'L' : 'R';
    const x = side * 0.105;
    // Thigh (hip -> knee), gentle mid-thigh swell
    lathe(acc, profileSlices(0.44, 0.88, 7, (y) => {
      const t = (y - 0.44) / 0.44;
      return 0.05 + 0.025 * Math.sin(Math.PI * t);
    }), {
      cx: x, radial: R,
      skinAt: (y) => skin3(BONE.hips, BONE['thigh' + s], BONE['shin' + s], (0.88 - y) / 0.44, 0.3),
      matAt: () => MAT.tunic
    });
    // Shin (knee -> ankle) with a calf bulge
    lathe(acc, profileSlices(0.09, 0.44, 7, (y) => {
      const t = (y - 0.09) / 0.35;
      return 0.038 + 0.012 * Math.sin(Math.PI * Math.min(1, t * 1.15));
    }), {
      cx: x, radial: R,
      skinAt: (y) => skin3(BONE['thigh' + s], BONE['shin' + s], BONE['foot' + s], (0.44 - y) / 0.35, 0.3),
      matAt: () => MAT.tunic
    });
    // Boot (ankle -> sole, drifts forward, flat sole cap)
    lathe(acc, profileSlices(0.0, 0.09, 4, (y) => 0.055 - 0.01 * ((y) / 0.09)), {
      cx: x, cz: (y) => 0.06 * (1 - y / 0.09),
      radial: R,
      skinAt: () => skin3(BONE['shin' + s], BONE['foot' + s], BONE['foot' + s], 0.4, 0.3),
      matAt: () => MAT.leather,
      capBottom: true
    });
  }

  /* --- Arms (sleeve + fore) + mitten hands + thumb --- */
  for (const side of [-1, 1]) {
    const s = side < 0 ? 'L' : 'R';
    const x = side * 0.21;
    // Shoulder cap
    lathe(acc, [[1.21, 0.052], [1.25, 0.062]], {
      cx: x, radial: R,
      skinAt: () => skin3(BONE['shoulder' + s], BONE['shoulder' + s], BONE['upperArm' + s], 0.5, 0.3),
      matAt: () => MAT.tunic
    });
    // Upper arm
    lathe(acc, profileSlices(0.93, 1.24, 6, (y) => {
      const t = (1.24 - y) / 0.31;
      return 0.042 + 0.01 * t;
    }), {
      cx: x, radial: R,
      skinAt: (y) => skin3(BONE['shoulder' + s], BONE['upperArm' + s], BONE['foreArm' + s], (1.24 - y) / 0.31, 0.3),
      matAt: () => MAT.tunic
    });
    // Forearm
    lathe(acc, profileSlices(0.66, 0.93, 6, (y) => {
      const t = (0.93 - y) / 0.27;
      return 0.034 + 0.008 * t;
    }), {
      cx: x, radial: R,
      skinAt: (y) => skin3(BONE['upperArm' + s], BONE['foreArm' + s], BONE['hand' + s], (0.93 - y) / 0.27, 0.3),
      matAt: () => MAT.tunic
    });
    // Hand (mitten) — rounded, slightly forward.
    lathe(acc, [[0.54, 0.02], [0.58, 0.03], [0.62, 0.033], [0.66, 0.034]], {
      cx: x, cz: 0.03, radial: 8,
      skinAt: () => skin3(BONE['foreArm' + s], BONE['hand' + s], BONE['hand' + s], 0.5, 0.3),
      matAt: () => MAT.skin,
      capBottom: true
    });
    // Thumb nub (side of the mitten).
    tube(acc, [x + side * 0.028, 0.63, 0.03], [x + side * 0.045, 0.615, 0.055], 0.014, 0.011, 6,
      skin3(BONE['foreArm' + s], BONE['hand' + s], BONE['hand' + s], 0.5, 0.3), MAT.skin, true);
  }

  /* --- Hooded head with a warm face peeking from the opening. --- */
  lathe(acc, [[1.38, 0.085], [1.44, 0.12], [1.50, 0.145], [1.56, 0.14], [1.62, 0.11], [1.66, 0.055]], {
    cx: 0, cz: -0.02, radial: 14,
    skinAt: (y) => skin3(BONE.neck, BONE.head, BONE.hood, (y - 1.38) / 0.28, 0.4),
    matAt: () => MAT.hood,
    capTop: true
  });
  tube(acc, [0, 1.62, -0.02], [0, 1.72, -0.16], 0.06, 0.0, 10,
    [[BONE.hood, 1]], MAT.hood, false);
  lathe(acc, [[1.46, 0.055], [1.52, 0.072], [1.58, 0.058]], {
    cx: 0, cz: 0.055, radial: 10,
    skinAt: () => [[BONE.head, 1]],
    matAt: () => MAT.skin,
    capTop: true, capBottom: true
  });

  /* --- Scarf collar --- */
  torus(acc, { y: 1.40, R: 0.085, r: 0.042, ringSeg: 20, tubeSeg: 9, skinPairs: [[BONE.neck, 1]], mat: MAT.scarf });
}

/* ------------------------------------------------------------------------- */
/* Smooth normals                                                            */
/* ------------------------------------------------------------------------- */

function computeNormals(acc) {
  const n = new Float32Array(acc.pos.length);
  for (const [a, b, c] of acc.tris) {
    const ax = acc.pos[a * 3], ay = acc.pos[a * 3 + 1], az = acc.pos[a * 3 + 2];
    const bx = acc.pos[b * 3], by = acc.pos[b * 3 + 1], bz = acc.pos[b * 3 + 2];
    const cx = acc.pos[c * 3], cy = acc.pos[c * 3 + 1], cz = acc.pos[c * 3 + 2];
    const ux = bx - ax, uy = by - ay, uz = bz - az;
    const vx = cx - ax, vy = cy - ay, vz = cz - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    n[a * 3] += nx; n[a * 3 + 1] += ny; n[a * 3 + 2] += nz;
    n[b * 3] += nx; n[b * 3 + 1] += ny; n[b * 3 + 2] += nz;
    n[c * 3] += nx; n[c * 3 + 1] += ny; n[c * 3 + 2] += nz;
  }
  for (let i = 0; i < acc.pos.length / 3; i++) {
    const l = Math.hypot(n[i * 3], n[i * 3 + 1], n[i * 3 + 2]) || 1;
    n[i * 3] /= l; n[i * 3 + 1] /= l; n[i * 3 + 2] /= l;
  }
  return n;
}

/* ------------------------------------------------------------------------- */
/* Material                                                                  */
/* ------------------------------------------------------------------------- */

function createBodyMaterial(shared, params) {
  const uniforms = {
    uSunDir: shared.uSunDir,
    uSunColor: shared.uSunColor,
    uSunIntensity: shared.uSunIntensity,
    uAmbient: shared.uAmbient,
    uAmbientColor: shared.uAmbientColor,
    uFogColor: shared.uFogColor,
    uFogDensity: shared.uFogDensity,
    uRoughness: { value: params.roughness ?? 0.5 },
    uSheen: { value: params.sheen ?? 0.2 },
    uFresnel: { value: params.fresnel ?? 0.16 },
    uEmit: { value: params.emit ?? 0.0 }
  };
  return new THREE.ShaderMaterial({
    uniforms,
    vertexShader: /* glsl */ `
      precision highp float;
      #include <common>
      #include <skinning_pars_vertex>
      attribute vec3 aColor;
      attribute float aFold;
      varying vec3 vNormalW;
      varying vec3 vColor;
      varying vec3 vView;
      varying float vFold;
      varying float vFog;
      ${FOG_GLSL}
      void main() {
        #include <begin_vertex>
        #include <skinbase_vertex>
        #include <skinning_vertex>
        #include <beginnormal_vertex>
        #include <skinnormal_vertex>
        vec4 world = modelMatrix * vec4(transformed, 1.0);
        vNormalW = normalize(mat3(modelMatrix) * objectNormal);
        vColor = aColor;
        vFold = aFold;
        vView = cameraPosition - world.xyz;
        vFog = skyfieldFog(length(vView));
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uSunIntensity, uAmbient, uRoughness, uSheen, uFresnel, uEmit;
      uniform vec3 uSunDir, uSunColor, uAmbientColor, uFogColor;
      varying vec3 vNormalW;
      varying vec3 vColor;
      varying vec3 vView;
      varying float vFold;
      varying float vFog;
      void main() {
        vec3 n = normalize(vNormalW);
        if (!gl_FrontFacing) n = -n;
        vec3 viewDir = normalize(vView);
        vec3 halfV = normalize(viewDir + uSunDir);
        float ndl = max(dot(n, uSunDir), 0.0);
        float translucency = pow(max(dot(-viewDir, uSunDir), 0.0), 2.0);
        vec3 ambient = uAmbientColor * (uAmbient * 0.6);
        vec3 sun = uSunColor * uSunIntensity * (ndl * 0.42 + translucency * 0.30 + 0.06);
        float foldDark = mix(1.0, 0.82, vFold);
        vec3 col = vColor * (ambient + sun) * foldDark;
        float fres = pow(1.0 - abs(dot(n, viewDir)), 2.2);
        col += uSunColor * uSunIntensity * fres * uFresnel;
        float sheen = pow(max(dot(n, halfV), 0.0), mix(6.0, 30.0, uRoughness));
        col += uSunColor * uSunIntensity * sheen * uSheen * (0.3 + 0.7 * (1.0 - uRoughness));
        col += vColor * uEmit;
        col = mix(col, uFogColor, vFog);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.DoubleSide,
    fog: false
  });
}

/* ------------------------------------------------------------------------- */
/* Palette + build                                                            */
/* ------------------------------------------------------------------------- */

function materialParams() {
  const lin = (r, g, b) => new THREE.Color().setRGB(r, g, b);
  return [
    { /* robe (warm tan) */
      color: lin(0.72, 0.62, 0.48), roughness: 0.75, sheen: 0.12, fresnel: 0.12, emit: 0
    },
    { /* tunic (deep indigo) */
      color: lin(0.10, 0.21, 0.30), roughness: 0.65, sheen: 0.18, fresnel: 0.14, emit: 0
    },
    { /* hood/cloak (indigo-violet) */
      color: lin(0.13, 0.17, 0.38), roughness: 0.7, sheen: 0.16, fresnel: 0.16, emit: 0
    },
    { /* skin */
      color: lin(0.86, 0.68, 0.52), roughness: 0.85, sheen: 0.08, fresnel: 0.1, emit: 0
    },
    { /* leather/boots */
      color: lin(0.11, 0.08, 0.065), roughness: 0.6, sheen: 0.3, fresnel: 0.12, emit: 0
    },
    { /* gold/metal */
      color: lin(0.95, 0.68, 0.28), roughness: 0.25, sheen: 0.8, fresnel: 0.3, emit: 0.22
    },
    { /* scarf (crimson) */
      color: lin(0.74, 0.22, 0.30), roughness: 0.7, sheen: 0.14, fresnel: 0.12, emit: 0
    }
  ];
}

export function createRig(shared) {
  const acc = createAccum();
  buildBody(acc);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(acc.pos), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(computeNormals(acc), 3));
  geometry.setAttribute('skinIndex', new THREE.BufferAttribute(new Float32Array(acc.skinIdx), 4));
  geometry.setAttribute('skinWeight', new THREE.BufferAttribute(new Float32Array(acc.skinW), 4));
  geometry.setAttribute('aFold', new THREE.BufferAttribute(new Float32Array(acc.fold), 1));

  // Simple uv (unused by the body shader, but the auto prefix declares it).
  const uvs = new Float32Array(acc.pos.length / 3 * 2);
  for (let i = 0; i < acc.pos.length / 3; i++) {
    uvs[i * 2] = acc.pos[i * 3];
    uvs[i * 2 + 1] = acc.pos[i * 3 + 1];
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));

  // Vertex colour = material albedo (kept in sync with the material array).
  const params = materialParams();
  const colors = new Float32Array(acc.pos.length);
  for (let i = 0; i < acc.mat.length; i++) {
    const c = params[acc.mat[i]].color;
    colors[i * 3] = c.r; colors[i * 3 + 1] = c.g; colors[i * 3 + 2] = c.b;
  }
  geometry.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));

  // Sort triangles by material and emit index + groups.
  const sorted = acc.tris.slice().sort((a, b) => a[3] - b[3]);
  const indices = [];
  let groupStart = 0;
  let curMat = -1;
  for (const t of sorted) {
    if (t[3] !== curMat) {
      if (curMat >= 0) geometry.addGroup(groupStart, indices.length - groupStart, curMat);
      groupStart = indices.length;
      curMat = t[3];
    }
    indices.push(t[0], t[1], t[2]);
  }
  if (curMat >= 0) geometry.addGroup(groupStart, indices.length - groupStart, curMat);
  geometry.setIndex(indices);

  const materials = params.map((p) => createBodyMaterial(shared, {
    roughness: p.roughness, sheen: p.sheen, fresnel: p.fresnel, emit: p.emit
  }));

  const { root, bones, list, skeleton } = createSkeleton();
  const mesh = new THREE.SkinnedMesh(geometry, materials);
  mesh.name = 'travellerBody';
  mesh.frustumCulled = false;
  mesh.add(root);                 // "attached" bind mode
  mesh.updateMatrixWorld(true);
  mesh.bind(skeleton);

  return { mesh, skeleton, bones, list, materials, geometry };
}

/* ------------------------------------------------------------------------- */
/* Two-bone foot IK (solves in the hip bone's local space)                    */
/* ------------------------------------------------------------------------- */

const _thighQ = new THREE.Quaternion();
const _shinQ = new THREE.Quaternion();
const _inv = new THREE.Quaternion();
const _from = new THREE.Vector3();
const _to = new THREE.Vector3();
const _shinLocal = new THREE.Vector3();
const _targetLocal = new THREE.Vector3();

/*
 * Rotate thigh + shin so the ankle reaches `targetWorld`. The knee bends
 * forward (+Z in the hip's local space). `l1`/`l2` are thigh/shin lengths.
 * Returns true if the target was reachable.
 */
export function solveLegIK(rig, side, targetWorld, l1 = 0.44, l2 = 0.35) {
  const s = side < 0 ? 'L' : 'R';
  const thigh = rig.bones['thigh' + s];
  const shin = rig.bones['shin' + s];
  const hips = rig.bones.hips;

  hips.worldToLocal(_targetLocal.copy(targetWorld));
  const hip = thigh.position; // in hips-local space (constant)

  let dx = _targetLocal.x - hip.x;
  let dy = _targetLocal.y - hip.y;
  let dz = _targetLocal.z - hip.z;
  let dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
  if (dist < 1e-6) { dx = 0; dy = -1; dz = 0; dist = 1; }
  const nx = dx / dist, ny = dy / dist, nz = dz / dist;

  const maxD = l1 + l2 - 0.001;
  const minD = Math.abs(l1 - l2) + 0.001;
  const d = clamp(dist, minD, maxD);
  const a = clamp((l1 * l1 - l2 * l2 + d * d) / (2 * d), 0.001, l1);
  const h = Math.sqrt(Math.max(0, l1 * l1 - a * a));

  // Bend direction: forward (+Z). Perpendicular in the bend plane.
  let px = 0 - nx * (nz), py = 0 - ny * (nz), pz = 1 - nz * (nz);
  const plen = Math.hypot(px, py, pz);
  if (plen < 1e-4) { px = 0; py = 0; pz = 1; }
  else { px /= plen; py /= plen; pz /= plen; }

  const kx = hip.x + nx * a + px * h;
  const ky = hip.y + ny * a + py * h;
  const kz = hip.z + nz * a + pz * h;

  let tx = kx - hip.x, ty = ky - hip.y, tz = kz - hip.z;
  let tl = Math.hypot(tx, ty, tz) || 1; tx /= tl; ty /= tl; tz /= tl;

  let sx = _targetLocal.x - kx, sy = _targetLocal.y - ky, sz = _targetLocal.z - kz;
  let sl = Math.hypot(sx, sy, sz) || 1; sx /= sl; sy /= sl; sz /= sl;

  _thighQ.setFromUnitVectors(_from.set(0, -1, 0), _to.set(tx, ty, tz));
  thigh.quaternion.copy(_thighQ);

  _inv.copy(_thighQ).invert();
  _shinLocal.set(sx, sy, sz).applyQuaternion(_inv);
  _shinQ.setFromUnitVectors(_from.set(0, -1, 0), _shinLocal);
  shin.quaternion.copy(_shinQ);

  return true;
}
