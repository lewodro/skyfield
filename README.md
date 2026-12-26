# Skyfield

**An endless, procedurally generated field above the clouds.** Walk enormous hills, sing to the grass, chase floating lights, listen to a soft piano that follows the sky and — when the ground falls away — hold on and fly.

![Skyfield at golden hour](docs/golden-field.jpg)

Skyfield is a small browser game built on top of the [Fieldwork](https://github.com/lewodro/fieldwork) engine. There is no build step, no install, no account and no network traffic at runtime: open the page and a whole countryside grows from a seed. Everything you see and hear is generated in the browser — terrain, grass, wildflowers, sky, clouds, rain, lightning, fireflies, the traveller and the soundscape, including a generative piano. No textures, models, fonts or audio files are shipped.

<p>
  <img src="docs/intro.jpg" width="49%" alt="Skyfield intro screen with a drawn sunset, title and Take flight button">
  <img src="docs/dusk.jpg" width="49%" alt="Dusk over purple hills and a green field">
</p>
<p>
  <img src="docs/night-flight.jpg" width="64%" alt="Gliding at night above hills and a silver cloud sea">
  <img src="docs/phone.jpg" width="24%" alt="Skyfield on a phone with joystick and Fly and Dive buttons">
</p>
<p>
  <img src="docs/fireflies.jpg" width="49%" alt="Fireflies drifting above the grass on a starry night">
  <img src="docs/storm.jpg" width="49%" alt="Rain, a lightning bolt and a storm-grey sky over the hills">
</p>

## Play it

**Play now:** [https://lewodro.github.io/skyfield/](https://lewodro.github.io/skyfield/) — free in your browser, no install. Click **Take flight** to wake the wind, piano and weather. On desktop or phone, any current browser with WebGL 2 works.

Or run it locally:

```sh
node server.js
# → http://127.0.0.1:4173/
```

`npm start` does the same. The server is zero-dependency Node (18+). Any current browser with WebGL 2 works on desktop and phones.

```sh
node server.js --port 8080 --host 0.0.0.0   # or PORT=8080 HOST=0.0.0.0 node server.js
```

## How to play

| Action | Desktop | Phone |
| --- | --- | --- |
| Move | `W` `A` `S` `D` or arrow keys | Drag the left stick |
| Look around | Drag on the scene | Drag the scene |
| Zoom | Mouse wheel | — |
| Run | Hold `Shift` on foot | Push the stick all the way |
| Jump | `Space` | Tap **Fly** |
| Take wing | Keep holding `Space` after a jump, or press it again in the air | Keep holding **Fly** after the jump |
| Rise (spends energy) | Hold `Space` while flying | Hold **Fly** while flying |
| Dive (fast) | Hold `Shift` or `Ctrl` in the air | Hold **Dive** in the air |
| Glide (free) | Release `Space` and `Shift` | Release **Fly** |
| Sing to the grass | `E` or `F` | — |
| Photo mode | `P` (leave with `P` or `Esc`) | Camera button |
| Sound on/off (wind, piano, thunder) | `M` | Speaker button |
| Piano volume | Gear → Sound → Piano music | Gear → Sound → Piano music |
| Centre the camera | `C` | — |
| Mood / settings | Mood chip cycles the sky; gear opens settings | Swatch chip cycles; gear opens settings |

### Flying

- A jump lifts you off the ground. Keeping the jump key held a beat longer opens your wings; tapping it again in mid-air does the same.
- **Rising spends energy** (18 per second). **Gliding and diving are free.** Landing restores energy quickly.
- **Light motes** float above the hills. Fly through one to gain a light and +34 energy. Every **5 lights** raises your maximum energy by 10, up to 180. The lantern has room for 40 lights.
- **Sun-facing slopes make updrafts.** Glide low along a slope tilted toward the sun and the *Lift* readout comes alive — warm air carries you up without spending a drop of energy.
- There is a soft ceiling at 280 m; above it your wings gently push you back down. If your energy runs out you keep gliding, so a high climb is never a trap — but the walk home can be long.
- Brushing low over grass in flight bends it in your wake.

## The world

- **Endless, deterministic hills.** A seed (1–99999) grows the same landscape every time (the opening view uses seed 371). Domain-warped fbm hills, ridges and valleys are stacked over Fieldwork's small-scale terrain maths. The ground streams in 128 m chunks with three levels of detail and stitched skirts, so you can fly in any direction for as long as you like.
- **Five flora communities.** Temperature, moisture, height and slope blend five palette sets from Fieldwork: meadow, golden grass, heather, wildflowers and rock. Each grass blade picks up the colour of the community beneath it, so biomes merge across the hills instead of switching abruptly.
- **Grass that remembers you.** Footsteps, landings, take-offs, low flight and singing disturb the grass. The game keeps 12 world-space splats; the grass shader replays a Gaussian-weighted, underdamped spring for each one on top of ambient wind. Blades bend away from you and wobble back. The settings panel exposes strength, radius, springiness, damping, sway and speed response live.
- **A sky for every hour.** Seven moods share Fieldwork's lighting presets (`dawn`, `morning`, `golden`, `dusk`, `night`, `noon`, `storm`). Sun colour and ambient tint come from Fieldwork; sky gradients, haze, clouds, light levels and grade are tuned for the game's filmic composite. Changes blend over about two seconds. Storms grade grey and gusty, nights bring stars, a moon and luminous clouds.
- **Living weather.** Storm turns the sky slate grey with a slanted rain curtain, sudden forked lightning, HDR flash pulses and rolling thunder delayed by distance. Dusk and night wake fireflies over the grass. Rain and fireflies scale with the detail preset, and storms keep a soft rain bed in the soundscape.
- **A layered sky.** A procedural sky dome with drifting clouds and a sun halo, 900 stars that fade in at night, and three translucent cloud sheets anchored in world space that pool in the valleys and drift past as you climb above them.
- **Lights, pollen and bursts.** Additive point sprites handle floating motes, collection bursts, near-camera pollen that makes the wind visible, fireflies and rain streaks.
- **A piano for every hour.** A slow, generative piano plays in D major over a four-chord cycle. Tempo, density, register and chord order follow the current mood — bright mornings, warm golden hour, sparse nights, low storms — and melody notes float in from the D major pentatonic. Each note is built from five additive partials with per-partial decay, a soft hammer tick, a velocity-opened low-pass, stereo spread and the same convolution reverb as the chimes. The harmony changes on the next bar line when the sky turns.
- **A hooded adventurer with a cloth cape.** The figure is an original skinned procedural rig — hood, tunic, robe, scarf, boots and lantern — with blended walk, run, jump, glide, dive and landing poses. A CPU-simulated cape trails from the shoulders and reacts to airspeed, wind, banking and boosts.
- **A floating origin.** Each frame everything is drawn relative to an origin that jumps forward in 128 m steps whenever you stray more than 640 m. Terrain meshes shift; grass, flowers, motes and particles subtract the origin in their shaders. You can fly for hours without losing precision.

## Controls for the world itself

Open the gear panel to change:

- **Time of day** — seven moods with swatch previews.
- **Detail** — *Featherlight*, *Balanced* or *Lush*.
- **Wind** — 0 to 2, scaling both the breeze in the grass and the mood's own wind.
- **Piano music** — 0 to 100% volume for the generative piano and its reverb; wind and chimes stay independent.
- **Field interaction** — touch strength, touch radius, springiness, damping, sway and speed response.
- **Camera** — look sensitivity and field of view.
- **Journey** — reset settings, or grow a brand new seed (your current settings come along).

Settings, your position (last time you stood on the ground), lights, energy and current mood save automatically in `localStorage` (`skyfield.settings.v1`, `skyfield.journey.v1`). Nothing is sent anywhere.

### Quality presets

| Preset | Terrain radius | Grass tiles | Blades / tile | Flowers / tile | Max pixel ratio | Clouds | Islands | Bloom |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Featherlight | 4 | 2 rings (5 × 5) | 1,300 | 30 | 1.25 | 2 | 4 | off |
| Balanced | 6 | 3 rings (7 × 7) | 1,800 | 52 | 1.6 | 3 | 6 | on |
| Lush | 7 | 3 rings (7 × 7) | 2,400 | 68 | 2.0 | 3 | 8 | on |

Phones and coarse-pointer devices default to Featherlight; desktops start on Balanced. Balanced renders about 88,000 grass blades and a 768 m view radius. Rain points and fireflies scale with the preset too: 900 / 1,700 / 2,400 raindrops and 56 / 100 / 140 fireflies on Featherlight / Balanced / Lush (the hidden `minimal` preset uses 260 and 28). If the frame rate stays below 24 fps for a few seconds outside test mode, Skyfield lowers its internal render scale in small steps (never below 62%) instead of dropping controls; after several seconds above 55 fps it climbs back toward native resolution. A hidden `minimal` preset (`?quality=minimal`) strips the world to a handful of chunks for software renderers and very old machines; it is also what the CI browser test uses.

### URL parameters

| Parameter | Example | Effect |
| --- | --- | --- |
| `seed` | `?seed=1444` | Start a specific countryside (1–99999). Ignored saved journey if the seed differs. |
| `mood` | `?mood=night` | Start in a lighting mood. |
| `quality` | `?quality=high` | `low`, `medium`, `high` or `minimal`. |
| `wind` | `?wind=0.4` | Initial wind multiplier (0–2). |
| `music` | `?music=0.4` | Initial piano music volume (0–1). |
| `mute` | `?mute=1` | `1` starts silent, `0` starts with sound (after your first click). |
| `autostart` | `?autostart=1` | Skip the intro card and begin as soon as the field is ready. |
| `nosave` | `?nosave=1` | Do not read or write `localStorage`. |
| `test` | `?test=1` | Test mode: starts immediately, ignores saved data, stays silent unless `mute=0`, keeps resolution fixed, and defaults to Balanced unless `quality` is given. Exposes `window.Skyfield`. |

`window.Skyfield` is the test/debug hook: `getState()` reports player, camera, streaming stats, weather, audio state, settings, FPS and errors; `setMood`, `setSetting`, `begin`, `photo`, `teleport`, `launch`, `sing` and `lightning` are available for scripted checks.

## Tests

```sh
npm test
```

50 Node tests with no dependencies cover terrain determinism, bounds, continuity, biomes and spawn selection; walking, sprinting, jumping, flight, energy, gliding, diving, updrafts, ceilings and light gifts; the interaction spring and splat ring; moods, weather blending and quality presets; piano harmony, deterministic bars, mood families, bar-line mood changes and look-ahead streaming; and the static server including MIME types, headers, social meta tags, the music slider, methods and traversal attempts.

The browser smoke test plays the real game with real keyboard, mouse and touch input: startup, walking, sprinting, take-off, climbing, gliding, diving, singing, collecting a light, landing, unmuting to start the AudioContext and schedule piano notes, the settings panel including the music slider, mood switching, night fireflies, storm rain, lightning flash and thunder scheduling, photo mode, the phone layout with joystick and buttons, and — on hardware GPUs — saving and restoring a journey.

```sh
python3 -m pip install playwright
python3 -m playwright install chromium
python3 test/browser_smoke.py             # Metal on macOS, or software elsewhere
python3 test/browser_smoke.py --software  # force SwiftShader; used in CI
CHROME=/path/to/chrome python3 test/browser_smoke.py
```

The GPU run performs 82 checks at 1280 × 720 Balanced and 390 × 844 touch layouts and writes screenshots to `test/artifacts/`. The software run uses SwiftShader with the `minimal` preset at 480 × 270 (75 checks; save/restore is skipped because SwiftShader cannot run the default quality in real time). GitHub Actions runs both test suites on every push and pull request.

## Architecture

No bundler, no framework, no runtime dependencies. Native ES modules, one import map (`three` → vendored three.js r170), one stylesheet.

```
index.html            entry markup: canvas, HUD, intro veil, settings panel, touch controls
style.css             the whole interface, responsive and reduced-motion aware
server.js             zero-dependency static server + /api/health, exported for tests
vendor/
  three.module.min.js three.js r170 (MIT)
  fieldwork-core.js   Fieldwork Core 2.0 (MIT) — lighting presets and shared tables
src/
  main.js             bootstraps the game and window.Skyfield
  game.js             renderer, main loop, streaming budget, flight events, saving, UI plumbing
  core.js             tiny wrapper around the vendored Fieldwork global
  noise.js            seeded hash/value noise, fbm, ridges, mulberry32
  terrain.js          height/normal/slope, biomes, palettes, spawn and view picker, chunk LODs
  moods.js            seven atmosphere recipes + blendMood
  quality.js          quality presets and initial-quality picker
  shared.js           uniform objects shared by every material + applyMood
  glsl.js             shared GLSL: noise, fog, ACES
  sky.js              sky dome, stars, three cloud sheets, lightning flash response
  weather.js          GPU rain curtain, fireflies, forked lightning bolts + flash pulses
  world.js            chunk + grass tile streaming, terrain material
  grass.js            instanced grass and flower shaders and tile builders
  interaction.js      12-splat persistent field with analytic spring response
  motes.js            light motes, collection bursts, pollen
  post.js             HDR target → bloom → ACES/sRGB composite with grade, vignette, grain
  avatar.js           skinned procedural traveller, pose blender and CPU cloth cape
  character.js        locomotion clip weights and animation blending
  pose.js             walk / run / jump / glide / dive / landing poses
  rig.js              articulated skeleton and skinned body mesh
  player.js           pure walking/flight/energy/updraft simulation (runs in Node)
  camera.js           third-person orbit camera, terrain avoidance, portrait framing
  input.js            keyboard, mouse, touch joystick and hold buttons
  audio.js            synthesised wind, rain, thunder, piano voices, chimes, whooshes, singing
  piano.js            pure generative piano: chords, progressions, bars, streaming composer
  ui.js               HUD/veil/panel/photo DOM, settings bindings, toasts
test/                 Node tests, Playwright smoke test, artifacts (ignored)
docs/                 README screenshots
.github/workflows/    CI
```

A few design notes:

- **Colour pipeline.** Every world shader outputs linear colour into a half-float render target (MSAA when available, with a float-buffer fallback). A bright-pass and separable blur feed a final ACES filmic composite with a gentle teal/warm grade, vignette, film grain and explicit sRGB encoding. three.js's built-in tone mapping and colour conversion are disabled for the scene pass.
- **Shared mood.** `shared.js` holds uniform objects referenced by every material, so a mood transition updates the entire world once per frame without touching materials. Blended values drive the renderer's own lights (for the Lambert-shaded traveller), bloom, exposure, saturation, wind, cloud cover and star opacity.
- **Grass streaming.** Grass tiles are built in absolute world coordinates and never rebuilt while in range. The shader fades blades out toward the edge of the loaded ring and flowers out around the traveller, so crossing a 16 m tile boundary only adds the new row/column of tiles. The floating origin is subtracted in the vertex shader.
- **Persistence.** A journey save stores the last grounded position, yaw, lights, energy and mood; restoring respawns you standing at that spot. The terrain there is regenerated from the seed, so no world data is stored.
- **Sound.** Web Audio only: looping procedurally generated pink/brown/white noise through filters for wind, air rush and storm rain, a filtered brown/pink noise roll for thunder, a generated impulse response for reverb, pentatonic chimes that climb with each light, plus whooshes, landings and a six-note singing chord. The piano is an additive synth on its own gain bus: `piano.js` composes bars in Node-testable pure code, and `audio.js` schedules them 1.8 seconds ahead on the AudioContext clock.
- **Weather.** `moods.js` adds three weather scalars to the shared mood blend (`rain`, `fireflies`, `lightning`). `weather.js` reads them each frame to fade a camera-following GPU rain curtain, seed fireflies on the terrain around the traveller, and drive lightning strikes 200–320 m ahead of the camera. A strike writes a jagged three-stroke bolt, pulses `shared.uFlash` through the sky, clouds and filmic composite, briefly lifts the hemisphere and sun lights, and calls the audio engine's thunder with delay scaled by distance. Effects are quality-scaled and use the floating origin like every other shader.

## Limits and possible next steps

- Skyfield is a single-player, offline-first game: saves live in this browser only, and there is no multiplayer or cloud sync (Fieldwork World is the shared-world experiment in the Fieldwork repository).
- The world is endless in the sense that it streams forever from a deterministic function; it is not stored or shared between devices beyond the seed.
- Terrain is a heightfield — there are no cliffs, caves, water or collisions with props. Hills are scaled for flight and vista, not mountaineering.
- The phone layout is designed and tested via touch input emulation; real-device performance and audio still vary by hardware. Featherlight and dynamic resolution keep it playable, but lower-end phones may prefer `?quality=minimal`.
- Possible next steps: gamepad support, photo-mode download and filters, shareable postcards with seed + time of day, wildlife or swaying trees, more musical variety and instruments (or a seed-specific motif), and WebGPU exploration.

## Credits and license

Skyfield is MIT licensed — see [LICENSE](LICENSE).

Built on [Fieldwork](https://github.com/lewodro/fieldwork) Core 2.0 (MIT, Fieldwork contributors), which supplies the lighting presets, flora palettes and terrain/wind heritage. 3D rendering uses [three.js](https://threejs.org) r170 (MIT). Everything else — procedural terrain, shaders, flight model, avatar, interface, sound and tests — was written for this project. Interface type uses the fonts already on your device. See [vendor/README.md](vendor/README.md) for third-party notices.
