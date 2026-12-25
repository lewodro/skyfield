import * as THREE from 'three';
import { clamp, mulberry32, seedFrom } from './noise.js';
import { shared as defaultShared } from './shared.js';

/*
 * Light motes refill flight, bursts celebrate collecting them, and drifting
 * pollen makes the wind visible. All three use one additive point cloud each.
 *
 * Motes and pollen lean into shared.uWindDir so the wind reads as a direction
 * rather than random scatter. Pollen is OFF by default — it only appears when
 * something explicitly raises its level (see setLevel).
 */

const MOTE_CELL = 42;
const FALLBACK_WIND_DIR = new THREE.Vector2(0.86, 0.32);

/* A shared uniform reference, or a safe local copy if the caller passed a
 * partial "shared" bag (defensive only; game.js passes the real one). */
function windDirUniform(shared, name) {
  return (shared && shared[name] && shared[name].value) ? shared[name] : { value: FALLBACK_WIND_DIR.clone() };
}

function glowShader() {
  return {
    vertexShader: /* glsl */ `
      precision highp float;
      attribute float aPhase;
      attribute float aSize;
      uniform float uTime, uPointScale, uFogDensity, uSpeed, uDrift, uWind;
      uniform vec2 uOrigin, uWindDir;
      varying float vPulse;
      varying float vFog;
      void main() {
        vec3 pos = position;
        float t = uTime * uSpeed;
        // Gentle, bounded sway along the prevailing wind so the field leans
        // the way the air moves without the motes escaping their collect cell.
        float w = t * 0.11 * (0.4 + 0.6 * uWind);
        pos.x += uWindDir.x * sin(w + aPhase * 0.7) * 1.6 * uDrift;
        pos.z += uWindDir.y * sin(w + aPhase * 0.7) * 1.6 * uDrift;
        pos.x += sin(t * 0.57 + aPhase) * 0.20 * uDrift;
        pos.z += cos(t * 0.49 + aPhase * 1.7) * 0.20 * uDrift;
        pos.y += sin(t * 1.27 + aPhase * 2.1) * 0.26 * uDrift;
        vec3 render = pos - vec3(uOrigin.x, 0.0, uOrigin.y);
        vec4 mv = viewMatrix * vec4(render, 1.0);
        float dist = length(mv.xyz);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = clamp(uPointScale * aSize / max(dist, 1.0), 2.0, 150.0);
        vPulse = 0.78 + 0.22 * sin(t * 2.2 + aPhase * 3.0);
        vFog = 1.0 - exp(-pow(uFogDensity * dist, 2.0));
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      uniform float uAmbient, uIntensity;
      uniform vec3 uWarm;
      varying float vPulse;
      varying float vFog;
      void main() {
        vec2 p = gl_PointCoord * 2.0 - 1.0;
        float r2 = dot(p, p);
        if (r2 > 1.0) discard;
        float r = sqrt(r2);
        float core = exp(-r2 * 17.0);
        float halo = exp(-r2 * 3.4) * 0.38;
        float fade = 1.0 - smoothstep(0.72, 1.0, r);
        vec3 col = mix(uWarm, vec3(1.0, 0.96, 0.84), core * 0.9);
        float energy = (halo + core * 1.9) * fade * vPulse * uIntensity;
        energy *= mix(0.74, 1.14, uAmbient) * (1.0 - vFog * 0.5);
        gl_FragColor = vec4(col * energy, 1.0);
      }
    `
  };
}

