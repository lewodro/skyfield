/*
 * DOM interface for Skyfield: veil/loading, HUD, settings panel, toasts
 * and photo mode. This module knows nothing about Three.js; the game tells
 * it what to show and it calls back through the handlers object.
 *
 * Redesigned as a minimal, editorial, cinematic interface: a single ember
 * gauge (no permanent telemetry), contextual hints, an atmospheric settings
 * panel and a reopenable controls menu. The atmosphere/particle effects
 * section is populated by `setEffects()` and reports through `onEffect`.
 */

const $ = (id) => document.getElementById(id);

export const SETTINGS_DEFAULTS = {
  wind: 1,
  strength: 0.65,
  radius: 1.5,
  stiffness: 16,
  damping: 5,
  secondary: 0.15,
  velocity: 0.5,
  sensitivity: 1,
  fov: 58,
  music: 0.7
};

export const SETTINGS_LIMITS = {
  wind: [0, 2],
  strength: [0.1, 1.6],
  radius: [0.6, 3.2],
  stiffness: [4, 30],
  damping: [1, 12],
  secondary: [0, 0.5],
  velocity: [0, 1],
  sensitivity: [0.4, 2],
  fov: [50, 76],
  music: [0, 1]
};

const FORMATTERS = {
  wind: (v) => v.toFixed(2),
  strength: (v) => v.toFixed(2),
  radius: (v) => v.toFixed(1) + ' m',
  stiffness: (v) => v.toFixed(0),
  damping: (v) => v.toFixed(1),
  secondary: (v) => v.toFixed(2),
  velocity: (v) => v.toFixed(2),
  sensitivity: (v) => v.toFixed(2) + '×',
  fov: (v) => v.toFixed(0) + '°',
  music: (v) => Math.round(v * 100) + '%'
};

const QUALITY_NOTES = {
  low: 'Featherlight trims grass, clouds and resolution for older laptops and phones.',
  medium: 'Balanced: three rings of grass, the full cloud sea and soft bloom.',
  high: 'Lush: the widest ring of grass, crisp detail and higher resolution.'
};

function linearToCss(rgb) {
  const c = rgb.map((v) => {
    const x = Math.min(1, Math.max(0, v));
    const s = x <= 0.0031308 ? x * 12.92 : 1.055 * Math.pow(x, 1 / 2.4) - 0.055;
    return Math.round(Math.min(1, Math.max(0, s)) * 255);
  });
  return `rgb(${c[0]}, ${c[1]}, ${c[2]})`;
}

