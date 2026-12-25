import { Game } from './game.js';

const canvas = document.getElementById('stage');
const params = new URLSearchParams(window.location.search);

function showFatal(message) {
  const progress = document.getElementById('veilProgress');
  const intro = document.getElementById('intro');
  const error = document.getElementById('loadError');
  const label = document.getElementById('loadLabel');
  if (progress) progress.hidden = true;
  if (intro) intro.hidden = true;
  if (label) label.textContent = 'The field could not wake';
  if (error) {
    error.textContent = message;
    error.hidden = false;
  }
  window.Skyfield = {
    getState: () => ({ ready: false, started: false, errors: [message] })
  };
}

try {
  const game = new Game({ canvas, params });
  window.Skyfield = {
    getState: () => game.getState(),
    begin: () => game.begin(),
    setMood: (key, instant = false) => game.setMood(key, instant),
    setQuality: (key) => game.setQuality(key, false),
    setSetting: (key, value) => game.setSetting(key, value),
    teleport: (x, z, options) => game.teleport(x, z, options),
    launch: (height) => game.launch(height),
    sing: () => game._sing(),
    lightning: (options) => game.triggerLightning(options),
    photo: (on) => game.togglePhoto(on),
    newJourney: () => game.newJourney(),
    game
  };
  // Developer-only flight tuning environment (?tune=1). Never loaded in play.
  if (params.has('tune')) {
    import('./tune.js')
      .then((mod) => mod.createFlightTuner({ game }))
      .catch((error) => console.warn('[Skyfield] flight tuner failed:', error));
  }
} catch (error) {
  console.error('[Skyfield]', error);
  showFatal(error && error.message ? error.message : String(error));
}