export class MoteField {
  constructor(scene, terrain, shared = defaultShared) {
    this.scene = scene;
    this.terrain = terrain;
    this.shared = shared;
    this.capacity = 420;
    this.positions = new Float32Array(this.capacity * 3);
    this.phases = new Float32Array(this.capacity);
    this.sizes = new Float32Array(this.capacity);
    this.motes = [];
    this.collected = new Map();
    this.collectedTotal = 0;
    this.lastCell = '';
    this.radius = 4;
    this.lastCollectTime = -1;
    this.level = 1;

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geometry.setAttribute('aPhase', new THREE.BufferAttribute(this.phases, 1));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1));
    geometry.setDrawRange(0, 0);
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);

    const shader = glowShader();
    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: shared.uTime,
        uOrigin: shared.uOrigin,
        uFogDensity: shared.uFogDensity,
        uAmbient: shared.uAmbient,
        uPointScale: { value: 600 },
        uSpeed: { value: 1 },
        uDrift: { value: 1 },
        uWind: shared.uWind || { value: 1 },
        uWindDir: windDirUniform(shared, 'uWindDir'),
        uIntensity: { value: 1.5 },
        uWarm: { value: new THREE.Color(1.0, 0.58, 0.2) }
      },
      ...shader,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      fog: false
    });
    this.points = new THREE.Points(geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 40;
    scene.add(this.points);
  }

  setRadius(radius) {
    if (radius !== this.radius) {
      this.radius = radius;
      this.lastCell = '';
    }
  }

  /* 0..1 — fades the whole field in/out (visual only; collect still works so
   * the gameplay loop never silently breaks). */
  setLevel(level) {
    this.level = clamp(level, 0, 1);
    this.points.visible = this.level > 0.01;
  }

  dispose() {
    if (this.scene && typeof this.scene.remove === 'function') this.scene.remove(this.points);
    if (this.points.geometry) this.points.geometry.dispose();
    if (this.points.material) this.points.material.dispose();
  }

  _cellMotes(cx, cz) {
    const random = mulberry32(seedFrom(cx, cz, this.terrain.seed + 977));
    const count = 1 + Math.floor(random() * 2 + (random() > 0.72 ? 1 : 0));
    const list = [];
    for (let i = 0; i < count; i++) {
      const x = (cx + 0.14 + random() * 0.72) * MOTE_CELL;
      const z = (cz + 0.14 + random() * 0.72) * MOTE_CELL;
      const id = cx + ',' + cz + ',' + i;
      if (this.collected.has(id)) continue;
      const height = 2.2 + random() * 6.0;
      const y = this.terrain.heightAt(x, z) + height;
      list.push({ id, x, y, z, phase: random() * Math.PI * 2, size: 0.8 + random() * 0.4 });
    }
    return list;
  }

  _rebuild(playerX, playerZ) {
    const cx = Math.floor(playerX / MOTE_CELL);
    const cz = Math.floor(playerZ / MOTE_CELL);
    const key = cx + ',' + cz + ':' + this.radius + ':' + this.collected.size;
    if (key === this.lastCell) return;
    this.lastCell = key;
    const motes = [];
    for (let dz = -this.radius; dz <= this.radius; dz++) {
      for (let dx = -this.radius; dx <= this.radius; dx++) {
        const cell = this._cellMotes(cx + dx, cz + dz);
        for (const mote of cell) motes.push(mote);
      }
    }
    // Nearest motes first if the cap is exceeded.
    if (motes.length > this.capacity) {
      motes.sort((a, b) => (a.x - playerX) ** 2 + (a.z - playerZ) ** 2 - ((b.x - playerX) ** 2 + (b.z - playerZ) ** 2));
      motes.length = this.capacity;
    }
    this.motes = motes;
    for (let i = 0; i < motes.length; i++) {
      const m = motes[i];
      this.positions[i * 3] = m.x;
      this.positions[i * 3 + 1] = m.y;
      this.positions[i * 3 + 2] = m.z;
      this.phases[i] = m.phase;
      this.sizes[i] = m.size;
    }
    const geometry = this.points.geometry;
    geometry.attributes.position.needsUpdate = true;
    geometry.attributes.aPhase.needsUpdate = true;
    geometry.attributes.aSize.needsUpdate = true;
    geometry.setDrawRange(0, motes.length);
  }

  refresh() {
    this.lastCell = '';
  }

  update(playerX, playerZ, time, pixelScale) {
    this._rebuild(playerX, playerZ);
    this.material.uniforms.uPointScale.value = pixelScale;
    this.material.uniforms.uIntensity.value = (1.25 + 0.25 * Math.sin(time * 1.7)) * this.level;
  }

  /* Returns collected motes this frame. */
  collect(player, time, onCollect) {
    const found = [];
    for (const mote of this.motes) {
      const dx = mote.x - player.x;
      const dz = mote.z - player.z;
      if (dx * dx + dz * dz > 8.5) continue;
      const dy = mote.y - (player.y + 1.1);
      if (Math.abs(dy) > 2.6) continue;
      this.collected.set(mote.id, time);
      this.collectedTotal++;
      found.push(mote);
      if (onCollect) onCollect(mote);
    }
    if (found.length) {
      this.lastCell = '';
      this._rebuild(player.x, player.z);
    }
    // Motes come back after a while so the field never runs out of light.
    if (this.collected.size > 300) {
      for (const [id, when] of this.collected) {
        if (time - when > 75) this.collected.delete(id);
      }
    }
    return found;
  }
}

