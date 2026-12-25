/*
 * Procedural soundscape. Everything is synthesised with the Web Audio API:
 * a two-layer wind bed that follows your speed, airy whooshes, soft thumps,
 * a pentatonic chime for every light you gather, a soft rain bed, rolling
 * thunder and a slow ambient piano. No audio files.
 */
import { PianoComposer, midiToHz } from './piano.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

const SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 26, 28, 31, 33, 36];

/* Piano partials: slightly stretched in frequency, upper ones fade faster. */
const PIANO_PARTIALS = [
  [1.0, 1.0],
  [2.001, 0.42],
  [3.008, 0.17],
  [4.02, 0.08],
  [5.04, 0.035]
];
const PIANO_PARTIAL_SUM = PIANO_PARTIALS.reduce((sum, p) => sum + p[1], 0);
const PIANO_LEVEL = 0.3;

function makeNoiseBuffer(ctx, seconds, kind) {
  const length = Math.floor(ctx.sampleRate * seconds);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  let brown = 0;
  for (let i = 0; i < length; i++) {
    const white = Math.random() * 2 - 1;
    if (kind === 'brown') {
      brown = (brown + 0.02 * white) / 1.02;
      data[i] = brown * 3.2;
    } else if (kind === 'pink') {
      b0 = 0.99886 * b0 + white * 0.0555179;
      b1 = 0.99332 * b1 + white * 0.0750759;
      b2 = 0.969 * b2 + white * 0.153852;
      b3 = 0.8665 * b3 + white * 0.3104856;
      b4 = 0.55 * b4 + white * 0.5329522;
      b5 = -0.7616 * b5 - white * 0.016898;
      data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11;
      b6 = white * 0.115926;
    } else {
      data[i] = white;
    }
  }
  return buffer;
}

function makeImpulse(ctx, seconds = 2.8, decay = 2.6) {
  const length = Math.floor(ctx.sampleRate * seconds);
  const impulse = ctx.createBuffer(2, length, ctx.sampleRate);
  for (let channel = 0; channel < 2; channel++) {
    const data = impulse.getChannelData(channel);
    for (let i = 0; i < length; i++) {
      const t = i / length;
      data[i] = (Math.random() * 2 - 1) * Math.pow(1 - t, decay);
    }
  }
  return impulse;
}

export class AudioEngine {
  constructor() {
    this.ctx = null;
    this.muted = false;
    this.masterLevel = 0.82;
    this.musicVolume = 0.7;
    this.windSetting = 1;
    this.smooth = { speed: 0, flying: 0, wind: 1, rain: 0, bank: 0, grounded: 0 };
    this._lastUpdate = -1;
    this._lastFootAt = -1;
    this._state = { wind: 1, speed: 0, flying: false, bank: 0, grounded: false };
    this.composer = new PianoComposer({ mood: 'golden' });
    this._piano = { notes: 0, lastNoteAt: -1, lastMidi: 0, thunder: 0, lastThunderAt: -1 };
  }

  get available() {
    return typeof window !== 'undefined' && !!(window.AudioContext || window.webkitAudioContext);
  }

  get stats() {
    return {
      ctxState: this.ctx ? this.ctx.state : 'none',
      notes: this._piano.notes,
      lastNoteAt: this._piano.lastNoteAt,
      lastMidi: this._piano.lastMidi,
      thunder: this._piano.thunder,
      lastThunderAt: this._piano.lastThunderAt,
      musicVolume: this.musicVolume,
      chord: this.composer.lastChord,
      family: this.composer.family,
      pendingFamily: this.composer.pendingFamily,
      bar: this.composer.bar
    };
  }

