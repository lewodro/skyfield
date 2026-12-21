import * as THREE from 'three';
import { FOG_GLSL } from './glsl.js';
import { clamp, mix, smoothstep } from './noise.js';

/*
 * The traveller: a small cloaked figure with a procedural cloth cape.
 * Built entirely from primitives plus one CPU-animated ribbon, so there are
 * no model downloads and the silhouette reads from a distance.
 */

const lin = (r, g, b) => new THREE.Color().setRGB(r, g, b);

function makeGlowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,250,235,1)');
  g.addColorStop(0.25, 'rgba(255,214,150,0.65)');
  g.addColorStop(0.6, 'rgba(255,170,90,0.18)');
  g.addColorStop(1, 'rgba(255,150,60,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.NoColorSpace;
  return texture;
}

function makeShadowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  g.addColorStop(0, 'rgba(0,0,0,0.82)');
  g.addColorStop(0.45, 'rgba(0,0,0,0.42)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

const CAPE_COLS = 7;
const CAPE_ROWS = 10;

function buildCape(shared) {
  const count = CAPE_COLS * CAPE_ROWS;
  const positions = new Float32Array(count * 3);
  const normals = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const ts = new Float32Array(count);
  const indices = [];

  const c0 = [0.10, 0.075, 0.26];
  const c1 = [0.44, 0.13, 0.27];
  const c2 = [0.94, 0.56, 0.24];
  for (let r = 0; r < CAPE_ROWS; r++) {
    const t = r / (CAPE_ROWS - 1);
    for (let c = 0; c < CAPE_COLS; c++) {
      const u = c / (CAPE_COLS - 1);
      const i = r * CAPE_COLS + c;
      ts[i] = t;
      let col;
      if (t < 0.45) {
        const k = t / 0.45;
        col = [mix(c0[0], c1[0], k), mix(c0[1], c1[1], k), mix(c0[2], c1[2], k)];
      } else {
        const k = (t - 0.45) / 0.55;
        col = [mix(c1[0], c2[0], k), mix(c1[1], c2[1], k), mix(c1[2], c2[2], k)];
      }
      // Slightly brighter down the centre folds.
      const fold = 0.86 + 0.22 * Math.sin(u * Math.PI * 3.0) * 0.5 + 0.14;
      colors[i * 3] = col[0] * fold;
      colors[i * 3 + 1] = col[1] * fold;
      colors[i * 3 + 2] = col[2] * fold;
    }
  }
  for (let r = 0; r < CAPE_ROWS - 1; r++) {
    for (let c = 0; c < CAPE_COLS - 1; c++) {
      const a = r * CAPE_COLS + c;
      const b = a + 1;
      const d = a + CAPE_COLS;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('aCapeColor', new THREE.BufferAttribute(colors, 3));
  geometry.setIndex(indices);

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uSunDir: shared.uSunDir,
      uSunColor: shared.uSunColor,
      uSunIntensity: shared.uSunIntensity,
      uAmbient: shared.uAmbient,
      uAmbientColor: shared.uAmbientColor,
      uFogColor: shared.uFogColor,
      uFogDensity: shared.uFogDensity
    },
    vertexShader: /* glsl */ `
      precision highp float;
      attribute vec3 aCapeColor;
      varying vec3 vNormal;
      varying vec3 vColor;
      varying vec3 vView;
      varying float vFog;
      varying float vT;
      ${FOG_GLSL}
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vNormal = normalize(mat3(modelMatrix) * normal);
        vColor = aCapeColor;
        vView = cameraPosition - world.xyz;
        vT = uv.x;
        vFog = skyfieldFog(length(vView));
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uSunIntensity, uAmbient;
      uniform vec3 uSunDir, uSunColor, uAmbientColor, uFogColor;
      varying vec3 vNormal;
      varying vec3 vColor;
      varying vec3 vView;
      varying float vFog;
      varying float vT;
      void main() {
        vec3 n = normalize(vNormal);
        if (!gl_FrontFacing) n = -n;
        vec3 viewDir = normalize(vView);
        float diff = max(dot(n, uSunDir), 0.0);
        float translucency = pow(max(dot(-viewDir, uSunDir), 0.0), 2.2);
        vec3 ambient = uAmbientColor * (uAmbient * 0.72);
        vec3 sun = uSunColor * uSunIntensity * (diff * 0.36 + translucency * 0.30 + 0.07);
        vec3 col = vColor * (ambient + sun);
        float rim = pow(1.0 - abs(dot(n, viewDir)), 2.5);
        col += uSunColor * rim * 0.16 * uSunIntensity * vColor;
        col += vColor * vT * vT * 0.18 * (0.4 + 0.6 * uAmbient);
        col = mix(col, uFogColor, vFog);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.DoubleSide,
    fog: false
  });
  // uv.x carries the row parameter for the tip glow.
  const uv = new Float32Array(count * 2);
  for (let i = 0; i < count; i++) uv[i * 2] = ts[i];
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  return { mesh, geometry, positions, normals };
}

export function createAvatar(scene, shared) {
  const group = new THREE.Group();
  group.name = 'traveller';
  scene.add(group);

  const body = new THREE.Group();
  group.add(body);

  const robeMat = new THREE.MeshLambertMaterial({ color: lin(0.72, 0.62, 0.48), side: THREE.DoubleSide });
  const tunicMat = new THREE.MeshLambertMaterial({ color: lin(0.10, 0.21, 0.30), side: THREE.DoubleSide });
  const hoodMat = new THREE.MeshLambertMaterial({ color: lin(0.12, 0.16, 0.36), side: THREE.DoubleSide });
  const skinMat = new THREE.MeshLambertMaterial({ color: lin(0.86, 0.68, 0.52) });
  const scarfMat = new THREE.MeshLambertMaterial({ color: lin(0.74, 0.22, 0.30) });
  const bootMat = new THREE.MeshLambertMaterial({ color: lin(0.10, 0.075, 0.06) });
  const goldMat = new THREE.MeshLambertMaterial({ color: lin(0.95, 0.68, 0.28), emissive: lin(0.16, 0.08, 0.01) });

  const underRobe = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.36, 0.98, 12, 2, true), robeMat);
  underRobe.position.y = 0.74;
  body.add(underRobe);

  const tunic = new THREE.Mesh(new THREE.CylinderGeometry(0.155, 0.27, 0.62, 12, 1, true), tunicMat);
  tunic.position.y = 0.99;
  body.add(tunic);

  const belt = new THREE.Mesh(new THREE.TorusGeometry(0.205, 0.022, 6, 16), goldMat);
  belt.rotation.x = Math.PI / 2;
  belt.position.y = 0.9;
  body.add(belt);

  const head = new THREE.Mesh(new THREE.SphereGeometry(0.155, 14, 12), skinMat);
  head.position.y = 1.5;
  body.add(head);

  const hood = new THREE.Mesh(new THREE.SphereGeometry(0.188, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.66), hoodMat);
  hood.position.set(0, 1.52, -0.018);
  hood.rotation.x = -0.32;
  body.add(hood);

  const hoodBack = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.34, 10, 1, true), hoodMat);
  hoodBack.position.set(0, 1.42, -0.13);
  hoodBack.rotation.x = -0.5;
  body.add(hoodBack);

  const scarf = new THREE.Mesh(new THREE.TorusGeometry(0.155, 0.048, 8, 18), scarfMat);
  scarf.rotation.x = Math.PI / 2;
  scarf.position.y = 1.34;
  body.add(scarf);

  const armPivots = [];
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.19, 1.28, 0.0);
    const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(0.048, 0.066, 0.5, 8, 1, true), tunicMat);
    sleeve.position.y = -0.25;
    pivot.add(sleeve);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), skinMat);
    hand.position.y = -0.53;
    pivot.add(hand);
    pivot.rotation.z = -side * 0.2;
    body.add(pivot);
    armPivots.push({ pivot, side });
  }

  const legPivots = [];
  for (const side of [-1, 1]) {
    const pivot = new THREE.Group();
    pivot.position.set(side * 0.105, 0.3, 0);
    const boot = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.064, 0.3, 7), bootMat);
    boot.position.y = -0.14;
    pivot.add(boot);
    body.add(pivot);
    legPivots.push({ pivot, side });
  }

  // Tiny star lantern on the back.
  const ember = new THREE.Mesh(new THREE.OctahedronGeometry(0.055, 0), new THREE.MeshBasicMaterial({ color: lin(2.4, 1.55, 0.62) }));
  ember.position.set(0, 1.22, -0.25);
  body.add(ember);

  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: makeGlowTexture(),
    color: lin(1.0, 0.72, 0.38),
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false
  }));
  glow.scale.set(0.72, 0.72, 1);
  glow.position.set(0, 1.22, -0.27);
  body.add(glow);

  const cape = buildCape(shared);
  body.add(cape.mesh);

  /* Soft contact shadow on the terrain, kept outside the flying group. */
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(1.9, 1.9),
    new THREE.MeshBasicMaterial({
      map: makeShadowTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.34,
      color: lin(0.02, 0.03, 0.02),
      fog: false
    })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.renderOrder = 4;
  scene.add(shadow);

  const restT = new Float32Array(CAPE_COLS * CAPE_ROWS);
  const restU = new Float32Array(CAPE_COLS * CAPE_ROWS);
  for (let r = 0; r < CAPE_ROWS; r++) {
    const t = r / (CAPE_ROWS - 1);
    for (let c = 0; c < CAPE_COLS; c++) {
      const u = c / (CAPE_COLS - 1);
      const i = r * CAPE_COLS + c;
      restT[i] = t;
      restU[i] = u;
    }
  }

  const anim = {
    fly: 0,
    speed: 0,
    bank: 0,
    armSpread: 0,
    capePhase: 0
  };

  function updateCape(time, state) {
    const positions = cape.positions;
    const normals = cape.normals;
    const speed = state.speed || 0;
    const fly = anim.fly;
    const speedNorm = clamp(speed / 17, 0, 1.25);
    const vertical = clamp((state.vy || 0) / 9, -1.2, 1.2);
    // Flare grows with flight and speed. Diving lifts the hem.
    const flare = fly * clamp(0.28 + speedNorm * 0.82 + Math.max(0, -vertical) * 0.25, 0, 1.35);
    const lift = fly * clamp(-vertical * 0.36, -0.2, 0.6);
    const walk = (1 - fly) * Math.min(1, speed / 4.5);

    for (let r = 0; r < CAPE_ROWS; r++) {
      const t = restT[r * CAPE_COLS];
      for (let c = 0; c < CAPE_COLS; c++) {
        const i = r * CAPE_COLS + c;
        const u = restU[i];
        const width = 0.62 * (0.80 + 0.46 * t + 0.14 * flare + 0.52 * flare * t);
        let x = (u - 0.5) * width;
        let y = 1.36 - t * 1.04 + flare * t * t * 0.58 + lift * t * t * 0.42;
        let z = -0.10 - t * (0.10 + flare * 1.42) - t * walk * 0.16;

        const wave = Math.sin(t * 5.4 - time * 5.0 + u * 2.6 + anim.capePhase)
          + 0.55 * Math.sin(time * 2.3 + u * 4.4 + t * 2.0 + anim.capePhase * 0.6);
        const amp = 0.035 + t * (0.055 + 0.06 * fly + 0.05 * speedNorm);
        z += wave * amp;
        x += Math.sin(t * 4.2 + time * 3.1 + u * 3.7) * 0.05 * t * (0.35 + flare + walk * 0.5);
        y += Math.cos(t * 4.8 - time * 4.2 + u * 2.2) * 0.025 * t * (0.4 + flare);
        // curl the hem when idle so it looks like cloth, not a board
        y += t * t * 0.03;

        positions[i * 3] = x;
        positions[i * 3 + 1] = y;
        positions[i * 3 + 2] = z;
      }
    }

    for (let r = 0; r < CAPE_ROWS; r++) {
      for (let c = 0; c < CAPE_COLS; c++) {
        const i = r * CAPE_COLS + c;
        const left = r * CAPE_COLS + Math.max(0, c - 1);
        const right = r * CAPE_COLS + Math.min(CAPE_COLS - 1, c + 1);
        const up = Math.max(0, r - 1) * CAPE_COLS + c;
        const down = Math.min(CAPE_ROWS - 1, r + 1) * CAPE_COLS + c;
        const ux = positions[right * 3] - positions[left * 3];
        const uy = positions[right * 3 + 1] - positions[left * 3 + 1];
        const uz = positions[right * 3 + 2] - positions[left * 3 + 2];
        const vx = positions[down * 3] - positions[up * 3];
        const vy = positions[down * 3 + 1] - positions[up * 3 + 1];
        const vz = positions[down * 3 + 2] - positions[up * 3 + 2];
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        const len = Math.hypot(nx, ny, nz) || 1;
        normals[i * 3] = nx / len;
        normals[i * 3 + 1] = ny / len;
        normals[i * 3 + 2] = nz / len;
      }
    }
    cape.geometry.attributes.position.needsUpdate = true;
    cape.geometry.attributes.normal.needsUpdate = true;
  }

  let smoothTilt = 0;
  let smoothBank = 0;
  let smoothBob = 0;

  /*
   * state: x,y,z (absolute), vx,vy,vz, yaw, flying (bool), grounded (bool),
   * speed, walkPhase, time, origin {x,z}, groundY, terrainY.
   */
  function update(state, dt) {
    const time = state.time;
    const flyTarget = state.flying ? 1 : 0;
    anim.fly += (flyTarget - anim.fly) * (1 - Math.exp(-4.5 * dt));
    const speed = Math.hypot(state.vx, state.vz);
    const speedNorm = clamp(speed / 8, 0, 1.4);

    group.position.set(state.x - state.origin.x, state.y, state.z - state.origin.z);
    group.rotation.y = state.yaw;

    // Lean into flight and turns.
    const targetTilt = state.flying
      ? clamp(speed * 0.022 + (state.vy < 0 ? -state.vy * 0.035 : 0.05), 0, 0.62) - clamp(state.vy * 0.018, 0, 0.22)
      : clamp(speedNorm * 0.07, 0, 0.1);
    smoothTilt += (targetTilt - smoothTilt) * (1 - Math.exp(-5.5 * dt));
    const targetBank = clamp((state.bank || 0), -0.45, 0.45);
    smoothBank += (targetBank - smoothBank) * (1 - Math.exp(-5 * dt));
    body.rotation.x = smoothTilt;
    body.rotation.z = smoothBank;

    // Walk bob and limb swing.
    const walk = (1 - anim.fly) * speedNorm;
    const bobTarget = state.grounded ? Math.abs(Math.sin(state.walkPhase)) * 0.055 * walk : 0;
    smoothBob += (bobTarget - smoothBob) * (1 - Math.exp(-14 * dt));
    body.position.y = smoothBob + Math.sin(time * 1.6) * 0.012;

    for (const { pivot, side } of legPivots) {
      const swing = Math.sin(state.walkPhase + (side > 0 ? Math.PI : 0)) * 0.62 * walk;
      const tuck = anim.fly * (0.25 + side * 0.08);
      pivot.rotation.x = swing * (1 - anim.fly) + tuck;
    }
    for (const { pivot, side } of armPivots) {
      const swing = Math.sin(state.walkPhase + (side > 0 ? 0 : Math.PI)) * 0.42 * walk;
      const spread = 0.2 + anim.fly * 1.02 + clamp(speedNorm, 0, 1) * 0.08 * anim.fly;
      pivot.rotation.z = -side * spread;
      pivot.rotation.x = swing * (1 - anim.fly) - anim.fly * 0.25 + Math.sin(time * 2.1 + side) * 0.03;
    }

    ember.rotation.y = time * 1.1;
    ember.position.y = 1.22 + Math.sin(time * 2.2) * 0.02;
    glow.position.y = ember.position.y;
    const pulse = 0.9 + 0.1 * Math.sin(time * 2.7);
    glow.scale.set(0.72 * pulse, 0.72 * pulse, 1);

    updateCape(time, state);

    // Contact shadow follows the terrain below the traveller.
    const altitude = Math.max(0, state.y - (state.groundY ?? state.y));
    const shadowAlpha = 0.36 * (1 - smoothstep(0, 13, altitude));
    shadow.material.opacity = shadowAlpha;
    shadow.visible = shadowAlpha > 0.01;
    if (shadow.visible) {
      const spread = 1 + Math.min(2.2, altitude * 0.075);
      shadow.position.set(state.x - state.origin.x, (state.groundY ?? state.y) + 0.06, state.z - state.origin.z);
      shadow.scale.set(spread, spread, 1);
    }
  }

  return { group, body, cape: cape.mesh, shadow, update };
}