export class Bursts {
  constructor(scene, shared = defaultShared, capacity = 160) {
    this.scene = scene;
    this.capacity = capacity;
    this.positions = new Float32Array(capacity * 3);
    this.alphas = new Float32Array(capacity);
    this.sizes = new Float32Array(capacity);
    this.particles = [];

    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geometry.setAttribute('aAlpha', new THREE.BufferAttribute(this.alphas, 1));
    geometry.setAttribute('aSize', new THREE.BufferAttribute(this.sizes, 1));
    geometry.setDrawRange(0, 0);
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uPointScale: { value: 600 },
        uOrigin: shared.uOrigin,
        uFogDensity: shared.uFogDensity,
        uColor: { value: new THREE.Color(1.0, 0.72, 0.36) }
      },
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
          gl_PointSize = clamp(uPointScale * aSize / max(dist, 1.0), 1.0, 70.0);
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
          float glow = exp(-r2 * 6.0) * (1.0 - smoothstep(0.7, 1.0, sqrt(r2)));
          gl_FragColor = vec4(uColor * glow * vAlpha * 2.2, 1.0);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      fog: false
    });
    this.points = new THREE.Points(geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 45;
    scene.add(this.points);
  }

  spawn(x, y, z, count = 14, speed = 2.6) {
    for (let i = 0; i < count; i++) {
      const a = Math.random() * Math.PI * 2;
      const up = 0.3 + Math.random() * 1.3;
      const v = (0.4 + Math.random() * 0.8) * speed;
      const p = {
        x, y, z,
        vx: Math.cos(a) * v,
        vy: up * speed * 0.7,
        vz: Math.sin(a) * v,
        life: 0.7 + Math.random() * 0.9,
        maxLife: 1.6,
        size: 0.12 + Math.random() * 0.2
      };
      if (this.particles.length >= this.capacity) this.particles.shift();
      this.particles.push(p);
    }
  }

  update(dt, pixelScale) {
    this.material.uniforms.uPointScale.value = pixelScale;
    let count = 0;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      if (p.life <= 0) {
        this.particles.splice(i, 1);
        continue;
      }
      p.vy -= 1.2 * dt;
      const drag = Math.exp(-2.2 * dt);
      p.vx *= drag;
      p.vz *= drag;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.z += p.vz * dt;
    }
    for (const p of this.particles) {
      if (count >= this.capacity) break;
      this.positions[count * 3] = p.x;
      this.positions[count * 3 + 1] = p.y;
      this.positions[count * 3 + 2] = p.z;
      const t = Math.max(0, p.life / p.maxLife);
      this.alphas[count] = t * t;
      this.sizes[count] = p.size * (0.6 + t * 0.6);
      count++;
    }
    const geometry = this.points.geometry;
    geometry.attributes.position.needsUpdate = true;
    geometry.attributes.aAlpha.needsUpdate = true;
    geometry.attributes.aSize.needsUpdate = true;
    geometry.setDrawRange(0, count);
  }

  dispose() {
    if (this.scene && typeof this.scene.remove === 'function') this.scene.remove(this.points);
    if (this.points.geometry) this.points.geometry.dispose();
    if (this.points.material) this.points.material.dispose();
    this.particles.length = 0;
  }
}

