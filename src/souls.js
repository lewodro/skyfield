/*
 * Lost souls, dormant sanctuaries and the bond that reconnects them.
 *
 * Souls are NOT pickups. Each is a small, drifting presence with a distinct
 * temperament (shy / curious / windrider), an atmospheric trail and a faint
 * glow. They are placed sparsely and deterministically from the world seed, so
 * finding one always feels like a discovery rather than a grind. Once found a
 * soul stops wandering, joins the traveller, and follows in a trailing
 * constellation — a "bond" of faint light ties it (and its siblings) to the
 * traveller.
 *
 * The vertical slice closes the loop (§10). Each soul belongs to a "region" —
 * a SPAN×SPAN block of soul cells that shares one deterministic sanctuary, a
 * dormant marker (a ring of stones and a faint light column) in the field. The
 * loop is:
 *
 *   discover a lost soul  →  establish the bond (it follows in formation)  →
 *   guide the constellation through the landscape  →  reunite them at their
 *   dormant sanctuary  →  the sanctuary awakens and the environment responds:
 *   grass shifts to a luminous gold and blooms (env.world.awakenRegion), a
 *   celebratory gust bursts out, and a wind current opens so the traveller can
 *   ride the new sky (emitted as a windRiver payload for game.js).
 *
 * Everything is deterministic from the seed, so the same region always has the
 * same souls, the same sanctuary, and the same awakening.
 *
 * The module mirrors the point-cloud style of motes.js: one additive Points
 * cloud for the cores, one for the trails, a thin additive LineSegments for the
 * bonds, and (via src/sanctuary.js) a Points + LineSegments pair for the
 * dormant sanctuary markers. Everything is stored in ABSOLUTE world coordinates
 * and the shaders subtract shared.uOrigin, so origin rebasing (world.setOrigin)
 * needs no per-frame buffer work.
 *
 * ---------------------------------------------------------------------------
 * CONSTRUCTOR
 *   createSouls(scene, terrain, shared, env)
 *
 *   - scene   THREE.Scene (the souls render into it)
 *   - terrain terrain object with heightAt(x, z) -> number (from terrain.js)
 *   - shared  the shared uniform bag (src/shared.js). We read, never write:
 *             uOrigin (Vector2), uFogDensity, uAmbient, uWind.
 *   - env     an object game.js constructs. This module is DEFENSIVE: every
 *             env field is optional and safely stubbed, so it can be
 *             constructed with `{}` for smoke tests.
 *
 *   env contract (all optional):
 *     env.seed           number  world seed; defaults to terrain.seed || 1
 *     env.getPlayer      () => playerState   fallback if update() is called
 *                                            without a state argument
 *     env.windField      WindField instance  used ONLY to read ambient wind for
 *                                            the "windrider" souls:
 *                                            windField.sample(x, z, time) ->
 *                                              { x, z, y }
 *                                            We NEVER call activateRiver() here —
 *                                            game.js does that in the callbacks.
 *     env.world          World instance      environment response. On awakening
 *                                            we call env.world.awakenRegion(x, z,
 *                                            radius, strength) directly (guarded;
 *                                            falls back to env.grassMaterials).
 *     env.grassMaterials { common: { awakenRegion } }  fallback if env.world is
 *                                            absent or lacks the method.
 *     env.bursts         Bursts instance     bursts.spawn(x, y, z, count, speed)
 *                                            fired on connection + awakening.
 *     env.audio          AudioEngine         READ ONLY — referenced for docs so
 *                                            game.js knows where sounds go.
 *
 * ---------------------------------------------------------------------------
 * RETURNED API (object)
 *   update(state, dt, pointScale?)   advance the simulation.
 *       state = live player snapshot (player.snapshot(): x,y,z,vx,vy,vz,yaw,
 *               flying,grounded,energy,maxEnergy,lights,altitude,speed,...)
 *       dt    = frame delta seconds
 *       pointScale = optional, same "pixel scale" motes.js receives
 *                    (post.height / (2 * tan(fov/2))). Defaults to a sane
 *                    constant if omitted.
 *   discover(state)   attempt collection each frame. Returns an array of the
 *                     souls connected THIS frame (same payload shape as
 *                     onConnect). Also fires onConnect / onAllConnected.
 *   dispose()         remove meshes and free GPU resources.
 *   setPointScale(s)  override the point scale used by update (optional).
 *
 *   Assignable callbacks (game.js sets these after construction):
 *     api.onConnect(soul)         called once per newly-found soul.
 *     api.onAllConnected(info)    called when every nearby soul is bonded.
 *     api.onAwaken(info)          called when a sanctuary is awakened (§10).
 *
 *   Read-only getters:
 *     api.count        number  souls currently tracked (lost + following +
 *                              releasing)
 *     api.connected    number  souls currently following in formation
 *     api.total        number  souls discovered this session (cumulative)
 *     api.remaining    number  nearby souls not yet found
 *     api.bondCount    number  sanctuaries awakened this session (progression)
 *     api.bondLevel    number  souls reunited this session (progression)
 *     api.soulInteraction 0..1  a short "bond pulse" for the avatar embroidery
 *                              (spikes to 1 on connect/awaken, then decays)
 *     api.sanctuaries  array   live sanctuary summaries (for HUD / save)
 *
 * ---------------------------------------------------------------------------
 * EVENTS game.js must wire (the module only emits; it never touches the
 * player, audio, UI or wind field directly):
 *
 *   onConnect(soul)
 *     soul = {
 *       id, x, y, z, kind ('shy'|'curious'|'windrider'),
 *       home: { x, y, z },
 *       region: { rx, rz },   // the sanctuary region this soul belongs to
 *       connected,            // souls following now (incl. this one)
 *       total,                // souls discovered this session
 *       windRiver             // suggested celebratory gust (see below)
 *     }
 *
 *   onAllConnected(info)
 *     info = {
 *       connected, total,
 *       region: { cx, cz },   // SOUL_CELL index where the area was cleared
 *       windRiver             // suggested path-opening river (see below)
 *     }
 *
 *   onAwaken(info)   — fired once per sanctuary awakening.
 *     info = {
 *       region:   { rx, rz },            // sanctuary region (world cell index)
 *       sanctuary:{ x, y, z, key },      // the awakened sanctuary
 *       windRiver,                       // the current that opens (see below)
 *       released: [ soulSummary, ... ],  // souls reunited into the sanctuary
 *       connected,                       // souls still following (after release)
 *       total,                           // souls discovered this session
 *       bondCount,                       // sanctuaries awakened so far
 *       bondLevel,                       // souls reunited so far
 *       regionCount                      // return value of awakenRegion()
 *     }
 *     game.js will typically:
 *       (a) env.windField.activateRiver(info.windRiver.cx, info.windRiver.cz,
 *           info.windRiver.radius, info.windRiver.dirX, info.windRiver.dirZ,
 *           info.windRiver.strength, info.windRiver.lifetime,
 *           info.windRiver.updraft)
 *       (b) play a sound + show a toast + a burst, and drive the avatar with
 *           this.souls.bondLevel / this.souls.soulInteraction.
 *     NOTE: the grass awakening is performed HERE (env.world.awakenRegion);
 *     game.js does not need to re-apply it, only the wind river + feedback.
 *
 *   windRiver payload (present on onConnect/onAllConnected/onAwaken):
 *     { cx, cz, radius, dirX, dirZ, strength, lifetime, updraft }
 *       - cx/cz       river centre (world units)
 *       - radius      influence radius
 *       - dirX/dirZ   unit direction along the traveller's heading/velocity
 *       - strength    horizontal boost (world units/s at centre)
 *       - lifetime    seconds
 *       - updraft     vertical lift (positive = up)
 *     The values are already normalised/ready to pass straight to
 *     windField.activateRiver(...). Direction is the player's travel direction
 *     (velocity when moving fast, otherwise yaw), so the path opens ahead.
 * ---------------------------------------------------------------------------
 */

