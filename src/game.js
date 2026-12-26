/*
 * Skyfield game core.
 *
 * Owns the renderer, the streaming world, the traveller, flight, mood
 * transitions, saving and the main loop. Everything visible is generated at
 * runtime: no textures, models or audio files are shipped.
 */
import * as THREE from 'three';
import { CHUNK_SIZE, createTerrain } from './terrain.js';
import { MOODS, MOOD_ORDER, blendMood } from './moods.js';
import { shared, applyMood } from './shared.js';
import { createSky } from './sky.js';
import { createPost } from './post.js';
import { World } from './world.js';
import { Player, PLAYER } from './player.js';
import { createAvatar } from './avatar.js';
import { CameraRig } from './camera.js';
import { Atmosphere } from './particles.js';
import { InteractionField, INTERACTION_DEFAULTS } from './interaction.js';
import { QUALITY, QUALITY_ORDER, pickInitialQuality } from './quality.js';
import { Input } from './input.js';
import { AudioEngine } from './audio.js';
import { UI, SETTINGS_DEFAULTS, SETTINGS_LIMITS } from './ui.js';
import { WindField } from './windfield.js';
import { createSouls } from './souls.js';
import { clamp } from './noise.js';

const STORAGE = {
  journey: 'skyfield.journey.v1',
  settings: 'skyfield.settings.v1'
};
const DEFAULT_SEED = 371;
const JOURNEY_VERSION = 1;
const REBASE_DISTANCE = 640;

const $ = (id) => document.getElementById(id);
const msaaFor = (key) => (key === 'medium' || key === 'high' ? 4 : key === 'low' ? 2 : 0);

