import * as THREE from 'three';
import { FOG_GLSL } from './glsl.js';
import { GRASS_TILE } from './terrain.js';
import { SPLAT_COUNT } from './interaction.js';

/*
 * Instanced grass blades and wildflowers.
 *
 * All instance data is in absolute world space. The vertex shaders subtract
 * the floating origin, so rebasing the world never moves a plant on screen.
 */

const SPLAT_GLSL = /* glsl */ `
  uniform vec4 uSplatA[${SPLAT_COUNT}];
  uniform vec4 uSplatB[${SPLAT_COUNT}];
  uniform float uStiffness, uDamping, uSecondary, uSoftness;

  vec2 applySplats(vec2 xz, float phase, float time, out float energy) {
    vec2 push = vec2(0.0);
    energy = 0.0;
    for (int i = 0; i < ${SPLAT_COUNT}; i++) {
      vec4 A = uSplatA[i];
      vec4 B = uSplatB[i];
      float age = time - A.z;
      if (A.w > 0.001 && age >= 0.0 && age < B.w) {
        vec2 d = xz - A.xy;
        float sigma = max(0.08, B.z * (0.62 + 0.55 * uSoftness));
        float infl = exp(-dot(d, d) / (2.0 * sigma * sigma));
        if (infl > 0.002) {
          float decay = exp(-0.5 * uDamping * age);
          float under = max(0.0, uStiffness - 0.25 * uDamping * uDamping);
          float spring = decay * cos(sqrt(under) * age);
          vec2 dir = B.xy;
          vec2 perp = vec2(-dir.y, dir.x);
          float sec = sin(age * 6.2 + phase * 2.3 + dot(xz, vec2(0.7, 0.5))) * 0.34 * uSecondary;
          float vary = 0.78 + 0.44 * sin(phase * 3.1 + xz.x * 0.9);
          push += dir * A.w * infl * spring * vary * 1.12;
          push += perp * A.w * infl * sec * vary * 0.85;
          energy += infl * abs(spring) * A.w;
        }
      }
    }
    return push;
  }

  vec2 windBend(vec2 xz, float phase, float time) {
    float wave = 0.55 + 0.45 * sin(xz.x * 0.055 + xz.y * 0.041 - time * 2.05 + sin(xz.y * 0.013) * 1.4);
    float breeze = 0.5 + 0.5 * sin(time * 1.75 + phase + xz.x * 0.19 + xz.y * 0.13);
    float flutter = sin(time * 4.3 + phase * 2.7 + xz.x * 0.7) * 0.16;
    vec2 dir = uWindDir;
    vec2 push = dir * (wave * 0.72 + breeze * 0.38) * (0.58 + 0.42 * sin(phase * 1.9));
    push += vec2(-dir.y, dir.x) * flutter;
    return push;
  }
`;