import * as THREE from 'three';
import { mulberry32, seedFrom, clamp } from './noise.js';
import { shared as defaultShared } from './shared.js';
import { createSanctuaryMarkers } from './sanctuary.js';

const SOUL_CELL = 96;        // one "large cell"; a few souls live in each
const LOAD_RADIUS = 3;        // cells streamed around the player (7x7)
const HORIZON = 200;          // only souls this close are tracked & visible
const CLEAR_RADIUS = 90;      // "area cleared" radius for onAllConnected
const SOUL_SALT = 9091;       // distinct from motes' 977 so placement differs
const CAPACITY_LOST = 28;
const CAPACITY_FOLLOWING = 64;
const CAPACITY = CAPACITY_LOST + CAPACITY_FOLLOWING;
const TRAIL_CAPACITY = 240;
const GOLDEN = 2.39996322995; // spreads the constellation evenly
const DEFAULT_POINT_SCALE = 360;

/* --- sanctuary / reunion tuning (§10) --- */
const SANCTUARY_SPAN = 3;     // a sanctuary region is SPAN×SPAN soul cells
const SANCTUARY_MAX_SOULS = 4;// cap the "required" souls per region (no grind)
const SANCTUARY_LOAD_RADIUS = 2; // stream ±2 regions around the player
const SANCTUARY_SALT = 17017; // distinct placement from souls and motes
const MAX_SANCTUARIES = 12;   // ring-buffer of streamed markers
const REUNION_RADIUS = 16;    // proximity that triggers a reunion (world units)
const AWAKEN_RADIUS = 46;     // grass awakening radius (world units)
const AWAKEN_STRENGTH = 1;    // grass awakening strength (0..1)
const AWAKEN_DURATION = 2.5;  // seconds for the marker to fully light up
const RELEASE_DURATION = 1.1; // seconds a soul takes to fly into the sanctuary

const KINDS = ['shy', 'curious', 'windrider'];

function uniform(sharedObj, name, fallback) {
  if (sharedObj && sharedObj[name] && typeof sharedObj[name].value !== 'undefined') {
    return sharedObj[name];
  }
  return { value: fallback };
}

/* ---------------- shaders ---------------- */

function coreShader() {
  return {
    vertexShader: /* glsl */ `
      precision highp float;
      attribute float aPhase;
      attribute float aSize;
      attribute float aTint;
      uniform float uTime, uPointScale, uFogDensity, uAmbient;
      uniform vec2 uOrigin;
      varying float vPulse;
      varying float vFog;
      varying float vTint;
      void main() {
        vec3 render = position - vec3(uOrigin.x, 0.0, uOrigin.y);
        vec4 mv = viewMatrix * vec4(render, 1.0);
        float dist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(uPointScale * aSize / max(dist, 1.0), 1.5, 130.0);
        vPulse = 0.72 + 0.28 * sin(uTime * 1.9 + aPhase * 3.0);
        vFog = 1.0 - exp(-pow(uFogDensity * dist, 2.0));
        vTint = aTint;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uAmbient;
      varying float vPulse;
      varying float vFog;
      varying float vTint;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(p, p);
        if (r2 > 1.0) discard;
        float r = sqrt(r2);
        float core = exp(-r2 * 22.0);
        float halo = exp(-r2 * 3.0) * 0.34;
        float fade = 1.0 - smoothstep(0.7, 1.0, r);
        // tint sweeps cool -> warm gold -> rose, then bleeds to white in the core
        vec3 cool = vec3(0.60, 0.86, 1.0);
        vec3 warm = vec3(1.0, 0.82, 0.48);
        vec3 rose = vec3(1.0, 0.60, 0.60);
        vec3 col = mix(cool, warm, smoothstep(0.0, 0.5, vTint));
        col = mix(col, rose, smoothstep(0.5, 1.0, vTint));
        col = mix(col, vec3(1.0, 0.97, 0.90), core * 0.85);
        float energy = (halo + core * 2.0) * fade * vPulse;
        // souls read brighter in the dark and softer in full daylight
        energy *= mix(1.24, 0.72, uAmbient) * (1.0 - vFog * 0.5);
        gl_FragColor = vec4(col * energy * 1.3, 1.0);
      }
    `
  };
}