function readStore(key) {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function writeStore(key, value) {
  try {
    window.localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}

function removeStore(key) {
  try { window.localStorage.removeItem(key); } catch { /* ignore */ }
}

function validSeed(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 99999;
}

function sanitizeSettings(source, base = SETTINGS_DEFAULTS) {
  const out = { ...base };
  if (!source || typeof source !== 'object') return out;
  for (const key of Object.keys(SETTINGS_DEFAULTS)) {
    const raw = Number(source[key]);
    if (!Number.isFinite(raw)) continue;
    const [min, max] = SETTINGS_LIMITS[key];
    out[key] = Math.min(max, Math.max(min, raw));
  }
  return out;
}

export class Game {
  constructor({ canvas, params }) {
    this.canvas = canvas;
    this.params = params;
    this.testMode = params.has('test');
    this.autoStart = this.testMode || params.get('autostart') === '1';
    this.persist = !this.testMode && params.get('nosave') !== '1';
    this.initialQuality = pickInitialQuality();

    this.time = 0;
    this.ready = false;
    this.started = false;
    this.running = false;
    this.errors = [];
    this.fps = 0;
    this._fpsFrames = 0;
    this._fpsAccum = 0;
    this._lowFpsStreak = 0;
    this._highFpsStreak = 0;
    this._lightningTimer = 3.2 + Math.random() * 3.2;
    this.renderScale = 1;
    this.pixelRatio = 1;
    this.cssWidth = 0;
    this.cssHeight = 0;
    this._touchUI = false;
    this._hintKey = '';
    this._hudTimer = 0;
    this._saveTimer = 0;
    this._settingsDirty = false;
    this._journeyDirty = false;
    this._lastFrame = 0;
    this._stepAccum = 0;
    this._stepSide = 1;
    this._wakeAccum = 0;
    this._singCount = 0;
    this._maidenFlight = true;
    this._landingImpact = 0;
    this._landingTick = false;

    /* -------------------------------------------------------------- */
    /* Stored state + URL overrides                                   */
    /* -------------------------------------------------------------- */

    const storedSettingsRaw = this.testMode ? null : readStore(STORAGE.settings);
    const storedSettings = storedSettingsRaw && typeof storedSettingsRaw === 'object' ? storedSettingsRaw : {};
    const storedJourneyRaw = this.testMode ? null : readStore(STORAGE.journey);
    const storedJourney = storedJourneyRaw && storedJourneyRaw.version === JOURNEY_VERSION && validSeed(storedJourneyRaw.seed)
      ? storedJourneyRaw
      : null;

    const urlSeed = validSeed(params.get('seed')) ? Number(params.get('seed')) : null;
    if (urlSeed !== null) this.seed = urlSeed;
    else if (storedJourney) this.seed = Number(storedJourney.seed);
    else this.seed = DEFAULT_SEED;

    const restoredJourney = storedJourney && Number(storedJourney.seed) === this.seed &&
      Number.isFinite(Number(storedJourney.x)) && Number.isFinite(Number(storedJourney.z))
      ? storedJourney
      : null;
    this.restoredJourney = !!restoredJourney;

    this.settings = sanitizeSettings(storedSettings);
    if (params.has('wind')) {
      const w = Number(params.get('wind'));
      if (Number.isFinite(w)) this.settings.wind = Math.min(2, Math.max(0, w));
    }
    if (params.has('music')) {
      const m = Number(params.get('music'));
      if (Number.isFinite(m)) this.settings.music = Math.min(1, Math.max(0, m));
    }

    const urlMood = params.get('mood');
    const journeyMood = restoredJourney && MOODS[restoredJourney.mood] ? restoredJourney.mood : null;
    const storedMood = !this.testMode && MOODS[storedSettings.mood] ? storedSettings.mood : null;
    this.moodKey = MOODS[urlMood] ? urlMood : (journeyMood || storedMood || 'golden');

    const urlQuality = params.get('quality');
    const storedQuality = !this.testMode && QUALITY[storedSettings.quality] ? storedSettings.quality : null;
    this.qualityKey = QUALITY[urlQuality] ? urlQuality : (storedQuality || (this.testMode ? 'medium' : this.initialQuality));
    this.quality = QUALITY[this.qualityKey];

    const urlMute = params.get('mute');
    if (urlMute === '1') this.muted = true;
    else if (urlMute === '0') this.muted = false;
    else if (this.testMode) this.muted = true;
    else this.muted = !!storedSettings.muted;

    /* -------------------------------------------------------------- */
    /* Renderer + scene                                               */
    /* -------------------------------------------------------------- */

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: false,
        alpha: false,
        depth: true,
        stencil: false,
        powerPreference: 'high-performance'
      });
    } catch (error) {
      throw new Error('Skyfield could not start WebGL 2. Try a current desktop or mobile browser with hardware acceleration enabled.');
    }
    this.renderer = renderer;
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    renderer.toneMapping = THREE.NoToneMapping;
    renderer.autoClear = false;
    renderer.setClearColor(0x05070c, 1);
    renderer.debug.checkShaderErrors = true;
    renderer.debug.onShaderError = (gl, program, vertexShader, fragmentShader) => {
      const parts = [];
      const vs = gl.getShaderInfoLog(vertexShader);
      const fs = gl.getShaderInfoLog(fragmentShader);
      const ps = gl.getProgramInfoLog(program);
      if (vs) parts.push(vs.trim());
      if (fs) parts.push(fs.trim());
      if (ps) parts.push(ps.trim());
      const message = 'Shader compile error: ' + parts.join(' | ').slice(0, 1200);
      this._recordError(new Error(message));
      console.error(message);
    };

    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(this.settings.fov, 16 / 9, 0.1, 7000);
    this.camera.position.set(0, 8, 12);

    this.hemi = new THREE.HemisphereLight(0xbfd4f0, 0x3a3f35, 1.6);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xffd9a8, 2.2);
    this.scene.add(this.sun);
    this.scene.add(this.sun.target);

    /* -------------------------------------------------------------- */
    /* World, traveller and systems                                   */
    /* -------------------------------------------------------------- */

    this.terrain = createTerrain({ seed: this.seed });
    this.spawn = this.terrain.spawnPoint();

    this.interaction = new InteractionField({
      ...INTERACTION_DEFAULTS,
      strength: this.settings.strength,
      radius: this.settings.radius,
      stiffness: this.settings.stiffness,
      damping: this.settings.damping,
      secondary: this.settings.secondary,
      velocity: this.settings.velocity
    });

    this.player = new Player();
    this.windField = new WindField(this.terrain, this.terrain.seed);
    this.player.wind = this.windField;
    this.player.setLights(0);
    if (restoredJourney) {
      const lights = Math.max(0, Math.min(200, Number(restoredJourney.lights) || 0));
      this.player.setLights(lights);
      const sx = clamp(Number(restoredJourney.x), -1e7, 1e7);
      const sz = clamp(Number(restoredJourney.z), -1e7, 1e7);
      this.player.teleport(sx, sz, this.terrain);
      this.player.yaw = Number.isFinite(Number(restoredJourney.yaw)) ? Number(restoredJourney.yaw) : 0;
      const energy = Number(restoredJourney.energy);
      this.player.energy = clamp(Number.isFinite(energy) ? energy : this.player.maxEnergy, 0, this.player.maxEnergy);
    } else {
      this.player.teleport(this.spawn.x, this.spawn.z, this.terrain);
      const sun = MOODS[this.moodKey].sunDir;
      this.player.yaw = this.terrain.viewYaw(this.spawn.x, this.spawn.z, [sun[0], sun[2]]);
      this.player.energy = this.player.maxEnergy;
    }
    this.player.time = 0;
    this.lastGrounded = { x: this.player.x, z: this.player.z, yaw: this.player.yaw };
    this._savedPos = { x: this.lastGrounded.x, z: this.lastGrounded.z };

    const startOriginX = Math.round(this.player.x / CHUNK_SIZE) * CHUNK_SIZE;
    const startOriginZ = Math.round(this.player.z / CHUNK_SIZE) * CHUNK_SIZE;

    this.moodRaw = { ...MOODS[this.moodKey] };
    this.fromMood = MOODS[this.moodKey];
    this.toMood = MOODS[this.moodKey];
    this.moodT = 1;
    this.moodNow = { ...MOODS[this.moodKey] };
    this._rawMoodWind = MOODS[this.moodKey].wind;

    this.sky = createSky(this.scene);
    this.sky.setClouds(this.quality.clouds);
    this.sky.setDetail(this.qualityKey !== 'minimal');
    this.sky.setIslands(this.qualityKey);
    this.world = new World({
      scene: this.scene,
      terrain: this.terrain,
      shared,
      interaction: this.interaction,
      quality: this.qualityKey
    });
    this.world.setOrigin(startOriginX, startOriginZ);
    applyMood(this.moodNow);

    this.post = createPost(this.renderer, { bloom: this.quality.bloom, msaa: msaaFor(this.qualityKey) });
    this.post.setBloom(!!this.quality.bloom);

    this.atmosphere = new Atmosphere(this.scene, shared, {
      terrain: this.terrain,
      qualityKey: this.qualityKey,
      onThunder: (intensity, delay) => this.audio.thunder(intensity, delay)
    });
    this.atmosphere.setOrigin(startOriginX, startOriginZ);
    this.motes = this.atmosphere.motes;
    this.bursts = this.atmosphere.bursts;
    this.weather = this.atmosphere.weather;
    this.pollen = this.atmosphere.pollen;
    this.atmos = this.atmosphere.atmos;
    this.motes.setRadius(this.quality.motesRadius);
    this.avatar = createAvatar(this.scene, shared);
    this.rig = new CameraRig(this.camera, this.terrain);
    this.rig.baseFov = this.settings.fov;
    this.rig.setYaw(this.player.yaw);

    this.cameraAbs = new THREE.Vector3();

    /* -------------------------------------------------------------- */
    /* Input, audio and interface                                     */
    /* -------------------------------------------------------------- */

    this.audio = new AudioEngine();
    this.audio.muted = this.muted;
    this.audio.setWind(this.settings.wind);
    this.audio.setMusicVolume(this.settings.music);
    this.audio.setMood(this.moodKey);

    this.souls = createSouls(this.scene, this.terrain, shared, {
      seed: this.terrain.seed,
      getPlayer: () => this.player,
      windField: this.windField,
      bursts: this.bursts,
      audio: this.audio,
      world: this.world
    });
    this.souls.onConnect = (soul) => this._onSoulConnect(soul);
    this.souls.onAllConnected = (info) => this._onSoulsConnected(info);
    this.souls.onAwaken = (info) => this._onAwaken(info);

    this.input = new Input({
      canvas,
      stick: $('stick'),
      knob: $('knob'),
      flyButton: $('flyButton'),
      diveButton: $('diveButton')
    });
    this.input.lookHandler = (dx, dy) => {
      if (!this.started) return;
      this.rig.rotate(dx, dy, this.settings.sensitivity);
    };
    this.input.zoomHandler = (delta) => {
      if (this.started) this.rig.addZoom(delta);
    };

    this.ui = new UI({
      onBegin: () => this.begin(),
      onMood: (key) => this.setMood(key),
      onCycleMood: () => this.cycleMood(),
      onQuality: (key) => this.setQuality(key, true),
      onSetting: (name, value) => this.setSetting(name, value),
      onResetSettings: () => this.resetSettings(),
      onNewJourney: () => this.newJourney(),
      onToggleMute: () => this.toggleMute(),
      onPhoto: () => this.togglePhoto(),
      onSettingsOpen: () => this._syncInput(),
      onControlsOpen: () => this._syncInput(),
      onEffect: (name, level) => this.atmosphere.setEffect(name, level)
    }, {
      moods: MOOD_ORDER.map((key) => MOODS[key]),
      qualities: QUALITY_ORDER.map((key) => QUALITY[key]),
      settings: this.settings
    });

    this.ui.setSeed(this.seed);
    this.ui.setMood(this.moodKey);
    this.ui.setQuality(this.qualityKey);
    this.ui.setEffects(this.atmosphere.getEffects());
    this.ui.setMuted(this.muted);
    this.ui.setProgress(0, 'Shaping hills…');

    this._updateMoodVisuals(0);
    this.resize(true);

    /* -------------------------------------------------------------- */
    /* Lifecycle                                                      */
    /* -------------------------------------------------------------- */

    this._onResize = () => this.resize();
    window.addEventListener('resize', this._onResize);
    this._onPageHide = () => this._flushSave({ forceJourney: true });
    window.addEventListener('pagehide', this._onPageHide);
    window.addEventListener('beforeunload', this._onPageHide);
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) this._flushSave({ forceJourney: true });
    });

    this._frame = this._frame.bind(this);
    this.running = true;
    this._raf = requestAnimationFrame(this._frame);
  }

  /* ------------------------------------------------------------------ */
  /* Error handling                                                     */
  /* ------------------------------------------------------------------ */

  _recordError(error) {
    const message = error && error.message ? error.message : String(error);
    if (!this.errors.includes(message)) {
      if (this.errors.length < 20) this.errors.push(message);
    }
  }

  _fatal(error) {
    this._recordError(error);
    console.error('[Skyfield]', error);
    this.running = false;
    if (this._raf) cancelAnimationFrame(this._raf);
    if (this.ui) {
      const veil = this.ui.el.veil;
      if (veil.hidden) {
        // The game had already started: surface the problem in the HUD.
        this.ui.toast('Something went wrong', String(error && error.message ? error.message : error).slice(0, 140), 6000);
      } else {
        this.ui.setError('The field failed to grow: ' + String(error && error.message ? error.message : error));
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Mood, quality and settings                                         */
  /* ------------------------------------------------------------------ */

  _updateMoodVisuals(dt) {
    if (this.moodT < 1) {
      this.moodT = Math.min(1, this.moodT + dt / 2.3);
    }
    const t = this.moodT * this.moodT * (3 - 2 * this.moodT);
    const raw = blendMood(this.fromMood, this.toMood, t);
    this._rawMoodWind = raw.wind;
    const display = { ...raw, wind: raw.wind * this.settings.wind };
    this.moodRaw = raw;
    this.moodNow = display;
    applyMood(display);

    const hemi = this.hemi;
    const sun = this.sun;
    hemi.color.setRGB(display.ambientColor[0], display.ambientColor[1], display.ambientColor[2]);
    hemi.groundColor.setRGB(display.groundColor[0] * 0.9, display.groundColor[1] * 0.9, display.groundColor[2] * 0.9);
    hemi.intensity = 1.9 * display.ambient + 0.06;
    sun.color.setRGB(display.sunColor[0], display.sunColor[1], display.sunColor[2]);
    sun.intensity = display.sunIntensity * 0.92;
    this.world.grassMaterials.common.uWindStrength.value = display.wind;
    if (this.audio) this.audio.setMood(this.toMood.key);
  }

  setMood(key, instant = false) {
    if (!MOODS[key]) return;
    if (key === this.moodKey) {
      if (instant && this.moodT < 1) {
        this.fromMood = MOODS[key];
        this.toMood = MOODS[key];
        this.moodT = 1;
      }
      this.ui.setMood(key);
      return;
    }
    this.moodKey = key;
    if (instant) {
      this.fromMood = MOODS[key];
      this.toMood = MOODS[key];
      this.moodT = 1;
    } else {
      this.fromMood = this.moodRaw || MOODS[key];
      this.toMood = MOODS[key];
      this.moodT = 0;
    }
    this.ui.setMood(key);
    this._markSettingsDirty();
  }

  cycleMood() {
    const index = MOOD_ORDER.indexOf(this.moodKey);
    const next = MOOD_ORDER[(index + 1) % MOOD_ORDER.length];
    this.setMood(next);
    this.audio.click();
    this.ui.toast(this.toMood.label, 'The sky turns with you', 1500);
  }

  setQuality(key, announce = false) {
    if (!QUALITY[key] || key === this.qualityKey) return;
    this.qualityKey = key;
    this.quality = QUALITY[key];
    this.world.setQuality(key);
    this.post.setBloom(!!this.quality.bloom);
    this.post.setMsaa(msaaFor(key));
    this.sky.setClouds(this.quality.clouds);
    this.sky.setDetail(key !== 'minimal');
    this.sky.setIslands(key);
    this.atmosphere.setQuality(key);
    this.ui.setQuality(key);
    this.resize(true);
    this._markSettingsDirty();
    if (announce) {
      this.audio.click();
      this.ui.toast(`Detail · ${this.quality.label}`, key === 'low' ? 'Lighter grass and resolution to keep things fluid' : key === 'high' ? 'The fullest field, right out to the edge' : 'The balanced countryside', 2200);
    }
  }

  setSetting(name, value) {
    if (!(name in SETTINGS_DEFAULTS)) return;
    const [min, max] = SETTINGS_LIMITS[name];
    const v = Math.min(max, Math.max(min, Number(value)));
    if (!Number.isFinite(v)) return;
    this.settings[name] = v;
    switch (name) {
      case 'wind':
        this.audio.setWind(v);
        break;
      case 'strength':
      case 'radius':
      case 'stiffness':
      case 'damping':
      case 'secondary':
      case 'velocity':
        this.interaction.setParams({ [name]: v });
        this.world.grassMaterials.sync();
        break;
      case 'fov':
        this.rig.baseFov = v;
        break;
      case 'music':
        this.audio.setMusicVolume(v);
        break;
      default:
        break;
    }
    this._markSettingsDirty();
  }

  resetSettings() {
    for (const key of Object.keys(SETTINGS_DEFAULTS)) {
      this.setSetting(key, SETTINGS_DEFAULTS[key]);
    }
    this.setMood('golden');
    this.setQuality(this.initialQuality, false);
    this.ui.setSettings({ ...this.settings });
    this.audio.click();
    this.ui.toast('Settings reset', 'Back to the original balance', 2000);
  }

  toggleMute() {
    this.muted = !this.muted;
    this.audio.setMuted(this.muted);
    this.ui.setMuted(this.muted);
    this._markSettingsDirty();
    this.ui.toast(this.muted ? 'Sound off' : 'Sound on', this.muted ? 'The hills fall quiet' : 'Wind, piano and chimes return', 1500);
  }

  newJourney() {
    if (this.persist) {
      this._writeSettings();
      removeStore(STORAGE.journey);
    }
    let next = 1000 + Math.floor(Math.random() * 97000);
    if (next === this.seed) next = next >= 98000 ? 1001 : next + 1;
    const url = new URL(window.location.href);
    url.searchParams.set('seed', String(next));
    url.searchParams.delete('mood');
    url.searchParams.delete('quality');
    window.location.href = url.toString();
  }

  /* ------------------------------------------------------------------ */
  /* Persistence                                                        */
  /* ------------------------------------------------------------------ */

  _markSettingsDirty() {
    this._settingsDirty = true;
    this._journeyDirty = true;
  }

  _flushSave({ forceJourney = false } = {}) {
    if (!this.persist) return;
    if (this._settingsDirty) {
      this._writeSettings();
      this._settingsDirty = false;
    }
    if (this._journeyDirty || (forceJourney && this.started)) {
      this._writeJourney();
      this._journeyDirty = false;
    }
  }

  _writeSettings() {
    if (!this.persist) return;
    writeStore(STORAGE.settings, {
      ...this.settings,
      mood: this.moodKey,
      quality: this.qualityKey,
      muted: this.muted
    });
  }

  _writeJourney() {
    if (!this.persist) return;
    this._savedPos.x = this.lastGrounded.x;
    this._savedPos.z = this.lastGrounded.z;
    writeStore(STORAGE.journey, {
      version: JOURNEY_VERSION,
      seed: this.seed,
      x: this.lastGrounded.x,
      z: this.lastGrounded.z,
      yaw: this.lastGrounded.yaw,
      lights: this.player.lights,
      energy: this.player.energy,
      mood: this.moodKey,
      updatedAt: Date.now()
    });
  }

  /* ------------------------------------------------------------------ */
  /* Loading                                                            */
  /* ------------------------------------------------------------------ */

  _loadingLabel(progress) {
    if (progress < 0.28) return 'Shaping hills…';
    if (progress < 0.58) return 'Sewing grass and wildflowers…';
    if (progress < 0.86) return 'Waking the wind…';
    return 'The field is listening';
  }

  _loadingTick(dt) {
    this.time += dt;
    shared.uTime.value = this.time;
    this._updateMoodVisuals(dt);
    const stats = this.world.update(this.player.x, this.player.z, 11);
    this._sceneTick(dt);
    this._render();

    const progress = this.world.progress();
    this.ui.setProgress(progress, this._loadingLabel(progress));

    if (stats.pending === 0 && !this.ready) {
      this.ready = true;
      this.ui.setProgress(1, 'The field is listening');
      const meta = `Seed ${this.seed} · ${MOODS[this.moodKey].label} · Gather light motes to refill your wings`;
      this.ui.showIntro(meta);
      this._writeSettings();
      if (this.autoStart) {
        this.begin();
      }
    }
  }

  begin() {
    if (!this.ready || this.started) return;
    this.started = true;
    this.ui.hideIntro();
    const instant = this.testMode || this.autoStart;
    this.ui.hideVeil(instant);
    this.ui.showHud();
    this.audio.setWind(this.settings.wind);
    if (!this.muted) this.audio.resume();
    this._syncInput();
    try { this.canvas.focus({ preventScroll: true }); } catch { /* ignore */ }
    this._hudTimer = 1;
    this._hintKey = '';
    this._updateHint(true);
    this._lastFrame = performance.now();
  }

  _syncInput() {
    if (!this.input || !this.ui) return;
    this.input.setEnabled(this.started && !this.ui.settingsOpen);
  }

  /* ------------------------------------------------------------------ */
  /* Actions                                                            */
  /* ------------------------------------------------------------------ */

  togglePhoto(force) {
    const next = force === undefined ? !this.ui.photo : !!force;
    if (next === this.ui.photo) return;
    if (next && this.ui.settingsOpen) {
      this.ui.showSettings(false);
      this._syncInput();
    }
    this.ui.setPhoto(next);
    this.rig.setPhoto(next);
    this.audio.click();
  }

  _sing() {
    const p = this.player;
    const groundY = this.terrain.heightAt(p.x, p.z);
    this.interaction.sing(p.x, p.z, this.time);
    this.bursts.spawn(p.x, (p.grounded ? groundY : p.y) + 0.9, p.z, 20, 3.8);
    this.audio.sing();
    this._singCount++;
    if (this._singCount <= 2) {
      this.ui.toast('You sing to the field', 'The grass remembers your voice', 2100);
    }
  }

  _handlePlayerEvent(event) {
    const p = this.player;
    if (event === 'jump') {
      this.audio.hop();
      this.interaction.push(p.x, p.z, Math.sin(p.yaw), Math.cos(p.yaw), this.time, 0.26);
    } else if (event === 'fly') {
      this.audio.whoosh();
      this.interaction.emit(p.x, p.z, Math.sin(p.yaw), Math.cos(p.yaw), this.time, Math.max(6, p.groundSpeed), 0.95);
      this.bursts.spawn(p.x, p.y + 0.8, p.z, 14, 2.4);
      if (this._maidenFlight) {
        this._maidenFlight = false;
        const tip = this._touchUI
          ? 'Hold Fly to climb · Dive to swoop · let go to glide on the wind'
          : 'Hold Space to lift · release to glide · Shift dives · W/S pitch · A/D bank';
        this.ui.toast('You are flying', tip, 3600);
      }
    } else if (event === 'land') {
      this._landingImpact = clamp(p.lastLanding ?? 0.45, 0, 1);
      this._landingTick = true;
      const strength = clamp(p.lastLanding ?? 0.45, 0.18, 1);
      this.audio.land(strength);
      const speed = Math.hypot(p.vx, p.vz);
      const dx = speed > 0.2 ? p.vx / speed : Math.sin(p.yaw);
      const dz = speed > 0.2 ? p.vz / speed : Math.cos(p.yaw);
      this.interaction.push(p.x, p.z, dx, dz, this.time, 0.32 + strength * 0.55);
      this._journeyDirty = true;
    } else if (event === 'exhausted') {
      this.ui.toast('Your wings are spent', 'Glide free, or gather a light mote to rise again', 3200);
    } else if (event === 'dive') {
      this.audio.whoosh();
    } else if (event === 'soar') {
      this.audio.whoosh();
    } else if (event === 'stall') {
      this.ui.toast('You stall', 'Nose down and dive to regain speed', 2200);
    }
  }

  _emitMovementSplats(dt) {
    const p = this.player;
    if (p.grounded) {
      const speed = p.groundSpeed;
      if (speed > 1.0) {
        this._stepAccum += speed * dt;
        const stride = speed > 6.4 ? 2.95 : 2.2;
        if (this._stepAccum >= stride) {
          this._stepAccum = 0;
          this._stepSide = -this._stepSide;
          this.audio.footstep(speed, speed > 6.4);
          const dirX = p.vx / speed;
          const dirZ = p.vz / speed;
          const sideX = -dirZ;
          const sideZ = dirX;
          const offset = this._stepSide * 0.22;
          this.interaction.emit(
            p.x + sideX * offset,
            p.z + sideZ * offset,
            dirX,
            dirZ,
            this.time,
            speed,
            speed > 6.4 ? 0.96 : 0.82
          );
        }
      } else {
        this._stepAccum = Math.min(this._stepAccum, 1.0);
      }
    } else if (p.flying && p.altitude < 2.7 && p.altitude > 0.15) {
      const speed = p.groundSpeed;
      if (speed > 2.5) {
        this._wakeAccum += dt;
        if (this._wakeAccum >= 0.085) {
          this._wakeAccum = 0;
          this.interaction.emit(p.x, p.z, p.vx / speed, p.vz / speed, this.time, speed, 0.8);
        }
      }
    } else {
      this._wakeAccum = 0;
    }
  }

  _collectMotes() {
    const p = this.player;
    let count = 0;
    let milestone = false;
    this.motes.collect(p, this.time, (mote) => {
      count++;
      p.collectMote();
      this.bursts.spawn(mote.x, mote.y, mote.z, 16, 3.4);
      const isMilestone = p.lights % 5 === 0;
      if (isMilestone) milestone = true;
      this.audio.chime(p.lights, isMilestone);
    });
    if (count > 0) {
      this.ui.pulseEnergy();
      if (milestone) {
        this.ui.toast(`The lantern grows · ${p.lights} lights`, `Maximum flight energy is now ${p.maxEnergy}`, 3600);
      } else {
        const toNext = 5 - (p.lights % 5);
        this.ui.toast(`A light joins you · ${p.lights}`, `Energy +${PLAYER.moteEnergy} · next gift in ${toNext} ${toNext === 1 ? 'light' : 'lights'}`, 2300);
      }
      this._journeyDirty = true;
      this._hudTimer = 1;
    }
  }

  _onSoulConnect(soul) {
    this.player.addEnergy(PLAYER.moteEnergy);
    this.bursts.spawn(soul.x, soul.y, soul.z, 20, 3.6);
    this.audio.soulConnect();
    this.rig.setMoment('soul', 2.5);
    this.ui.pulseEnergy();
    this.ui.toast(`A soul joins you · ${this.souls.connected}`, 'The wind opens a little wider', 2600);
    if (soul.windRiver) {
      this.windField.activateRiver(
        soul.windRiver.cx, soul.windRiver.cz, soul.windRiver.radius,
        soul.windRiver.dirX, soul.windRiver.dirZ, soul.windRiver.strength,
        soul.windRiver.lifetime, soul.windRiver.updraft
      );
    }
    this._journeyDirty = true;
    this._hudTimer = 1;
  }

  _onSoulsConnected(info) {
    this.audio.soulDiscover();
    this.audio.chime(info.connected + 5, true);
    this.rig.setMoment('awakening', 4);
    this.ui.toast('The field remembers', 'A river of wind carries you onward', 4200);
    if (info.windRiver) {
      this.windField.activateRiver(
        info.windRiver.cx, info.windRiver.cz, info.windRiver.radius,
        info.windRiver.dirX, info.windRiver.dirZ, info.windRiver.strength,
        info.windRiver.lifetime, info.windRiver.updraft
      );
    }
    this.bursts.spawn(this.player.x, this.player.y + 1, this.player.z, 30, 4.2);
  }

  _onAwaken(info) {
    this.audio.soulConnect();
    this.rig.setMoment('awakening', 4);
    this.ui.toast('A field awakens', 'The grass remembers, and a river of wind opens', 4200);
    if (info.windRiver) {
      this.windField.activateRiver(
        info.windRiver.cx, info.windRiver.cz, info.windRiver.radius,
        info.windRiver.dirX, info.windRiver.dirZ, info.windRiver.strength,
        info.windRiver.lifetime, info.windRiver.updraft
      );
    }
    if (info.sanctuary) {
      this.bursts.spawn(info.sanctuary.x, info.sanctuary.y + 1, info.sanctuary.z, 40, 5);
    }
    this._journeyDirty = true;
  }

  _rebaseIfNeeded() {
    const origin = this.world.origin;
    if (Math.abs(this.player.x - origin.x) > REBASE_DISTANCE || Math.abs(this.player.z - origin.z) > REBASE_DISTANCE) {
      const nx = Math.round(this.player.x / CHUNK_SIZE) * CHUNK_SIZE;
      const nz = Math.round(this.player.z / CHUNK_SIZE) * CHUNK_SIZE;
      this.world.setOrigin(nx, nz);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Frame                                                              */
  /* ------------------------------------------------------------------ */

  _trackFps(dt) {
    this._fpsFrames++;
    this._fpsAccum += dt;
    if (this._fpsAccum >= 0.8) {
      this.fps = this._fpsFrames / this._fpsAccum;
      this._fpsFrames = 0;
      this._fpsAccum = 0;
      if (!this.testMode && this.started) this._adaptQuality();
    }
  }

  _adaptQuality() {
    // Lower resolution in small steps when frames drop, then climb back
    // toward native resolution after a few seconds of smooth running.
    if (this.fps < 24) {
      this._lowFpsStreak++;
      this._highFpsStreak = 0;
    } else if (this.fps > 55 && this.renderScale < 0.999) {
      this._highFpsStreak++;
      this._lowFpsStreak = 0;
    } else {
      this._lowFpsStreak = 0;
      if (this.fps <= 55) this._highFpsStreak = 0;
    }
    if (this._lowFpsStreak >= 3 && this.renderScale > 0.62) {
      this.renderScale = Math.max(0.62, this.renderScale * 0.82);
      this._lowFpsStreak = 0;
      this._highFpsStreak = 0;
      this.resize(true);
    } else if (this._highFpsStreak >= 6 && this.renderScale < 0.999) {
      this.renderScale = Math.min(1, this.renderScale * 1.08);
      this._highFpsStreak = 0;
      this._lowFpsStreak = 0;
      this.resize(true);
    }
  }

  _onKeyPhoto(ctrl) {
    if (ctrl.escape && this.ui.photo) this.togglePhoto(false);
  }

  _updateLightning(dt) {
    const storm = this.moodNow && this.moodNow.lightning ? this.moodNow.lightning : 0;
    if (storm > 0.5) {
      this._lightningTimer -= dt;
      if (this._lightningTimer <= 0) {
        this.triggerLightning();
        this._lightningTimer = 4.5 + Math.random() * 6.5;
      }
    } else if (this._lightningTimer < 2.2) {
      this._lightningTimer = 2.2 + Math.random() * 2.6;
    }
  }

  triggerLightning(options = {}) {
    if (!this.weather) return null;
    return this.weather.strike(this.cameraAbs, this.camera, options);
  }

  _playTick(dt) {
    const p = this.player;
    this.time += dt;
    shared.uTime.value = this.time;

    const ctrl = this.input.read();
    if (ctrl.photo) this.togglePhoto();
    this._onKeyPhoto(ctrl);
    if (ctrl.mute) this.toggleMute();
    if (ctrl.sing) this._sing();
    if (ctrl.recenter) this.rig.recenter();

    p.time = this.time;
    const sd = shared.uSunDir.value;
    this._sunDirArray = this._sunDirArray || [0, 1, 0];
    this._sunDirArray[0] = sd.x;
    this._sunDirArray[1] = sd.y;
    this._sunDirArray[2] = sd.z;
    p.update(dt, ctrl, this.rig.yaw, this.terrain, this._sunDirArray, this.time);
    for (const event of p.events) this._handlePlayerEvent(event);

    this.world.grassMaterials.common.updatePlayer({
      x: p.x, z: p.z, vx: p.vx, vz: p.vz,
      grounded: p.grounded, flying: p.flying,
      altitude: p.altitude,
      impact: this._landingTick ? this._landingImpact : 0,
      time: this.time
    });
    this._landingTick = false;
    if (this.windField) this.windField.update(dt);

    if (p.grounded) {
      this.lastGrounded.x = p.x;
      this.lastGrounded.z = p.z;
      this.lastGrounded.yaw = p.yaw;
      if (Math.abs(p.x - this._savedPos.x) > 1.25 || Math.abs(p.z - this._savedPos.z) > 1.25) {
        this._journeyDirty = true;
      }
    }
    this._emitMovementSplats(dt);
    this._rebaseIfNeeded();
    this._updateMoodVisuals(dt);
    this._updateLightning(dt);

    this.world.update(p.x, p.z, Math.min(8, 3.5 + p.speed * 0.22));
    this._sceneTick(dt);
    this._collectMotes();
    this.souls.discover(p);
    this._updateLights();

    this.audio.update({ wind: this._rawMoodWind, speed: p.speed, flying: p.flying, time: this.time, rain: this.moodNow.rain || 0, bank: p.bank, grounded: p.grounded });

    this._hudTimer += dt;
    if (this._hudTimer >= 0.09) {
      this._hudTimer = 0;
      this._updateHud();
    }
    this._updateHint(false);

    this._saveTimer += dt;
    if (this._saveTimer >= 1.6) {
      this._saveTimer = 0;
      this._flushSave();
    }

    this._render();
  }

  /* Camera, motes, avatar, sky and particles — shared by loading and play. */
  _sceneTick(dt) {
    const p = this.player;
    const origin = this.world.origin;
    this.rig.update(dt, p, origin);
    this.cameraAbs.set(this.camera.position.x + origin.x, this.camera.position.y, this.camera.position.z + origin.z);

    const halfFov = THREE.MathUtils.degToRad(this.camera.fov * 0.5);
    const pointScale = this.post.height / (2 * Math.tan(halfFov));
    this.atmosphere.setOrigin(origin.x, origin.z);
    this.atmosphere.update(p, dt, pointScale * 0.52, this.camera, this.time, this.moodNow, this.cameraAbs);
    this.souls.update(p, dt, pointScale * 0.52);

    const groundY = this.terrain.heightAt(p.x, p.z);
    this.avatar.update({
      x: p.x, y: p.y, z: p.z,
      vx: p.vx, vy: p.vy, vz: p.vz,
      yaw: p.yaw,
      flying: p.flying,
      grounded: p.grounded,
      speed: p.speed,
      walkPhase: p.walkPhase,
      bank: p.bank,
      groundSpeed: p.groundSpeed,
      energy: p.energy,
      updraft: p.updraft,
      lastLanding: p.lastLanding,
      diving: p.diving,
      airSpeed: p.airSpeed,
      pitch: p.pitch,
      mode: p.mode,
      stamina: p.stamina,
      flare: p.flare,
      soulInteraction: this.souls ? this.souls.soulInteraction : 0,
      souls: this.souls ? this.souls.connected : 0,
      time: this.time,
      origin,
      groundY
    }, dt);

    this.interaction.update(this.time);
    this.sky.update(this.camera);
    const flash = this.atmosphere.flash;
    if (flash > 0.001) {
      this.hemi.intensity += flash * 1.0;
      this.sun.intensity += flash * 1.5;
    }
  }

  _updateLights() {
    const p = this.player;
    const origin = this.world.origin;
    const sunDir = shared.uSunDir.value;
    const px = p.x - origin.x;
    const pz = p.z - origin.z;
    this.sun.position.set(px + sunDir.x * 60, p.y + sunDir.y * 60, pz + sunDir.z * 60);
    this.sun.target.position.set(px, p.y, pz);
    this.sun.target.updateMatrixWorld();
  }

  _render() {
    const quality = QUALITY[this.qualityKey];
    this._updateLights();
    this.post.render(this.scene, this.camera, {
      exposure: this.moodNow.exposure,
      bloom: quality.bloom ? this.moodNow.bloom : 0,
      time: this.time,
      vignette: this.ui.photo ? 0.58 : 0.42,
      saturation: this.moodNow.saturation,
      grain: 0.016,
      threshold: 0.72,
      flash: this.weather ? this.weather.flash : 0
    });
  }

  _stateLabel() {
    const p = this.player;
    if (p.grounded) {
      if (p.groundSpeed > 6.4) return 'Running';
      if (p.groundSpeed > 0.7) return 'Walking';
      return 'Resting';
    }
    if (!p.flying) return p.vy >= 0 ? 'Leaping' : 'Falling';
    if (p.mode === 'landing') return 'Landing';
    if (p.mode === 'takeoff') return 'Taking wing';
    if (p.energy <= 0.05) return p.vy < -4 ? 'Diving' : 'Winging it';
    if (p.updraft > 0.2) return 'Riding the lift';
    if (p.vy > 1.2) return 'Climbing';
    if (p.vy < -4.5) return 'Diving';
    return 'Gliding';
  }

  _updateHud() {
    const p = this.player;
    this.ui.setHud({
      stateLabel: this._stateLabel(),
      energy: p.energy,
      maxEnergy: p.maxEnergy,
      lights: p.lights,
      altitude: p.altitude,
      speed: p.speed,
      updraft: p.updraft,
      flying: p.flying,
      stamina: p.stamina,
      airSpeed: p.airSpeed,
      diving: p.diving,
      souls: this.souls.connected,
      glideRatio: p.glideRatio
    });
  }

  _updateHint(force) {
    const p = this.player;
    const touch = this._touchUI;
    let key;
    let html;
    if (!p.grounded && !p.flying) {
      key = 'airborne';
      html = touch
        ? 'Tap <b>Fly</b> again to spread your wings'
        : 'Hold <kbd>Space</kbd> or press it again to spread your wings';
    } else if (p.flying) {
      if (p.energy <= 0.5) {
        key = 'spent';
        html = 'Your wings are spent — glide free, or find a light mote to rise again';
      } else if (p.updraft > 0.28) {
        key = 'lift';
        html = 'Warm air rises off the sunlit slope <span class="hint-dot">✦</span> ride it';
      } else {
        key = 'flying';
        html = touch
          ? 'Hold <b>Fly</b> to rise <span class="hint-dot">·</span> <b>Dive</b> to swoop <span class="hint-dot">·</span> release to glide'
          : 'Hold <kbd>Space</kbd> to lift <span class="hint-dot">·</span> <kbd>Shift</kbd> to dive <span class="hint-dot">·</span> <kbd>W</kbd>/<kbd>S</kbd> pitch <span class="hint-dot">·</span> <kbd>A</kbd>/<kbd>D</kbd> bank <span class="hint-dot">·</span> release to glide';
      }
    } else if (p.groundSpeed > 6.4) {
      key = 'run';
      html = touch
        ? 'Leaning into the wind <span class="hint-dot">·</span> hold <b>Fly</b> to take off'
        : 'Hold <kbd>Shift</kbd> to run <span class="hint-dot">·</span> <kbd>Space</kbd>, kept held, takes wing';
    } else if (p.groundSpeed > 0.8) {
      key = 'walk';
      html = touch
        ? 'Hold <b>Fly</b> to jump <span class="hint-dot">·</span> keep holding to rise'
        : 'Hold <kbd>Space</kbd> to jump <span class="hint-dot">·</span> keep holding to take wing';
    } else {
      key = 'idle';
      html = touch
        ? 'Drag the stick to walk <span class="hint-dot">·</span> hold <b>Fly</b> to jump and rise'
        : 'Walk with <kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> <span class="hint-dot">·</span> hold <kbd>Space</kbd> to jump and take wing';
    }
    if (touch && key !== 'spent' && key !== 'lift') key += ':touch';
    if (!force && key === this._hintKey) return;
    this._hintKey = key;
    this.ui.setHint(html);
  }

  /* ------------------------------------------------------------------ */
  /* Main loop                                                          */
  /* ------------------------------------------------------------------ */

  _frame(now) {
    if (!this.running) return;
    this._raf = requestAnimationFrame(this._frame);
    let dt = (now - this._lastFrame) / 1000;
    this._lastFrame = now;
    if (!Number.isFinite(dt) || dt <= 0) dt = 1 / 60;
    dt = Math.min(dt, 0.05);
    try {
      if (!this.started) {
        this._loadingTick(dt);
      } else {
        this._trackFps(dt);
        this._playTick(dt);
      }
    } catch (error) {
      this._fatal(error);
    } finally {
      if (this.input) this.input.endFrame();
    }
  }

  resize(force = false) {
    const w = Math.max(1, window.innerWidth);
    const h = Math.max(1, window.innerHeight);
    const quality = QUALITY[this.qualityKey] || QUALITY.medium;
    const dpr = Math.min(window.devicePixelRatio || 1, quality.pixelRatio);
    const ratio = Math.max(0.5, dpr * this.renderScale);
    const touch = window.matchMedia('(pointer: coarse), (max-width: 760px)').matches;
    const touchChanged = touch !== this._touchUI;
    this._touchUI = touch;
    if (!force && w === this.cssWidth && h === this.cssHeight && Math.abs(ratio - this.pixelRatio) < 0.002) {
      if (touchChanged && this.started) this._updateHint(true);
      return;
    }
    this.cssWidth = w;
    this.cssHeight = h;
    this.pixelRatio = ratio;
    this.post.setSize(w, h, ratio);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
    if (touchChanged && this.started) this._updateHint(true);
  }

  /* ------------------------------------------------------------------ */
  /* Debug / test API                                                   */
  /* ------------------------------------------------------------------ */

  getState() {
    const p = this.player;
    const quality = QUALITY[this.qualityKey] || QUALITY.medium;
    return {
      ready: this.ready,
      started: this.started,
      seed: this.seed,
      mood: this.moodKey,
      quality: this.qualityKey,
      restoredJourney: this.restoredJourney,
      photo: this.ui ? this.ui.photo : false,
      settingsOpen: this.ui ? this.ui.settingsOpen : false,
      muted: this.muted,
      touchUI: this._touchUI,
      renderScale: Number(this.renderScale.toFixed(3)),
      audio: this.audio ? this.audio.stats : null,
      weather: this.weather ? {
        rain: Number((this.moodNow.rain || 0).toFixed(3)),
        fireflies: Number((this.moodNow.fireflies || 0).toFixed(3)),
        lightning: Number((this.moodNow.lightning || 0).toFixed(3)),
        flash: Number(this.weather.flash.toFixed(3)),
        strikes: this.weather.strikes,
        rainVisible: this.weather.rainVisible,
        firefliesVisible: this.weather.firefliesVisible,
        rainCount: this.weather.rainCount,
        fireflyCount: this.weather.fireflyCount,
        lightningTimer: Number(this._lightningTimer.toFixed(2))
      } : null,
      time: this.time,
      fps: Math.round(this.fps),
      player: p.snapshot(),
      settings: { ...this.settings },
      stats: {
        ...this.world.stats,
        fps: Math.round(this.fps),
        pixelRatio: Number(this.pixelRatio.toFixed(3)),
        halfFloat: this.post.halfFloat,
        renderWidth: this.post.width,
        renderHeight: this.post.height
      },
      camera: {
        x: this.camera.position.x, y: this.camera.position.y, z: this.camera.position.z,
        yaw: this.rig.yaw, pitch: this.rig.pitch, fov: this.camera.fov
      },
      origin: { x: this.world.origin.x, z: this.world.origin.z },
      lastGrounded: { ...this.lastGrounded },
      motes: this.motes.motes.length,
      bursts: this.bursts.particles.length,
      souls: this.souls ? { count: this.souls.count, connected: this.souls.connected, total: this.souls.total, bondCount: this.souls.bondCount, bondLevel: this.souls.bondLevel } : null,
      errors: this.errors.slice(),
      hint: this.ui ? this.ui.el.hint.textContent : '',
      veilVisible: this.ui ? !this.ui.el.veil.hidden : true,
      hudVisible: this.ui ? !this.ui.el.hud.classList.contains('is-hidden') : false
    };
  }

  teleport(x, z, options = {}) {
    this.player.teleport(x, z, this.terrain);
    this.player.yaw = options.yaw ?? this.player.yaw;
    this.lastGrounded.x = x;
    this.lastGrounded.z = z;
    this.lastGrounded.yaw = this.player.yaw;
    this._journeyDirty = true;
    this.rig.smoothFocus = null;
    this.rig.setYaw(this.player.yaw);
    this._rebaseIfNeeded();
    this.world.update(x, z, 14);
    return { x, z, y: this.player.y, ground: this.terrain.heightAt(x, z) };
  }

  /* Start flying directly above the current spot (used by tests). */
  launch(height = 14) {
    const p = this.player;
    p.y = this.terrain.heightAt(p.x, p.z) + height;
    p.vy = 2;
    p.grounded = false;
    p.flying = true;
    p.airTime = 1;
    p.jumpTime = 1;
    p.energy = Math.max(p.energy, 60);
    p.vx = Math.sin(p.yaw) * 12;
    p.vz = Math.cos(p.yaw) * 12;
    p._flActive = false;
    this.bursts.spawn(p.x, p.y, p.z, 10, 2.2);
    return p.snapshot();
  }
}
