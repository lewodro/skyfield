/*
 * Procedural soundscape. Everything is synthesised with the Web Audio API:
 * a two-layer wind bed that follows your speed, airy whooshes, soft thumps
 * and a pentatonic chime for every light you gather. No audio files.
 */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

const SCALE = [0, 2, 4, 7, 9, 12, 14, 16, 19, 21, 24, 26, 28, 31, 33, 36];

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
    this.windSetting = 1;
    this.smooth = { speed: 0, flying: 0, wind: 1 };
    this._lastUpdate = -1;
    this._state = { wind: 1, speed: 0, flying: false };
  }

  get available() {
    return typeof window !== 'undefined' && !!(window.AudioContext || window.webkitAudioContext);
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

      // A small plate-ish reverb for chimes and singing.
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

  resume() {
    if (!this._ensure()) return;
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    this._fadeMaster(this.muted ? 0 : this.masterLevel, 0.6);
  }

  setMuted(muted) {
    this.muted = !!muted;
    if (!this.muted) this.resume();
    else if (this.ctx) this._fadeMaster(0, 0.25);
  }

  setWind(value) {
    this.windSetting = clamp(Number(value) || 0, 0, 2);
    this._state.wind = this.windSetting;
    this._lastUpdate = -1;
  }

  /* Called every frame with lightweight state; audio params update at 12 Hz. */
  update({ wind, speed = 0, flying = false, time = 0 }) {
    this._state.wind = clamp((wind ?? 1) * this.windSetting, 0, 3);
    this._state.speed = speed;
    this._state.flying = flying;
    if (!this.ctx || this.muted) return;
    if (time - this._lastUpdate < 0.08) return;
    const dt = this._lastUpdate < 0 ? 0.08 : Math.min(0.5, time - this._lastUpdate);
    this._lastUpdate = time;

    const s = this.smooth;
    const k = 1 - Math.exp(-dt * 2.6);
    s.wind += (this._state.wind - s.wind) * k;
    s.speed += (speed - s.speed) * k;
    s.flying += ((flying ? 1 : 0) - s.flying) * k;

    const now = this.ctx.currentTime;
    const gust = 0.82 + 0.18 * Math.sin(time * 0.37) * Math.sin(time * 0.13 + 1.2);
    const low = (0.035 + s.wind * 0.055 + s.flying * s.speed * 0.0022) * gust;
    const mid = (0.010 + s.wind * 0.030 + s.flying * Math.min(0.05, s.speed * 0.0032)) * gust;
    const rush = s.flying * Math.min(0.16, 0.022 + s.speed * 0.0062) * (0.75 + s.wind * 0.25);

    this.lowGain.gain.setTargetAtTime(low, now, 0.25);
    this.midGain.gain.setTargetAtTime(mid, now, 0.25);
    this.rushGain.gain.setTargetAtTime(rush, now, 0.22);
    this.lowFilter.frequency.setTargetAtTime(300 + s.wind * 110 + s.flying * s.speed * 12, now, 0.3);
    this.midFilter.frequency.setTargetAtTime(640 + s.wind * 160 + s.flying * s.speed * 16, now, 0.3);
    this.rushFilter.frequency.setTargetAtTime(420 + s.speed * 42, now, 0.25);
  }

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
