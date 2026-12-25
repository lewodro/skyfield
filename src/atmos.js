/*
 * The sensory atmosphere layer: wind streaks that answer your flight, a faint
 * ribbon of glide trails behind you at speed, sparse altitude wisps that make
 * height legible, and a soft dust "puff" when you touch down.
 *
 * Everything is additive and fog-aware and mirrors the point-cloud style of
 * motes.js / souls.js: positions live in ABSOLUTE world coordinates and every
 * shader subtracts shared.uOrigin, so origin rebasing (world.setOrigin) needs
 * no per-frame buffer work. Particle counts are fixed and drawn via
 * setDrawRange; nothing allocates in the hot path.
 *
 * ---------------------------------------------------------------------------
 *   createAtmos(scene, shared, env)
 *
 *   - scene   THREE.Scene
 *   - shared  the shared uniform bag (src/shared.js); read-only.
 *   - env     optional, defensive ({} is fine):
 *       env.seed         number  unused placeholder, kept for parity with souls
 *       env.getPlayer    () => state  fallback if update() is called with no arg
 *
 * ---------------------------------------------------------------------------
 * RETURNED API
 *   update(state, dt, pointScale, camera)
 *       state      the player object (p, not the snapshot): needs x,y,z,
 *                  vx,vy,vz, speed, grounded, flying, altitude, lastLanding,
 *                  impact. (The full player object has all of these.)
 *       dt         frame delta seconds
 *       pointScale pixel scale = post.height / (2 * tan(fov/2)), same value
 *                  motes.js and souls.js receive.
 *       camera     accepted for signature parity; the layer anchors to the
 *                  absolute state position instead, so camera may be null.
 *   setDetail(d)     0..1 — scales drawn particle counts (wind/wisps/ephemeral)
 *   dispose()        remove meshes and free GPU resources
 * ---------------------------------------------------------------------------
 */

import * as THREE from 'three';
import { clamp, mulberry32 } from './noise.js';
import { shared as defaultShared } from './shared.js';

const WIND_MAX = 340;       // wind streak particles (shader-driven, no CPU sim)
const WISP_MAX = 190;       // altitude wisps (shader-driven)
const EPHEMERAL_MAX = 280;  // glide trails + landing puffs (CPU sim, ring buffer)
const TRAIL_SPEED = 14;     // horizontal speed above which glide trails appear
const TRAIL_EMIT = 0.016;   // seconds between trail particles at full speed

function uniform(sharedObj, name, fallback) {
  if (sharedObj && sharedObj[name] && typeof sharedObj[name].value !== 'undefined') {
    return sharedObj[name];
  }
  return { value: fallback };
}

