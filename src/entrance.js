/*
 * entrance.js — cinematic title reveal for the Skyfield loading veil.
 *
 * Loaded by its own <script type="module"> in index.html, BEFORE the game
 * module, so the wordmark descends while the world streams in behind it.
 * Pure DOM: no three.js, no timers, no animation library.
 *
 * The static wordmark is:
 *   <h1 class="veil-title" aria-label="Skyfield">
 *     <span class="title-word">Sky</span>
 *     <em class="title-word title-word--em">field</em>
 *   </h1>
 *
 * "Sky" is split into individual letters; "field" stays a single,
 * gradient-clipped block (so its warm gradient stays continuous). Each unit
 * gets a --i index and a --d delay, then `is-live` fires the CSS keyframes.
 *
 * The veil already carries the `is-animating` class — an inline script in
 * index.html adds it (skipped under prefers-reduced-motion) so the letters
 * rest in their hidden "above the viewport" state with no flash of the final
 * wordmark. Without that class the title simply renders in place.
 */

const BASE = 0.06;   // seconds after paint before the first unit moves
const STEP = 0.052;  // seconds between successive units

function reducedMotion() {
  try {
    return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch (_) {
    return true;
  }
}

export function mountEntrance(root = document) {
  if (!root || typeof root.querySelector !== 'function') return;
  if (reducedMotion()) return;

  const title = root.querySelector('.veil-title');
  if (!title || title.dataset.entrance === 'done') return;
  title.dataset.entrance = 'done';

  const units = [];
  let index = 0;

  title.querySelectorAll('.title-word').forEach((word) => {
    if (word.classList.contains('title-word--em')) {
      // Keep the gradient-clipped "field" as a single descending unit.
      word.style.setProperty('--i', index++);
      units.push(word);
      return;
    }

    const text = word.textContent || '';
    word.textContent = '';
    const frag = document.createDocumentFragment();
    for (const char of text) {
      const span = document.createElement('span');
      span.className = 'title-letter';
      if (char === ' ') {
        span.setAttribute('data-space', '');
        span.textContent = '\u00a0';
      } else {
        span.textContent = char;
      }
      span.style.setProperty('--i', index++);
      units.push(span);
      frag.appendChild(span);
    }
    word.appendChild(frag);
  });

  for (const unit of units) {
    const i = Number(unit.style.getPropertyValue('--i')) || 0;
    unit.style.setProperty('--d', (BASE + i * STEP).toFixed(3) + 's');
  }

  title.classList.add('is-live');
}

// Auto-mount when loaded directly in the browser.
if (typeof document !== 'undefined') {
  mountEntrance(document);
}
