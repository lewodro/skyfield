import * as THREE from 'three';
import { clamp, mulberry32 } from './noise.js';
import { shared as defaultShared } from './shared.js';

/*
 * Weather effects that ride on top of the mood blend:
 *   - a GPU rain curtain that follows the camera (slanted, distance-faded streaks)
 *   - soft fireflies hovering near the grass at dusk and night
 *   - sheet lightning with a jagged bolt, HDR flash pulses and delayed thunder
 *
 * All of it is procedural and quality-scaled; nothing is uploaded or stored.
 */

const RAIN_CAPACITY = 2400;
const FIREFLY_CAPACITY = 140;
const RAIN_COUNTS = { minimal: 260, low: 900, medium: 1700, high: RAIN_CAPACITY };
const FIREFLY_COUNTS = { minimal: 28, low: 56, medium: 100, high: FIREFLY_CAPACITY };
const RAIN_BOX = { x: 48, y: 32, z: 48 };

export function createWeather(scene, terrain, shared = defaultShared, options = {}) {
  const group = new THREE.Group();
  group.name = 'weather';
  scene.add(group);
  const onThunder = typeof options.onThunder === 'function' ? options.onThunder : null;
  const rng = mulberry32(20261222);

  /* ------------------------------------------------------------------ */
  /* Rain                                                               */
  /* ------------------------------------------------------------------ */

  const rainPositions = new Float32Array(RAIN_CAPACITY * 3);
  const rainSpeeds = new Float32Array(RAIN_CAPACITY);
  const rainSizes = new Float32Array(RAIN_CAPACITY);
  for (let i = 0; i < RAIN_CAPACITY; i++) {
    rainPositions[i * 3] = rng();
    rainPositions[i * 3 + 1] = rng();
    rainPositions[i * 3 + 2] = rng();
    rainSpeeds[i] = 17 + rng() * 13;
    rainSizes[i] = 0.3 + rng() * 0.36;
  }
  const rainGeometry = new THREE.BufferGeometry();
  rainGeometry.setAttribute('position', new THREE.BufferAttribute(rainPositions, 3));
  rainGeometry.setAttribute('aSpeed', new THREE.BufferAttribute(rainSpeeds, 1));
  rainGeometry.setAttribute('aSize', new THREE.BufferAttribute(rainSizes, 1));
  rainGeometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  const rainUniforms = {
    uTime: shared.uTime,
    uRain: { value: 0 },
    uPointScale: { value: 600 },
    uCenter: { value: new THREE.Vector3() },
    uOrigin: shared.uOrigin
  };
  const rainMaterial = new THREE.ShaderMaterial({
    uniforms: rainUniforms,
    vertexShader: /* glsl */ `
      precision highp float;
      attribute float aSpeed;
      attribute float aSize;
      uniform float uTime, uRain, uPointScale;
      uniform vec3 uCenter;
      uniform vec2 uOrigin;
      varying float vFade;
      void main() {
        vec3 box = vec3(${RAIN_BOX.x.toFixed(1)}, ${RAIN_BOX.y.toFixed(1)}, ${RAIN_BOX.z.toFixed(1)});
        float fall = mod(position.y * box.y + uTime * aSpeed, box.y);
        vec3 p;
        p.x = mod(position.x * box.x + uTime * 4.2 + fall * 0.22, box.x);
        p.z = mod(position.z * box.z + uTime * 1.7, box.z);
        p.y = box.y - fall;
        vec3 world = uCenter + p - vec3(box.x * 0.5, box.y * 0.64, box.z * 0.5);
        vec3 render = world - vec3(uOrigin.x, 0.0, uOrigin.y);
        vec4 mv = viewMatrix * vec4(render, 1.0);
        float dist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(uPointScale * aSize / max(dist, 1.0), 1.5, 26.0);
        vFade = uRain * smoothstep(0.5, 2.2, dist) * (1.0 - smoothstep(24.0, 44.0, dist));
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying float vFade;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float streak = (1.0 - smoothstep(0.0, 0.2, abs(p.x))) * (1.0 - smoothstep(0.5, 1.0, abs(p.y)));
        float alpha = streak * vFade * 0.62;
        if (alpha < 0.004) discard;
        gl_FragColor = vec4(vec3(0.74, 0.84, 0.98) * alpha, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false
  });
  const rainPoints = new THREE.Points(rainGeometry, rainMaterial);
  rainPoints.frustumCulled = false;
  rainPoints.renderOrder = 43;
  rainPoints.visible = false;
  group.add(rainPoints);
  let rainCount = RAIN_COUNTS.medium;
  rainGeometry.setDrawRange(0, rainCount);

  /* ------------------------------------------------------------------ */
  /* Fireflies                                                          */
  /* ------------------------------------------------------------------ */

  const fireflyPositions = new Float32Array(FIREFLY_CAPACITY * 3);
  const fireflyPhases = new Float32Array(FIREFLY_CAPACITY);
  const fireflySizes = new Float32Array(FIREFLY_CAPACITY);
  for (let i = 0; i < FIREFLY_CAPACITY; i++) {
    fireflyPhases[i] = rng() * Math.PI * 2;
    fireflySizes[i] = 0.15 + rng() * 0.15;
  }
  const fireflyGeometry = new THREE.BufferGeometry();
  fireflyGeometry.setAttribute('position', new THREE.BufferAttribute(fireflyPositions, 3));
  fireflyGeometry.setAttribute('aPhase', new THREE.BufferAttribute(fireflyPhases, 1));
  fireflyGeometry.setAttribute('aSize', new THREE.BufferAttribute(fireflySizes, 1));
  fireflyGeometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  const fireflyUniforms = {
    uTime: shared.uTime,
    uFireflies: { value: 0 },
    uPointScale: { value: 600 },
    uOrigin: shared.uOrigin
  };
  const fireflyMaterial = new THREE.ShaderMaterial({
    uniforms: fireflyUniforms,
    vertexShader: /* glsl */ `
      precision highp float;
      attribute float aPhase;
      attribute float aSize;
      uniform float uTime, uFireflies, uPointScale;
      uniform vec2 uOrigin;
      varying float vGlow;
      void main() {
        float t = uTime;
        vec3 pos = position;
        pos.x += sin(t * 0.46 + aPhase) * 1.1 + sin(t * 0.17 + aPhase * 2.3) * 0.7;
        pos.z += cos(t * 0.39 + aPhase * 1.7) * 1.1 + cos(t * 0.21 + aPhase * 0.7) * 0.6;
        pos.y += sin(t * 0.83 + aPhase * 2.1) * 0.38 + sin(t * 1.7 + aPhase) * 0.09;
        vec3 render = pos - vec3(uOrigin.x, 0.0, uOrigin.y);
        vec4 mv = viewMatrix * vec4(render, 1.0);
        float dist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(uPointScale * aSize / max(dist, 1.0), 1.5, 26.0);
        float blink = pow(max(0.0, sin(t * (0.7 + fract(aPhase * 3.17) * 0.8) + aPhase * 5.0)), 3.0);
        vGlow = uFireflies * (0.08 + 0.92 * blink) * smoothstep(0.8, 3.0, dist) * (1.0 - smoothstep(30.0, 46.0, dist));
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying float vGlow;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(p, p);
        if (r2 > 1.0) discard;
        float r = sqrt(r2);
        float core = exp(-r2 * 18.0);
        float halo = exp(-r2 * 4.2) * 0.32;
        float fade = 1.0 - smoothstep(0.72, 1.0, r);
        float energy = (core * 2.0 + halo) * fade * vGlow;
        vec3 col = mix(vec3(0.8, 1.0, 0.32), vec3(1.0, 0.95, 0.58), core);
        gl_FragColor = vec4(col * energy * 1.6, 1.0);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false
  });
  const fireflyPoints = new THREE.Points(fireflyGeometry, fireflyMaterial);
  fireflyPoints.frustumCulled = false;
  fireflyPoints.renderOrder = 39;
  fireflyPoints.visible = false;
  group.add(fireflyPoints);
  let fireflyCount = FIREFLY_COUNTS.medium;
  fireflyGeometry.setDrawRange(0, fireflyCount);

  let fireflyX = null;
  let fireflyZ = null;
  function seedFireflies(px, pz) {
    fireflyX = px;
    fireflyZ = pz;
    for (let i = 0; i < FIREFLY_CAPACITY; i++) {
      const angle = rng() * Math.PI * 2;
      const radius = 2.5 + Math.sqrt(rng()) * 27;
      const x = px + Math.cos(angle) * radius;
      const z = pz + Math.sin(angle) * radius;
      const ground = terrain.heightAt(x, z);
      fireflyPositions[i * 3] = x;
      fireflyPositions[i * 3 + 1] = ground + 0.6 + rng() * 2.3;
      fireflyPositions[i * 3 + 2] = z;
      fireflyPhases[i] = rng() * Math.PI * 2;
    }
    fireflyGeometry.attributes.position.needsUpdate = true;
    fireflyGeometry.attributes.aPhase.needsUpdate = true;
  }

  /* ------------------------------------------------------------------ */
  /* Lightning                                                          */
  /* ------------------------------------------------------------------ */

  const boltMaterial = new THREE.LineBasicMaterial({
    color: new THREE.Color(1.8, 1.95, 2.5),
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    fog: false
  });
  const bolt = new THREE.LineSegments(new THREE.BufferGeometry(), boltMaterial);
  bolt.frustumCulled = false;
  bolt.visible = false;
  bolt.renderOrder = 25;
  group.add(bolt);

  const forward = new THREE.Vector3();
  let flash = 0;
  let strikeAge = -1;
  let pulses = [];
  let strikes = 0;
  let lastStrikeAt = -1;

  function strike(cameraAbs, camera, opts = {}) {
    camera.getWorldDirection(forward);
    let fx = forward.x;
    let fz = forward.z;
    const fl = Math.hypot(fx, fz) || 1;
    fx /= fl;
    fz /= fl;
    const turn = (Math.random() * 2 - 1) * 1.05;
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    const dx = fx * cos - fz * sin;
    const dz = fx * sin + fz * cos;
    const distance = opts.distance ?? 210 + Math.random() * 110;
    const bx = cameraAbs.x + dx * distance;
    const bz = cameraAbs.z + dz * distance;
    const ground = terrain.heightAt(bx, bz);
    const bottom = Math.max(ground + 2, cameraAbs.y - 60);
    const top = Math.max(bottom + 100 + Math.random() * 40, cameraAbs.y + 115);
    const height = top - bottom;
    const sideX = -dz;
    const sideZ = dx;
    const originX = shared.uOrigin.value.x;
    const originZ = shared.uOrigin.value.y;
    const out = [];
    const strokes = [-2.4, 0, 2.4];
    const toRender = (x, y, z) => [x - originX, y, z - originZ];
    const addSegment = (a, b) => {
      for (const stroke of strokes) {
        out.push(
          ...toRender(a[0] + sideX * stroke, a[1], a[2] + sideZ * stroke),
          ...toRender(b[0] + sideX * stroke, b[1], b[2] + sideZ * stroke)
        );
      }
    };

    const segments = 13 + Math.floor(Math.random() * 4);
    const main = [[bx, top, bz]];
    let jitter = 0;
    for (let i = 1; i <= segments; i++) {
      const t = i / segments;
      jitter += (Math.random() * 2 - 1) * height * 0.055;
      jitter *= 0.78;
      main.push([
        bx + sideX * jitter + dx * (Math.random() * 14 - 7) * 0.3,
        top - height * t,
        bz + sideZ * jitter + dz * (Math.random() * 14 - 7) * 0.3
      ]);
    }
    for (let i = 1; i < main.length; i++) addSegment(main[i - 1], main[i]);

    const branches = 2 + Math.floor(Math.random() * 2);
    for (let b = 0; b < branches; b++) {
      const startIndex = 2 + Math.floor(Math.random() * Math.max(1, main.length - 5));
      let point = main[startIndex].slice();
      const length = height * (0.16 + Math.random() * 0.14);
      const dirSign = Math.random() < 0.5 ? -1 : 1;
      const steps = 4 + Math.floor(Math.random() * 2);
      for (let s = 0; s < steps; s++) {
        const next = [
          point[0] + sideX * dirSign * (length / steps) * (0.7 + Math.random() * 0.7) + dx * (Math.random() * 4 - 2),
          point[1] - (length / steps) * (0.8 + Math.random() * 0.4),
          point[2] + sideZ * dirSign * (length / steps) * (0.7 + Math.random() * 0.7) + dz * (Math.random() * 4 - 2)
        ];
        addSegment(point, next);
        point = next;
      }
    }

    bolt.geometry.dispose();
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(out), 3));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
    bolt.geometry = geometry;
    bolt.visible = true;
    boltMaterial.opacity = 1;

    const gap = Math.random() * 0.03;
    pulses = [
      { t: 0, amp: 1.0 },
      { t: 0.07 + gap, amp: 0.55 },
      { t: 0.19 + Math.random() * 0.05, amp: 0.95 }
    ];
    strikeAge = 0;
    flash = 1;
    strikes++;
    lastStrikeAt = performance.now();

    const delay = clamp(distance / 340, 0.25, 1.9);
    const intensity = clamp(0.55 + (1 - distance / 320) * 0.45, 0.35, 1.1);
    if (onThunder) onThunder(intensity, delay);
    return { distance, delay, intensity };
  }

  function updateFlash(dt) {
    let value = 0;
    if (strikeAge >= 0) {
      strikeAge += dt;
      for (const pulse of pulses) {
        if (strikeAge >= pulse.t) {
          value += pulse.amp * Math.exp(-(strikeAge - pulse.t) * 11.0);
        }
      }
      value = Math.min(1, value);
      boltMaterial.opacity = Math.min(1, value * 1.25);
      if (strikeAge > 0.75) {
        strikeAge = -1;
        pulses = [];
        bolt.visible = false;
        boltMaterial.opacity = 0;
        value = 0;
      }
    }
    flash = value;
    shared.uFlash.value = flash;
  }

  /* ------------------------------------------------------------------ */
  /* Public update / quality                                            */
  /* ------------------------------------------------------------------ */

  function setQuality(key) {
    rainCount = RAIN_COUNTS[key] ?? RAIN_COUNTS.medium;
    rainGeometry.setDrawRange(0, rainCount);
    fireflyCount = FIREFLY_COUNTS[key] ?? FIREFLY_COUNTS.medium;
    fireflyGeometry.setDrawRange(0, fireflyCount);
  }

  function update(dt, camera, cameraAbs, player, mood, time, viewHeight = 720) {
    const rainLevel = clamp(mood?.rain ?? 0, 0, 1);
    const fireflyLevel = clamp(mood?.fireflies ?? 0, 0, 1);
    const halfFov = THREE.MathUtils.degToRad(camera.fov * 0.5);
    const pointScale = Math.max(2, viewHeight) / (2 * Math.tan(halfFov));

    rainUniforms.uCenter.value.copy(cameraAbs);
    rainUniforms.uRain.value = rainLevel;
    rainUniforms.uPointScale.value = pointScale * 0.85;
    rainPoints.visible = rainLevel > 0.01;

    fireflyUniforms.uFireflies.value = fireflyLevel;
    fireflyUniforms.uPointScale.value = pointScale * 0.9;
    fireflyPoints.visible = fireflyLevel > 0.01;
    if (fireflyPoints.visible) {
      const moved = fireflyX === null || Math.hypot(player.x - fireflyX, player.z - fireflyZ) > 11;
      if (moved) seedFireflies(player.x, player.z);
    }

    updateFlash(dt);
    void time;
  }

  return {
    update,
    strike,
    setQuality,
    group,
    rainPoints,
    fireflyPoints,
    bolt,
    get flash() { return flash; },
    get strikes() { return strikes; },
    get lastStrikeAt() { return lastStrikeAt; },
    get flashAge() { return strikeAge; },
    get rainVisible() { return rainPoints.visible; },
    get firefliesVisible() { return fireflyPoints.visible; },
    get rainCount() { return rainCount; },
    get fireflyCount() { return fireflyCount; }
  };
}
