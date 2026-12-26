import * as THREE from 'three';
import { FOG_GLSL } from './glsl.js';
import { GRASS_TILE, PALETTES } from './terrain.js';
import { SPLAT_COUNT } from './interaction.js';

/*
 * Instanced field flora, modelled on the Fieldwork `FLORA` profiles.
 *
 * All instance data is in absolute world space. The vertex shaders subtract
 * the floating origin, so rebasing the world never moves a plant on screen.
 *
 * Five flora types are grown here, each with a distinct procedural silhouette:
 *
 *   grass    (meadow / wild understory) — the classic tapered blade
 *   wheat    (gold)                      — a tall slender stalk with a seed head
 *   lavender (heather)                   — a low tuft with a purple spike
 *   reeds    (wet lowland)               — a very tall thin stalk with a plume
 *   fern     (wild)                      — a frond of leaflets (own geometry)
 *
 * grass/wheat/lavender/reeds share Fieldwork's 10-vertex curved blade (five
 * left/right pairs, v = 0, 0.25, 0.5, 0.75, 1) and are told apart by a
 * per-instance `aType` plus a per-instance seed head (`aHead` start/amount/blend
 * and `aHeadColor`); ferns use a second instanced geometry but the same material.
 *
 * The wind / gust / colour / translucency model is ported from the Fieldwork
 * renderer (fieldwork-core.js `windSample` + `bladeColor`, and meadow.js's
 * field shader): layered travelling waves with a gust envelope, a quadratic
 * blade bend with a natural lean and arch droop, and a per-blade "shade" term
 * that drives exposure, tip shimmer and backlit translucency.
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
`;

/*
 * Fieldwork's wind model, layered so the whole field moves as one living mass:
 * a slow broad swell (the coherent travelling wave), the classic mid wave, and
 * a fast harmonic "gust" on top, plus fine per-blade flutter and turbulence.
 */
const WIND_GLSL = /* glsl */ `
  float fieldworkGust(vec2 xz, float patchiness, float phase, float gustPhase) {
    // Broad, slow swell — the coherent wave that rolls across the whole field.
    float swell = sin(xz.x * 0.58 + xz.y * 0.36 - uTime * (0.80 + 0.55 * uWindStrength) + phase * 0.35);
    // The classic Fieldwork travelling wave.
    float wave  = sin(xz.x * 1.52 + xz.y * 0.97 - uTime * (1.65 + 0.63 * uWindStrength) + patchiness * 2.7 + phase * 0.31);
    // A faster harmonic that gives the field its layered gust structure.
    float gust  = sin(xz.x * 2.73 + xz.y * 1.82 - uTime * (2.9 + 0.5 * uWindStrength) + gustPhase * 6.2831);
    return 0.70 * (0.58 * swell + 0.48 * wave + 0.34 * gust);
  }

  vec2 windBend(vec2 xz, float phase, float gustPhase, float patchiness, float a, float b) {
    float gust = fieldworkGust(xz, patchiness, phase, gustPhase);
    // Fine flutter + a slow, spatially-local turbulence layer.
    float flutter = 0.12 * sin(uTime * 5.0 + a * 15.0 + xz.x * 4.0 + xz.y * 3.0);
    float turb = 0.09 * sin(uTime * 8.5 + a * 27.0 + xz.x * 7.0 - xz.y * 5.0) * (0.5 + 0.5 * sin(uTime * 0.9 + a * 9.0));
    vec2 dir = normalize(uWindDir + vec2(0.0001));
    vec2 push = dir * (uWindStrength * (0.42 + 0.30 * gust + flutter + turb));
    push += dir * (b - 0.5) * 0.20;                       // steady per-blade lean
    push += vec2(-dir.y, dir.x) * (0.05 + 0.09 * gust);   // lateral swirl
    return push;
  }
`;

/*
 * Continuous player influence, combined with the splat system in the vertex
 * shader. `uPlayerPos`/`uPlayerVel`/`uPlayerState`/`uRipple` are updated each
 * frame by `common.updatePlayer(...)` (see below).
 */
