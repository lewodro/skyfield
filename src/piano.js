/*
 * Procedural piano for Skyfield.
 *
 * Pure composition: a slow, voice-led four-chord cycle in D major, broken
 * into gentle arpeggios, a soft left hand and occasional pentatonic melody
 * notes. The Web Audio layer in audio.js turns these events into piano-like
 * additive tones; nothing here touches the DOM, three.js or Web Audio, so it
 * runs in Node tests too.
 */

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

export const PIANO_MIN_MIDI = 24;
export const PIANO_MAX_MIDI = 96;

/* Chords are explicit MIDI voicings, voice-led so common tones stay put. */
export const CHORDS = {
  Dmaj9: { name: 'Dmaj9', bass: 38, tones: [50, 57, 61, 64, 66] },   // D2 | D3 A3 C#4 E4 F#4
  Bm9: { name: 'Bm9', bass: 35, tones: [54, 57, 61, 62, 64] },      // B1 | F#3 A3 C#4 D4 E4
  Gmaj9: { name: 'Gmaj9', bass: 43, tones: [54, 57, 59, 62, 66] },  // G2 | F#3 A3 B3 D4 F#4
  A69: { name: 'A69', bass: 45, tones: [52, 57, 59, 61, 64] },      // A2 | E3 A3 B3 C#4 E4
  Em9: { name: 'Em9', bass: 40, tones: [52, 55, 59, 62, 66] }       // E2 | E3 G3 B3 D4 F#4
};

/* Four-bar progressions, each a different emotional arc. */
export const PROGRESSIONS = {
  bright: ['Dmaj9', 'Gmaj9', 'Bm9', 'A69'],
  warm: ['Dmaj9', 'Bm9', 'Gmaj9', 'A69'],
  dusk: ['Bm9', 'Gmaj9', 'Dmaj9', 'A69'],
  night: ['Bm9', 'Em9', 'Gmaj9', 'A69'],
  storm: ['Bm9', 'Em9', 'Gmaj9', 'A69']
};

/* Melody pools are all D major pentatonic, so every note sits over every chord. */
export const PIANO_MOODS = {
  bright: {
    progression: 'bright',
    barSeconds: 4.9,
    density: 0.86,
    melodyChance: 0.66,
    velocity: 0.92,
    arpPattern: [0, 2, 1, 3, 2, 4, 5, 3],
    melody: [74, 76, 78, 81, 83, 86, 88]
  },
  warm: {
    progression: 'warm',
    barSeconds: 5.2,
    density: 0.8,
    melodyChance: 0.6,
    velocity: 0.9,
    arpPattern: [0, 1, 2, 3, 4, 5, 3, 2],
    melody: [74, 76, 78, 81, 83, 86]
  },
  dusk: {
    progression: 'dusk',
    barSeconds: 5.6,
    density: 0.72,
    melodyChance: 0.55,
    velocity: 0.86,
    arpPattern: [0, 1, 2, 3, 2, 4, 3, 1],
    melody: [69, 71, 74, 76, 78, 81]
  },
  night: {
    progression: 'night',
    barSeconds: 6.2,
    density: 0.58,
    melodyChance: 0.46,
    velocity: 0.78,
    arpPattern: [0, 2, 3, 2, 4, 2, 1, 0],
    melody: [66, 69, 71, 74, 76, 78]
  },
  storm: {
    progression: 'storm',
    barSeconds: 6.4,
    density: 0.52,
    melodyChance: 0.36,
    velocity: 0.8,
    arpPattern: [0, 2, 1, 3, 2, 4, 3, 1],
    melody: [66, 69, 71, 74, 76]
  }
};

export const PIANO_FAMILIES = Object.keys(PIANO_MOODS);

export function midiToHz(midi) {
  return 440 * Math.pow(2, (midi - 69) / 12);
}

export function pianoFamily(moodKey) {
  switch (moodKey) {
    case 'morning':
    case 'noon':
      return 'bright';
    case 'dawn':
    case 'dusk':
      return 'dusk';
    case 'night':
      return 'night';
    case 'storm':
      return 'storm';
    case 'golden':
    default:
      return 'warm';
  }
}

function humanize(rng, amount) {
  return (rng() * 2 - 1) * amount;
}

/* Extend the right-hand voicing with two or three higher notes for lift. */
function arpeggioNotes(chord) {
  const top = chord.tones.slice(-3).map((midi) => midi + 12);
  return [...chord.tones, ...top];
}

/*
 * Compose one bar. Returns events with bar-relative times in seconds:
 *   { midi, at, dur, velocity, pan, hand }
 * The same (barIndex, family, rng) always yields the same bar.
 */
