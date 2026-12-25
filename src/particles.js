import * as THREE from 'three';
import { clamp } from './noise.js';
import { shared as defaultShared } from './shared.js';
import { MoteField, Bursts, PollenField } from './motes.js';
import { createAtmos } from './atmos.js';
import { createWeather } from './weather.js';
import { QUALITY } from './quality.js';

/*
 * Atmosphere — the single controller for every particle effect in the world.
 *
 * It owns (and forwards to) the established point clouds — MoteField, Bursts,
 * PollenField, createAtmos and createWeather — and layers a per-effect control
 * surface on top so a settings UI or a weather preset can turn any one of them
 * up, down or off without touching the subsystems directly.
 *
 * ---------------------------------------------------------------------------
 *   new Atmosphere(scene, shared, { terrain, qualityKey, onThunder })
 *
 *     scene       THREE.Scene
 *     shared      the shared uniform bag (src/shared.js); read-only.
 *     options
 *       terrain     required for motes / weather (height sampling).
 *       qualityKey  'minimal' | 'low' | 'medium' | 'high'  (default 'medium')
 *       onThunder   (intensity, delay) => void   forwarded to createWeather
 *
 * ---------------------------------------------------------------------------
 * EFFECTS  (level is 0..1, 0 = off)
 *
 *   name          label             default   driven-by
 *   'ambient'     Light motes       1         —       (collectible motes)
 *   'pollen'      Airborne pollen   0         —       (opt-in only)
 *   'snow'        Falling snow      0         mood.snow (opt-in)
 *   'rain'        Rain              0         mood.rain
 *   'fireflies'   Fireflies         0         mood.fireflies
 *   'windstreaks' Wind streaks      1         —       (scaled by quality)
 *
 *   Pollen and snow are OFF by default. Snow only appears when a weather
 *   preset (setPreset('snow'|'storm')) or setEffect('snow', level) enables it,
 *   or when the mood object itself carries a `snow` field (so a future
 *   snowstorm mood "just works").
 *
 * ---------------------------------------------------------------------------
 * API
 *   setEffect(name, level)      manual 0..1 override for one effect
 *   clearOverride(name)         revert an effect to mood / default
 *   setPreset(name)             'clear' | 'rain' | 'snow' | 'storm' | 'night'
 *                               | 'default' — explicit effect levels
 *   getEffect(name)             current effective level
 *   getEffects()                [{ name, label, level, defaultLevel }]
 *   setQuality(key)             rescale counts/radii for a quality tier
 *   setOrigin(x, z)             world origin for absolute camera pos
 *   update(state, dt, pointScale, camera, time, mood, cameraAbs)
 *   dispose()
 *
 *   Subsystem handles are exposed for the game loop's gameplay hooks:
 *     .motes   (collect), .bursts (spawn), .weather (strike/flash/strikes),
 *     .pollen, .atmos
 * ---------------------------------------------------------------------------
 */

const PRESETS = {
  clear:   { rain: 0, fireflies: 0, snow: 0, pollen: 0 },
  rain:    { rain: 1, fireflies: 0, snow: 0 },
  snow:    { snow: 1, rain: 0, pollen: 0 },
  storm:   { rain: 1, snow: 1, fireflies: 0 },
  night:   { fireflies: 1, snow: 0 },
  default: {}
};

export class Atmosphere {
  constructor(scene, shared = defaultShared, options = {}) {
    this.scene = scene;
    this.shared = shared || defaultShared;
    this.terrain = options.terrain || null;
    this.qualityKey = options.qualityKey || 'medium';

    this.motes = new MoteField(scene, this.terrain, this.shared);
    this.bursts = new Bursts(scene, this.shared);
    this.pollen = new PollenField(scene, this.shared);
    this.atmos = createAtmos(scene, this.shared, {});
    this.weather = createWeather(scene, this.terrain, this.shared, {
      onThunder: typeof options.onThunder === 'function' ? options.onThunder : null
    });

    this.originX = 0;
    this.originZ = 0;
    this._mood = null;
    this._qualityDetail = 1;
    this._camAbs = new THREE.Vector3(); // reusable scratch — no per-frame alloc

    this._effects = new Map();
    this._defineEffects();
    this.setQuality(this.qualityKey);
  }

  _defineEffects() {
    const defs = [
      { name: 'ambient',     label: 'Light motes',     defaultLevel: 1, moodKey: null },
      { name: 'pollen',      label: 'Airborne pollen', defaultLevel: 0, moodKey: null },
      { name: 'snow',        label: 'Falling snow',    defaultLevel: 0, moodKey: 'snow' },
      { name: 'rain',        label: 'Rain',            defaultLevel: 0, moodKey: 'rain' },
      { name: 'fireflies',   label: 'Fireflies',       defaultLevel: 0, moodKey: 'fireflies' },
      { name: 'windstreaks', label: 'Wind streaks',    defaultLevel: 1, moodKey: null }
    ];
    for (const d of defs) this._effects.set(d.name, { ...d, level: null });
  }