const PLAYER_GLSL = /* glsl */ `
  uniform vec2 uPlayerPos;
  uniform vec2 uPlayerVel;
  uniform vec4 uPlayerState;   // x: grounded, y: flying, z: impact (0..1), w: altitude
  uniform vec4 uRipple;        // x,y: landing position, z: landing time, w: impact (0..1)

  vec2 playerInfluence(vec2 xz, float time, out float energy) {
    vec2 d = xz - uPlayerPos;
    float dist = length(d);
    energy = 0.0;
    if (dist < 0.0001) return vec2(0.0);
    vec2 nd = d / dist;
    float grounded = uPlayerState.x;
    float flying = uPlayerState.y;
    float altitude = uPlayerState.w;
    float speed = length(uPlayerVel);

    vec2 push = vec2(0.0);

    // 1) Feet + body compression: blades bend away from the traveller, and a
    //    stationary player still presses the grass immediately under them.
    float comp = grounded * (0.40 + 0.60 * clamp(speed / 6.5, 0.0, 1.0));
    float footFall = exp(-(dist * dist) / (2.0 * 0.60 * 0.60));
    float bodyFall = exp(-(dist * dist) / (2.0 * 1.15 * 1.15));
    push += nd * (footFall * comp * 1.25 + bodyFall * comp * 0.35);
    energy += (footFall + bodyFall * 0.4) * comp;

    // 2) Aerodynamic wake when gliding low and fast: grass streams back.
    float wake = flying * (1.0 - smoothstep(0.25, 3.0, altitude)) * clamp(speed / 9.0, 0.0, 1.0);
    if (wake > 0.001) {
      vec2 velDir = normalize(uPlayerVel + vec2(0.0001));
      float along = max(dot(nd, -velDir), 0.0);
      float wakeFall = exp(-(dist * dist) / (2.0 * 1.8 * 1.8));
      push += -velDir * (0.35 + 0.65 * along) * wakeFall * wake * 1.6;
      energy += wakeFall * wake;
    }

    // 3) Landing ripple: flatten under the feet plus a ring travelling out.
    float age = time - uRipple.z;
    if (uRipple.w > 0.001 && age >= 0.0 && age < 2.6) {
      float front = 0.5 + age * 7.0;
      float band = exp(-(dist - front) * (dist - front) / (2.0 * 0.55 * 0.55));
      float decay = exp(-1.8 * age);
      float amp = uRipple.w * decay;
      float centre = exp(-(dist * dist) / (2.0 * 1.1 * 1.1)) * decay;
      push += nd * (band * amp * 1.9 + centre * amp * 0.5);
      energy += (band + centre) * amp;
    }

    return push;
  }
`;

/*
 * Soul-awakened regions (spec §6.4). game.js / souls.js call
 * `world.awakenRegion(x, z, radius, strength)` (or the equivalent
 * `common.awakenRegion(...)`) to shift the grass toward a luminous tint and
 * make nearby wildflowers bloom. Everything below is a pure GPU uniform blend:
 * no per-blade CPU work, no tile rebuilds.
 */
const AWAKEN_COUNT = 4;
const AWAKEN_GLSL = /* glsl */ `
  uniform vec4 uAwaken[${AWAKEN_COUNT}];
  uniform vec3 uAwakenColor;

  float awakenGlow(vec2 xz) {
    float s = 0.0;
    for (int i = 0; i < ${AWAKEN_COUNT}; i++) {
      vec4 w = uAwaken[i];
      if (w.w <= 0.001) continue;
      float d = length(xz - w.xy);
      if (d >= w.z) continue;
      float fall = 1.0 - smoothstep(0.0, 1.0, d / w.z);
      float pulse = 0.80 + 0.20 * sin(uTime * 2.4 + float(i) * 1.7 + d * 0.7);
      s = max(s, w.w * fall * pulse);
    }
    return clamp(s, 0.0, 1.0);
  }
`;

/*
 * Flora profiles, modelled on Fieldwork's `FLORA`. `headStart`/`headAmount`/
 * `headBlend` drive the seed-head / plume bulge and its colour; `type` selects
 * the silhouette family. ferns have no head (they use a frond geometry).
 */
const FLORA = {
  grass:    { type: 0, headStart: 0.0, headAmount: 0.0, headBlend: 0.0 },
  wheat:    { type: 1, headStart: 0.58, headAmount: 2.4, headBlend: 0.80 },
  lavender: { type: 2, headStart: 0.50, headAmount: 1.5, headBlend: 0.82 },
  reeds:    { type: 3, headStart: 0.60, headAmount: 3.6, headBlend: 0.88 },
  fern:     { type: 4, headStart: 0.0, headAmount: 0.0, headBlend: 0.0 }
};

/* Height / width profiles per type, as [base, range] in metres. Reeds and
 * wheat are deliberately tall so the wind reads; lavender is a low tuft. */
const PROFILE = {
  grass:    { h: [0.45, 0.60], w: [0.030, 0.042] },
  wheat:    { h: [0.85, 0.80], w: [0.026, 0.028] },
  lavender: { h: [0.28, 0.42], w: [0.040, 0.034] },
  reeds:    { h: [1.15, 0.95], w: [0.022, 0.020] },
  rock:     { h: [0.20, 0.36], w: [0.026, 0.026] },
  fern:     { h: [0.32, 0.30], w: [0.75, 0.35] }
};

/* Reeds keep their own wet-green / brown plume palette rather than a biome one. */
const REED = { root: [0.055, 0.085, 0.038], tip: [0.30, 0.40, 0.16], head: [0.40, 0.31, 0.15] };