export class UI {
  constructor(handlers, { moods, qualities, settings, effects }) {
    this.handlers = handlers || {};
    this.moods = moods || [];
    this.qualities = qualities || [];
    this.moodMap = new Map(this.moods.map((m) => [m.key, m]));
    this.settingsOpen = false;
    this.controlsOpen = false;
    this.photo = false;
    this._hint = '';
    this._toastTimer = 0;
    this._pulseTimer = 0;
    this._mood = '';
    this._idleTimer = 0;
    this._idleDelay = 5000;
    this.effectInputs = [];
    this.effectOutputs = new Map();
    this._armIdle = this._armIdle.bind(this);
    this._onActivity = () => { this._setIdle(false); this._armIdle(); };

    this.el = {
      veil: $('loading'),
      veilProgress: $('veilProgress'),
      loadFill: $('loadFill'),
      loadLabel: $('loadLabel'),
      loadError: $('loadError'),
      intro: $('intro'),
      introMeta: $('introMeta'),
      beginBtn: $('beginBtn'),
      hud: $('hud'),
      seedLabel: $('seedLabel'),
      moodChip: $('moodChip'),
      moodSwatch: $('moodSwatch'),
      moodLabel: $('moodLabel'),
      soundBtn: $('soundBtn'),
      photoBtn: $('photoBtn'),
      controlsBtn: $('controlsBtn'),
      settingsBtn: $('settingsBtn'),
      moodGrid: $('moodGrid'),
      qualityRow: $('qualityRow'),
      qualityNote: $('qualityNote'),
      resetSettings: $('resetSettings'),
      newJourney: $('newJourney'),
      effectsList: $('effectsList'),
      effectsNote: $('effectsNote'),
      flightCard: $('flightCard'),
      energyOrb: $('energyOrb'),
      energyNum: $('energyNum'),
      energyFill: $('energyFill'),
      energyTrack: $('energyTrack'),
      stateLabel: $('stateLabel'),
      lightsLabel: $('lightsLabel'),
      nextLight: $('nextLight'),
      altValue: $('altValue'),
      speedValue: $('speedValue'),
      liftValue: $('liftValue'),
      souls: $('souls'),
      soulsOrbit: $('soulsOrbit'),
      soulsCount: $('soulsCount'),
      hint: $('hint'),
      toast: $('toast'),
      toastTitle: $('toastTitle'),
      toastSub: $('toastSub'),
      panel: $('panel'),
      panelScrim: $('panelScrim'),
      panelClose: $('panelClose'),
      controls: $('controls'),
      controlsScrim: $('controlsScrim'),
      controlsClose: $('controlsClose')
    };

    this.rangeInputs = Array.from(document.querySelectorAll('input[data-setting]'));
    this.rangeOutputs = new Map();
    for (const out of document.querySelectorAll('output[data-out]')) {
      this.rangeOutputs.set(out.dataset.out, out);
    }

    this._buildMoodGrid();
    this._buildQualityRow();
    this._bind();
    this._bindIdle();
    this.setSettings(settings || SETTINGS_DEFAULTS);
    if (effects) this.setEffects(effects);
  }

  /* HUD fades when the traveller rests: pointer/key/touch activity restores. */
  _bindIdle() {
    const events = ['pointermove', 'pointerdown', 'keydown', 'touchstart', 'wheel'];
    for (const name of events) {
      window.addEventListener(name, this._onActivity, { passive: true });
    }
    this._armIdle();
  }

  _armIdle() {
    clearTimeout(this._idleTimer);
    this._idleTimer = setTimeout(() => {
      if (this.settingsOpen || this.controlsOpen || this.photo) {
        this._armIdle();
        return;
      }
      this._setIdle(true);
    }, this._idleDelay);
  }

  _setIdle(on) {
    this.el.hud.classList.toggle('is-idle', !!on);
  }