export class PollenField {
  constructor(scene, shared = defaultShared, count = 360) {
    this.scene = scene;
    this.count = count;
    this.level = 0; // OFF by default — pollen is opt-in, not ambient.
    const bases = new Float32Array(count * 3);
    const phases = new Float32Array(count);
    const random = mulberry32(1337);
    for (let i = 0; i < count; i++) {
      bases[i * 3] = random();
      bases[i * 3 + 1] = random();
      bases[i * 3 + 2] = random();
      phases[i] = random() * Math.PI * 2;
    }
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(bases, 3));
    geometry.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);

    this.material = new THREE.ShaderMaterial({
      uniforms: {
        uTime: shared.uTime,
        uOrigin: shared.uOrigin,
        uCenter: { value: new THREE.Vector3() },
        uWindDir: windDirUniform(shared, 'uWindDir'),
        uWind: shared.uWind,
        uAmbient: shared.uAmbient,
        uPointRatio: { value: 1 },
        uColor: { value: new THREE.Color(1.0, 0.86, 0.58) }
      },
      vertexShader: /* glsl */ `
        precision highp float;
        attribute float aPhase;
        uniform float uTime, uWind, uPointRatio;
        uniform vec3 uCenter;
        uniform vec2 uWindDir, uOrigin;
        varying float vAlpha;
        void main() {
          vec3 box = vec3(38.0, 19.0, 38.0);
          vec2 drift = uWindDir * uTime * 0.55 * (0.6 + 0.4 * uWind);
          vec3 p = position;
          p.x += drift.x / box.x * 0.35 + sin(uTime * 0.31 + aPhase) * 0.03;
          p.z += drift.y / box.z * 0.35 + cos(uTime * 0.27 + aPhase * 1.4) * 0.03;
          p.y += uTime * 0.016 * (0.5 + 0.5 * sin(aPhase)) + sin(uTime * 0.6 + aPhase) * 0.025;
          p = fract(p) - 0.5;
          vec3 world = uCenter + vec3(p.x * box.x, p.y * box.y + 5.0, p.z * box.z);
          vec3 render = world - vec3(uOrigin.x, 0.0, uOrigin.y);
          vec4 mv = viewMatrix * vec4(render, 1.0);
          float dist = length(mv.xyz);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp((uPointRatio * 2.2 + 1.4) * (9.0 / max(dist, 1.0)), 1.0, 5.0);
          float twinkle = 0.45 + 0.55 * sin(uTime * 1.7 + aPhase * 4.0);
          vAlpha = twinkle * smoothstep(0.6, 2.5, dist) * (1.0 - smoothstep(16.0, 24.0, dist)) * (0.35 + 0.65 * uWind);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        uniform vec3 uColor;
        uniform float uAmbient;
        varying float vAlpha;
        void main() {
          vec2 p = gl_PointCoord * 2.0 - 1.0;
          float r2 = dot(p, p);
          if (r2 > 1.0) discard;
          float glow = exp(-r2 * 4.5) * (1.0 - r2);
          gl_FragColor = vec4(uColor * glow * vAlpha * (0.5 + 0.5 * uAmbient) * 0.9, 1.0);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.AdditiveBlending,
      fog: false
    });
    this.points = new THREE.Points(geometry, this.material);
    this.points.frustumCulled = false;
    this.points.renderOrder = 38;
    this.points.visible = false;
    scene.add(this.points);
  }

  /* 0..1 — opt-in pollen. The field only draws while level > 0. */
  setLevel(level) {
    this.level = clamp(level, 0, 1);
    this.points.visible = this.level > 0.01;
  }

  dispose() {
    if (this.scene && typeof this.scene.remove === 'function') this.scene.remove(this.points);
    if (this.points.geometry) this.points.geometry.dispose();
    if (this.points.material) this.points.material.dispose();
  }

  update(centerX, centerY, centerZ, ratio) {
    if (!this.points.visible) return;
    this.material.uniforms.uCenter.value.set(centerX, centerY, centerZ);
    this.material.uniforms.uPointRatio.value = ratio * this.level;
  }
}