  /* Current effective level of an effect: manual override wins, then the
   * mood field (if this effect is mood-driven), then the default. */
  _effective(e) {
    if (e.level != null) return e.level;
    if (e.moodKey && this._mood && typeof this._mood[e.moodKey] === 'number') {
      return clamp(this._mood[e.moodKey], 0, 1);
    }
    return e.defaultLevel;
  }

  setEffect(name, level) {
    const e = this._effects.get(name);
    if (!e) return;
    e.level = clamp(Number(level) || 0, 0, 1);
  }

  clearOverride(name) {
    const e = this._effects.get(name);
    if (e) e.level = null;
  }

  getEffect(name) {
    const e = this._effects.get(name);
    return e ? this._effective(e) : 0;
  }

  getEffects() {
    return [...this._effects.values()].map((e) => ({
      name: e.name,
      label: e.label,
      level: this._effective(e),
      defaultLevel: e.defaultLevel
    }));
  }

  setPreset(name) {
    const preset = PRESETS[name] || PRESETS.default;
    for (const e of this._effects.values()) e.level = null;
    for (const key of Object.keys(preset)) {
      const e = this._effects.get(key);
      if (e) e.level = clamp(preset[key], 0, 1);
    }
  }

  setQuality(key) {
    if (!QUALITY[key]) return;
    this.qualityKey = key;
    const q = QUALITY[key];
    this.motes.setRadius(q.motesRadius || 4);
    this._qualityDetail = key === 'high' ? 1 : key === 'medium' ? 0.75 : key === 'low' ? 0.5 : 0.3;
    this.weather.setQuality(key);
  }

  setOrigin(x, z) {
    this.originX = Number(x) || 0;
    this.originZ = Number(z) || 0;
  }

  /* Push the computed effect levels into the underlying subsystems. */
  _applyEffects() {
    this.motes.setLevel(this._effective(this._effects.get('ambient')));
    this.pollen.setLevel(this._effective(this._effects.get('pollen')));
    this.atmos.setDetail(this._qualityDetail * this._effective(this._effects.get('windstreaks')));
    this.weather.setRain(this._effective(this._effects.get('rain')));
    this.weather.setFireflies(this._effective(this._effects.get('fireflies')));
    this.weather.setSnow(this._effective(this._effects.get('snow')));
  }

  _resolveCameraAbs(camera, cameraAbs, state) {
    if (cameraAbs) {
      this._camAbs.copy(cameraAbs);
    } else if (camera && camera.position) {
      this._camAbs.set(
        camera.position.x + this.originX,
        camera.position.y,
        camera.position.z + this.originZ
      );
    } else {
      this._camAbs.set(state.x || 0, state.y || 0, state.z || 0);
    }
    return this._camAbs;
  }

  update(state, dt, pointScale, camera, time, mood, cameraAbs) {
    state = state || {};
    const ps = pointScale || 600;
    const t = (time != null && Number.isFinite(Number(time)))
      ? Number(time)
      : (state.time || this.shared.uTime.value);

    this._mood = mood || null;
    this._applyEffects();

    // Collectible motes.
    this.motes.update(state.x || 0, state.z || 0, t, ps * 0.52);

    // Wind streaks / altitude wisps / glide trails / landing puffs.
    this.atmos.update(state, dt, ps * 0.52, camera);

    // Celebratory bursts (spawned elsewhere via this.bursts.spawn).
    this.bursts.update(dt, ps * 0.7);

    // Opt-in pollen curtain + weather (rain/fireflies/snow/lightning flash).
    const camAbs = this._resolveCameraAbs(camera, cameraAbs, state);
    const viewHeight = this._viewHeight(ps, camera);
    this.pollen.update(camAbs.x, camAbs.y - 1.5, camAbs.z, viewHeight / 900);
    this.weather.update(dt, camera, camAbs, state, this._mood, t, viewHeight);
  }

  _viewHeight(ps, camera) {
    const fov = (camera && camera.fov) ? camera.fov : 60;
    return ps * 2 * Math.tan(THREE.MathUtils.degToRad(fov * 0.5));
  }

  /* Convenience forwards so the game loop doesn't reach into subsystems. */
  strike(cameraAbs, camera, opts) {
    return this.weather.strike(cameraAbs, camera, opts);
  }
  get flash() { return this.weather.flash; }
  get strikes() { return this.weather.strikes; }

  dispose() {
    this.motes.dispose();
    this.bursts.dispose();
    this.pollen.dispose();
    this.atmos.dispose();
    this.weather.dispose();
  }
}
