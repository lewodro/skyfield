/*
 * Dormant sanctuary markers (§10).
 *
 * A sanctuary is the resting place where a region's lost souls reunite. Before
 * it is awakened it reads as a faint, cool ring of stones with a barely-lit
 * seed at its centre — easy to pass by, but visible enough to draw the eye once
 * the traveller knows what to look for. When souls are reunited the marker
 * lights up: the ring brightens and pulses warm gold, and a soft column of
 * light rises from the centre.
 *
 * Rendering follows the same point-cloud style as souls.js / motes.js: one
 * additive Points cloud (stones + seed + light shaft) and one additive
 * LineSegments ring. Positions are stored in ABSOLUTE world coordinates and the
 * shaders subtract shared.uOrigin, so origin rebasing needs no per-frame work.
 *
 * createSanctuaryMarkers(scene, shared) -> { update(list, time, pointScale), dispose() }
 *   list = array of sanctuary descriptors, each:
 *     { x, y, z, phase, awake, awakenT (0..1), state }
 *   `awake` and `awakenT` drive the visual; dormant markers are cool and faint,
 *   awakened markers are warm gold with a rising light column.
 */

import * as THREE from 'three';

const RING_STONES = 12;       // stones around the ring
const RING_SEGMENTS = 16;     // line segments in the ring outline
const SHAFT = 5;              // points in the rising light column
const POINTS_PER = RING_STONES + 1 + SHAFT; // stones + centre seed + shaft
const MAX_MARKERS = 12;       // matches souls.js MAX_SANCTUARIES
const MAX_POINTS = MAX_MARKERS * POINTS_PER;
const MAX_RING_VERTS = MAX_MARKERS * RING_SEGMENTS * 2;
const RING_RADIUS = 2.6;

function uniform(sharedObj, name, fallback) {
  if (sharedObj && sharedObj[name] && typeof sharedObj[name].value !== 'undefined') {
    return sharedObj[name];
  }
  return { value: fallback };
}

function markerShader() {
  return {
    vertexShader: /* glsl */ `
      precision highp float;
      attribute float aPhase;
      attribute float aSize;
      attribute float aTint;
      attribute float aAlpha;
      uniform float uTime, uPointScale, uFogDensity;
      uniform vec2 uOrigin;
      varying float vPulse;
      varying float vFog;
      varying float vTint;
      varying float vAlpha;
      void main() {
        vec3 render = position - vec3(uOrigin.x, 0.0, uOrigin.y);
        vec4 mv = viewMatrix * vec4(render, 1.0);
        float dist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(uPointScale * aSize / max(dist, 1.0), 1.0, 90.0);
        vPulse = 0.7 + 0.3 * sin(uTime * 1.6 + aPhase * 2.4);
        vFog = 1.0 - exp(-pow(uFogDensity * dist, 2.0));
        vTint = aTint;
        vAlpha = aAlpha;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying float vPulse;
      varying float vFog;
      varying float vTint;
      varying float vAlpha;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(p, p);
        if (r2 > 1.0) discard;
        float r = sqrt(r2);
        float core = exp(-r2 * 14.0);
        float halo = exp(-r2 * 3.2) * 0.3;
        // dormant reads cool teal; awakened sweeps to warm luminous gold
        vec3 cool = vec3(0.62, 0.85, 0.98);
        vec3 warm = vec3(1.0, 0.84, 0.5);
        vec3 col = mix(cool, warm, smoothstep(0.0, 1.0, vTint));
        col = mix(col, vec3(1.0, 0.98, 0.92), core * 0.7);
        float e = (halo + core * 1.7) * vPulse * (1.0 - vFog * 0.5);
        gl_FragColor = vec4(col * e, vAlpha);
      }
    `
  };
}

function ringShader() {
  return {
    vertexShader: /* glsl */ `
      precision highp float;
      attribute float aAlpha;
      uniform float uFogDensity;
      uniform vec2 uOrigin;
      varying float vAlpha;
      varying float vFog;
      void main() {
        vec3 render = position - vec3(uOrigin.x, 0.0, uOrigin.y);
        vec4 mv = viewMatrix * vec4(render, 1.0);
        float dist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
        vAlpha = aAlpha;
        vFog = 1.0 - exp(-pow(uFogDensity * dist, 2.0));
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform vec3 uColor;
      varying float vAlpha;
      varying float vFog;
      void main() {
        gl_FragColor = vec4(uColor, vAlpha * (1.0 - vFog * 0.7));
      }
    `
  };
}

