export const QUALITY_ORDER = ['low', 'medium', 'high'];

export const QUALITY = {
  low: {
    key: 'low',
    label: 'Featherlight',
    terrainRadius: 4,
    grassRadius: 2,
    blades: 1300,
    flowers: 30,
    pixelRatio: 1.25,
    bloom: false,
    clouds: 2,
    motesRadius: 3,
    islands: 4,
    bladeSegments: 10
  },
  medium: {
    key: 'medium',
    label: 'Balanced',
    terrainRadius: 6,
    grassRadius: 3,
    blades: 1800,
    flowers: 52,
    pixelRatio: 1.6,
    bloom: true,
    clouds: 3,
    motesRadius: 4,
    islands: 6,
    bladeSegments: 10
  },
  high: {
    key: 'high',
    label: 'Lush',
    terrainRadius: 7,
    grassRadius: 3,
    blades: 2400,
    flowers: 68,
    pixelRatio: 2,
    bloom: true,
    clouds: 3,
    motesRadius: 5,
    islands: 8,
    bladeSegments: 10
  }
};

/* Not shown in the settings panel: a deliberately tiny world for CI smoke
 * tests on software WebGL, or as an escape hatch via ?quality=minimal. */
QUALITY.minimal = {
  key: 'minimal',
  label: 'Diagnostic',
  terrainRadius: 2,
  grassRadius: 1,
  blades: 140,
  flowers: 6,
  pixelRatio: 0.5,
  bloom: false,
  clouds: 0,
  motesRadius: 2,
  islands: 0,
  bladeSegments: 10
};

export function pickInitialQuality() {
  const nav = typeof navigator !== 'undefined' ? navigator : null;
  const win = typeof window !== 'undefined' ? window : null;
  const mobileUA = nav && /Android|iPhone|iPad|iPod|Mobile/i.test(nav.userAgent || '');
  const touch = nav && nav.maxTouchPoints > 0;
  const coarse = !!(win && win.matchMedia && win.matchMedia('(pointer: coarse)').matches);
  const small = !!(win && Math.min(win.screen ? win.screen.width : 9999, win.screen ? win.screen.height : 9999) <= 500);
  if (mobileUA || (touch && (coarse || small)) || (coarse && small)) return 'low';
  return 'medium';
}