function smoothstep(a, b, x) {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export function createGrassMaterials(shared, interaction) {
  const splatA = { value: interaction.posTime };
  const splatB = { value: interaction.dirRadius };

  // Player-interaction uniforms (see `updatePlayer` below).
  const uPlayerPos = { value: new THREE.Vector2() };
  const uPlayerVel = { value: new THREE.Vector2() };
  const uPlayerState = { value: new THREE.Vector4(0, 0, 0, 0) };
  const uRipple = { value: new THREE.Vector4(0, 0, -1000, 0) };

  const common = {
    uTime: shared.uTime,
    uOrigin: shared.uOrigin,
    uFieldCenter: { value: new THREE.Vector2() },
    uDenseRadius: { value: 48 },
    uFieldRadius: { value: 64 },
    uDetail: { value: 0.7 },
    uSunDir: shared.uSunDir,
    uSunColor: shared.uSunColor,
    uSunIntensity: shared.uSunIntensity,
    uAmbient: shared.uAmbient,
    uAmbientColor: shared.uAmbientColor,
    uFogColor: shared.uFogColor,
    uFogDensity: shared.uFogDensity,
    uWindStrength: { value: 1 },
    uWindDir: { value: new THREE.Vector2(0.86, 0.32) },
    uAwaken: { value: Array.from({ length: AWAKEN_COUNT }, () => new THREE.Vector4(0, 0, 0, 0)) },
    uAwakenColor: { value: new THREE.Color(1.0, 0.95, 0.55) },
    uSplatA: splatA,
    uSplatB: splatB,
    uStiffness: { value: interaction.params.stiffness },
    uDamping: { value: interaction.params.damping },
    uSecondary: { value: interaction.params.secondary },
    uSoftness: { value: interaction.params.softness },
    uPlayerPos,
    uPlayerVel,
    uPlayerState,
    uRipple
  };

  let lastImpactTime = -Infinity;

  /*
   * Player-driven grass interaction — the headline feature.
   *
   * game.js MUST call this once per frame (after `shared.uTime.value` is set,
   * before the render), passing the player's current state. The grass shader
   * then bends blades away from the feet while walking/running, flattens and
   * ripples outward on landing (scaled by `impact`), keeps the grass pressed
   * under a stationary traveller, and streams a wake when gliding low.
   *
   *   common.updatePlayer({
   *     x, z,        // world-space feet position (metres)
   *     vx, vz,      // horizontal velocity (m/s)
   *     grounded,    // true when standing on the ground
   *     flying,      // true when gliding / flying
   *     impact,      // 0..1 landing impact on the touch-down frame, else 0
   *     altitude,    // metres above the terrain (drives the glide wake)
   *     time         // the same game clock as shared.uTime (seconds)
   *   });
   *
   * Every field is optional; omitted fields keep their previous value. `impact`
   * is an edge value: pass `p.lastLanding` on the frame the player lands and 0
   * on every other frame (the ripple is latched internally, so it can decay
   * after the touch-down frame).
   */
  function updatePlayer(state) {
    if (!state || typeof state !== 'object') return;
    if (typeof state.x === 'number') uPlayerPos.value.x = state.x;
    if (typeof state.z === 'number') uPlayerPos.value.y = state.z;
    if (typeof state.vx === 'number') uPlayerVel.value.x = state.vx;
    if (typeof state.vz === 'number') uPlayerVel.value.y = state.vz;
    if (typeof state.grounded === 'boolean') uPlayerState.value.x = state.grounded ? 1 : 0;
    if (typeof state.flying === 'boolean') uPlayerState.value.y = state.flying ? 1 : 0;
    if (typeof state.altitude === 'number') uPlayerState.value.w = Math.max(0, state.altitude);
    if (typeof state.impact === 'number') {
      uPlayerState.value.z = Math.max(0, Math.min(1, state.impact));
      const now = typeof state.time === 'number' ? state.time : common.uTime.value;
      // Latch a new ripple only when a fresh landing arrives (debounced), so a
      // held non-zero impact doesn't retrigger the ring every frame.
      if (state.impact > 0.02 && now - lastImpactTime > 0.12) {
        uRipple.value.set(
          typeof state.x === 'number' ? state.x : uPlayerPos.value.x,
          typeof state.z === 'number' ? state.z : uPlayerPos.value.y,
          now,
          Math.max(0.05, Math.min(1, state.impact))
        );
        lastImpactTime = now;
      }
    }
  }
  common.updatePlayer = updatePlayer;

  let awakenCursor = 0;

  /*
   * Soul-milestone environment response (§6.4). Optional; safe to ignore.
   *
   *   common.awakenRegion(x, z, radius, strength)
   *
   * Records a region in a small GPU uniform ring (`uAwaken[4]`). Inside the
   * radius, grass shifts toward `uAwakenColor` (a warm luminous gold) and
   * wildflowers grow and brighten, both pulsing gently with the game clock.
   * `strength` is 0..1; `radius` is metres. Call `common.clearAwaken()` to
   * reset every region. Up to 4 regions are remembered; older ones are
   * overwritten in ring order.
   */
  function awakenRegion(x, z, radius, strength = 1) {
    const slot = common.uAwaken.value[awakenCursor % AWAKEN_COUNT];
    slot.set(x, z, Math.max(0, radius), Math.max(0, Math.min(1, strength)));
    awakenCursor += 1;
    return awakenCursor;
  }
  function clearAwaken() {
    for (const v of common.uAwaken.value) v.set(0, 0, 0, 0);
    awakenCursor = 0;
  }
  common.awakenRegion = awakenRegion;
  common.clearAwaken = clearAwaken;

  const grass = new THREE.ShaderMaterial({
    uniforms: common,
    vertexShader: /* glsl */ `
      precision highp float;
      attribute vec3 aOffset;
      attribute vec4 aParams;   // height, width, phase, yaw
      attribute vec4 aParams2;  // a, b, patchiness, gustPhase
      attribute vec3 aRoot;
      attribute vec3 aTip;
      attribute float aType;    // 0 grass, 1 wheat, 2 lavender, 3 reeds, 4 fern
      attribute vec4 aHead;     // headStart, headAmount, headBlend, unused
      attribute vec3 aHeadColor;
      attribute float aV;
      uniform float uTime, uWindStrength, uSunIntensity, uAmbient, uDenseRadius, uFieldRadius, uDetail;
      uniform vec2 uOrigin, uWindDir, uFieldCenter;
      uniform vec3 uSunDir, uSunColor, uAmbientColor;
      varying vec3 vColor;
      varying float vFog;
      ${SPLAT_GLSL}
      ${WIND_GLSL}
      ${PLAYER_GLSL}
      ${AWAKEN_GLSL}
      ${FOG_GLSL}
      void main() {
        // Continuous distance LOD (§6.2): full blades inside uDenseRadius, then
        // a smooth shrink/thin/desaturate across the halo until blades merge
        // into the terrain detail at uFieldRadius. No hard ring, no flat gap.
        float ring = length(aOffset.xz - uFieldCenter);
        float edge = smoothstep(uDenseRadius, uFieldRadius, ring);
        float fade = 1.0 - edge;
        float thin = edge * (0.85 - 0.40 * uDetail);
        if (fade < 0.01 || aParams2.w < thin) {
          vColor = vec3(0.0);
          vFog = 1.0;
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }

        float v = aV;
        float height = aParams.x * fade;
        float width  = aParams.y * (0.55 + 0.45 * fade);
        float phase = aParams.z;
        float yaw = aParams.w;
        float a = aParams2.x;
        float b = aParams2.y;
        float patchiness = aParams2.z;
        float gustPhase = aParams2.w;

        // Seed head / plume: a width bulge plus a colour shift across a band
        // near the tip (wheat spike, lavender tuft, reed plume). Disabled when
        // aHead.y is 0 (grass / fern).
        float headBand = step(0.01, aHead.y) * smoothstep(aHead.x, aHead.x + 0.06, v) * (1.0 - smoothstep(0.93, 1.0, v));
        width *= 1.0 + aHead.y * headBand;

        // Wind + splats + continuous player influence.
        float splatEnergy, playerEnergy;
        vec2 splat = applySplats(aOffset.xz, phase, uTime, splatEnergy);
        vec2 player = playerInfluence(aOffset.xz, uTime, playerEnergy);
        vec2 wind = windBend(aOffset.xz, phase, gustPhase, patchiness, a, b);
        vec2 bend = wind * 0.85 + splat + player;
        float bendLen = length(bend);
        bend *= min(1.0, 1.8 / max(bendLen, 0.0001));

        // Fieldwork 10-vertex blade: quadratic bend, natural lean, lateral
        // spread and arch droop. Width tapers as (1 - v²) so the tip stays
        // a point rather than a flat card. Ferns arch harder, like a frond.
        vec3 absWorld = aOffset;
        absWorld.y -= 0.045;
        float vv = v * v;
        vec2 side = vec2(cos(yaw), sin(yaw));
        vec2 perp = vec2(-side.y, side.x);
        float arch = 1.0 + 1.4 * step(3.5, aType);
        float spread = 1.0 + 1.6 * step(3.5, aType);
        absWorld.xz += side * position.x * width * (1.0 - vv);
        absWorld.xz += bend * height * vv;
        absWorld.xz += side * (0.10 * v * (a - 0.5)) * height;
        absWorld.xz += perp * ((a - 0.5) * vv * 0.60 * spread) * height;
        float droop = min(0.68, 0.19 * bendLen * bendLen * arch);
        absWorld.y += position.y * height * (1.0 - droop * vv);

        vec3 renderWorld = absWorld - vec3(uOrigin.x, 0.0, uOrigin.y);
        vec3 viewVec = cameraPosition - renderWorld;
        float dist = length(viewVec);
        vec3 viewDir = viewVec / max(dist, 0.0001);

        vec3 n = normalize(vec3(-bend.x * 0.75, 1.0, -bend.y * 0.75));
        float diff = max(dot(n, uSunDir), 0.0);
        float upness = clamp(n.y, 0.0, 1.0);

        // Fieldwork colour: root->tip blend, gust tint, per-blade shade/exposure,
        // ambient occlusion, backlit translucency and tip shimmer.
        float gust = fieldworkGust(aOffset.xz, patchiness, phase, gustPhase);
        float shade = clamp(0.30 + 0.42 * a + 0.28 * b + 0.10 * gust * uWindStrength, 0.0, 1.0);
        vec3 color = mix(aRoot, aTip, pow(v, 0.8));
        float tint = 0.82 + 0.18 * b + 0.08 * a + 0.14 * max(0.0, gust) * v * uWindStrength;
        color *= tint;
        // Seed head / plume colour: blend toward the head colour and darken a
        // touch across the same tip band the width bulge used.
        color = mix(color, aHeadColor, aHead.z * headBand);
        color *= 1.0 - 0.16 * aHead.y * headBand;
        // Fade far blades toward their root (ground) tone as they shrink, so
        // the halo merges seamlessly into the terrain texture (§6.2).
        color = mix(color, aRoot, edge * 0.8);

        float ao = mix(0.54, 1.0, smoothstep(0.0, 0.55, v));
        vec3 ambient = uAmbientColor * (uAmbient * 0.72) * (0.60 + 0.40 * upness);
        float back = pow(max(dot(viewDir, uSunDir), 0.0), 2.2);
        vec3 sun = uSunColor * uSunIntensity * (diff * 0.36 + 0.08 + back * 0.62);
        float exposure = (0.60 + 0.68 * shade) * (1.0 - 0.25 * edge);
        vColor = color * (ambient + sun) * ao * exposure;
        float glow = pow(v, 4.0) * pow(a, 8.0) * 0.59;
        vColor += color * glow * uSunColor * uSunIntensity * (0.55 + back * 1.2);
        // Soul-awakened tint and tip glow (§6.4).
        float awake = awakenGlow(aOffset.xz);
        vColor = mix(vColor, uAwakenColor * (uAmbientColor * (uAmbient * 0.6) + uSunColor * uSunIntensity * 0.5), awake * 0.5);
        vColor += color * uAwakenColor * awake * (0.5 + 1.1 * glow) * uSunIntensity;
        // A faint lift where the traveller disturbs the field.
        vColor += color * (splatEnergy + playerEnergy) * 0.05 * uSunColor * uSunIntensity;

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
      uniform float uTime, uWindStrength, uSunIntensity, uAmbient, uDenseRadius, uFieldRadius, uDetail;
      uniform vec2 uOrigin, uWindDir, uFieldCenter;
      uniform vec3 uSunDir, uSunColor, uAmbientColor;
      varying vec2 vUv;
      varying vec3 vColor;
      varying float vFog;
      ${SPLAT_GLSL}
      ${WIND_GLSL}
      ${PLAYER_GLSL}
      ${AWAKEN_GLSL}
      ${FOG_GLSL}
      void main() {
        float ring = length(aOffset.xz - uFieldCenter);
        float edge = smoothstep(uDenseRadius, uFieldRadius, ring);
        float fade = 1.0 - edge;
        float thin = edge * (0.85 - 0.40 * uDetail);
        if (fade < 0.02 || aParams.w < thin) {
          vUv = vec2(0.0);
          vColor = vec3(0.0);
          vFog = 1.0;
          gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
          return;
        }
        vUv = uv;
        float height = aParams.x * fade;
        float size = aParams.y * fade;
        float phase = aParams.z;
        float tint = aParams.w;
        float awake = awakenGlow(aOffset.xz);
        size *= 1.0 + 0.9 * awake;

        float splatEnergy, playerEnergy;
        vec2 splat = applySplats(aOffset.xz, phase, uTime, splatEnergy);
        vec2 player = playerInfluence(aOffset.xz, uTime, playerEnergy);
        vec2 wind = windBend(aOffset.xz, phase, 0.0, tint, 0.5, tint);
        vec2 bend = wind * 0.95 + splat * 1.25 + player * 1.4;
        float bendLen = length(bend);
        bend *= min(1.0, 1.35 / max(bendLen, 0.0001));

        vec3 absWorld = aOffset;
        absWorld.xz += bend * (height * 0.9 + 0.15 * position.y);
        absWorld.y += height * (1.0 - 0.18 * min(1.2, bendLen)) + 0.04;

        vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
        vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
        absWorld += right * position.x * size + up * position.y * size;

        vec3 renderWorld = absWorld - vec3(uOrigin.x, 0.0, uOrigin.y);
        vec3 viewVec = cameraPosition - renderWorld;
        float dist = length(viewVec);
        vec3 n = normalize(vec3(-bend.x * 0.6, 1.0, -bend.y * 0.6));
        float diff = max(dot(n, uSunDir), 0.0);
        float facing = abs(dot(normalize(viewVec), vec3(0.0, 0.0, 1.0)));
        float ao = 0.72 + 0.28 * facing;
        float back = pow(max(dot(normalize(viewVec), uSunDir), 0.0), 2.0);
        vec3 ambient = uAmbientColor * (uAmbient * 0.80);
        vec3 sun = uSunColor * uSunIntensity * (diff * 0.30 + 0.14 + back * 0.32);
        vColor = aColor * (ambient + sun) * ao * 0.88;
        vColor = mix(vColor, uAwakenColor * (uAmbientColor * (uAmbient * 0.8) + uSunColor * uSunIntensity * 0.4), awake * 0.45);
        vColor += aColor * uAwakenColor * awake * 0.5 * uSunIntensity;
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

/* Fieldwork's 10-vertex curved blade: five left/right pairs drawn as a
 * triangle strip. `aV` is 0 at the root and 1 at the tip (steps of 0.25).
 * The shader tapers width with (1 - v²) and bends the spine with v², so
 * the extra segments read as a living curve rather than a flat card. */
export const BLADE_VERTEX_COUNT = 10;
const RIBBON_POS = new Float32Array([
  -0.5, 0.00, 0.0,
   0.5, 0.00, 0.0,
  -0.5, 0.25, 0.0,
   0.5, 0.25, 0.0,
  -0.5, 0.50, 0.0,
   0.5, 0.50, 0.0,
  -0.5, 0.75, 0.0,
   0.5, 0.75, 0.0,
  -0.5, 1.00, 0.0,
   0.5, 1.00, 0.0
]);
const RIBBON_V = new Float32Array([0, 0, 0.25, 0.25, 0.5, 0.5, 0.75, 0.75, 1, 1]);
const RIBBON_INDEX = [
  0, 2, 1, 1, 2, 3,
  2, 4, 3, 3, 4, 5,
  4, 6, 5, 5, 6, 7,
  6, 8, 7, 7, 8, 9
];

/* A fern frond: a spine of paired, drooping leaflets. Six leaflet pairs fan
 * out from the centre line, widest in the middle and tapering toward the tip
 * (the shader's `(1 - v*v)` width taper does the rest). */
const FERN_LEAFLETS = [0.18, 0.32, 0.46, 0.60, 0.74, 0.88];
const FERN_HALF = [0.30, 0.55, 0.70, 0.70, 0.55, 0.35];
const FERN_POS = new Float32Array(FERN_LEAFLETS.length * 6 * 3);
const FERN_V = new Float32Array(FERN_LEAFLETS.length * 6);
const FERN_INDEX = [];
for (let k = 0; k < FERN_LEAFLETS.length; k++) {
  const vL = FERN_LEAFLETS[k];
  const wL = FERN_HALF[k];
  const base = k * 6;
  const drop = 0.04;
  // right leaflet (triangle): stem base, stem top, outward-drooping tip
  FERN_POS.set([0.012, vL - 0.02, 0.0, 0.012, vL + 0.02, 0.0, wL, vL - drop, 0.0], base * 3);
  // left leaflet (triangle)
  FERN_POS.set([-0.012, vL - 0.02, 0.0, -0.012, vL + 0.02, 0.0, -wL, vL - drop, 0.0], (base + 3) * 3);
  FERN_V.fill(vL, base, base + 6);
  FERN_INDEX.push(base, base + 1, base + 2, base + 3, base + 4, base + 5);
}

function foliageGeometry(positions, v, indices, offsets, params, params2, roots, tips, type, head, headColor, count) {
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('aV', new THREE.BufferAttribute(v, 1));
  geometry.setIndex(indices);
  geometry.setAttribute('aOffset', new THREE.InstancedBufferAttribute(offsets.subarray(0, count * 3), 3));
  geometry.setAttribute('aParams', new THREE.InstancedBufferAttribute(params.subarray(0, count * 4), 4));
  geometry.setAttribute('aParams2', new THREE.InstancedBufferAttribute(params2.subarray(0, count * 4), 4));
  geometry.setAttribute('aRoot', new THREE.InstancedBufferAttribute(roots.subarray(0, count * 3), 3));
  geometry.setAttribute('aTip', new THREE.InstancedBufferAttribute(tips.subarray(0, count * 3), 3));
  geometry.setAttribute('aType', new THREE.InstancedBufferAttribute(type.subarray(0, count), 1));
  geometry.setAttribute('aHead', new THREE.InstancedBufferAttribute(head.subarray(0, count * 4), 4));
  geometry.setAttribute('aHeadColor', new THREE.InstancedBufferAttribute(headColor.subarray(0, count * 3), 3));
  geometry.instanceCount = count;
  return geometry;
}

/* A coarse biome grid (B+1)^2 so per-blade biome sampling stays cheap. */
function makeBiomeGrid(terrain, tx, tz, B) {
  const size = GRASS_TILE;
  const x0 = tx * size;
  const z0 = tz * size;
  const stride = B + 1;
  const heights = new Float32Array(stride * stride);
  const slopes = new Float32Array(stride * stride);
  for (let gz = 0; gz <= B; gz++) {
    for (let gx = 0; gx <= B; gx++) {
      const x = x0 + (gx / B) * size;
      const z = z0 + (gz / B) * size;
      const e = 0.6;
      const h = terrain.heightAt(x, z);
      heights[gz * stride + gx] = h;
      slopes[gz * stride + gx] = Math.hypot(
        terrain.heightAt(x - e, z) - terrain.heightAt(x + e, z),
        terrain.heightAt(x, z - e) - terrain.heightAt(x, z + e)
      ) / (2 * e);
    }
  }
  const bio = new Array(stride * stride);
  for (let gz = 0; gz <= B; gz++) {
    for (let gx = 0; gx <= B; gx++) {
      const i = gz * stride + gx;
      const x = x0 + (gx / B) * size;
      const z = z0 + (gz / B) * size;
      bio[i] = terrain.biomeAt(x, z, heights[i], slopes[i]);
    }
  }
  return { bio, B };
}

/* Bilinearly interpolate the biome grid at a tile-local position, adding the
 * `reed` weight: wet (high moisture), flat, non-rocky lowland. */
function sampleWeights(grid, lx, lz) {
  const size = GRASS_TILE;
  const B = grid.B;
  const stride = B + 1;
  const gx = (lx / size) * B;
  const gz = (lz / size) * B;
  const ix = Math.min(B - 1, Math.floor(gx));
  const iz = Math.min(B - 1, Math.floor(gz));
  const fx = gx - ix;
  const fz = gz - iz;
  const bio = grid.bio;
  const a = bio[iz * stride + ix];
  const b = bio[iz * stride + ix + 1];
  const c = bio[(iz + 1) * stride + ix];
  const d = bio[(iz + 1) * stride + ix + 1];
  const w00 = (1 - fx) * (1 - fz);
  const w10 = fx * (1 - fz);
  const w01 = (1 - fx) * fz;
  const w11 = fx * fz;
  const mix = (k) => a[k] * w00 + b[k] * w10 + c[k] * w01 + d[k] * w11;
  const meadow = mix('meadow');
  const gold = mix('gold');
  const heather = mix('heather');
  const wild = mix('wild');
  const rock = mix('rock');
  const moisture = mix('moisture');
  const slope = mix('slope');
  const reed = smoothstep(0.56, 0.72, moisture) * (1.0 - rock) * (1.0 - smoothstep(0.14, 0.45, slope));
  return { meadow, gold, heather, wild, rock, reed, moisture, slope };
}

/* Build one 16 m x 16 m foliage tile. Absolute world coordinates. */
export function buildGrassTile(terrain, tx, tz, count) {
  const size = GRASS_TILE;
  const x0 = tx * size;
  const z0 = tz * size;
  const random = terrain.tileRandom(tx, tz, 1);

  const grid = makeBiomeGrid(terrain, tx, tz, 5);

  const cap = Math.max(1, count);
  const offsets = new Float32Array(cap * 3);
  const params = new Float32Array(cap * 4);
  const params2 = new Float32Array(cap * 4);
  const roots = new Float32Array(cap * 3);
  const tips = new Float32Array(cap * 3);
  const type = new Float32Array(cap);
  const head = new Float32Array(cap * 4);
  const headColor = new Float32Array(cap * 3);
  let written = 0;

  for (let i = 0; i < cap; i++) {
    const lx = random() * size;
    const lz = random() * size;
    const weights = sampleWeights(grid, lx, lz);
    // Rocky ground stays thin: most blades are dropped, the few that remain
    // are short sparse grass.
    if (weights.rock > 0.45 && random() < (weights.rock - 0.35) * 1.25) continue;

    const x = x0 + lx;
    const z = z0 + lz;
    const y = terrain.heightAt(x, z);

    // Choose a flora type from the local biome weights. Wild spots grow the
    // wild-green grass that ferns and wildflowers live among.
    let kind;
    let paletteKey;
    if (weights.rock > 0.42) {
      kind = 'grass';
      paletteKey = 'rock';
    } else {
      const grassW = weights.meadow + weights.wild * 0.55;
      const wheatW = weights.gold;
      const lavenderW = weights.heather;
      const reedW = weights.reed;
      const total = grassW + wheatW + lavenderW + reedW;
      const pick = random() * total;
      if (pick < grassW) {
        kind = 'grass';
        paletteKey = weights.wild > weights.meadow ? 'wild' : 'meadow';
      } else if (pick < grassW + wheatW) {
        kind = 'wheat';
        paletteKey = 'gold';
      } else if (pick < grassW + wheatW + lavenderW) {
        kind = 'lavender';
        paletteKey = 'heather';
      } else {
        kind = 'reeds';
        paletteKey = 'reed';
      }
    }

    // Fieldwork-style per-blade random keys: `a` (natural lean + glow), `b`
    // (wind variation + width), `patchiness` (phase), `gustPhase` (thinning rnd).
    const a = random();
    const b = random();
    const patchiness = random();
    const gustPhase = random();
    const phase = random() * Math.PI * 2;
    const yaw = random() * Math.PI * 2;
    const tint = random();
    const bright = 0.88 + random() * 0.22;

    const profile = PROFILE[kind];
    let height = profile.h[0] + random() * profile.h[1];
    let width = profile.w[0] + random() * profile.w[1];
    // Taller, more varied blades so the wind motion reads.
    height *= 0.68 + 0.56 * a;
    width *= 0.62 + 0.76 * b;

    // Colours: the biome palette, or a dedicated reed palette. The seed head
    // uses the bright/dry "tipB" tone (golden spike, purple tuft, brown plume).
    let root;
    let tip;
    let tipB;
    let headCol;
    if (paletteKey === 'reed') {
      root = REED.root;
      tip = REED.tip;
      tipB = REED.tip;
      headCol = REED.head;
    } else {
      const p = PALETTES[paletteKey];
      root = p.root;
      tip = p.tip;
      tipB = p.tipB;
      headCol = p.tipB;
    }

    const f = FLORA[kind];
    let headStart = 0;
    let headAmount = 0;
    let headBlend = 0;
    if (f.headAmount > 0) {
      headStart = f.headStart + random() * 0.12;
      headAmount = f.headAmount * (0.75 + random() * 0.5);
      headBlend = f.headBlend * (0.85 + random() * 0.15);
    }

    offsets[written * 3] = x;
    offsets[written * 3 + 1] = y;
    offsets[written * 3 + 2] = z;
    params[written * 4] = height;
    params[written * 4 + 1] = width;
    params[written * 4 + 2] = phase;
    params[written * 4 + 3] = yaw;
    params2[written * 4] = a;
    params2[written * 4 + 1] = b;
    params2[written * 4 + 2] = patchiness;
    params2[written * 4 + 3] = gustPhase;
    roots[written * 3] = root[0] * bright;
    roots[written * 3 + 1] = root[1] * bright;
    roots[written * 3 + 2] = root[2] * bright;
    const tipR = tip[0] + (tipB[0] - tip[0]) * tint * 0.72;
    const tipG = tip[1] + (tipB[1] - tip[1]) * tint * 0.72;
    const tipBc = tip[2] + (tipB[2] - tip[2]) * tint * 0.72;
    tips[written * 3] = tipR * bright;
    tips[written * 3 + 1] = tipG * bright;
    tips[written * 3 + 2] = tipBc * bright;
    type[written] = f.type;
    head[written * 4] = headStart;
    head[written * 4 + 1] = headAmount;
    head[written * 4 + 2] = headBlend;
    head[written * 4 + 3] = 0;
    headColor[written * 3] = headCol[0];
    headColor[written * 3 + 1] = headCol[1];
    headColor[written * 3 + 2] = headCol[2];
    written++;
  }

  return foliageGeometry(RIBBON_POS, RIBBON_V, RIBBON_INDEX, offsets, params, params2, roots, tips, type, head, headColor, written);
}

/* Sparse fern fronds for the wild biome. Own instanced geometry, same material. */
export function buildFernTile(terrain, tx, tz, count) {
  const size = GRASS_TILE;
  const x0 = tx * size;
  const z0 = tz * size;
  const random = terrain.tileRandom(tx, tz, 23);
  const grid = makeBiomeGrid(terrain, tx, tz, 5);
  const p = PALETTES.wild;

  const cap = Math.max(1, count);
  const offsets = new Float32Array(cap * 3);
  const params = new Float32Array(cap * 4);
  const params2 = new Float32Array(cap * 4);
  const roots = new Float32Array(cap * 3);
  const tips = new Float32Array(cap * 3);
  const type = new Float32Array(cap);
  const head = new Float32Array(cap * 4);
  const headColor = new Float32Array(cap * 3);
  let written = 0;

  for (let i = 0; i < cap; i++) {
    const lx = random() * size;
    const lz = random() * size;
    const w = sampleWeights(grid, lx, lz);
    const fernChance = w.wild * 0.15;
    if (w.rock > 0.30) continue;
    if (random() > fernChance) continue;

    const x = x0 + lx;
    const z = z0 + lz;
    const y = terrain.heightAt(x, z);
    const a = random();
    const b = random();
    const patchiness = random();
    const gustPhase = random();
    const phase = random() * Math.PI * 2;
    const yaw = random() * Math.PI * 2;
    const bright = 0.86 + random() * 0.24;

    const profile = PROFILE.fern;
    const height = (profile.h[0] + random() * profile.h[1]) * (0.72 + 0.5 * a);
    const width = profile.w[0] + random() * profile.w[1];
    const tint = random();

    offsets[written * 3] = x;
    offsets[written * 3 + 1] = y;
    offsets[written * 3 + 2] = z;
    params[written * 4] = height;
    params[written * 4 + 1] = width;
    params[written * 4 + 2] = phase;
    params[written * 4 + 3] = yaw;
    params2[written * 4] = a;
    params2[written * 4 + 1] = b;
    params2[written * 4 + 2] = patchiness;
    params2[written * 4 + 3] = gustPhase;
    roots[written * 3] = p.root[0] * bright;
    roots[written * 3 + 1] = p.root[1] * bright;
    roots[written * 3 + 2] = p.root[2] * bright;
    tips[written * 3] = (p.tip[0] + (p.tipB[0] - p.tip[0]) * tint * 0.6) * bright;
    tips[written * 3 + 1] = (p.tip[1] + (p.tipB[1] - p.tip[1]) * tint * 0.6) * bright;
    tips[written * 3 + 2] = (p.tip[2] + (p.tipB[2] - p.tip[2]) * tint * 0.6) * bright;
    type[written] = FLORA.fern.type;
    head[written * 4] = 0;
    head[written * 4 + 1] = 0;
    head[written * 4 + 2] = 0;
    head[written * 4 + 3] = 0;
    headColor[written * 3] = 0;
    headColor[written * 3 + 1] = 0;
    headColor[written * 3 + 2] = 0;
    written++;
  }

  return foliageGeometry(FERN_POS, FERN_V, FERN_INDEX, offsets, params, params2, roots, tips, type, head, headColor, written);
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