export function createGrassMaterials(shared, interaction) {
  const splatA = { value: interaction.posTime };
  const splatB = { value: interaction.dirRadius };
  const common = {
    uTime: shared.uTime,
    uOrigin: shared.uOrigin,
    uFieldCenter: { value: new THREE.Vector2() },
    uFieldRadius: { value: 48 },
    uSunDir: shared.uSunDir,
    uSunColor: shared.uSunColor,
    uSunIntensity: shared.uSunIntensity,
    uAmbient: shared.uAmbient,
    uAmbientColor: shared.uAmbientColor,
    uFogColor: shared.uFogColor,
    uFogDensity: shared.uFogDensity,
    uWindStrength: { value: 1 },
    uWindDir: { value: new THREE.Vector2(0.86, 0.32) },
    uSplatA: splatA,
    uSplatB: splatB,
    uStiffness: { value: interaction.params.stiffness },
    uDamping: { value: interaction.params.damping },
    uSecondary: { value: interaction.params.secondary },
    uSoftness: { value: interaction.params.softness }
  };

  const grass = new THREE.ShaderMaterial({
    uniforms: common,
    vertexShader: /* glsl */ `
      precision highp float;
      attribute vec3 aOffset;
      attribute vec4 aParams; // height, width, phase, yaw
      attribute vec3 aRoot;
      attribute vec3 aTip;
      attribute float aV;
      uniform float uTime, uWindStrength, uSunIntensity, uAmbient, uFieldRadius;
      uniform vec2 uOrigin, uWindDir, uFieldCenter;
      uniform vec3 uSunDir, uSunColor, uAmbientColor;
      varying vec3 vColor;
      varying float vFog;
      ${SPLAT_GLSL}
      ${FOG_GLSL}
      void main() {
        float fieldFade = 1.0 - smoothstep(uFieldRadius * 0.55, uFieldRadius, distance(aOffset.xz, uFieldCenter));
        if (fieldFade < 0.02) {
          vColor = vec3(0.0);
          vFog = 1.0;
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }

        float v = aV;
        float height = aParams.x * (0.42 + 0.58 * fieldFade);
        float width = aParams.y * (0.55 + 0.45 * fieldFade);
        float phase = aParams.z;
        float yaw = aParams.w;

        float energy;
        vec2 push = applySplats(aOffset.xz, phase, uTime, energy);
        vec2 wind = windBend(aOffset.xz, phase, uTime) * uWindStrength;
        vec2 bend = wind * 0.60 + push;
        float bendLength = length(bend);
        bend *= min(1.0, 1.42 / max(bendLength, 0.0001));

        vec3 absWorld = aOffset;
        absWorld.y -= 0.045;
        float tip = v * v;
        vec2 side = vec2(cos(yaw), sin(yaw));
        absWorld.xz += side * position.x * width * (1.0 - 0.84 * v);
        absWorld.xz += bend * height * tip;
        absWorld.y += position.y * height * (1.0 - 0.24 * min(1.3, bendLength) * tip);

        vec3 renderWorld = absWorld - vec3(uOrigin.x, 0.0, uOrigin.y);
        vec3 viewVec = cameraPosition - renderWorld;
        float dist = length(viewVec);
        vec3 viewDir = viewVec / max(dist, 0.0001);

        vec3 n = normalize(vec3(bend.x * 0.75, 1.0, bend.y * 0.75));
        float diff = max(dot(n, uSunDir), 0.0);
        float upness = clamp(n.y, 0.0, 1.0);
        vec3 color = mix(aRoot, aTip, pow(v, 0.72));

        float ao = mix(0.54, 1.0, smoothstep(0.0, 0.55, v));
        vec3 ambient = uAmbientColor * (uAmbient * 0.72) * (0.60 + 0.40 * upness);
        float back = pow(max(dot(viewDir, uSunDir), 0.0), 2.2);
        vec3 sun = uSunColor * uSunIntensity * (diff * 0.36 + 0.08 + back * 0.60);
        vColor = color * (ambient + sun) * ao;
        vColor += color * pow(v, 2.5) * uSunColor * (0.10 + back * 0.26) * uSunIntensity;
        vFog = skyfieldFog(dist);

        gl_Position = projectionMatrix * viewMatrix * vec4(renderWorld, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vColor;
      varying float vFog;
      ${FOG_GLSL}
      void main() {
        vec3 col = mix(vColor, uFogColor, vFog);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.DoubleSide,
    fog: false
  });

  const flower = new THREE.ShaderMaterial({
    uniforms: common,
    vertexShader: /* glsl */ `
      precision highp float;
      attribute vec3 aOffset;
      attribute vec4 aParams; // height, size, phase, tint
      attribute vec3 aColor;
      uniform float uTime, uWindStrength, uSunIntensity, uAmbient;
      uniform vec2 uOrigin, uWindDir, uFieldCenter;
      uniform vec3 uSunDir, uSunColor, uAmbientColor;
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vFog;
      ${SPLAT_GLSL}
      ${FOG_GLSL}
      void main() {
        float fieldFade = 1.0 - smoothstep(15.0, 34.0, distance(aOffset.xz, uFieldCenter));
        if (fieldFade < 0.03) {
          vUv = vec2(0.0);
          vColor = vec3(0.0);
          vFog = 1.0;
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }
        vUv = uv;
        float height = aParams.x * (0.55 + 0.45 * fieldFade);
        float size = aParams.y * (0.55 + 0.45 * fieldFade);
        float phase = aParams.z;
        float energy;
        vec2 push = applySplats(aOffset.xz, phase, uTime, energy);
        vec2 wind = windBend(aOffset.xz, phase, uTime) * uWindStrength;
        vec2 bend = wind * 0.95 + push * 1.25;
        float bendLength = length(bend);
        bend *= min(1.0, 1.35 / max(bendLength, 0.0001));

        vec3 absWorld = aOffset;
        absWorld.xz += bend * (height * 0.9 + 0.15 * position.y);
        absWorld.y += height * (1.0 - 0.18 * min(1.2, bendLength)) + 0.04;

        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        absWorld += right * position.x * size + up * position.y * size;

        vec3 renderWorld = absWorld - vec3(uOrigin.x, 0.0, uOrigin.y);
        vec3 viewVec = cameraPosition - renderWorld;
        float dist = length(viewVec);
        vec3 n = normalize(vec3(bend.x * 0.6, 1.0, bend.y * 0.6));
        float diff = max(dot(n, uSunDir), 0.0);
        float facing = abs(dot(normalize(viewVec), vec3(0.0, 0.0, 1.0)));
        float ao = 0.72 + 0.28 * facing;
        float back = pow(max(dot(normalize(viewVec), uSunDir), 0.0), 2.0);
        vec3 ambient = uAmbientColor * (uAmbient * 0.80);
        vec3 sun = uSunColor * uSunIntensity * (diff * 0.30 + 0.14 + back * 0.32);
        vColor = aColor * (ambient + sun) * ao * 0.88;
        vFog = skyfieldFog(dist);

        gl_Position = projectionMatrix * viewMatrix * vec4(renderWorld, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vFog;
      uniform vec3 uAmbientColor, uSunColor;
      ${FOG_GLSL}
      void main() {
        vec2 p = vUv * 2.0 - 1.0;
        float r = length(p);
        float a = atan(p.y, p.x);
        float lobes = 0.56 + 0.27 * cos(a * 5.0 + 0.35);
        if (r > lobes) discard;
        vec3 col = vColor * (0.80 + 0.24 * (1.0 - r));
        float center = smoothstep(0.30, 0.06, r);
        col = mix(col, vec3(1.0, 0.76, 0.34) * (uAmbientColor * 0.50 + uSunColor * 0.55), center * 0.85);
        col = mix(col, uFogColor, vFog);
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.DoubleSide,
    fog: false
  });

  function sync() {
    common.uStiffness.value = interaction.params.stiffness;
    common.uDamping.value = interaction.params.damping;
    common.uSecondary.value = interaction.params.secondary;
    common.uSoftness.value = interaction.params.softness;
  }

  return { grass, flower, common, sync };
}

function bladeGeometry(offsets, params, roots, tips, count) {
  const geometry = new THREE.InstancedBufferGeometry();
  const base = new Float32Array([
    -0.5, 0.0, 0.0,
    0.5, 0.0, 0.0,
    -0.32, 0.55, 0.0,
    0.32, 0.55, 0.0,
    0.0, 1.0, 0.0
  ]);
  const v = new Float32Array([0, 0, 0.55, 0.55, 1]);
  geometry.setAttribute('position', new THREE.BufferAttribute(base, 3));
  geometry.setAttribute('aV', new THREE.BufferAttribute(v, 1));
  geometry.setIndex([0, 2, 1, 1, 2, 3, 2, 4, 3]);
  geometry.setAttribute('aOffset', new THREE.InstancedBufferAttribute(offsets.subarray(0, count * 3), 3));
  geometry.setAttribute('aParams', new THREE.InstancedBufferAttribute(params.subarray(0, count * 4), 4));
  geometry.setAttribute('aRoot', new THREE.InstancedBufferAttribute(roots.subarray(0, count * 3), 3));
  geometry.setAttribute('aTip', new THREE.InstancedBufferAttribute(tips.subarray(0, count * 3), 3));
  geometry.instanceCount = count;
  return geometry;
}

/* Build one 16 m x 16 m grass tile. Absolute world coordinates. */
export function buildGrassTile(terrain, tx, tz, count) {
  const size = GRASS_TILE;
  const x0 = tx * size;
  const z0 = tz * size;
  const random = terrain.tileRandom(tx, tz, 1);

  // Coarse biome grid (5 x 5) so per-blade colour is cheap.
  const B = 5;
  const heights = new Float32Array((B + 1) * (B + 1));
  const slopes = new Float32Array((B + 1) * (B + 1));
  for (let gz = 0; gz <= B; gz++) {
    for (let gx = 0; gx <= B; gx++) {
      const x = x0 + (gx / B) * size;
      const z = z0 + (gz / B) * size;
      const e = 0.6;
      const h = terrain.heightAt(x, z);
      heights[gz * B + gx] = h;
      slopes[gz * B + gx] = Math.hypot(terrain.heightAt(x - e, z) - terrain.heightAt(x + e, z), terrain.heightAt(x, z - e) - terrain.heightAt(x, z + e)) / (2 * e);
    }
  }
  const bio = new Array((B + 1) * (B + 1));
  for (let gz = 0; gz <= B; gz++) {
    for (let gx = 0; gx <= B; gx++) {
      const i = gz * B + gx;
      const x = x0 + (gx / B) * size;
      const z = z0 + (gz / B) * size;
      bio[i] = terrain.biomeAt(x, z, heights[i], slopes[i]);
    }
  }
  function weightsAt(lx, lz) {
    const gx = (lx / size) * B;
    const gz = (lz / size) * B;
    const ix = Math.min(B - 1, Math.floor(gx));
    const iz = Math.min(B - 1, Math.floor(gz));
    const fx = gx - ix;
    const fz = gz - iz;
    const a = bio[iz * B + ix];
    const b = bio[iz * B + ix + 1];
    const c = bio[(iz + 1) * B + ix];
    const d = bio[(iz + 1) * B + ix + 1];
    const w00 = (1 - fx) * (1 - fz);
    const w10 = fx * (1 - fz);
    const w01 = (1 - fx) * fz;
    const w11 = fx * fz;
    return {
      meadow: a.meadow * w00 + b.meadow * w10 + c.meadow * w01 + d.meadow * w11,
      gold: a.gold * w00 + b.gold * w10 + c.gold * w01 + d.gold * w11,
      heather: a.heather * w00 + b.heather * w10 + c.heather * w01 + d.heather * w11,
      wild: a.wild * w00 + b.wild * w10 + c.wild * w01 + d.wild * w11,
      rock: a.rock * w00 + b.rock * w10 + c.rock * w01 + d.rock * w11
    };
  }

  const cap = Math.max(1, count);
  const offsets = new Float32Array(cap * 3);
  const params = new Float32Array(cap * 4);
  const roots = new Float32Array(cap * 3);
  const tips = new Float32Array(cap * 3);
  let written = 0;

  for (let i = 0; i < cap; i++) {
    const lx = random() * size;
    const lz = random() * size;
    const weights = weightsAt(lx, lz);
    if (weights.rock > 0.45 && random() < (weights.rock - 0.35) * 1.25) continue;
    const x = x0 + lx;
    const z = z0 + lz;
    const palette = terrain.paletteAt(x, z, weights, random);
    const y = terrain.heightAt(x, z);

    let height;
    let width;
    switch (palette.key) {
      case 'gold':
        height = 0.72 + random() * 0.72;
        width = 0.036 + random() * 0.032;
        break;
      case 'heather':
        height = 0.36 + random() * 0.46;
        width = 0.03 + random() * 0.03;
        break;
      case 'wild':
        height = 0.44 + random() * 0.56;
        width = 0.034 + random() * 0.034;
        break;
      case 'rock':
        height = 0.22 + random() * 0.38;
        width = 0.028 + random() * 0.028;
        break;
      default:
        height = 0.52 + random() * 0.72;
        width = 0.036 + random() * 0.036;
    }
    const phase = random() * Math.PI * 2;
    const yaw = random() * Math.PI * 2;
    const tint = random();
    const bright = 0.88 + random() * 0.22;

    offsets[written * 3] = x;
    offsets[written * 3 + 1] = y;
    offsets[written * 3 + 2] = z;
    params[written * 4] = height;
    params[written * 4 + 1] = width;
    params[written * 4 + 2] = phase;
    params[written * 4 + 3] = yaw;
    roots[written * 3] = palette.root[0] * bright;
    roots[written * 3 + 1] = palette.root[1] * bright;
    roots[written * 3 + 2] = palette.root[2] * bright;
    const tipR = palette.tip[0] + (palette.tipB[0] - palette.tip[0]) * tint * 0.72;
    const tipG = palette.tip[1] + (palette.tipB[1] - palette.tip[1]) * tint * 0.72;
    const tipB = palette.tip[2] + (palette.tipB[2] - palette.tip[2]) * tint * 0.72;
    tips[written * 3] = tipR * bright;
    tips[written * 3 + 1] = tipG * bright;
    tips[written * 3 + 2] = tipB * bright;
    written++;
  }

  return bladeGeometry(offsets, params, roots, tips, written);
}

/* Wildflower heads, billboarded in the shader. */
export function buildFlowerTile(terrain, tx, tz, count) {
  const size = GRASS_TILE;
  const x0 = tx * size;
  const z0 = tz * size;
  const random = terrain.tileRandom(tx, tz, 7);
  const cap = Math.max(1, count);
  const offsets = new Float32Array(cap * 3);
  const params = new Float32Array(cap * 4);
  const colors = new Float32Array(cap * 3);
  let written = 0;

  for (let i = 0; i < cap; i++) {
    const x = x0 + random() * size;
    const z = z0 + random() * size;
    const weights = terrain.biomeAt(x, z);
    const flowerChance = weights.meadow * 0.72 + weights.wild * 0.92 + weights.heather * 0.66 + weights.gold * 0.14;
    if (random() > flowerChance) continue;
    const palette = terrain.paletteAt(x, z, weights, random);
    const y = terrain.heightAt(x, z);
    const mix = random();
    const color = [
      palette.flower[0] + (palette.accent[0] - palette.flower[0]) * mix,
      palette.flower[1] + (palette.accent[1] - palette.flower[1]) * mix,
      palette.flower[2] + (palette.accent[2] - palette.flower[2]) * mix
    ];
    offsets[written * 3] = x;
    offsets[written * 3 + 1] = y;
    offsets[written * 3 + 2] = z;
    params[written * 4] = 0.28 + random() * 0.48;
    params[written * 4 + 1] = 0.11 + random() * 0.12;
    params[written * 4 + 2] = random() * Math.PI * 2;
    params[written * 4 + 3] = random();
    colors[written * 3] = color[0];
    colors[written * 3 + 1] = color[1];
    colors[written * 3 + 2] = color[2];
    written++;
  }

  const geometry = new THREE.InstancedBufferGeometry();
  const base = new Float32Array([
    -0.5, -0.5, 0,
    0.5, -0.5, 0,
    0.5, 0.5, 0,
    -0.5, 0.5, 0
  ]);
  const uv = new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]);
  geometry.setAttribute('position', new THREE.BufferAttribute(base, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geometry.setIndex([0, 1, 2, 0, 2, 3]);
  geometry.setAttribute('aOffset', new THREE.InstancedBufferAttribute(offsets.subarray(0, written * 3), 3));
  geometry.setAttribute('aParams', new THREE.InstancedBufferAttribute(params.subarray(0, written * 4), 4));
  geometry.setAttribute('aColor', new THREE.InstancedBufferAttribute(colors.subarray(0, written * 3), 3));
  geometry.instanceCount = written;
  return geometry;
}