export function createAtmos(scene, shared = defaultShared, env = {}) {
  const sh = shared || defaultShared;
  const uOrigin = uniform(sh, 'uOrigin', new THREE.Vector2());
  const uFogDensity = uniform(sh, 'uFogDensity', 0.0019);
  const uAmbient = uniform(sh, 'uAmbient', 1.0);
  const uWind = uniform(sh, 'uWind', 1.0);
  const uWindDir = uniform(sh, 'uWindDir', new THREE.Vector2(0.86, 0.32));
  const uTime = { value: 0 }; // self-owned so a stubbed shared still animates

  const getPlayer = (typeof env.getPlayer === 'function') ? env.getPlayer : null;
  const rng = mulberry32(20261225);

  /* ---------------- shared scratch (no per-frame allocation) -------------- */
  const velVec = new THREE.Vector3();
  const center = new THREE.Vector3();
  let detail = 1;
  let windCount = WIND_MAX;
  let wispCount = WISP_MAX;
  let ephemeralCap = EPHEMERAL_MAX;
  let wasGrounded = true;   // start grounded so the first frame never puffs
  let trailAccum = 0;

  /* ------------------------------------------------------------------ */
  /* Wind streaks — shader-driven box around the player                  */
  /* ------------------------------------------------------------------ */

  const windPositions = new Float32Array(WIND_MAX * 3);
  const windPhases = new Float32Array(WIND_MAX);
  const windSizes = new Float32Array(WIND_MAX);
  for (let i = 0; i < WIND_MAX; i++) {
    windPositions[i * 3] = rng();
    windPositions[i * 3 + 1] = rng();
    windPositions[i * 3 + 2] = rng();
    windPhases[i] = rng() * Math.PI * 2;
    windSizes[i] = 0.35 + rng() * 0.55;
  }
  const windGeometry = new THREE.BufferGeometry();
  windGeometry.setAttribute('position', new THREE.BufferAttribute(windPositions, 3));
  windGeometry.setAttribute('aPhase', new THREE.BufferAttribute(windPhases, 1));
  windGeometry.setAttribute('aSize', new THREE.BufferAttribute(windSizes, 1));
  windGeometry.setDrawRange(0, windCount);
  windGeometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);

  const windUniforms = {
    uTime,
    uCenter: { value: new THREE.Vector3() },
    uOrigin,
    uPointScale: { value: 600 },
    uFogDensity,
    uAmbient,
    uWind,
    uWindDir,
    uVelocity: { value: new THREE.Vector3() },
    uSpeed: { value: 0 },
    uStreak: { value: 0 }
  };
  const windMaterial = new THREE.ShaderMaterial({
    uniforms: windUniforms,
    vertexShader: /* glsl */ `
      precision highp float;
      attribute float aPhase;
      attribute float aSize;
      uniform float uTime, uPointScale, uFogDensity, uSpeed, uWind;
      uniform vec3 uCenter, uVelocity;
      uniform vec2 uOrigin, uWindDir;
      varying float vFade;
      varying float vFog;
      varying vec2 vStreak;
      void main() {
        vec3 box = vec3(46.0, 30.0, 46.0);
        // Flow = the traveller's velocity plus the prevailing wind, so streaks
        // answer both your movement and the air. Drift the whole field against
        // it; wrap in the box.
        vec3 flow = uVelocity + vec3(uWindDir.x, 0.0, uWindDir.y) * (uWind * 2.6);
        vec3 d = flow * (uTime * (1.4 + uSpeed * 0.24) * (0.4 + 0.6 * uWind));
        vec3 q = mod(position * box - d, box) - box * 0.5;
        q.x += sin(uTime * 0.5 + aPhase) * 0.7;
        q.z += cos(uTime * 0.44 + aPhase * 1.7) * 0.7;
        q.y += sin(uTime * 0.7 + aPhase * 2.1) * 0.5;
        vec3 world = uCenter + q;
        vec3 render = world - vec3(uOrigin.x, 0.0, uOrigin.y);
        vec4 mv = viewMatrix * vec4(render, 1.0);
        float dist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(uPointScale * aSize / max(dist, 1.0), 1.0, 46.0);
        // Streak direction: project the flow direction into view space.
        vec3 vv = length(flow) > 0.001 ? normalize(flow) : vec3(0.0, 0.0, 1.0);
        vec4 vdir = viewMatrix * vec4(vv, 0.0);
        vStreak = normalize(vdir.xy + vec2(0.0001));
        float vis = 0.16 + 0.84 * smoothstep(1.5, 12.0, uSpeed);
        vFade = vis * smoothstep(0.6, 3.0, dist) * (1.0 - smoothstep(30.0, 50.0, dist));
        vFog = 1.0 - exp(-pow(uFogDensity * dist, 2.0));
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uAmbient, uStreak;
      varying float vFade;
      varying float vFog;
      varying vec2 vStreak;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        vec2 dir = normalize(vStreak);
        float along = dot(p, dir);
        float across = dot(p, vec2(-dir.y, dir.x));
        float ar = 1.0 + uStreak;             // elongate along the flow
        float rr2 = across * across * ar + (along * along) / ar;
        if (rr2 > 1.0) discard;
        float core = exp(-rr2 * 6.0);
        float halo = exp(-rr2 * 2.2) * 0.32;
        float energy = (core * 1.9 + halo) * vFade * (0.45 + 0.55 * uAmbient) * (1.0 - vFog * 0.5);
        vec3 col = mix(vec3(1.0, 0.95, 0.8), vec3(1.0, 1.0, 1.0), core * 0.6);
        gl_FragColor = vec4(col * energy, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false
  });
  const windPoints = new THREE.Points(windGeometry, windMaterial);
  windPoints.frustumCulled = false;
  windPoints.renderOrder = 37;

  /* ------------------------------------------------------------------ */
  /* Altitude wisps — thin, sparse, fade in with height                  */
  /* ------------------------------------------------------------------ */

  const wispPositions = new Float32Array(WISP_MAX * 3);
  const wispPhases = new Float32Array(WISP_MAX);
  const wispSizes = new Float32Array(WISP_MAX);
  for (let i = 0; i < WISP_MAX; i++) {
    wispPositions[i * 3] = rng();
    wispPositions[i * 3 + 1] = Math.pow(rng(), 0.6); // bias toward higher sky
    wispPositions[i * 3 + 2] = rng();
    wispPhases[i] = rng() * Math.PI * 2;
    wispSizes[i] = 0.5 + rng() * 0.8;
  }
  const wispGeometry = new THREE.BufferGeometry();
  wispGeometry.setAttribute('position', new THREE.BufferAttribute(wispPositions, 3));
  wispGeometry.setAttribute('aPhase', new THREE.BufferAttribute(wispPhases, 1));
  wispGeometry.setAttribute('aSize', new THREE.BufferAttribute(wispSizes, 1));
  wispGeometry.setDrawRange(0, wispCount);
  wispGeometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);

  const wispUniforms = {
    uTime,
    uCenter: { value: new THREE.Vector3() },
    uOrigin,
    uPointScale: { value: 600 },
    uFogDensity,
    uAmbient,
    uAltitude: { value: 0 }
  };
  const wispMaterial = new THREE.ShaderMaterial({
    uniforms: wispUniforms,
    vertexShader: /* glsl */ `
      precision highp float;
      attribute float aPhase;
      attribute float aSize;
      uniform float uTime, uPointScale, uFogDensity, uAltitude;
      uniform vec3 uCenter;
      uniform vec2 uOrigin;
      varying float vAlpha;
      varying float vFog;
      void main() {
        vec3 box = vec3(72.0, 58.0, 72.0);
        vec3 p = position * box - box * 0.5;
        p.x += sin(uTime * 0.13 + aPhase) * 5.0;
        p.z += cos(uTime * 0.11 + aPhase * 1.6) * 5.0;
        p.y += sin(uTime * 0.08 + aPhase * 2.3) * 2.0 + uTime * 0.04;
        p.y = mod(p.y + box.y * 0.5, box.y) - box.y * 0.5;
        vec3 world = uCenter + p + vec3(0.0, box.y * 0.12, 0.0);
        vec3 render = world - vec3(uOrigin.x, 0.0, uOrigin.y);
        vec4 mv = viewMatrix * vec4(render, 1.0);
        float dist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(uPointScale * aSize / max(dist, 1.0), 0.5, 16.0);
        float alt = smoothstep(1.0, 36.0, uAltitude);
        float twinkle = 0.5 + 0.5 * sin(uTime * 0.7 + aPhase * 5.0);
        vAlpha = twinkle * (0.16 + 0.84 * alt) * smoothstep(0.7, 3.0, dist) * (1.0 - smoothstep(26.0, 48.0, dist));
        vFog = 1.0 - exp(-pow(uFogDensity * dist, 2.0));
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uAmbient;
      varying float vAlpha;
      varying float vFog;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(p, p);
        if (r2 > 1.0) discard;
        float glow = exp(-r2 * 6.0) * (1.0 - r2);
        vec3 col = mix(vec3(0.74, 0.84, 0.94), vec3(1.0, 0.95, 0.8), uAmbient * 0.4);
        gl_FragColor = vec4(col * glow * vAlpha * (1.0 - vFog * 0.5), 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false
  });
  const wispPoints = new THREE.Points(wispGeometry, wispMaterial);
  wispPoints.frustumCulled = false;
  wispPoints.renderOrder = 36;

  /* ------------------------------------------------------------------ */
  /* Ephemeral: glide trails (cool) + landing puffs (warm) — CPU ring    */
  /* ------------------------------------------------------------------ */

  const epPositions = new Float32Array(EPHEMERAL_MAX * 3);
  const epAlphas = new Float32Array(EPHEMERAL_MAX);
  const epSizes = new Float32Array(EPHEMERAL_MAX);
  const epTints = new Float32Array(EPHEMERAL_MAX);

  const epGeometry = new THREE.BufferGeometry();
  epGeometry.setAttribute('position', new THREE.BufferAttribute(epPositions, 3));
  epGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(epAlphas, 1));
  epGeometry.setAttribute('aSize', new THREE.BufferAttribute(epSizes, 1));
  epGeometry.setAttribute('aTint', new THREE.BufferAttribute(epTints, 1));
  epGeometry.setDrawRange(0, 0);
  epGeometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);

  const epMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uPointScale: { value: 600 },
      uOrigin,
      uFogDensity,
      uAmbient
    },
    vertexShader: /* glsl */ `
      precision highp float;
      attribute float aAlpha;
      attribute float aSize;
      attribute float aTint;
      uniform float uPointScale, uFogDensity;
      uniform vec2 uOrigin;
      varying float vAlpha;
      varying float vTint;
      varying float vFog;
      void main() {
        vec3 render = position - vec3(uOrigin.x, 0.0, uOrigin.y);
        vec4 mv = viewMatrix * vec4(render, 1.0);
        float dist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(uPointScale * aSize / max(dist, 1.0), 0.4, 90.0);
        vAlpha = aAlpha * (1.0 - exp(-pow(uFogDensity * dist, 2.0)) * 0.55);
        vFog = 1.0 - exp(-pow(uFogDensity * dist, 2.0));
        vTint = aTint;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uAmbient;
      varying float vAlpha;
      varying float vTint;
      varying float vFog;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(p, p);
        if (r2 > 1.0) discard;
        float glow = exp(-r2 * 5.0) * (1.0 - smoothstep(0.6, 1.0, sqrt(r2)));
        vec3 cool = vec3(0.60, 0.80, 1.0);
        vec3 warm = vec3(1.0, 0.78, 0.45);
        vec3 col = mix(cool, warm, vTint);
        gl_FragColor = vec4(col * glow * vAlpha * (0.5 + 0.5 * uAmbient) * (1.0 - vFog * 0.45), 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false
  });
  const epPoints = new THREE.Points(epGeometry, epMaterial);
  epPoints.frustumCulled = false;
  epPoints.renderOrder = 44;

  // Preallocated particle slots: no object allocation in the hot path.
  const pool = [];
  for (let i = 0; i < EPHEMERAL_MAX; i++) {
    pool.push({ alive: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 1, size: 0.2, tint: 0 });
  }
  let cursor = 0;

  function takeSlot() {
    const p = pool[cursor];
    cursor = (cursor + 1) % ephemeralCap;
    return p;
  }

  function emitTrail(px, py, pz, vx, vy, vz, speed) {
    const inv = 1 / (speed || 1);
    const ux = vx * inv, uy = vy * inv, uz = vz * inv;
    const back = 0.4 + Math.random() * 0.5;
    const p = takeSlot();
    p.alive = true;
    p.x = px - ux * back + (Math.random() - 0.5) * 0.5;
    p.y = py - uy * back + (Math.random() - 0.5) * 0.35;
    p.z = pz - uz * back + (Math.random() - 0.5) * 0.5;
    p.vx = -vx * (0.10 + Math.random() * 0.08) + (Math.random() - 0.5) * 0.6;
    p.vy = -vy * 0.10 + (Math.random() - 0.5) * 0.4;
    p.vz = -vz * (0.10 + Math.random() * 0.08) + (Math.random() - 0.5) * 0.6;
    p.maxLife = p.life = 0.5 + Math.random() * 0.45;
    p.size = 0.12 + Math.random() * 0.16;
    p.tint = Math.random() * 0.25; // mostly cool, a hint of warmth
  }

  function spawnPuff(px, py, pz, count) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = 0.3 + Math.random() * 1.1;
      const up = 0.4 + Math.random() * 1.3;
      const p = takeSlot();
      p.alive = true;
      p.x = px + Math.cos(a) * r;
      p.y = py + 0.2 + Math.random() * 0.3;
      p.z = pz + Math.sin(a) * r;
      p.vx = Math.cos(a) * (0.4 + Math.random() * 0.9);
      p.vy = up;
      p.vz = Math.sin(a) * (0.4 + Math.random() * 0.9);
      p.maxLife = p.life = 0.7 + Math.random() * 0.7;
      p.size = 0.14 + Math.random() * 0.22;
      p.tint = 0.72 + Math.random() * 0.28; // warm dust
    }
  }

  function updateEphemeral(dt) {
    for (let i = 0; i < EPHEMERAL_MAX; i++) {
      const p = pool[i];
      if (!p.alive) continue;
      p.life -= dt;
      if (p.life <= 0) { p.alive = false; continue; }
      p.vy -= 0.9 * dt;               // dust settles; trails barely rise
      const drag = Math.exp(-2.4 * dt);
      p.vx *= drag;
      p.vz *= drag;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
    }
  }

  function writeEphemeral() {
    let count = 0;
    for (let i = 0; i < EPHEMERAL_MAX; i++) {
      const p = pool[i];
      if (!p.alive) continue;
      const o = count * 3;
      epPositions[o] = p.x;
      epPositions[o + 1] = p.y;
      epPositions[o + 2] = p.z;
      const t = Math.max(0, p.life / p.maxLife);
      epAlphas[count] = t * t;
      epSizes[count] = p.size * (0.55 + t * 0.65);
      epTints[count] = p.tint;
      count++;
      if (count >= EPHEMERAL_MAX) break;
    }
    epGeometry.attributes.position.needsUpdate = true;
    epGeometry.attributes.aAlpha.needsUpdate = true;
    epGeometry.attributes.aSize.needsUpdate = true;
    epGeometry.attributes.aTint.needsUpdate = true;
    epGeometry.setDrawRange(0, count);
  }

  /* ------------------------------------------------------------------ */
  /* Public API                                                          */
  /* ------------------------------------------------------------------ */

  function update(state, dt, pointScale, camera) {
    state = state || {};
    dt = clamp(Number(dt) || 0, 0, 0.1);
    void camera; // accepted for signature parity; we anchor to state.position

    const px = state.x || 0;
    const py = state.y || 0;
    const pz = state.z || 0;
    const vx = state.vx || 0;
    const vy = state.vy || 0;
    const vz = state.vz || 0;
    const speed = state.speed || Math.hypot(vx, vy, vz);
    const flying = !!state.flying;
    const grounded = !!state.grounded;
    const altitude = clamp(state.altitude || 0, 0, 400);
    const ps = pointScale || 600;

    uTime.value = Number.isFinite(state.time) ? state.time : uTime.value;

    const sp = speed || 1;
    velVec.set(vx / sp, vy / sp, vz / sp);
    center.set(px, py, pz);

    windUniforms.uCenter.value.copy(center);
    windUniforms.uPointScale.value = ps * 0.9;
    windUniforms.uVelocity.value.copy(velVec);
    windUniforms.uSpeed.value = speed;
    windUniforms.uStreak.value = clamp((speed - 5) * 0.05, 0, 1.7);
    windPoints.visible = windCount > 0;

    wispUniforms.uCenter.value.copy(center);
    wispUniforms.uPointScale.value = ps * 0.8;
    wispUniforms.uAltitude.value = altitude;
    wispPoints.visible = wispCount > 0;

    epMaterial.uniforms.uPointScale.value = ps * 0.75;

    // Landing puff on the grounded rising edge.
    if (grounded && !wasGrounded) {
      const strength = clamp(state.lastLanding || state.impact || 0.5, 0.2, 1);
      spawnPuff(px, py, pz, Math.round(8 + strength * 22));
    }
    wasGrounded = grounded;

    // Glide trails only above the speed threshold, denser the faster you go.
    if (flying && speed > TRAIL_SPEED) {
      trailAccum += dt;
      const gap = TRAIL_EMIT * (1.0 + (1.0 - clamp(speed / 28, 0, 1)) * 2.0);
      if (trailAccum >= gap) {
        trailAccum = 0;
        emitTrail(px, py, pz, vx, vy, vz, speed);
      }
    }

    updateEphemeral(dt);
    writeEphemeral();
  }

  function setDetail(d) {
    detail = clamp(Number(d), 0, 1);
    windCount = Math.max(0, Math.round(WIND_MAX * detail));
    wispCount = Math.max(0, Math.round(WISP_MAX * detail));
    ephemeralCap = Math.max(1, Math.round(EPHEMERAL_MAX * Math.max(detail, 0.25)));
    windGeometry.setDrawRange(0, windCount);
    wispGeometry.setDrawRange(0, wispCount);
  }

  function dispose() {
    const free = (obj) => {
      if (!obj) return;
      if (scene && typeof scene.remove === 'function') scene.remove(obj);
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) obj.material.dispose();
    };
    free(windPoints);
    free(wispPoints);
    free(epPoints);
    for (const p of pool) p.alive = false;
  }

  function add(obj) {
    if (scene && typeof scene.add === 'function') scene.add(obj);
  }
  add(windPoints);
  add(wispPoints);
  add(epPoints);

  return { update, setDetail, dispose };
}