export function composeBar(barIndex, family = 'warm', rng = Math.random) {
  const cfg = PIANO_MOODS[family] || PIANO_MOODS.warm;
  const progression = PROGRESSIONS[cfg.progression];
  const chordName = progression[((barIndex % progression.length) + progression.length) % progression.length];
  const chord = CHORDS[chordName];
  const length = cfg.barSeconds * (0.97 + rng() * 0.06);
  const slot = length / 8;
  const events = [];

  const push = (midi, at, dur, velocity, pan, hand) => {
    if (!Number.isFinite(midi) || !Number.isFinite(at) || !Number.isFinite(dur) || dur <= 0) return;
    events.push({
      midi: clamp(Math.round(midi), PIANO_MIN_MIDI, PIANO_MAX_MIDI),
      at: Math.max(0, at),
      dur,
      velocity: clamp(velocity, 0.05, 1),
      pan: clamp(pan, -1, 1),
      hand
    });
  };

  // Left hand: root on the downbeat, a soft tenor pulse halfway through.
  push(chord.bass, humanize(rng, 0.008), length * 0.94, cfg.velocity * (0.54 + rng() * 0.07), -0.16, 'bass');
  if (rng() < 0.78) {
    push(chord.tones[0], length * 0.5 + humanize(rng, 0.014), length * 0.46,
      cfg.velocity * (0.3 + rng() * 0.08), -0.1, 'tenor');
  }

  // Right hand: flowing broken chord with breathing rests.
  const arp = arpeggioNotes(chord);
  const pattern = cfg.arpPattern;
  for (let s = 0; s < 8; s++) {
    const strong = s === 0 || s === 4;
    if (!strong && rng() > cfg.density) continue;
    const index = pattern[s % pattern.length] % arp.length;
    const midi = arp[index];
    const arc = 0.34 + 0.17 * Math.sin(Math.PI * (s + 0.5) / 8);
    const velocity = cfg.velocity * (arc + humanize(rng, 0.045));
    const pan = ((index / Math.max(1, arp.length - 1)) - 0.5) * 0.52;
    const dur = Math.max(1.4, length * (s < 4 ? 0.62 : 0.55) * (0.85 + rng() * 0.3));
    push(midi, s * slot + humanize(rng, 0.02), dur, velocity, pan, 'arp');
  }

  // Melody: one or two long, quiet notes floating above the arpeggio.
  if (rng() < cfg.melodyChance) {
    const pool = cfg.melody;
    const first = pool[Math.floor(rng() * pool.length)];
    const melodySlots = [2, 3, 4, 5, 6];
    const slotA = melodySlots[Math.floor(rng() * melodySlots.length)];
    push(first, slotA * slot + humanize(rng, 0.03), length * (0.5 + rng() * 0.25),
      cfg.velocity * (0.42 + rng() * 0.12), 0.14, 'melody');
    if (rng() < 0.34) {
      const second = pool[Math.floor(rng() * pool.length)];
      const slotB = Math.max(slotA + 2, melodySlots[Math.floor(rng() * melodySlots.length)]);
      if (slotB < 8) {
        push(second, slotB * slot + humanize(rng, 0.03), length * (0.42 + rng() * 0.2),
          cfg.velocity * (0.36 + rng() * 0.1), 0.2, 'melody');
      }
    }
  }

  events.sort((a, b) => a.at - b.at || a.midi - b.midi);
  return { bar: barIndex, family, chord: chord.name, length, events };
}

/*
 * Streaming composer. Call pull(now, until) with AudioContext time and a
 * look-ahead horizon; it queues whole bars and returns the notes whose start
 * times fall inside the window. Mood changes wait for the next bar line.
 */
export class PianoComposer {
  constructor({ mood = 'golden', rng = Math.random } = {}) {
    this.rng = rng;
    this.family = pianoFamily(mood);
    this.pendingFamily = null;
    this.bar = 0;
    this.queue = [];
    this.nextBarAt = null;
    this.lastBar = null;
    this.lastChord = null;
  }

  setMood(moodKey) {
    const family = pianoFamily(moodKey);
    if (family === this.family && this.pendingFamily === null) return;
    this.pendingFamily = family;
  }

  get activeFamily() {
    return this.pendingFamily || this.family;
  }

  reset() {
    this.queue.length = 0;
    this.nextBarAt = null;
  }

  get stats() {
    return {
      family: this.family,
      pendingFamily: this.pendingFamily,
      bar: this.bar,
      queued: this.queue.length,
      chord: this.lastChord
    };
  }

  pull(now, until) {
    if (!Number.isFinite(now) || !Number.isFinite(until) || !(until > now)) return [];
    // First call, tab resume or unmute: start a fresh bar shortly ahead.
    if (this.nextBarAt === null || this.nextBarAt < now - 0.35) {
      this.queue.length = 0;
      this.nextBarAt = now + 0.25;
    }
    let guard = 0;
    while (this.nextBarAt < until && guard++ < 4) {
      if (this.pendingFamily) {
        this.family = this.pendingFamily;
        this.pendingFamily = null;
      }
      const composed = composeBar(this.bar, this.family, this.rng);
      const start = this.nextBarAt;
      for (const event of composed.events) {
        this.queue.push({ ...event, at: start + event.at, bar: this.bar });
      }
      this.nextBarAt = start + composed.length;
      this.lastChord = composed.chord;
      this.lastBar = { index: this.bar, family: this.family, chord: composed.chord, start, length: composed.length };
      this.bar++;
    }
    const ready = [];
    while (this.queue.length && this.queue[0].at <= until + 1e-6) {
      const event = this.queue.shift();
      if (event.at >= now - 0.5) ready.push(event);
    }
    return ready;
  }
}