function trailShader() {
  return {
    vertexShader: /* glsl */ `
      precision highp float;
      attribute float aAlpha;
      attribute float aSize;
      uniform float uPointScale, uFogDensity;
      uniform vec2 uOrigin;
      varying float vAlpha;
      void main() {
        vec3 render = position - vec3(uOrigin.x, 0.0, uOrigin.y);
        vec4 mv = viewMatrix * vec4(render, 1.0);
        float dist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(uPointScale * aSize / max(dist, 1.0), 0.6, 40.0);
        vAlpha = aAlpha * (1.0 - exp(-pow(uFogDensity * dist, 2.0)) * 0.6);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform vec3 uColor;
      varying float vAlpha;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(p, p);
        if (r2 > 1.0) discard;
        float glow = exp(-r2 * 5.0) * (1.0 - smoothstep(0.6, 1.0, sqrt(r2)));
        gl_FragColor = vec4(uColor * glow * vAlpha * 1.8, 1.0);
      }
    `
  };
}

function bondShader() {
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

/* ---------------- module ---------------- */

export function createSouls(scene, terrain, shared, env = {}) {
  const sh = shared || defaultShared;
  const heightAt = (terrain && typeof terrain.heightAt === 'function')
    ? (x, z) => terrain.heightAt(x, z)
    : () => 0;
  const seed = (Number(env.seed) || (terrain && Number(terrain.seed)) || 1) | 0;

  const uOrigin = uniform(sh, 'uOrigin', new THREE.Vector2());
  const uFogDensity = uniform(sh, 'uFogDensity', 0.0019);
  const uAmbient = uniform(sh, 'uAmbient', 1.0);
  const uWind = uniform(sh, 'uWind', 1.0);
  const uTime = { value: 0 }; // self-owned so stubbed shared still animates
  const uPointScale = { value: DEFAULT_POINT_SCALE };

  const windField = env.windField || null;
  const bursts = env.bursts || null;
  const getPlayer = (typeof env.getPlayer === 'function') ? env.getPlayer : null;

  /* ---- internal state ---- */
  const state = {
    time: 0,
    seed,
    lost: [],           // souls still wandering (near the player)
    following: [],      // souls bonded and following (persist for the session)
    releasing: [],      // souls flying into a sanctuary during a reunion
    foundIds: new Set(),// deterministic ids already connected this session
    totalFound: 0,
    lastCellKey: '',
    lastState: null,
    trail: [],          // trail particles
    sanctuaries: [],    // streamed sanctuary markers
    lastSanctuaryKey: '',
    awakenedSanctuaries: new Map(), // region key -> memo (persist across streams)
    bondCount: 0,       // sanctuaries awakened this session
    bondLevel: 0,       // souls reunited this session
    soulPulse: 0        // 0..1 bond pulse for the avatar embroidery
  };

  /* ---- core Points ---- */
  const positions = new Float32Array(CAPACITY * 3);
  const phases = new Float32Array(CAPACITY);
  const sizes = new Float32Array(CAPACITY);
  const tints = new Float32Array(CAPACITY);

  const coreGeometry = new THREE.BufferGeometry();
  coreGeometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  coreGeometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
  coreGeometry.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
  coreGeometry.setAttribute('aTint', new THREE.BufferAttribute(tints, 1));
  coreGeometry.setDrawRange(0, 0);
  coreGeometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);

  const coreShaderDef = coreShader();
  const coreMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime,
      uOrigin,
      uFogDensity,
      uAmbient,
      uPointScale
    },
    ...coreShaderDef,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false
  });
  const corePoints = new THREE.Points(coreGeometry, coreMaterial);
  corePoints.frustumCulled = false;
  corePoints.renderOrder = 43;

  /* ---- trail Points ---- */
  const trailPositions = new Float32Array(TRAIL_CAPACITY * 3);
  const trailAlphas = new Float32Array(TRAIL_CAPACITY);
  const trailSizes = new Float32Array(TRAIL_CAPACITY);

  const trailGeometry = new THREE.BufferGeometry();
  trailGeometry.setAttribute('position', new THREE.BufferAttribute(trailPositions, 3));
  trailGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(trailAlphas, 1));
  trailGeometry.setAttribute('aSize', new THREE.BufferAttribute(trailSizes, 1));
  trailGeometry.setDrawRange(0, 0);
  trailGeometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);

  const trailShaderDef = trailShader();
  const trailMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uPointScale,
      uOrigin,
      uFogDensity,
      uColor: { value: new THREE.Color(1.0, 0.85, 0.55) }
    },
    ...trailShaderDef,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false
  });
  const trailPoints = new THREE.Points(trailGeometry, trailMaterial);
  trailPoints.frustumCulled = false;
  trailPoints.renderOrder = 42;

  /* ---- bond LineSegments ---- */
  const BOND_MAX_SEGMENTS = CAPACITY_FOLLOWING * 2; // soul->player + ring
  const bondPositions = new Float32Array(BOND_MAX_SEGMENTS * 2 * 3);
  const bondAlphas = new Float32Array(BOND_MAX_SEGMENTS * 2);

  const bondGeometry = new THREE.BufferGeometry();
  bondGeometry.setAttribute('position', new THREE.BufferAttribute(bondPositions, 3));
  bondGeometry.setAttribute('aAlpha', new THREE.BufferAttribute(bondAlphas, 1));
  bondGeometry.setDrawRange(0, 0);
  bondGeometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);

  const bondShaderDef = bondShader();
  const bondMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uFogDensity,
      uOrigin,
      uColor: { value: new THREE.Color(1.0, 0.9, 0.7) }
    },
    ...bondShaderDef,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    fog: false
  });
  const bondLines = new THREE.LineSegments(bondGeometry, bondMaterial);
  bondLines.frustumCulled = false;
  bondLines.renderOrder = 41;

  /* ---- sanctuary markers (dormant ring + light column) ---- */
  const markers = createSanctuaryMarkers(scene, sh);

  function add(obj) {
    if (scene && typeof scene.add === 'function') scene.add(obj);
  }
  add(corePoints);
  add(trailPoints);
  add(bondLines);

  /* ---- placement (souls) ---- */

  /*
   * Deterministic per-cell soul spec. Consumes the SAME rng() stream as the
   * original placement so world-space positions stay identical across versions
   * (the trailing `trailSeed` rng() call is kept to preserve the stream).
   */
  function cellSoulSpecs(cx, cz) {
    const rng = mulberry32(seedFrom(cx, cz, seed + SOUL_SALT));
    const roll = rng();
    const count = roll >= 0.7 ? (rng() < 0.62 ? 1 : 2) : 0;
    const specs = [];
    for (let i = 0; i < count; i++) {
      const x = (cx + 0.14 + rng() * 0.72) * SOUL_CELL;
      const z = (cz + 0.14 + rng() * 0.72) * SOUL_CELL;
      const id = cx + ':' + cz + ':' + i;
      const groundY = heightAt(x, z);
      const y = groundY + 2.6 + rng() * 4.4;
      const kindRoll = rng();
      const kind = kindRoll < 0.36 ? 'shy' : kindRoll < 0.74 ? 'curious' : 'windrider';
      specs.push({
        id, x, y, z,
        phase: rng() * Math.PI * 2,
        size: 0.9 + rng() * 0.55,
        kind,
        tint: kind === 'shy' ? 0.05 + rng() * 0.28
          : kind === 'curious' ? 0.34 + rng() * 0.3
          : 0.68 + rng() * 0.32,
        trailSeed: rng()
      });
    }
    return specs;
  }

  function cellSoulCount(cx, cz) {
    const rng = mulberry32(seedFrom(cx, cz, seed + SOUL_SALT));
    if (rng() < 0.7) return 0;
    return rng() < 0.62 ? 1 : 2;
  }

  function cellSouls(cx, cz) {
    const region = { rx: Math.floor(cx / SANCTUARY_SPAN), rz: Math.floor(cz / SANCTUARY_SPAN) };
    const list = [];
    for (const spec of cellSoulSpecs(cx, cz)) {
      if (state.foundIds.has(spec.id)) continue;
      list.push({
        ...spec,
        home: { x: spec.x, y: spec.y, z: spec.z },
        region,
        state: 'lost',
        orbitIndex: 0,
        foundAt: -1,
        trailAcc: spec.trailSeed
      });
    }
    return list;
  }

  function rebuild(px, pz) {
    const cx = Math.floor(px / SOUL_CELL);
    const cz = Math.floor(pz / SOUL_CELL);
    const key = cx + ',' + cz + ':' + state.foundIds.size;
    if (key === state.lastCellKey) return;
    state.lastCellKey = key;

    const found = [];
    for (let dz = -LOAD_RADIUS; dz <= LOAD_RADIUS; dz++) {
      for (let dx = -LOAD_RADIUS; dx <= LOAD_RADIUS; dx++) {
        for (const s of cellSouls(cx + dx, cz + dz)) {
          const hx = s.home.x - px;
          const hz = s.home.z - pz;
          if (hx * hx + hz * hz > HORIZON * HORIZON) continue;
          found.push(s);
        }
      }
    }
    found.sort((a, b) => {
      const da = (a.home.x - px) ** 2 + (a.home.z - pz) ** 2;
      const db = (b.home.x - px) ** 2 + (b.home.z - pz) ** 2;
      return da - db;
    });
    if (found.length > CAPACITY_LOST) found.length = CAPACITY_LOST;
    state.lost = found;
  }

  /* ---- placement (sanctuaries) ---- */

  function regionSoulSpecs(rx, rz) {
    const specs = [];
    for (let dz = 0; dz < SANCTUARY_SPAN; dz++) {
      for (let dx = 0; dx < SANCTUARY_SPAN; dx++) {
        for (const s of cellSoulSpecs(rx * SANCTUARY_SPAN + dx, rz * SANCTUARY_SPAN + dz)) specs.push(s);
      }
    }
    return specs;
  }

  function sanctuaryFor(rx, rz) {
    const key = rx + ':' + rz;
    const memo = state.awakenedSanctuaries.get(key);
    if (memo) {
      return {
        key, rx, rz,
        x: memo.x, y: memo.y, z: memo.z, phase: memo.phase,
        total: memo.total, required: memo.required, souls: memo.souls,
        state: 'awakened', awakenT: 1, awake: true
      };
    }
    const rng = mulberry32(seedFrom(rx, rz, seed + SANCTUARY_SALT));
    const spanWorld = SANCTUARY_SPAN * SOUL_CELL;
    const x = (rx + 0.5) * spanWorld + (rng() - 0.5) * spanWorld * 0.5;
    const z = (rz + 0.5) * spanWorld + (rng() - 0.5) * spanWorld * 0.5;
    const y = heightAt(x, z);
    const souls = regionSoulSpecs(rx, rz).map((s) => ({
      id: s.id, x: s.x, y: s.y, z: s.z, kind: s.kind
    }));
    const total = souls.length;
    const required = Math.min(total, SANCTUARY_MAX_SOULS);
    return {
      key, rx, rz, x, y, z, phase: rng() * Math.PI * 2,
      total, required, souls,
      state: 'dormant', awakenT: 0, awake: false
    };
  }

  function rebuildSanctuaries(px, pz) {
    const spanWorld = SANCTUARY_SPAN * SOUL_CELL;
    const sx = Math.floor(px / spanWorld);
    const sz = Math.floor(pz / spanWorld);
    const key = sx + ',' + sz;
    if (key === state.lastSanctuaryKey) return;
    state.lastSanctuaryKey = key;

    const list = [];
    for (let dz = -SANCTUARY_LOAD_RADIUS; dz <= SANCTUARY_LOAD_RADIUS; dz++) {
      for (let dx = -SANCTUARY_LOAD_RADIUS; dx <= SANCTUARY_LOAD_RADIUS; dx++) {
        const san = sanctuaryFor(sx + dx, sz + dz);
        if (san.total > 0) list.push(san);
      }
    }
    list.sort((a, b) => {
      const da = (a.x - px) ** 2 + (a.z - pz) ** 2;
      const db = (b.x - px) ** 2 + (b.z - pz) ** 2;
      return da - db;
    });
    if (list.length > MAX_SANCTUARIES) list.length = MAX_SANCTUARIES;
    state.sanctuaries = list;
  }

  /* ---- ambient wind (windrider only) ---- */

  function sampleWind(x, z) {
    if (windField && typeof windField.sample === 'function') {
      try { return windField.sample(x, z, state.time) || { x: 0, z: 0, y: 0 }; }
      catch (_) { /* fall through */ }
    }
    return { x: 0, z: 0, y: 0 };
  }

  /* ---- behaviour ---- */

  function updateLost(dt, p) {
    const t = state.time;
    const wind = uWind.value || 1;
    for (const s of state.lost) {
      const dx = s.x - p.x;
      const dz = s.z - p.z;
      const dist = Math.sqrt(dx * dx + dz * dz) || 1;
      const nx = dx / dist;
      const nz = dz / dist;
      const bob = Math.sin(t * 1.1 + s.phase) * (0.6 + s.size * 0.3);

      let tx = s.home.x;
      let tz = s.home.z;
      let ty = s.home.y + bob;
      let rate = 2.0;

      if (s.kind === 'shy') {
        // keeps its distance — retreats when the traveller draws close
        if (dist < 26) {
          const push = 1 - dist / 26;
          tx = s.home.x + nx * push * 15;
          tz = s.home.z + nz * push * 15;
          ty += 0.4 + push * 1.2;
        } else {
          tx = s.home.x + Math.sin(t * 0.4 + s.phase) * 3.0;
          tz = s.home.z + Math.cos(t * 0.36 + s.phase * 1.3) * 3.0;
        }
        rate = 1.6;
      } else if (s.kind === 'curious') {
        // approaches, but keeps a personal space
        if (dist < 34) {
          const keep = clamp(dist - 5.0, 0, 26);
          tx = p.x + nx * keep;
          tz = p.z + nz * keep;
          ty = p.y + 1.7 + Math.sin(t * 1.4 + s.phase) * 0.8;
          rate = 3.4;
        } else {
          tx = s.home.x + Math.sin(t * 0.5 + s.phase) * 4.0;
          tz = s.home.z + Math.cos(t * 0.44 + s.phase * 1.7) * 4.0;
          rate = 2.0;
        }
      } else {
        // windrider — rides the ambient current in a wide loop
        const w = sampleWind(s.x, s.z);
        const wScale = 3.5 + 4.5 * wind;
        tx = s.home.x + Math.sin(t * 0.6 + s.phase) * 9.0 + w.x * wScale;
        tz = s.home.z + Math.cos(t * 0.54 + s.phase * 1.4) * 9.0 + w.z * wScale;
        ty = s.home.y + Math.sin(t * 0.8 + s.phase) * 2.2 + w.y * 1.5;
        rate = 4.2;
      }

      const k = 1 - Math.exp(-rate * 0.6 * dt);
      s.x += (tx - s.x) * k;
      s.y += (ty - s.y) * k;
      s.z += (tz - s.z) * k;

      const groundY = heightAt(s.x, s.z);
      if (s.y < groundY + 1.1) s.y = groundY + 1.1;
    }
  }

  function updateFollowing(dt, p) {
    const n = state.following.length;
    if (!n) return;
    const t = state.time;
    const speed = p.speed || 0;
    const hs = Math.hypot(p.vx || 0, p.vz || 0);
    let fx, fz;
    if (hs > 1.2) { fx = p.vx / hs; fz = p.vz / hs; }
    else { const yaw = p.yaw || 0; fx = Math.sin(yaw); fz = Math.cos(yaw); }
    const rx = -fz;
    const rz = fx;
    const altitude = Math.max(0, (p.y || 0) - heightAt(p.x, p.z));
    const flight = !!p.flying || altitude > 1.5;
    const trailBase = flight ? 2.6 + speed * 0.16 : 1.4;

    for (const s of state.following) {
      const idx = s.orbitIndex;
      const ang = idx * GOLDEN + t * (flight ? 0.55 : 0.85) + s.phase;
      const radius = (flight ? 2.0 : 1.6) + idx * 0.55 + Math.min(speed * 0.05, 2.5);
      const trail = trailBase + idx * 0.5;
      const cx = p.x - fx * trail;
      const cz = p.z - fz * trail;
      const tx = cx + (rx * Math.cos(ang) + fx * Math.sin(ang)) * radius;
      const tz = cz + (rz * Math.cos(ang) + fz * Math.sin(ang)) * radius;
      let ty = p.y + 0.9 + Math.sin(t * 1.4 + idx * 1.9) * 0.55;
      if (flight) ty += 0.5 + Math.cos(ang) * 0.6;
      const groundY = heightAt(tx, tz);
      if (ty < groundY + 1.2) ty = groundY + 1.2;

      const k = 1 - Math.exp(-(flight ? 3.4 : 4.2) * dt);
      s.x += (tx - s.x) * k;
      s.y += (ty - s.y) * k;
      s.z += (tz - s.z) * k;
    }
  }

  /* Souls flying up into a sanctuary during a reunion. */
  function updateReleasing(dt) {
    for (let i = state.releasing.length - 1; i >= 0; i--) {
      const s = state.releasing[i];
      s.releaseT += dt;
      const t = s.releaseT;
      const k = Math.min(1, t / RELEASE_DURATION);
      const ease = 1 - Math.exp(-6.5 * dt);
      const tx = s.releaseTarget.x;
      const ty = s.releaseTarget.y + k * 3.4;
      const tz = s.releaseTarget.z;
      s.x += (tx - s.x) * ease;
      s.y += (ty - s.y) * ease;
      s.z += (tz - s.z) * ease;
      if (t >= RELEASE_DURATION) {
        state.releasing.splice(i, 1);
        if (bursts && typeof bursts.spawn === 'function') {
          try { bursts.spawn(tx, ty, tz, 8, 2.2); } catch (_) { /* ignore */ }
        }
      }
    }
  }

  function updateTrail(dt) {
    const all = state.lost.concat(state.following).concat(state.releasing);
    for (const s of all) {
      s.trailAcc += dt;
      const rate = s.state === 'lost' ? 2.2 : 0.5;
      if (s.trailAcc >= rate) {
        s.trailAcc = 0;
        spawnTrail(s);
      }
    }
    for (let i = state.trail.length - 1; i >= 0; i--) {
      const p = state.trail[i];
      p.life -= dt;
      if (p.life <= 0) { state.trail.splice(i, 1); continue; }
      p.vy += 0.15 * dt; // faint rise
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
    }
    if (state.trail.length > TRAIL_CAPACITY) {
      state.trail.splice(0, state.trail.length - TRAIL_CAPACITY);
    }
  }

  function spawnTrail(s) {
    const found = s.state !== 'lost';
    const p = {
      x: s.x + (Math.random() - 0.5) * 0.4,
      y: s.y + (Math.random() - 0.5) * 0.4,
      z: s.z + (Math.random() - 0.5) * 0.4,
      vx: (Math.random() - 0.5) * 0.3,
      vy: 0.25 + Math.random() * 0.3,
      vz: (Math.random() - 0.5) * 0.3,
      life: 1.1 + Math.random() * 0.9,
      maxLife: 2.0,
      size: (found ? 0.13 : 0.09) + Math.random() * 0.1
    };
    if (state.trail.length >= TRAIL_CAPACITY) state.trail.shift();
    state.trail.push(p);
  }

  function updateBonds(p) {
    const n = state.following.length;
    if (!n) { bondGeometry.setDrawRange(0, 0); return; }
    const shimmer = 0.5 + 0.5 * Math.sin(state.time * 2.2);
    const alpha = 0.16 + 0.1 * shimmer;
    let count = 0;
    const write = (ax, ay, az, bx, by, bz, a) => {
      if (count >= BOND_MAX_SEGMENTS) return;
      const o = count * 6;
      bondPositions[o] = ax; bondPositions[o + 1] = ay; bondPositions[o + 2] = az;
      bondPositions[o + 3] = bx; bondPositions[o + 4] = by; bondPositions[o + 5] = bz;
      bondAlphas[count * 2] = a;
      bondAlphas[count * 2 + 1] = a;
      count++;
    };
    for (let i = 0; i < n; i++) {
      const s = state.following[i];
      write(s.x, s.y, s.z, p.x, p.y + 0.6, p.z, alpha); // bond to traveller
      if (n > 1) {
        const next = state.following[(i + 1) % n];
        write(s.x, s.y, s.z, next.x, next.y, next.z, alpha * 0.7); // constellation ring
      }
    }
    bondGeometry.attributes.position.needsUpdate = true;
    bondGeometry.attributes.aAlpha.needsUpdate = true;
    bondGeometry.setDrawRange(0, count * 2);
  }

  /* ---- buffer writes ---- */

  function writePoints() {
    const all = state.lost.concat(state.following).concat(state.releasing);
    const count = Math.min(all.length, CAPACITY);
    for (let i = 0; i < count; i++) {
      const s = all[i];
      positions[i * 3] = s.x;
      positions[i * 3 + 1] = s.y;
      positions[i * 3 + 2] = s.z;
      phases[i] = s.phase;
      const release = s.state === 'releasing';
      const releaseT = release ? Math.min(1, s.releaseT / RELEASE_DURATION) : 0;
      sizes[i] = s.size * (release ? 1.4 - releaseT * 0.5 : 1);
      tints[i] = release ? 0.92 + releaseT * 0.08 : s.tint;
    }
    coreGeometry.attributes.position.needsUpdate = true;
    coreGeometry.attributes.aPhase.needsUpdate = true;
    coreGeometry.attributes.aSize.needsUpdate = true;
    coreGeometry.attributes.aTint.needsUpdate = true;
    coreGeometry.setDrawRange(0, count);
  }

  function writeTrail() {
    let count = 0;
    for (const p of state.trail) {
      if (count >= TRAIL_CAPACITY) break;
      const o = count * 3;
      trailPositions[o] = p.x;
      trailPositions[o + 1] = p.y;
      trailPositions[o + 2] = p.z;
      const lifeT = Math.max(0, p.life / p.maxLife);
      trailAlphas[count] = lifeT * lifeT;
      trailSizes[count] = p.size * (0.5 + lifeT * 0.7);
      count++;
    }
    trailGeometry.attributes.position.needsUpdate = true;
    trailGeometry.attributes.aAlpha.needsUpdate = true;
    trailGeometry.attributes.aSize.needsUpdate = true;
    trailGeometry.setDrawRange(0, count);
  }

  /* ---- wind-river suggestion ---- */

  function headingDir(p) {
    const vx = p.vx || 0;
    const vz = p.vz || 0;
    const hs = Math.hypot(vx, vz);
    if (hs > 1) return { dx: vx / hs, dz: vz / hs };
    const yaw = p.yaw || 0;
    return { dx: Math.sin(yaw), dz: Math.cos(yaw) };
  }

  function windRiver(px, pz, vx, vz, yaw) {
    let dx, dz;
    const hs = Math.hypot(vx || 0, vz || 0);
    if (hs > 1) { dx = vx / hs; dz = vz / hs; }
    else { dx = Math.sin(yaw || 0); dz = Math.cos(yaw || 0); }
    return {
      cx: px, cz: pz,
      radius: 52,
      dirX: dx, dirZ: dz,
      strength: 8.5,
      lifetime: 14,
      updraft: 2.2
    };
  }

  /* The current that opens when a sanctuary awakens (centred on the sanctuary). */
  function awakenWindRiver(san, p) {
    const dir = headingDir(p);
    return {
      cx: san.x, cz: san.z,
      radius: 62,
      dirX: dir.dx, dirZ: dir.dz,
      strength: 7.5,
      lifetime: 20,
      updraft: 3.2
    };
  }

  /* ---- environment response ---- */

  function awakenEnvironment(x, z, radius, strength) {
    const world = env.world || null;
    if (world && typeof world.awakenRegion === 'function') {
      try { return world.awakenRegion(x, z, radius, strength); } catch (_) { /* fall through */ }
    }
    const gm = env.grassMaterials || null;
    if (gm && gm.common && typeof gm.common.awakenRegion === 'function') {
      try { return gm.common.awakenRegion(x, z, radius, strength); } catch (_) { /* ignore */ }
    }
    return 0;
  }

  /* ---- connection + reunion ---- */

  function celebrate(s) {
    if (bursts && typeof bursts.spawn === 'function') {
      try { bursts.spawn(s.x, s.y, s.z, 18, 3.6); } catch (_) { /* ignore */ }
    }
  }

  function celebrateAwaken(san) {
    if (bursts && typeof bursts.spawn === 'function') {
      try {
        bursts.spawn(san.x, san.y + 1.4, san.z, 26, 5.2);
        bursts.spawn(san.x, san.y + 0.4, san.z, 16, 3.0);
      } catch (_) { /* ignore */ }
    }
  }

  function soulSummary(s) {
    return {
      id: s.id,
      x: s.x,
      y: s.y,
      z: s.z,
      kind: s.kind,
      home: { x: s.home.x, y: s.home.y, z: s.home.z },
      region: { rx: s.region.rx, rz: s.region.rz }
    };
  }

  function connectPayload(s, p) {
    return {
      id: s.id,
      x: s.x,
      y: s.y,
      z: s.z,
      kind: s.kind,
      home: { x: s.home.x, y: s.home.y, z: s.home.z },
      region: { rx: s.region.rx, rz: s.region.rz },
      connected: state.following.length,
      total: state.totalFound,
      windRiver: windRiver(s.x, s.z, p.vx, p.vz, p.yaw)
    };
  }

  function regionConnectedCount(rx, rz) {
    let n = 0;
    for (const s of state.following) {
      if (s.region.rx === rx && s.region.rz === rz) n++;
    }
    return n;
  }

  function reunite(san, p) {
    const released = [];
    for (let i = state.following.length - 1; i >= 0; i--) {
      const s = state.following[i];
      if (s.region.rx !== san.rx || s.region.rz !== san.rz) continue;
      state.following.splice(i, 1);
      s.state = 'releasing';
      s.releaseT = 0;
      s.releaseTarget = { x: san.x, y: san.y + 2.2, z: san.z };
      state.releasing.push(s);
      released.push(s);
    }

    san.awake = true;
    san.state = 'awakening';
    san.awakenT = 0;
    state.awakenedSanctuaries.set(san.key, {
      x: san.x, y: san.y, z: san.z, phase: san.phase,
      total: san.total, required: san.required, souls: san.souls
    });
    state.bondCount += 1;
    state.bondLevel += released.length;
    state.soulPulse = 1;

    const river = awakenWindRiver(san, p);
    const regionCount = awakenEnvironment(san.x, san.z, AWAKEN_RADIUS, AWAKEN_STRENGTH);
    celebrateAwaken(san);

    if (api.onAwaken) {
      api.onAwaken({
        region: { rx: san.rx, rz: san.rz },
        sanctuary: { x: san.x, y: san.y, z: san.z, key: san.key },
        windRiver: river,
        released: released.map(soulSummary),
        connected: state.following.length,
        total: state.totalFound,
        bondCount: state.bondCount,
        bondLevel: state.bondLevel,
        regionCount
      });
    }
  }

  /*
   * Reunion check + awakening animation. Runs every frame from update().
   * A sanctuary awakens when the traveller brings enough of its region's souls
   * (a full constellation) within REUNION_RADIUS of it.
   */
  function updateReunion(dt, p) {
    const px = p.x || 0;
    const pz = p.z || 0;
    const r2 = REUNION_RADIUS * REUNION_RADIUS;
    for (const san of state.sanctuaries) {
      if (san.awake) continue;
      const dx = px - san.x;
      const dz = pz - san.z;
      if (dx * dx + dz * dz > r2) continue;
      if (regionConnectedCount(san.rx, san.rz) < san.required) continue;
      reunite(san, p);
    }
    for (const san of state.sanctuaries) {
      if (san.awake && san.state === 'awakening') {
        san.awakenT = Math.min(1, san.awakenT + dt / AWAKEN_DURATION);
        if (san.awakenT >= 1) san.state = 'awakened';
      }
    }
  }

  function discover(stateArg) {
    const p = stateArg || state.lastState || {};
    const px = p.x || 0;
    const py = p.y || 0;
    const pz = p.z || 0;
    rebuild(px, pz); // keep the lost list fresh before collecting

    const connected = [];
    for (let i = state.lost.length - 1; i >= 0; i--) {
      const s = state.lost[i];
      const dx = s.x - px;
      const dy = s.y - (py + 1.0);
      const dz = s.z - pz;
      if (dx * dx + dz * dz > 13.5) continue; // ~3.7 units
      if (Math.abs(dy) > 5.0) continue;
      state.lost.splice(i, 1);
      s.state = 'found';
      s.foundAt = state.time;
      s.orbitIndex = state.following.length;
      state.following.push(s);
      state.foundIds.add(s.id);
      state.totalFound++;
      state.soulPulse = Math.max(state.soulPulse, 0.55);
      connected.push(s);
      celebrate(s);
      if (api.onConnect) api.onConnect(connectPayload(s, p));
    }

    if (connected.length) state.lastCellKey = ''; // drop the found soul next rebuild

    // Neighbourhood cleared: we just bonded a soul and none remain close by.
    if (connected.length > 0) {
      const cr2 = CLEAR_RADIUS * CLEAR_RADIUS;
      let nearby = 0;
      for (const s of state.lost) {
        const dx = s.x - px;
        const dz = s.z - pz;
        if (dx * dx + dz * dz < cr2) { nearby++; break; }
      }
      if (nearby === 0 && api.onAllConnected) {
        api.onAllConnected({
          connected: state.following.length,
          total: state.totalFound,
          region: { cx: Math.floor(px / SOUL_CELL), cz: Math.floor(pz / SOUL_CELL) },
          windRiver: windRiver(px, pz, p.vx, p.vz, p.yaw)
        });
      }
    }

    return connected.map((s) => connectPayload(s, p));
  }

  /* ---- public API ---- */

  const api = {
    onConnect: null,
    onAllConnected: null,
    onAwaken: null,

    update(stateArg, dt, pointScale) {
      dt = clamp(Number(dt) || 0, 0, 0.1);
      state.time += dt;
      uTime.value = state.time;
      let p = stateArg;
      if (!p && getPlayer) p = getPlayer();
      if (!p) p = state.lastState || {};
      state.lastState = p;
      if (pointScale) uPointScale.value = pointScale;

      const px = p.x || 0;
      const pz = p.z || 0;
      rebuild(px, pz);
      rebuildSanctuaries(px, pz);
      updateLost(dt, p);
      updateFollowing(dt, p);
      updateReunion(dt, p);
      updateReleasing(dt);
      updateTrail(dt);
      updateBonds(p);
      writePoints();
      writeTrail();
      markers.update(state.sanctuaries, state.time, uPointScale.value);

      state.soulPulse = Math.max(0, state.soulPulse - dt * 0.9);
    },

    discover,

    setPointScale(s) {
      if (s) uPointScale.value = s;
    },

    dispose() {
      const free = (obj) => {
        if (!obj) return;
        if (scene && typeof scene.remove === 'function') scene.remove(obj);
        if (obj.geometry) obj.geometry.dispose();
        if (obj.material) obj.material.dispose();
      };
      free(corePoints);
      free(trailPoints);
      free(bondLines);
      markers.dispose();
      state.lost.length = 0;
      state.following.length = 0;
      state.releasing.length = 0;
      state.trail.length = 0;
      state.sanctuaries.length = 0;
      state.awakenedSanctuaries.clear();
    },

    get count() { return state.lost.length + state.following.length + state.releasing.length; },
    get connected() { return state.following.length; },
    get total() { return state.totalFound; },
    get remaining() { return state.lost.length; },

    get bondCount() { return state.bondCount; },
    get bondLevel() { return state.bondLevel; },
    get soulInteraction() { return state.soulPulse; },
    get sanctuaries() {
      return state.sanctuaries.map((s) => ({
        key: s.key, x: s.x, y: s.y, z: s.z, rx: s.rx, rz: s.rz,
        state: s.state, total: s.total, required: s.required,
        souls: (s.souls || []).map((so) => ({ id: so.id, x: so.x, y: so.y, z: so.z, kind: so.kind }))
      }));
    }
  };

  return api;
}

export { SOUL_CELL, KINDS, SANCTUARY_SPAN };