export function createSanctuaryMarkers(scene, shared) {
  const sh = shared || {};
  const uOrigin = uniform(sh, 'uOrigin', new THREE.Vector2());
  const uFogDensity = uniform(sh, 'uFogDensity', 0.0019);
  const uTime = { value: 0 };
  const uPointScale = { value: 360 };

  /* ---- points (stones + seed + shaft) ---- */
  const positions = new Float32Array(MAX_POINTS * 3);
  const phases = new Float32Array(MAX_POINTS);
  const sizes = new Float32Array(MAX_POINTS);
  const tints = new Float32Array(MAX_POINTS);
  const alphas = new Float32Array(MAX_POINTS);

  const pointGeometry = new THREE.BufferGeometry();
  pointGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  pointGeometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
  pointGeometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  pointGeometry.setAttribute('aTint', new THREE.BufferAttribute(tints, 1));
  pointGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1));
  pointGeometry.setDrawRange(0, 0);
  pointGeometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);

  const pointShaderDef = markerShader();
  const pointMaterial = new THREE.ShaderMaterial({
    uniforms: { uTime, uPointScale, uFogDensity, uOrigin },
    ...pointShaderDef,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false
  });
  const points = new THREE.Points(pointGeometry, pointMaterial);
  points.frustumCulled = false;
  points.renderOrder = 40;

  /* ---- ring outline ---- */
  const ringPositions = new Float32Array(MAX_RING_VERTS * 3);
  const ringAlphas = new Float32Array(MAX_RING_VERTS);

  const ringGeometry = new THREE.BufferGeometry();
  ringGeometry.setAttribute('position', new THREE.BufferAttribute(ringPositions, 3));
  ringGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(ringAlphas, 1));
  ringGeometry.setDrawRange(0, 0);
  ringGeometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);

  const ringShaderDef = ringShader();
  const ringMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uFogDensity,
      uOrigin,
      uColor: { value: new THREE.Color(1.0, 0.86, 0.55) }
    },
    ...ringShaderDef,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false
  });
  const rings = new THREE.LineSegments(ringGeometry, ringMaterial);
  rings.frustumCulled = false;
  rings.renderOrder = 39;

  function add(obj) {
    if (scene && typeof scene.add === 'function') scene.add(obj);
  }
  add(points);
  add(rings);

  function update(list, time, pointScale) {
    uTime.value = time;
    if (pointScale) uPointScale.value = pointScale;

    let pc = 0;
    for (let m = 0; m < list.length && m < MAX_MARKERS; m++) {
      const san = list[m];
      if (!san || typeof san.x !== 'number') continue;
      const awake = !!san.awake;
      const t = awake ? Math.min(1, Math.max(0, san.awakenT || 0)) : 0;
      const pulse = 0.5 + 0.5 * Math.sin(time * (awake ? 2.2 : 0.8) + (san.phase || 0));

      // Ring stones — a faint cold circle while dormant, warm & pulsing when awake.
      for (let i = 0; i < RING_STONES; i++) {
        const a = (i / RING_STONES) * Math.PI * 2 + (san.phase || 0);
        const o = pc * 3;
        positions[o] = san.x + Math.cos(a) * RING_RADIUS;
        positions[o + 1] = san.y + 0.14 + (awake ? 0.12 * pulse : 0);
        positions[o + 2] = san.z + Math.sin(a) * RING_RADIUS;
        phases[pc] = san.phase + i;
        sizes[pc] = awake ? 0.5 + 0.3 * pulse : 0.4 + 0.1 * pulse;
        tints[pc] = awake ? 0.7 + 0.3 * pulse : 0.08 + 0.06 * pulse;
        alphas[pc] = awake ? 0.85 : 0.4;
        pc++;
      }

      // Centre seed — a small suspended light.
      {
        const o = pc * 3;
        positions[o] = san.x;
        positions[o + 1] = san.y + 1.05;
        positions[o + 2] = san.z;
        phases[pc] = san.phase;
        sizes[pc] = awake ? 0.85 + 0.3 * pulse : 0.45 + 0.1 * pulse;
        tints[pc] = awake ? 0.95 : 0.22;
        alphas[pc] = awake ? 0.95 : 0.55;
        pc++;
      }

      // Light shaft — invisible while dormant, rises when awakened.
      for (let i = 0; i < SHAFT; i++) {
        const o = pc * 3;
        const h = 2.1 + i * 1.5;
        positions[o] = san.x;
        positions[o + 1] = san.y + h;
        positions[o + 2] = san.z;
        phases[pc] = san.phase + i * 1.7;
        sizes[pc] = awake ? 0.24 + 0.12 * pulse : 0.001;
        tints[pc] = awake ? 0.95 : 0.05;
        alphas[pc] = awake ? t * (1 - i / SHAFT) * 0.7 : 0;
        pc++;
      }
    }
    pointGeometry.attributes.position.needsUpdate = true;
    pointGeometry.attributes.aPhase.needsUpdate = true;
    pointGeometry.attributes.aSize.needsUpdate = true;
    pointGeometry.attributes.aTint.needsUpdate = true;
    pointGeometry.attributes.aAlpha.needsUpdate = true;
    pointGeometry.setDrawRange(0, pc);

    let rc = 0;
    for (let m = 0; m < list.length && m < MAX_MARKERS; m++) {
      const san = list[m];
      if (!san || typeof san.x !== 'number') continue;
      const awake = !!san.awake;
      const pulse = 0.5 + 0.5 * Math.sin(time * (awake ? 2.0 : 0.7) + (san.phase || 0));
      const alpha = awake ? (0.34 + 0.24 * pulse) : (0.1 + 0.05 * pulse);
      for (let i = 0; i < RING_SEGMENTS; i++) {
        const a0 = (i / RING_SEGMENTS) * Math.PI * 2;
        const a1 = ((i + 1) / RING_SEGMENTS) * Math.PI * 2;
        const y = san.y + 0.16;
        const o = rc * 3;
        ringPositions[o] = san.x + Math.cos(a0) * RING_RADIUS;
        ringPositions[o + 1] = y;
        ringPositions[o + 2] = san.z + Math.sin(a0) * RING_RADIUS;
        ringPositions[o + 3] = san.x + Math.cos(a1) * RING_RADIUS;
        ringPositions[o + 4] = y;
        ringPositions[o + 5] = san.z + Math.sin(a1) * RING_RADIUS;
        ringAlphas[rc] = alpha;
        ringAlphas[rc + 1] = alpha;
        rc += 2;
      }
    }
    ringGeometry.attributes.position.needsUpdate = true;
    ringGeometry.attributes.aAlpha.needsUpdate = true;
    ringGeometry.setDrawRange(0, rc);
  }

  function dispose() {
    const free = (obj) => {
      if (!obj) return;
      if (scene && typeof scene.remove === 'function') scene.remove(obj);
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) obj.material.dispose();
    };
    free(points);
    free(rings);
  }

  return { update, dispose };
}
