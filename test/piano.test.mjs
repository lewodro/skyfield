import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHORDS,
  PROGRESSIONS,
  PIANO_MOODS,
  PIANO_FAMILIES,
  PIANO_MIN_MIDI,
  PIANO_MAX_MIDI,
  midiToHz,
  pianoFamily,
  composeBar,
  PianoComposer
} from '../src/piano.js';

function seeded(seed) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

const D_MAJOR_PITCH_CLASSES = new Set([2, 4, 6, 7, 9, 11, 1]); // D E F# G A B C#

test('midiToHz matches standard tuning', () => {
  assert.ok(Math.abs(midiToHz(69) - 440) < 1e-9);
  assert.ok(Math.abs(midiToHz(57) - 220) < 1e-9);
  assert.ok(Math.abs(midiToHz(60) - 261.625565) < 1e-4);
});

test('every lighting mood maps to a piano family', () => {
  assert.equal(pianoFamily('morning'), 'bright');
  assert.equal(pianoFamily('noon'), 'bright');
  assert.equal(pianoFamily('golden'), 'warm');
  assert.equal(pianoFamily('dawn'), 'dusk');
  assert.equal(pianoFamily('dusk'), 'dusk');
  assert.equal(pianoFamily('night'), 'night');
  assert.equal(pianoFamily('storm'), 'storm');
  assert.equal(pianoFamily('unknown'), 'warm');
  for (const key of Object.keys(PIANO_MOODS)) assert.ok(PIANO_FAMILIES.includes(key));
});

test('chords and progressions are valid voicings in D major', () => {
  for (const [name, chord] of Object.entries(CHORDS)) {
    assert.equal(chord.name, name);
    assert.ok(Number.isInteger(chord.bass) && chord.bass >= PIANO_MIN_MIDI && chord.bass <= PIANO_MAX_MIDI);
    assert.ok(chord.tones.length >= 4);
    const all = [chord.bass, ...chord.tones];
    for (const midi of all) {
      assert.ok(Number.isInteger(midi) && midi >= PIANO_MIN_MIDI && midi <= PIANO_MAX_MIDI);
      assert.ok(D_MAJOR_PITCH_CLASSES.has(((midi % 12) + 12) % 12), `${name} ${midi} is outside D major`);
    }
    for (let i = 1; i < chord.tones.length; i++) {
      assert.ok(chord.tones[i] > chord.tones[i - 1], `${name} tones ascend`);
    }
  }
  for (const [name, progression] of Object.entries(PROGRESSIONS)) {
    assert.equal(progression.length, 4, `${name} is a four-bar cycle`);
    for (const chord of progression) assert.ok(CHORDS[chord], `${name} uses known chord ${chord}`);
  }
});

test('composeBar produces playable, sorted, bounded notes for every family', () => {
  for (const family of PIANO_FAMILIES) {
    const rng = seeded(1234);
    const cfg = PIANO_MOODS[family];
    const progression = PROGRESSIONS[cfg.progression];
    for (let bar = 0; bar < 16; bar++) {
      const composed = composeBar(bar, family, seeded(500 + bar));
      assert.equal(composed.family, family);
      assert.equal(composed.bar, bar);
      assert.equal(composed.chord, progression[bar % 4]);
      assert.ok(composed.length > cfg.barSeconds * 0.96 && composed.length < cfg.barSeconds * 1.04);
      assert.ok(composed.events.length >= 3, `${family} bar ${bar} has notes`);
      let previousAt = -1;
      let hasBass = false;
      for (const event of composed.events) {
        assert.ok(event.at >= 0 && event.at < composed.length, `${family} bar ${bar} event in bar`);
        assert.ok(event.at >= previousAt, 'events are sorted by start time');
        previousAt = event.at;
        assert.ok(event.midi >= PIANO_MIN_MIDI && event.midi <= PIANO_MAX_MIDI);
        assert.ok(D_MAJOR_PITCH_CLASSES.has(((event.midi % 12) + 12) % 12), `${family} bar ${bar} note ${event.midi}`);
        assert.ok(event.dur > 0 && event.dur < composed.length);
        assert.ok(event.velocity > 0.04 && event.velocity <= 1);
        assert.ok(event.pan >= -1 && event.pan <= 1);
        assert.ok(['bass', 'tenor', 'arp', 'melody'].includes(event.hand));
        if (event.hand === 'bass') hasBass = true;
      }
      assert.ok(hasBass, 'every bar has a left-hand root');
      const bass = composed.events.find((event) => event.hand === 'bass');
      assert.ok(bass && bass.at < 0.02, 'the left hand starts on the downbeat');
    }
    void rng;
  }
});

