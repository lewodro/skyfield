import * as THREE from 'three';
import { FOG_GLSL } from './glsl.js';
import { clamp } from './noise.js';

/*
 * Physical cloth cape sized for the KayKit traveller (group-local metres,
 * feet at y=0). Verlet/PBD grid pinned across the shoulders, driven by the
 * same shared field wind as the grass plus the player's apparent velocity.
 *
 * The hem carries a bright trim whose glow scales with the number of
 * connected souls (env.souls) — progression you can see on the character.
 */
export function createCape(shared, opts = {}) {
  const cols = opts.cols ?? 10;
  const rows = opts.rows ?? 16;
  const count = cols * rows;

  const topY = opts.topY ?? 0.90;
  const bottomY = opts.bottomY ?? 0.12;
  const topZ = opts.topZ ?? -0.14;
  const topHalf = opts.topHalfWidth ?? 0.22;
  const bottomHalf = opts.bottomHalfWidth ?? 0.42;
  const torsoY0 = opts.torsoY0 ?? 0.24;
  const torsoY1 = opts.torsoY1 ?? 0.98;
  const torsoR = opts.torsoR ?? 0.19;

  const rest = new Float32Array(count * 3);
  for (let r = 0; r < rows; r++) {
    const t = r / (rows - 1);
    for (let c = 0; c < cols; c++) {
      const u = c / (cols - 1);
      const i = (r * cols + c) * 3;
      const half = topHalf + (bottomHalf - topHalf) * t;
      rest[i] = (u - 0.5) * 2 * half;
      rest[i + 1] = topY + (bottomY - topY) * t;
      rest[i + 2] = topZ - t * 0.05;
    }
  }

  const pos = new Float32Array(rest);
  const prev = new Float32Array(rest);
  const solved = new Float32Array(rest);
  const pinned = new Uint8Array(count);
  for (let c = 0; c < cols; c++) pinned[c] = 1;

  // Constraints: [a, b, restLength, stiffness]
  const constraints = [];
  const add = (a, b, stiff) => {
    const dx = rest[a * 3] - rest[b * 3];
    const dy = rest[a * 3 + 1] - rest[b * 3 + 1];
    const dz = rest[a * 3 + 2] - rest[b * 3 + 2];
    constraints.push(a, b, Math.hypot(dx, dy, dz), stiff);
  };
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const i = r * cols + c;
      if (c < cols - 1) add(i, i + 1, 1.0);
      if (r < rows - 1) add(i, i + cols, 1.0);
      if (c < cols - 1 && r < rows - 1) { add(i, i + cols + 1, 0.5); add(i + 1, i + cols, 0.5); }
      if (r < rows - 2) add(i, i + 2 * cols, 0.32);
      if (c < cols - 2) add(i, i + 2, 0.32);
    }
  }
  const cArr = new Float32Array(constraints);

  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(count * 3), 3));
  const uv = new Float32Array(count * 2);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const i = r * cols + c;
    uv[i * 2] = c / (cols - 1);
    uv[i * 2 + 1] = r / (rows - 1);
  }
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  const indices = [];
  for (let r = 0; r < rows - 1; r++) {
    for (let c = 0; c < cols - 1; c++) {
      const a = r * cols + c;
      const b = a + 1;
      const d = a + cols;
      const e = d + 1;
      indices.push(a, d, b, b, d, e);
    }
  }
  geometry.setIndex(indices);

  const uSoulGlow = { value: 0 };
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uTime: shared.uTime,
      uSunDir: shared.uSunDir,
      uSunColor: shared.uSunColor,
      uSunIntensity: shared.uSunIntensity,
      uAmbient: shared.uAmbient,
      uAmbientColor: shared.uAmbientColor,
      uFogColor: shared.uFogColor,
      uFogDensity: shared.uFogDensity,
      uSoulGlow
    },
    vertexShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vView;
      varying float vFog;
      ${FOG_GLSL}
      void main() {
        vUv = uv;
        vec4 world = modelMatrix * vec4(position, 1.0);
        vNormal = normalize(mat3(modelMatrix) * normal);
        vView = cameraPosition - world.xyz;
        vFog = skyfieldFog(length(vView));
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uSunIntensity, uAmbient, uSoulGlow;
      uniform vec3 uSunDir, uSunColor, uAmbientColor, uFogColor;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vView;
      varying float vFog;
      void main() {
        vec3 n = normalize(vNormal);
        if (!gl_FrontFacing) n = -n;
        vec3 viewDir = normalize(vView);
        vec3 c0 = vec3(0.10, 0.075, 0.26);
        vec3 c1 = vec3(0.44, 0.13, 0.27);
        vec3 c2 = vec3(0.94, 0.56, 0.24);
        float t = clamp(vUv.y, 0.0, 1.0);
        vec3 base = t < 0.5 ? mix(c0, c1, t * 2.0) : mix(c1, c2, (t - 0.5) * 2.0);
        base *= 0.86 + 0.14 * sin(vUv.x * 18.0 + vUv.y * 9.0);
        float diff = max(dot(n, uSunDir), 0.0);
        float transl = pow(max(dot(-viewDir, uSunDir), 0.0), 2.2);
        vec3 ambient = uAmbientColor * (uAmbient * 0.72);
        vec3 sun = uSunColor * uSunIntensity * (diff * 0.38 + transl * 0.32 + 0.08);
        vec3 col = base * (ambient + sun);
        float rim = pow(1.0 - abs(dot(n, viewDir)), 2.5);
        col += uSunColor * rim * 0.14 * uSunIntensity * base;
        float trim = smoothstep(0.84, 0.985, vUv.y);
        col += vec3(1.0, 0.80, 0.46) * trim * (0.14 + uSoulGlow * 2.6);
        col = mix(col, uFogColor, vFog);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.DoubleSide,
    fog: false
  });

  const mesh = new THREE.Mesh(geometry, material);
  mesh.frustumCulled = false;
  mesh.renderOrder = 3;

  const gravity = 7.5;
  const drag = 2.4;

  function update(dt, env = {}) {
    dt = clamp(dt, 0, 0.033);
    const time = env.time ?? 0;
    const yaw = env.yaw ?? 0;
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);

    // Shared wind (world) minus player velocity = apparent wind in group-local.
    const airspeed = Math.hypot(env.vx ?? 0, env.vy ?? 0, env.vz ?? 0);
    const windMag = (shared.uWind ? shared.uWind.value : 1) * (2.2 + airspeed * 0.08);
    const wdx = shared.uWindDir ? shared.uWindDir.value.x : 0.86;
    const wdz = shared.uWindDir ? shared.uWindDir.value.y : 0.32;
    const wl = Math.hypot(wdx, wdz) || 1;
    const bank = env.bank ?? 0;
    const boost = env.boost ?? 0;
    const relWorldX = (wdx / wl) * windMag - (env.vx ?? 0) + bank * 2.4;
    const relWorldZ = (wdz / wl) * windMag - (env.vz ?? 0);
    const relWorldY = -(env.vy ?? 0) - boost * 3.2;
    const windLocalX = cosY * relWorldX - sinY * relWorldZ;
    const windLocalZ = sinY * relWorldX + cosY * relWorldZ;
    const windLocalY = relWorldY;

    const dt2 = dt * dt;
    const damp = 0.985;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      if (pinned[i]) {
        pos[i3] = rest[i3];
        pos[i3 + 1] = rest[i3 + 1];
        pos[i3 + 2] = rest[i3 + 2];
        prev[i3] = pos[i3];
        prev[i3 + 1] = pos[i3 + 1];
        prev[i3 + 2] = pos[i3 + 2];
        continue;
      }
      const vx = (pos[i3] - prev[i3]) * damp;
      const vy = (pos[i3 + 1] - prev[i3 + 1]) * damp;
      const vz = (pos[i3 + 2] - prev[i3 + 2]) * damp;
      prev[i3] = pos[i3];
      prev[i3 + 1] = pos[i3 + 1];
      prev[i3 + 2] = pos[i3 + 2];

      const ax = drag * (windLocalX - vx / Math.max(dt, 1e-3)) * 0.25 + Math.sin(time * 2.3 + i * 0.7) * 0.5;
      const ay = -gravity + drag * (windLocalY - vy / Math.max(dt, 1e-3)) * 0.25;
      const az = drag * (windLocalZ - vz / Math.max(dt, 1e-3)) * 0.25 + Math.cos(time * 1.9 + i * 0.6) * 0.5;

      pos[i3] += vx + ax * dt2;
      pos[i3 + 1] += vy + ay * dt2;
      pos[i3 + 2] += vz + az * dt2;
    }

    // Constraint solve.
    for (let iter = 0; iter < 4; iter++) {
      for (let k = 0; k < cArr.length; k += 4) {
        const a = cArr[k];
        const b = cArr[k + 1];
        const len = cArr[k + 2];
        const stiff = cArr[k + 3];
        const a3 = a * 3;
        const b3 = b * 3;
        const dx = pos[b3] - pos[a3];
        const dy = pos[b3 + 1] - pos[a3 + 1];
        const dz = pos[b3 + 2] - pos[a3 + 2];
        const dist = Math.hypot(dx, dy, dz) || 1e-5;
        const diff = ((dist - len) / dist) * 0.5 * stiff;
        const ox = dx * diff;
        const oy = dy * diff;
        const oz = dz * diff;
        if (!pinned[a]) { pos[a3] += ox; pos[a3 + 1] += oy; pos[a3 + 2] += oz; }
        if (!pinned[b]) { pos[b3] -= ox; pos[b3 + 1] -= oy; pos[b3 + 2] -= oz; }
      }
    }

    // Keep the cloth behind the torso (simple capsule push) + above ground.
    for (let i = 0; i < count; i++) {
      if (pinned[i]) continue;
      const i3 = i * 3;
      const x = pos[i3];
      const y = pos[i3 + 1];
      let z = pos[i3 + 2];
      if (y > torsoY0 && y < torsoY1) {
        const r = torsoR;
        const d2 = x * x + z * z;
        if (d2 < r * r) {
          const d = Math.sqrt(d2) || 1e-4;
          const push = r - d;
          pos[i3] += (x / d) * push;
          z += (z / d) * push;
          if (z > -0.02) z = -r;
          pos[i3 + 2] = z;
        }
      }
      if (pos[i3 + 1] < 0.03) pos[i3 + 1] = 0.03;
    }

    // Normals from the grid.
    const normals = geometry.attributes.normal.array;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = (r * cols + c) * 3;
        const cL = Math.max(0, c - 1);
        const cR = Math.min(cols - 1, c + 1);
        const rU = Math.max(0, r - 1);
        const rD = Math.min(rows - 1, r + 1);
        const ix1 = (r * cols + cL) * 3;
        const ix2 = (r * cols + cR) * 3;
        const iy1 = (rU * cols + c) * 3;
        const iy2 = (rD * cols + c) * 3;
        const ux = pos[ix2] - pos[ix1];
        const uy = pos[ix2 + 1] - pos[ix1 + 1];
        const uz = pos[ix2 + 2] - pos[ix1 + 2];
        const vx = pos[iy2] - pos[iy1];
        const vy = pos[iy2 + 1] - pos[iy1 + 1];
        const vz = pos[iy2 + 2] - pos[iy1 + 2];
        let nx = uy * vz - uz * vy;
        let ny = uz * vx - ux * vz;
        let nz = ux * vy - uy * vx;
        const l = Math.hypot(nx, ny, nz) || 1;
        normals[i] = nx / l;
        normals[i + 1] = ny / l;
        normals[i + 2] = nz / l;
      }
    }

    geometry.attributes.position.needsUpdate = true;
    geometry.attributes.normal.needsUpdate = true;

    // Hem glow from connected souls.
    const souls = env.souls ?? 0;
    uSoulGlow.value = clamp(souls / 5, 0, 1.4);
  }

  return { mesh, update };
}