  _buildMoodGrid() {
    const grid = this.el.moodGrid;
    grid.textContent = '';
    for (const mood of this.moods) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'mood-option';
      button.dataset.mood = mood.key;
      button.setAttribute('aria-pressed', 'false');
      const dot = document.createElement('i');
      dot.style.background = `linear-gradient(160deg, ${linearToCss(mood.horizon)} 0%, ${linearToCss(mood.sunColor)} 52%, ${linearToCss(mood.zenith)} 100%)`;
      const label = document.createElement('span');
      label.textContent = mood.label;
      button.append(dot, label);
      button.addEventListener('click', () => {
        if (this.handlers.onMood) this.handlers.onMood(mood.key);
      });
      grid.appendChild(button);
    }
  }

  _buildQualityRow() {
    const row = this.el.qualityRow;
    row.textContent = '';
    for (const quality of this.qualities) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'seg-option';
      button.dataset.quality = quality.key;
      button.setAttribute('aria-pressed', 'false');
      button.textContent = quality.label;
      button.addEventListener('click', () => {
        if (this.handlers.onQuality) this.handlers.onQuality(quality.key);
      });
      row.appendChild(button);
    }
  }

  /*
   * Build the ambient-particles / weather controls from the game's effect list:
   *   [{ name, label, level, defaultLevel }]
   * Each effect is a slim 0..1 slider reporting back through
   * `handlers.onEffect(name, level)` (optional — game.js provides it once the
   * `atmosphere` controller is wired).
   */
  _buildEffects(effects) {
    const list = this.el.effectsList;
    if (!list) return;
    list.textContent = '';
    this.effectInputs = [];
    this.effectOutputs = new Map();
    for (const e of effects || []) {
      if (!e || !e.name) continue;
      const name = e.name;
      const label = e.label || e.name;

      const row = document.createElement('label');
      row.className = 'effect-row';

      const head = document.createElement('span');
      head.className = 'effect-head';
      const title = document.createElement('span');
      title.textContent = label;
      const out = document.createElement('output');
      out.dataset.effectOut = name;
      head.append(title, out);

      const input = document.createElement('input');
      input.type = 'range';
      input.min = '0';
      input.max = '1';
      input.step = '0.05';
      input.dataset.effect = name;
      input.setAttribute('aria-label', label);

      const level = typeof e.level === 'number' ? e.level : (typeof e.defaultLevel === 'number' ? e.defaultLevel : 0);
      input.value = String(level);

      input.addEventListener('input', () => {
        const value = parseFloat(input.value);
        this._paintEffect(input, value);
        if (this.handlers.onEffect) this.handlers.onEffect(name, value);
      });

      row.append(head, input);
      list.appendChild(row);
      this.effectInputs.push(input);
      this.effectOutputs.set(name, out);
      this._paintEffect(input, level);
    }
  }

  _paintEffect(input, value) {
    const pct = Math.min(100, Math.max(0, value * 100));
    input.style.setProperty('--fill', `${pct.toFixed(1)}%`);
    const out = this.effectOutputs.get(input.dataset.effect);
    if (out) out.textContent = value <= 0 ? 'Off' : Math.round(value * 100) + '%';
  }

  /* Populate / refresh the atmosphere controls (game.js calls this once the
   * atmosphere controller is available, passing `atmosphere.getEffects()`). */
  setEffects(effects) {
    this._buildEffects(effects || []);
  }

  /* Reflect one effect's current level (e.g. after a mood preset change). */
  setEffect(name, level) {
    const input = this.effectInputs.find((i) => i.dataset.effect === name);
    if (!input) return;
    const value = Math.min(1, Math.max(0, Number(level) || 0));
    input.value = String(value);
    this._paintEffect(input, value);
  }

  _bind() {
    const h = this.handlers;
    this.el.beginBtn.addEventListener('click', () => { if (h.onBegin) h.onBegin(); });
    this.el.moodChip.addEventListener('click', () => { if (h.onCycleMood) h.onCycleMood(); });
    this.el.soundBtn.addEventListener('click', () => { if (h.onToggleMute) h.onToggleMute(); });
    this.el.photoBtn.addEventListener('click', () => { if (h.onPhoto) h.onPhoto(); });
    this.el.settingsBtn.addEventListener('click', () => {
      this.showSettings(!this.settingsOpen);
      if (h.onSettingsOpen) h.onSettingsOpen(this.settingsOpen);
    });
    this.el.panelClose.addEventListener('click', () => this._closeSettings());
    this.el.panelScrim.addEventListener('click', () => this._closeSettings());
    if (this.el.controlsBtn) {
      this.el.controlsBtn.addEventListener('click', () => {
        this.showControls(!this.controlsOpen);
        if (h.onControlsOpen) h.onControlsOpen(this.controlsOpen);
      });
    }
    if (this.el.controlsClose) this.el.controlsClose.addEventListener('click', () => this._closeControls());
    if (this.el.controlsScrim) this.el.controlsScrim.addEventListener('click', () => this._closeControls());
    if (this.el.resetSettings) {
      this.el.resetSettings.addEventListener('click', () => { if (h.onResetSettings) h.onResetSettings(); });
    }
    if (this.el.newJourney) {
      this.el.newJourney.addEventListener('click', () => { if (h.onNewJourney) h.onNewJourney(); });
    }
    for (const input of this.rangeInputs) {
      input.addEventListener('input', () => {
        const value = parseFloat(input.value);
        this._paintRange(input, value);
        if (h.onSetting) h.onSetting(input.dataset.setting, value);
      });
    }
    window.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;
      if (this.controlsOpen) {
        event.preventDefault();
        this._closeControls();
      } else if (this.settingsOpen) {
        event.preventDefault();
        this._closeSettings();
      }
    });
  }

  _closeSettings() {
    this.showSettings(false);
    if (this.handlers.onSettingsOpen) this.handlers.onSettingsOpen(false);
  }

  _closeControls() {
    this.showControls(false);
    if (this.handlers.onControlsOpen) this.handlers.onControlsOpen(false);
  }

  _paintRange(input, value) {
    const min = parseFloat(input.min);
    const max = parseFloat(input.max);
    const pct = max > min ? ((value - min) / (max - min)) * 100 : 0;
    input.style.setProperty('--fill', `${Math.min(100, Math.max(0, pct)).toFixed(1)}%`);
    const out = this.rangeOutputs.get(input.dataset.setting);
    if (out) {
      const formatter = FORMATTERS[input.dataset.setting];
      out.textContent = formatter ? formatter(value) : String(value);
    }
  }

  /* ---------------------------------------------------------------- */
  /* Veil / loading                                                   */
  /* ---------------------------------------------------------------- */

  setSeed(seed) {
    this.el.seedLabel.textContent = `seed ${seed}`;
  }

  setProgress(progress, label) {
    const pct = Math.round(Math.min(1, Math.max(0, progress)) * 100);
    this.el.loadFill.style.width = pct + '%';
    if (label !== undefined && this.el.loadLabel.textContent !== label) {
      this.el.loadLabel.textContent = label;
    }
  }

  showIntro(meta) {
    if (meta) this.el.introMeta.textContent = meta;
    this.el.loadLabel.textContent = 'The field is listening';
    this.el.intro.hidden = false;
    // Let the browser paint the intro before focusing.
    setTimeout(() => {
      if (!this.el.intro.hidden) {
        try { this.el.beginBtn.focus({ preventScroll: true }); } catch { /* ignore */ }
      }
    }, 60);
  }

  hideIntro() {
    this.el.intro.hidden = true;
  }

  hideVeil(instant = false) {
    const veil = this.el.veil;
    if (veil.hidden) return;
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (instant || reduced) {
      veil.hidden = true;
      return;
    }
    veil.classList.add('is-leaving');
    setTimeout(() => { veil.hidden = true; }, 1180);
  }

  showHud() {
    this.el.hud.classList.remove('is-hidden');
    this._setIdle(false);
    this._armIdle();
  }

  hideHud() {
    this.el.hud.classList.add('is-hidden');
  }

  setError(message) {
    this.el.veilProgress.hidden = true;
    this.el.intro.hidden = true;
    this.el.loadError.textContent = message;
    this.el.loadError.hidden = false;
  }

  /* ---------------------------------------------------------------- */
  /* HUD                                                              */
  /* ---------------------------------------------------------------- */

  setMood(key) {
    if (key === this._mood) return;
    this._mood = key;
    const mood = this.moodMap.get(key);
    if (mood) {
      this.el.moodLabel.textContent = mood.label;
      this.el.moodSwatch.style.background = `linear-gradient(160deg, ${linearToCss(mood.horizon)} 0%, ${linearToCss(mood.sunColor)} 55%, ${linearToCss(mood.zenith)} 100%)`;
    }
    for (const button of this.el.moodGrid.querySelectorAll('.mood-option')) {
      const active = button.dataset.mood === key;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
  }

  setQuality(key) {
    for (const button of this.el.qualityRow.querySelectorAll('.seg-option')) {
      const active = button.dataset.quality === key;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-pressed', active ? 'true' : 'false');
    }
    this.el.qualityNote.textContent = QUALITY_NOTES[key] || '';
  }

  setMuted(muted) {
    this.el.soundBtn.classList.toggle('is-muted', !!muted);
    this.el.soundBtn.setAttribute('aria-pressed', muted ? 'false' : 'true');
    this.el.soundBtn.title = muted ? 'Sound off (M)' : 'Sound on (M)';
  }

  setSettings(settings) {
    for (const input of this.rangeInputs) {
      const key = input.dataset.setting;
      if (settings[key] === undefined) continue;
      const value = Number(settings[key]);
      input.value = String(value);
      this._paintRange(input, value);
    }
  }

  /*
   * Minimal flight HUD. Every field is optional. The indicator only wakes
   * (`is-awake`) while energy is being spent or is low; when the wings are
   * full and the traveller is grounded it fades to a faint ember.
   */
  setHud(data) {
    data = data || {};
    const el = this.el;

    if (data.stateLabel !== undefined) el.stateLabel.textContent = data.stateLabel;
    const energy = Number(data.energy ?? 0);
    const maxEnergy = Number(data.maxEnergy ?? 100);
    const pct = maxEnergy > 0 ? Math.min(100, Math.max(0, (energy / maxEnergy) * 100)) : 0;
    el.energyNum.textContent = String(Math.max(0, Math.round(energy)));
    el.energyFill.style.width = pct.toFixed(1) + '%';
    el.energyOrb.style.setProperty('--energy', pct.toFixed(1));
    el.energyTrack.setAttribute('aria-valuemax', String(Math.round(maxEnergy)));
    el.energyTrack.setAttribute('aria-valuenow', String(Math.max(0, Math.round(energy))));

    const lights = Number(data.lights ?? 0);
    el.lightsLabel.textContent = lights === 1 ? '1 light' : `${lights} lights`;
    const toNext = 5 - (lights % 5);
    if (maxEnergy >= 180) {
      el.nextLight.textContent = 'lantern full · +10 lights';
    } else if (lights === 0) {
      el.nextLight.textContent = 'first gift at 5 lights';
    } else {
      el.nextLight.textContent = `${toNext} more → +10 max`;
    }

    // Retired telemetry reads — IDs are part of the contract but no longer
    // rendered as a dashboard.
    if (el.altValue && data.altitude !== undefined) el.altValue.textContent = `${Math.round(data.altitude)} m`;
    if (el.speedValue && data.speed !== undefined) el.speedValue.textContent = `${data.speed.toFixed(1)} m/s`;
    if (el.liftValue) {
      const lifting = (data.updraft ?? 0) > 0.18;
      el.liftValue.textContent = lifting ? `+${Math.round((data.updraft ?? 0) * 100)}%` : '—';
      el.liftValue.classList.toggle('lifting', lifting);
    }

    const low = maxEnergy > 0 && energy / maxEnergy < 0.2;
    const awake = !!data.flying || low || energy <= 0.05 || (maxEnergy > 0 && energy < maxEnergy - 0.5);
    el.flightCard.classList.toggle('flying', !!data.flying);
    el.flightCard.classList.toggle('low', low);
    el.flightCard.classList.toggle('is-awake', awake);
    el.energyOrb.classList.toggle('empty', energy <= 0.05);

    if (typeof data.stamina === 'number') {
      const stamina = Math.min(1, Math.max(0, data.stamina));
      el.energyOrb.style.setProperty('--stamina', stamina.toFixed(3));
      el.flightCard.classList.toggle('spent', stamina <= 0.05);
    }
    if (typeof data.diving === 'boolean') {
      el.flightCard.classList.toggle('diving', data.diving);
    }
    if (typeof data.souls === 'number') {
      this._renderSouls(Math.max(0, Math.round(data.souls)));
    }
  }

  /* Connected-souls constellation: one faint ember per bonded soul. */
  _renderSouls(count) {
    const el = this.el;
    if (!el.souls || !el.soulsOrbit || !el.soulsCount) return;
    const cap = 12;
    const shown = Math.min(count, cap);
    const dots = [];
    for (let i = 0; i < shown; i++) {
      const dot = document.createElement('i');
      dot.className = 'on';
      dot.style.setProperty('--k', i);
      dots.push(dot);
    }
    el.soulsOrbit.replaceChildren(...dots);
    el.soulsCount.textContent = String(count);
    el.souls.hidden = count <= 0;
  }

  pulseEnergy() {
    const orb = this.el.energyOrb;
    orb.classList.remove('pulse');
    // Restart the CSS animation.
    void orb.offsetWidth;
    orb.classList.add('pulse');
    clearTimeout(this._pulseTimer);
    this._pulseTimer = setTimeout(() => orb.classList.remove('pulse'), 760);
  }

  setHint(html) {
    const value = html || '';
    if (value === this._hint) return;
    this._hint = value;
    if (!value) {
      this.el.hint.classList.remove('show');
      return;
    }
    this.el.hint.innerHTML = value;
    this.el.hint.classList.add('show');
  }

  toast(title, sub = '', duration = 3200) {
    const el = this.el;
    el.toastTitle.textContent = title;
    el.toastSub.textContent = sub;
    el.toastSub.hidden = !sub;
    el.toast.classList.add('show');
    clearTimeout(this._toastTimer);
    this._toastTimer = setTimeout(() => el.toast.classList.remove('show'), duration);
  }

  /* ---------------------------------------------------------------- */
  /* Panel / controls / photo                                         */
  /* ---------------------------------------------------------------- */

  showSettings(open) {
    if (open && this.controlsOpen) this.showControls(false);
    this.settingsOpen = !!open;
    this.el.panel.classList.toggle('is-open', this.settingsOpen);
    this.el.panelScrim.classList.toggle('is-open', this.settingsOpen);
    this.el.panel.setAttribute('aria-hidden', this.settingsOpen ? 'false' : 'true');
    this.el.settingsBtn.classList.toggle('is-active', this.settingsOpen);
    this.el.settingsBtn.setAttribute('aria-expanded', this.settingsOpen ? 'true' : 'false');
    if (this.settingsOpen) {
      this._setIdle(false);
      setTimeout(() => {
        try { this.el.panelClose.focus({ preventScroll: true }); } catch { /* ignore */ }
      }, 120);
    } else {
      try { this.el.settingsBtn.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }

  showControls(open) {
    if (open && this.settingsOpen) this.showSettings(false);
    this.controlsOpen = !!open;
    if (this.el.controls) this.el.controls.classList.toggle('is-open', this.controlsOpen);
    if (this.el.controlsScrim) this.el.controlsScrim.classList.toggle('is-open', this.controlsOpen);
    if (this.el.controls) this.el.controls.setAttribute('aria-hidden', this.controlsOpen ? 'false' : 'true');
    if (this.el.controlsBtn) {
      this.el.controlsBtn.classList.toggle('is-active', this.controlsOpen);
      this.el.controlsBtn.setAttribute('aria-expanded', this.controlsOpen ? 'true' : 'false');
    }
    if (this.controlsOpen) {
      this._setIdle(false);
      setTimeout(() => {
        if (this.el.controlsClose) {
          try { this.el.controlsClose.focus({ preventScroll: true }); } catch { /* ignore */ }
        }
      }, 120);
    } else if (this.el.controlsBtn) {
      try { this.el.controlsBtn.focus({ preventScroll: true }); } catch { /* ignore */ }
    }
  }

  setPhoto(on) {
    this.photo = !!on;
    document.body.classList.toggle('photo', this.photo);
    this.el.photoBtn.classList.toggle('is-active', this.photo);
    this.el.photoBtn.title = this.photo ? 'Leave photo mode (P)' : 'Photo mode (P)';
  }
}