test('composition is deterministic for a given rng sequence', () => {
  for (const family of PIANO_FAMILIES) {
    for (let bar = 0; bar < 4; bar++) {
      const a = composeBar(bar, family, seeded(9876 + bar));
      const b = composeBar(bar, family, seeded(9876 + bar));
      assert.deepEqual(a, b);
    }
  }
});

test('moods differ in tempo, density and register', () => {
  const count = (family, seed) => {
    let total = 0;
    for (let bar = 0; bar < 24; bar++) total += composeBar(bar, family, seeded(seed + bar)).events.length;
    return total;
  };
  const bright = count('bright', 77);
  const night = count('night', 77);
  const storm = count('storm', 77);
  assert.ok(bright > night, `bright ${bright} should be busier than night ${night}`);
  assert.ok(night > storm, `night ${night} should be busier than storm ${storm}`);
  assert.ok(PIANO_MOODS.bright.barSeconds < PIANO_MOODS.night.barSeconds);
  assert.ok(PIANO_MOODS.night.barSeconds < PIANO_MOODS.storm.barSeconds);
  assert.notDeepEqual(PROGRESSIONS.warm, PROGRESSIONS.bright);
});

test('PianoComposer streams bars with absolute times and no duplicates', () => {
  const composer = new PianoComposer({ mood: 'golden', rng: seeded(42) });
  assert.equal(composer.family, 'warm');
  const first = composer.pull(10, 11.8);
  assert.ok(first.length > 0, 'first pull schedules notes inside the horizon');
  for (const event of first) {
    assert.ok(event.at >= 10.2 && event.at <= 11.8, `event at ${event.at}`);
    assert.equal(typeof event.bar, 'number');
  }
  const seen = new Set();
  for (const event of first) seen.add(`${event.bar}:${event.midi}:${event.at.toFixed(4)}`);
  assert.equal(seen.size, first.length);
  assert.equal(composer.bar, 1);
  assert.equal(composer.lastChord, CHORDS.Dmaj9.name);

  // Pulling the same window again yields nothing new (events were consumed).
  const repeat = composer.pull(10, 11.8);
  assert.equal(repeat.length, 0);

  // Advancing returns the rest of bar one and queues the next bar.
  const second = composer.pull(11.8, 16.6);
  assert.ok(second.length > 0);
  for (const event of second) assert.ok(event.at > 11.8 && event.at <= 16.6, `later event at ${event.at}`);
  assert.ok(second.some((event) => event.bar === 1), 'bar two notes enter the window');
  assert.ok(second.some((event) => event.bar === 0), 'unplayed tail of bar one is not lost');
  assert.equal(composer.lastChord, CHORDS.Bm9.name);
  assert.ok(composer.bar >= 2);
  const ordered = [...first, ...second].map((event) => event.at);
  for (let i = 1; i < ordered.length; i++) assert.ok(ordered[i] >= ordered[i - 1], 'streamed notes stay in time order');
});

test('mood changes wait for the next bar line', () => {
  const composer = new PianoComposer({ mood: 'golden', rng: seeded(7) });
  composer.pull(0, 1.5); // queue the first bar (warm)
  assert.equal(composer.family, 'warm');
  composer.setMood('night');
  assert.equal(composer.pendingFamily, 'night');
  assert.equal(composer.family, 'warm');
  assert.equal(composer.activeFamily, 'night');
  // Keep pulling past the first bar; the next bar switches to night.
  composer.pull(1.5, 12);
  assert.equal(composer.family, 'night');
  assert.equal(composer.pendingFamily, null);
  const stats = composer.stats;
  assert.equal(stats.family, 'night');
  assert.ok(stats.bar >= 2);
});

test('long gaps reset the queue instead of replaying stale bars', () => {
  const composer = new PianoComposer({ mood: 'golden', rng: seeded(11) });
  composer.pull(0, 2);
  const resumed = composer.pull(200, 201.8);
  assert.ok(resumed.length > 0);
  for (const event of resumed) assert.ok(event.at >= 200.2 && event.at <= 201.8, `fresh event at ${event.at}`);
  assert.ok(composer.queue.every((event) => event.at > 200));
});
