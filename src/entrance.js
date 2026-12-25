/*
 * entrance.js — cinematic title reveal for the Skyfield loading veil.
 *
 * Loaded by its own <script type="module"> in index.html, BEFORE the game
 * module, so the wordmark descends while the world streams in behind it.
 * Pure DOM: no three.js, no animation library (the motion is a single CSS
 * keyframe driven by the `.is-live` class).
 *
 * The wordmark is treated as ONE unified typographic object — the whole of
 * "Sky" + "field" flies in from above and slightly toward the camera as a
 * single unit. No per-letter fall. The two `<span>`s are kept so "field"
 * retains its italic gradient treatment, but neither is animated separately.
 *
 *   <h1 class="veil-title" aria-label="Skyfield">
 *     <span class="title-word">Sky</span><em class="title-word title-word--em">field</em>
 *   </h1>
 *
 * The veil already carries the `is-animating` class — an inline script in
 * index.html adds it (skipped under prefers-reduced-motion) so the wordmark
 * rests in its hidden "above the viewport" state with no flash of the final
 * wordmark. Without that class the title simply renders in place.
 *
 * COORDINATION HOOK (for game.js):
 *   window.SkyfieldEntrance
 *     .whenSettled()   -> Promise that resolves once the title has landed
 *                         (or immediately under reduced motion / no animation)
 *     .isSettled()     -> boolean
 *     .reveal()        -> Promise that fades the veil (adds .is-leaving) and
 *                         resolves when the fade completes; idempotent.
 *                         The `.hidden` cleanup still belongs to UI.hideVeil.
 *     .animated        -> whether an animated entrance ran
 *     .reducedMotion   -> whether the OS asked for reduced motion
 */

const REDUCED = (() => {
  try {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (_) {
    return true;
  }
})();

const SETTLE_FALLBACK_MS = 1600;   // safety net if animationend never fires
const REVEAL_FALLBACK_MS = 1300;   // covers the .veil.is-leaving transition

let title = null;
let animated = false;
let settled = false;
let _settleResolve = null;

const settledPromise = new Promise((resolve) => { _settleResolve = resolve; });

function markSettled() {
  if (settled) return;
  settled = true;
  _settleResolve(Date.now());
}

export function mountEntrance(root = document) {
  if (!root || typeof root.querySelector !== 'function') return;
  if (!title) title = root.querySelector('.veil-title');
  if (!title || title.dataset.entrance === 'done') return;
  title.dataset.entrance = 'done';

  if (REDUCED) {
    // Reduced motion: no fly-in. The wordmark renders in place (the inline
    // script never added `is-animating`), so we're settled immediately.
    markSettled();
    return;
  }

  animated = true;

  // Fire the unified descent. The whole `.veil-title` is the single moving
  // object; its children are never animated individually.
  title.classList.add('is-live');

  // Resolve "settled" precisely when the fly-in finishes, with a timer fallback.
  title.addEventListener('animationend', (event) => {
    if (event.target === title && event.animationName === 'title-flyin') {
      markSettled();
    }
  });
  setTimeout(markSettled, SETTLE_FALLBACK_MS);
}

function reveal() {
  return new Promise((resolve) => {
    const veil = document.getElementById('loading');
    if (!veil || veil.hidden) { resolve(); return; }
    if (veil.classList.contains('is-leaving')) { resolve(); return; }
    veil.classList.add('is-leaving');
    const done = () => {
      veil.removeEventListener('transitionend', onEnd);
      resolve();
    };
    const onEnd = (event) => {
      if (event.target === veil && event.propertyName === 'opacity') done();
    };
    veil.addEventListener('transitionend', onEnd);
    setTimeout(done, REVEAL_FALLBACK_MS);
  });
}

const entrance = {
  get animated() { return animated; },
  get reducedMotion() { return REDUCED; },
  isSettled() { return settled; },
  whenSettled() { return settledPromise; },
  reveal
};

// Expose the hook for game.js and any debug/test tooling.
if (typeof window !== 'undefined') {
  window.SkyfieldEntrance = entrance;
}

// Auto-mount when loaded directly in the browser.
if (typeof document !== 'undefined') {
  mountEntrance(document);
}