  _ensure() {
    if (this.ctx) return true;
    if (!this.available) return false;
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      const ctx = new AC({ latencyHint: 'interactive' });
      this.ctx = ctx;

      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.knee.value = 18;
      comp.ratio.value = 4;
      comp.attack.value = 0.01;
      comp.release.value = 0.28;
      comp.connect(ctx.destination);

      const master = ctx.createGain();
      master.gain.value = 0;
      master.connect(comp);
      this.master = master;
      this.compressor = comp;

      // A small plate-ish reverb for chimes, singing, piano and thunder.
      const convolver = ctx.createConvolver();
      convolver.buffer = makeImpulse(ctx);
      const wet = ctx.createGain();
      wet.gain.value = 0.42;
      convolver.connect(wet);
      wet.connect(master);
      const send = ctx.createGain();
      send.gain.value = 1;
      send.connect(convolver);
      this.reverbSend = send;

      this.pink = makeNoiseBuffer(ctx, 4.0, 'pink');
      this.brown = makeNoiseBuffer(ctx, 4.0, 'brown');
      this.white = makeNoiseBuffer(ctx, 2.0, 'white');

      // Low wind bed.
      const lowSrc = ctx.createBufferSource();
      lowSrc.buffer = this.brown;
      lowSrc.loop = true;
      const lowFilter = ctx.createBiquadFilter();
      lowFilter.type = 'lowpass';
      lowFilter.frequency.value = 420;
      lowFilter.Q.value = 0.4;
      const lowGain = ctx.createGain();
      lowGain.gain.value = 0;
      lowSrc.connect(lowFilter);
      lowFilter.connect(lowGain);
      lowGain.connect(master);
      lowSrc.start(0);
      this.lowFilter = lowFilter;
      this.lowGain = lowGain;

      // Leafy mid hiss.
      const midSrc = ctx.createBufferSource();
      midSrc.buffer = this.pink;
      midSrc.loop = true;
      const midFilter = ctx.createBiquadFilter();
      midFilter.type = 'bandpass';
      midFilter.frequency.value = 760;
      midFilter.Q.value = 0.55;
      const midGain = ctx.createGain();
      midGain.gain.value = 0;
      midSrc.connect(midFilter);
      midFilter.connect(midGain);
      midGain.connect(master);
      midSrc.start(0);
      this.midFilter = midFilter;
      this.midGain = midGain;

      // Air rush while flying.
      const rushSrc = ctx.createBufferSource();
      rushSrc.buffer = this.pink;
      rushSrc.loop = true;
      rushSrc.playbackRate.value = 1.23;
      const rushFilter = ctx.createBiquadFilter();
      rushFilter.type = 'bandpass';
      rushFilter.frequency.value = 520;
      rushFilter.Q.value = 0.7;
      const rushGain = ctx.createGain();
      rushGain.gain.value = 0;
      rushSrc.connect(rushFilter);
      rushFilter.connect(rushGain);
      rushGain.connect(master);
      rushSrc.start(0);
      this.rushFilter = rushFilter;
      this.rushGain = rushGain;

      // Cape / cloth flutter: a light, flappy mid hiss that rustles while you
      // walk and whips as you bank through the air. Driven from update().
      const clothSrc = ctx.createBufferSource();
      clothSrc.buffer = this.pink;
      clothSrc.loop = true;
      clothSrc.playbackRate.value = 1.42;
      const clothFilter = ctx.createBiquadFilter();
      clothFilter.type = 'bandpass';
      clothFilter.frequency.value = 520;
      clothFilter.Q.value = 1.1;
      const clothGain = ctx.createGain();
      clothGain.gain.value = 0;
      clothSrc.connect(clothFilter);
      clothFilter.connect(clothGain);
      clothGain.connect(master);
      clothSrc.start(0);
      this.clothFilter = clothFilter;
      this.clothGain = clothGain;

      // Flutter wobble on the cloth band (frequency only, so it never clips).
      const clothLfo = ctx.createOscillator();
      clothLfo.frequency.value = 5;
      const clothLfoGain = ctx.createGain();
      clothLfoGain.gain.value = 120;
      clothLfo.connect(clothLfoGain);
      clothLfoGain.connect(clothFilter.frequency);
      clothLfo.start(0);
      this.clothLfo = clothLfo;
      this.clothLfoGain = clothLfoGain;

      // Rain bed for storms: a bright, wide hiss that fades in with the mood.
      const rainSrc = ctx.createBufferSource();
      rainSrc.buffer = this.pink;
      rainSrc.loop = true;
      const rainHigh = ctx.createBiquadFilter();
      rainHigh.type = 'highpass';
      rainHigh.frequency.value = 620;
      rainHigh.Q.value = 0.4;
      const rainLow = ctx.createBiquadFilter();
      rainLow.type = 'lowpass';
      rainLow.frequency.value = 5200;
      rainLow.Q.value = 0.3;
      const rainGain = ctx.createGain();
      rainGain.gain.value = 0;
      rainSrc.connect(rainHigh);
      rainHigh.connect(rainLow);
      rainLow.connect(rainGain);
      rainGain.connect(master);
      rainSrc.start(0);
      this.rainFilter = rainHigh;
      this.rainGain = rainGain;

      // Piano bus: its own volume, then into the shared reverb send.
      const musicBus = ctx.createGain();
      musicBus.gain.value = 0;
      musicBus.connect(master);
      const musicSend = ctx.createGain();
      musicSend.gain.value = 0.5;
      musicBus.connect(musicSend);
      musicSend.connect(this.reverbSend);
      this.musicBus = musicBus;
      this.musicSend = musicSend;

      // Slow gust LFO on the wind bed.
      const lfo = ctx.createOscillator();
      lfo.frequency.value = 0.07;
      const lfoGain = ctx.createGain();
      lfoGain.gain.value = 90;
      lfo.connect(lfoGain);
      lfoGain.connect(midFilter.frequency);
      lfo.start(0);
      const lfo2 = ctx.createOscillator();
      lfo2.frequency.value = 0.11;
      const lfo2Gain = ctx.createGain();
      lfo2Gain.gain.value = 0.012;
      lfo2.connect(lfo2Gain);
      lfo2Gain.connect(midGain.gain);
      lfo2.start(0);

      this._fadeMaster(0.8, this.muted ? 0 : 1.8);
      return true;
    } catch {
      this.ctx = null;
      return false;
    }
  }

  _fadeMaster(value, seconds = 0.4) {
    if (!this.ctx || !this.master) return;
    const now = this.ctx.currentTime;
    this.master.gain.cancelScheduledValues(now);
    this.master.gain.setTargetAtTime(value, now, Math.max(0.02, seconds / 3));
  }

  _applyMusicVolume(seconds = 0.3) {
    if (!this.ctx || !this.musicBus) return;
    const now = this.ctx.currentTime;
    const target = this.musicVolume * 0.9;
    this.musicBus.gain.cancelScheduledValues(now);
    this.musicBus.gain.setTargetAtTime(target, now, Math.max(0.02, seconds / 3));
  }

  resume() {
    if (!this._ensure()) return;
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    this._fadeMaster(this.muted ? 0 : this.masterLevel, 0.6);
    this._applyMusicVolume(0.8);
    if (!this.muted) this.composer.reset();
  }

  setMuted(muted) {
    this.muted = !!muted;
    if (!this.muted) this.resume();
    else if (this.ctx) {
      this._fadeMaster(0, 0.25);
      this.composer.reset();
    }
  }

  setMusicVolume(value) {
    this.musicVolume = clamp(Number.isFinite(Number(value)) ? Number(value) : 0.7, 0, 1);
    this._applyMusicVolume(0.25);
  }

  setMood(moodKey) {
    this.composer.setMood(moodKey);
  }

  setWind(value) {
    this.windSetting = clamp(Number(value) || 0, 0, 2);
    this._state.wind = this.windSetting;
    this._lastUpdate = -1;
  }

  /* Called every frame with lightweight state; audio params update at 12 Hz.
   * Optional keys (all default sensibly): `bank` (roll -1..1), `grounded`
   * (bool) — both feed the cloth/cape bed. `update` keeps accepting exactly
   * { wind, speed, flying, time, rain } as before. */
  update({ wind, speed = 0, flying = false, time = 0, rain = 0, bank = 0, grounded = false }) {
    this._state.wind = clamp((wind ?? 1) * this.windSetting, 0, 3);
    this._state.speed = speed;
    this._state.flying = flying;
    this._state.bank = bank;
    this._state.grounded = grounded;
    if (!this.ctx || this.muted) return;
    this._updatePiano();
    if (time - this._lastUpdate < 0.08) return;
    const dt = this._lastUpdate < 0 ? 0.08 : Math.min(0.5, time - this._lastUpdate);
    this._lastUpdate = time;

    const s = this.smooth;
    const k = 1 - Math.exp(-dt * 2.6);
    const kRain = 1 - Math.exp(-dt * 1.4);
    s.wind += (this._state.wind - s.wind) * k;
    s.speed += (speed - s.speed) * k;
    s.flying += ((flying ? 1 : 0) - s.flying) * k;
    s.rain += ((rain || 0) - s.rain) * kRain;
    s.bank += ((bank || 0) - s.bank) * k;
    s.grounded += ((grounded ? 1 : 0) - s.grounded) * k;

    const now = this.ctx.currentTime;
    const gust = 0.82 + 0.18 * Math.sin(time * 0.37) * Math.sin(time * 0.13 + 1.2);
    const low = (0.035 + s.wind * 0.055 + s.flying * s.speed * 0.0022) * gust;
    const mid = (0.010 + s.wind * 0.030 + s.flying * Math.min(0.05, s.speed * 0.0032)) * gust;
    const rush = s.flying * Math.min(0.16, 0.022 + s.speed * 0.0062) * (0.75 + s.wind * 0.25);

    // Cloth bed: a soft rustle on foot, a whip in flight that sharpens as you bank.
    const bankMag = Math.abs(s.bank);
    const rustle = s.grounded * Math.min(0.030, s.speed * 0.0034);
    const whip = s.flying * Math.min(0.095, 0.020 + s.speed * 0.0052) * (0.55 + bankMag * 0.95);
    const cloth = rustle + whip;

    this.lowGain.gain.setTargetAtTime(low, now, 0.25);
    this.midGain.gain.setTargetAtTime(mid, now, 0.25);
    this.rushGain.gain.setTargetAtTime(rush, now, 0.22);
    this.rainGain.gain.setTargetAtTime(s.rain * 0.12, now, 0.4);
    this.lowFilter.frequency.setTargetAtTime(300 + s.wind * 110 + s.flying * s.speed * 12, now, 0.3);
    this.midFilter.frequency.setTargetAtTime(640 + s.wind * 160 + s.flying * s.speed * 16, now, 0.3);
    this.rushFilter.frequency.setTargetAtTime(420 + s.speed * 42, now, 0.25);

    // Cloth bed always fades with setTargetAtTime so mood/movement never clicks.
    this.clothGain.gain.setTargetAtTime(cloth, now, 0.16);
    this.clothFilter.frequency.setTargetAtTime(430 + s.speed * 24 + bankMag * 120 + s.flying * 70, now, 0.2);
    this.clothLfo.frequency.setTargetAtTime(4 + s.speed * 0.9 + bankMag * 6 + s.flying * 2.5, now, 0.24);
    this.clothLfoGain.gain.setTargetAtTime(90 + bankMag * 160 + s.flying * 60, now, 0.24);
  }

  /* ---------------------------------------------------------------- */
  /* Piano                                                            */
  /* ---------------------------------------------------------------- */

  _updatePiano() {
    if (!this.ctx || this.muted || !this.musicBus) return;
    if (this.musicVolume <= 0.001) {
      this.composer.reset();
      return;
    }
    const now = this.ctx.currentTime;
    const events = this.composer.pull(now, now + 1.8);
    for (const event of events) this._schedulePianoNote(event);
  }

  _schedulePianoNote(event) {
    const ctx = this.ctx;
    if (!ctx || !this.musicBus) return;
    const t0 = event.at;
    if (!Number.isFinite(t0) || t0 < ctx.currentTime - 0.25) return;
    const start = Math.max(t0, ctx.currentTime + 0.005);
    const f = midiToHz(event.midi);
    const velocity = clamp(event.velocity, 0.05, 1);

    // Per-note stereo placement.
    const voice = ctx.createGain();
    voice.gain.value = 1;
    let out = voice;
    if (typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(clamp(event.pan || 0, -1, 1), start);
      voice.connect(panner);
      out = panner;
    }
    out.connect(this.musicBus);

    // A soft low-pass keeps the tone warm and opens slightly with velocity.
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(Math.min(9000, Math.max(650, f * (3.2 + velocity * 4.5))), start);
    filter.Q.value = 0.35;
    filter.connect(voice);

    const decay = 2.6 + Math.max(0, 54 - event.midi) * 0.045;
    const brightness = 0.55 + velocity * 0.85;
    for (let i = 0; i < PIANO_PARTIALS.length; i++) {
      const [ratio, amp] = PIANO_PARTIALS[i];
      const freq = f * ratio * (1 + 0.00012 * ratio * ratio);
      if (freq > 9500) continue;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, start);
      osc.detune.setValueAtTime((Math.random() * 2 - 1) * 2.5, start);
      const gain = ctx.createGain();
      const peak = Math.max(0.0008, PIANO_LEVEL * velocity * (amp / PIANO_PARTIAL_SUM) * (i === 0 ? 1 : brightness));
      const end = start + Math.max(0.45, decay / (1 + i * 0.55));
      const attack = start + 0.008 + i * 0.0015;
      const shoulder = Math.min(end - 0.08, start + 0.28 + i * 0.02);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(peak, attack);
      gain.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * 0.34), shoulder);
      gain.gain.exponentialRampToValueAtTime(0.0001, end);
      osc.connect(gain);
      gain.connect(filter);
      osc.start(start);
      osc.stop(end + 0.06);
    }

    // A tiny filtered noise tick suggests the felt hammer.
    if (this.white) {
      const hammer = ctx.createBufferSource();
      hammer.buffer = this.white;
      const tickFilter = ctx.createBiquadFilter();
      tickFilter.type = 'bandpass';
      tickFilter.frequency.setValueAtTime(Math.min(4200, Math.max(900, f * 6)), start);
      tickFilter.Q.value = 0.7;
      const tickGain = ctx.createGain();
      const tickPeak = Math.max(0.0008, 0.03 * velocity);
      tickGain.gain.setValueAtTime(0.0001, start);
      tickGain.gain.linearRampToValueAtTime(tickPeak, start + 0.004);
      tickGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.055);
      hammer.connect(tickFilter);
      tickFilter.connect(tickGain);
      tickGain.connect(this.musicBus);
      hammer.start(start, Math.random() * 0.8, 0.09);
    }

    this._piano.notes++;
    this._piano.lastNoteAt = start;
    this._piano.lastMidi = event.midi;
  }

  /* ---------------------------------------------------------------- */
  /* One-shots and weather                                            */
  /* ---------------------------------------------------------------- */

  _tone(freq, { start = 0, length = 1.6, gain = 0.14, type = 'sine', wet = 0.6, attack = 0.012, detune = 0 } = {}) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + start;
    const osc = ctx.createOscillator();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t0);
    if (detune) osc.detune.setValueAtTime(detune, t0);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + length);
    osc.connect(env);
    env.connect(this.master);
    if (wet > 0) {
      const send = ctx.createGain();
      send.gain.value = wet;
      env.connect(send);
      send.connect(this.reverbSend);
    }
    osc.start(t0);
    osc.stop(t0 + length + 0.08);
  }

  _noiseBurst({ length = 0.5, gain = 0.12, f0 = 400, f1 = 1400, q = 0.8, buffer = null, start = 0, wet = 0.25 } = {}) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + start;
    const src = ctx.createBufferSource();
    src.buffer = buffer || this.white;
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = q;
    filter.frequency.setValueAtTime(f0, t0);
    filter.frequency.exponentialRampToValueAtTime(Math.max(40, f1), t0 + length);
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t0 + Math.min(0.12, length * 0.35));
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + length);
    src.connect(filter);
    filter.connect(env);
    env.connect(this.master);
    if (wet > 0) {
      const send = ctx.createGain();
      send.gain.value = wet;
      env.connect(send);
      send.connect(this.reverbSend);
    }
    src.start(t0, Math.random() * 1.2, length + 0.1);
  }

  /* Rolling thunder scheduled after the lightning flash. */
  thunder(intensity = 1, delay = 0) {
    if (!this.ctx || this.muted) return;
    const ctx = this.ctx;
    const s = clamp(Number(intensity) || 1, 0.2, 1.6);
    const t0 = ctx.currentTime + Math.max(0, delay);
    this._piano.thunder++;
    this._piano.lastThunderAt = t0;

    const rumble = (offset, length, gain, f0, f1, buffer) => {
      const t = t0 + offset;
      const src = ctx.createBufferSource();
      src.buffer = buffer || this.brown;
      src.loop = true;
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.Q.value = 0.6;
      filter.frequency.setValueAtTime(f0, t);
      filter.frequency.exponentialRampToValueAtTime(Math.max(25, f1), t + length * 0.85);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain), t + Math.min(0.22, length * 0.18));
      env.gain.exponentialRampToValueAtTime(Math.max(0.0002, gain * 0.35), t + length * 0.45);
      env.gain.exponentialRampToValueAtTime(0.0001, t + length);
      src.connect(filter);
      filter.connect(env);
      env.connect(this.master);
      if (this.reverbSend) {
        const send = ctx.createGain();
        send.gain.value = 0.35;
        env.connect(send);
        send.connect(this.reverbSend);
      }
      src.start(t, Math.random() * 1.5, length + 0.1);
    };

    rumble(0, 3.9, 0.34 * s, 170, 40, this.brown);
    rumble(0.12, 2.7, 0.16 * s, 340, 70, this.pink);
    rumble(0.55, 4.8, 0.2 * s, 110, 30, this.brown);

    // A closer strike gets a short tearing crack before the roll.
    if (s > 0.55) {
      const crack = ctx.createBufferSource();
      crack.buffer = this.white;
      const filter = ctx.createBiquadFilter();
      filter.type = 'bandpass';
      filter.Q.value = 0.9;
      filter.frequency.setValueAtTime(1400, t0);
      filter.frequency.exponentialRampToValueAtTime(180, t0 + 0.4);
      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t0);
      env.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.11 * s), t0 + 0.012);
      env.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.45);
      crack.connect(filter);
      filter.connect(env);
      env.connect(this.master);
      const send = ctx.createGain();
      send.gain.value = 0.6;
      env.connect(send);
      send.connect(this.reverbSend);
      crack.start(t0, Math.random() * 0.8, 0.55);
    }
  }

  /* One note per gathered light, climbing a pentatonic ladder. */
  chime(lights = 1, milestone = false) {
    if (!this.ctx || this.muted) return;
    const step = SCALE[(Math.max(1, lights) - 1) % SCALE.length];
    const octave = Math.floor((Math.max(1, lights) - 1) / SCALE.length);
    const base = 440 * Math.pow(2, (step + (octave % 2) * 12) / 12);
    this._tone(base, { length: 1.7, gain: 0.115, type: 'sine', wet: 0.85 });
    this._tone(base * 2, { length: 1.15, gain: 0.030, type: 'sine', wet: 0.7, start: 0.01 });
    this._tone(base * 3, { length: 0.55, gain: 0.012, type: 'sine', wet: 0.5, start: 0.005 });
    if (milestone) {
      this._tone(base * 1.5, { length: 2.4, gain: 0.07, type: 'sine', wet: 1.0, start: 0.14 });
      this._tone(base * 2, { length: 2.6, gain: 0.05, type: 'triangle', wet: 1.0, start: 0.28 });
      this._tone(base * 0.5, { length: 2.8, gain: 0.06, type: 'sine', wet: 0.8, start: 0.05 });
    }
  }

  hop() {
    if (!this.ctx || this.muted) return;
    this._tone(330, { length: 0.22, gain: 0.045, type: 'sine', wet: 0.35, attack: 0.008 });
    this._tone(495, { length: 0.18, gain: 0.022, type: 'sine', wet: 0.3, attack: 0.008, start: 0.02 });
  }

  whoosh() {
    if (!this.ctx || this.muted) return;
    this._noiseBurst({ length: 0.85, gain: 0.15, f0: 260, f1: 1500, q: 0.65, buffer: this.pink, wet: 0.35 });
    this._tone(392, { length: 0.9, gain: 0.032, type: 'sine', wet: 0.8, attack: 0.18 });
    this._tone(587.33, { length: 1.1, gain: 0.028, type: 'sine', wet: 0.9, attack: 0.24, start: 0.1 });
  }

  land(strength = 0.5) {
    if (!this.ctx || this.muted) return;
    const s = clamp(strength, 0.15, 1);
    this._tone(82, { length: 0.3, gain: 0.11 * s, type: 'sine', wet: 0.12, attack: 0.008 });
    this._tone(48, { length: 0.42, gain: 0.09 * s, type: 'sine', wet: 0.08, attack: 0.012 });
    this._noiseBurst({ length: 0.32, gain: 0.07 * s, f0: 520, f1: 160, q: 0.5, buffer: this.pink, wet: 0.15 });
  }

  /*
   * One footfall. game.js calls this once per stride from
   * `_emitMovementSplats(dt)` where the step accumulator crosses a stride:
   *
   *     this.audio.footstep(speed, speed > 6.4, surface);
   *
   *   speed   = p.groundSpeed (m/s) — sets the loudness/brightness (pace)
   *   running = true when sprinting (speed > 6.4) — crisper, brighter step
   *   surface = 'grass' (default, soft) | 'rock' (hard) — e.g. derived from
   *             this.terrain.biomeAt(p.x, p.z).rock > 0.5 ? 'rock' : 'grass'
   */
  footstep(speed = 2, running = false, surface = 'grass') {
    if (!this.ctx || this.muted) return;
    const now = this.ctx.currentTime;
    if (now - this._lastFootAt < 0.055) return; // guard double-triggers per frame
    this._lastFootAt = now;
    const s = clamp(speed, 0, 20);
    const pace = clamp(0.6 + (running ? 0.25 : 0) + s * 0.035, 0.6, 1.5);
    const hard = surface === 'rock' || surface === 'stone' || surface === 'gravel';
    if (hard) {
      this._noiseBurst({ length: 0.06, gain: 0.05 * pace, f0: 1250, f1: 520, q: 0.9, buffer: this.white, wet: 0.08 });
      this._tone(118, { length: 0.05, gain: 0.035 * pace, type: 'triangle', wet: 0.05, attack: 0.004 });
    } else {
      // Soft grass thud: a brown-noise scuff plus a low body, brighter when running.
      this._noiseBurst({ length: 0.11, gain: 0.05 * pace, f0: 270, f1: 90, q: 0.55, buffer: this.brown, wet: 0.1 });
      this._tone(74, { length: 0.12, gain: 0.05 * pace, type: 'sine', wet: 0.07, attack: 0.006 });
      if (running) {
        this._noiseBurst({ length: 0.07, gain: 0.028, f0: 430, f1: 170, q: 0.7, buffer: this.pink, wet: 0.1, start: 0.012 });
      }
    }
  }

  /* A hushed, rising shimmer when a lost soul is first noticed nearby.
   * Plaintive (minor-flavoured) so it reads apart from the bright chime(). */
  soulDiscover() {
    if (!this.ctx || this.muted) return;
    const base = 523.25; // C5
    const ratios = [1, 1.1892, 1.5, 2, 2.3784, 3];
    ratios.forEach((ratio, i) => {
      this._tone(base * ratio, {
        start: i * 0.06,
        length: 2.4 - i * 0.13,
        gain: 0.05 - i * 0.006,
        type: i % 2 === 0 ? 'sine' : 'triangle',
        wet: 1.1,
        attack: 0.28,
        detune: (Math.random() * 2 - 1) * 14
      });
    });
    this._noiseBurst({ length: 1.6, gain: 0.02, f0: 900, f1: 2600, q: 1.2, buffer: this.pink, wet: 1.0 });
  }

  /* A warm resolving swell when a soul bonds to the traveller. */
  soulConnect() {
    if (!this.ctx || this.muted) return;
    const root = 220; // A3
    [1, 1.25, 1.5, 2].forEach((ratio, i) => {
      this._tone(root * ratio, {
        start: i * 0.04,
        length: 3.0 - i * 0.2,
        gain: 0.06 - i * 0.008,
        type: 'sine',
        wet: 1.2,
        attack: 0.12
      });
    });
    this._tone(root * 0.5, { length: 3.4, gain: 0.05, type: 'sine', wet: 0.9, attack: 0.2 });
    this._noiseBurst({ length: 1.4, gain: 0.025, f0: 400, f1: 1800, q: 0.8, buffer: this.pink, wet: 1.0, start: 0.05 });
  }


  /* Singing to the field: a warm open chord with a long tail. */
  sing() {
    if (!this.ctx || this.muted) return;
    const root = 293.66; // D4
    const ratios = [1, 1.5, 2, 2.5198, 3, 4];
    ratios.forEach((ratio, i) => {
      this._tone(root * ratio, {
        start: i * 0.075,
        length: 2.6 - i * 0.12,
        gain: 0.070 - i * 0.006,
        type: i % 2 === 0 ? 'sine' : 'triangle',
        wet: 1.1,
        attack: 0.06
      });
    });
    this._noiseBurst({ length: 1.2, gain: 0.035, f0: 500, f1: 2400, q: 0.6, buffer: this.pink, wet: 0.9 });
  }

  click() {
    if (!this.ctx || this.muted) return;
    this._tone(660, { length: 0.11, gain: 0.035, type: 'sine', wet: 0.2, attack: 0.004 });
  }
}
