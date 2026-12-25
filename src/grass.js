import * as THREE from 'three';
import { FOG_GLSL } from './glsl.js';
import { GRASS_TILE } from './terrain.js';
import { SPLAT_COUNT } from './interaction.js';

/*
 * Instanced grass blades and wildflowers.
 *
 * All instance data is in absolute world space. The vertex shaders subtract
 * the floating origin, so rebasing the world never moves a plant on screen.
 *
 * The wind / gust / colour / translucency model is ported from the Fieldwork
 * renderer (fieldwork-core.js `windSample` + `bladeColor`, and meadow.js's
 * field shader): a travelling-wave phase with a gust envelope, a quadratic
 * blade bend with a natural lean and arch droop, and a per-blade "shade"
 * term that drives exposure, tip shimmer and backlit translucency.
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
 * Fieldwork's wind model. `fieldworkGust` is the travelling-wave phase plus a
 * second harmonic (the "gust"), and `windBend` turns that into a directional
 * bend with a per-blade steady lean and a little lateral swirl.
 */
const WIND_GLSL = /* glsl */ `
  float fieldworkGust(vec2 xz, float patchiness, float phase, float gustPhase) {
    float wp = xz.x * 1.52 + xz.y * 0.97 - uTime * (1.65 + 0.63 * uWindStrength)
             + patchiness * 2.7 + phase * 0.31;
    return sin(wp) + 0.42 * sin(wp * 1.85 + xz.y * 0.5 + uTime + gustPhase * 6.2831);
  }

  vec2 windBend(vec2 xz, float phase, float gustPhase, float patchiness, float a, float b) {
    float gust = fieldworkGust(xz, patchiness, phase, gustPhase);
    float flutter = 0.09 * sin(uTime * 5.0 + a * 15.0 + xz.x * 4.0);
    vec2 dir = normalize(uWindDir + vec2(0.0001));
    vec2 push = dir * (uWindStrength * (0.34 + 0.24 * gust + flutter));
    push += dir * (b - 0.5) * 0.18;                       // steady per-blade lean
    push += vec2(-dir.y, dir.x) * (0.04 + 0.07 * gust);   // lateral swirl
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

        // Wind + splats + continuous player influence.
        float splatEnergy, playerEnergy;
        vec2 splat = applySplats(aOffset.xz, phase, uTime, splatEnergy);
        vec2 player = playerInfluence(aOffset.xz, uTime, playerEnergy);
        vec2 wind = windBend(aOffset.xz, phase, gustPhase, patchiness, a, b);
        vec2 bend = wind * 0.72 + splat + player;
        float bendLen = length(bend);
        bend *= min(1.0, 1.5 / max(bendLen, 0.0001));

        // Fieldwork blade shape: quadratic bend + natural lean + arch droop.
        vec3 absWorld = aOffset;
        absWorld.y -= 0.045;
        float vv = v * v;
        vec2 side = vec2(cos(yaw), sin(yaw));
        vec2 perp = vec2(-side.y, side.x);
        absWorld.xz += side * position.x * width * (1.0 - vv);
        absWorld.xz += bend * height * vv;
        absWorld.xz += side * (0.10 * v * (a - 0.5)) * height;
        absWorld.xz += perp * ((a - 0.5) * vv * 0.36) * height;
        float droop = min(0.68, 0.19 * bendLen * bendLen * 1.3);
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

function bladeGeometry(offsets, params, params2, roots, tips, count) {
  const geometry = new THREE.InstancedBufferGeometry();
  // A tapered ribbon with a mid segment for curvature: two base corners, two
  // mid corners, and a tip. aV tracks the parametric height along the blade.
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
  geometry.setAttribute('aParams2', new THREE.InstancedBufferAttribute(params2.subarray(0, count * 4), 4));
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
  const params2 = new Float32Array(cap * 4);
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

    // Fieldwork-style per-blade random keys: `a` (natural lean + glow), `b`
    // (wind variation + width), `patchiness` (phase), `gustPhase` (thinning rnd).
    const a = random();
    const b = random();
    const patchiness = random();
    const gustPhase = random();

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
    // More natural per-blade variation in height and width.
    height *= 0.72 + 0.56 * a;
    width *= 0.62 + 0.76 * b;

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
    params2[written * 4] = a;
    params2[written * 4 + 1] = b;
    params2[written * 4 + 2] = patchiness;
    params2[written * 4 + 3] = gustPhase;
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

  return bladeGeometry(offsets, params, params2, roots, tips, written);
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
