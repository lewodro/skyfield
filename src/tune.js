import * as THREE from 'three';
import { FLIGHT, PLAYER } from './player.js';

/*
 * Developer-only flight tuning environment.
 *
 * Loaded ONLY when the page is opened with ?tune=1 (see main.js) — never part
 * of the normal player interface. Sliders write straight into the live FLIGHT
 * constants used by player.js and the camera rig multipliers. Optional debug
 * lines draw the velocity vector, the flight direction and the trajectory.
 */

const FLIGHT_CONTROLS = [
  { key: 'minSpeed', label: 'Min glide speed', min: 3, max: 16, step: 0.5, unit: 'm/s' },
  { key: 'maxSpeed', label: 'Max flight speed', min: 12, max: 40, step: 1, unit: 'm/s' },
  { key: 'GLIDE', label: 'Glide ratio', min: 4, max: 22, step: 0.5, unit: ':1' },
  { key: 'gravity', label: 'Gravity', min: 8, max: 35, step: 0.5 },
  { key: 'liftCoef', label: 'Lift coefficient', min: 0.04, max: 0.32, step: 0.002 },
  { key: 'dragCoef', label: 'Drag coefficient', min: 0.004, max: 0.03, step: 0.0005 },
  { key: 'thrust', label: 'Powered thrust', min: 4, max: 28, step: 0.5 },
  { key: 'pitchResponse', label: 'Pitch responsiveness', min: 0.8, max: 8, step: 0.1 },
  { key: 'speedRecovery', label: 'Speed recovery', min: 0, max: 4, step: 0.1 },
  { key: 'bankResponse', label: 'Banking responsiveness', min: 1, max: 12, step: 0.2 },
  { key: 'turnRadius', label: 'Turn radius', min: 4, max: 40, step: 1, unit: 'm' },
  { key: 'climbPitch', label: 'Climb angle', min: 0.1, max: 1.1, step: 0.02, unit: 'rad' },
  { key: 'divePitch', label: 'Dive angle', min: -1.2, max: -0.2, step: 0.02, unit: 'rad' },
  { key: 'updraftLift', label: 'Updraft lift', min: 0, max: 8, step: 0.2 }
];

const CAMERA_CONTROLS = [
  { target: 'rig', key: 'tuneDamping', label: 'Camera damping', min: 0.3, max: 2.5, step: 0.05 },
  { target: 'rig', key: 'tuneLookAhead', label: 'Camera look-ahead', min: 0, max: 2.5, step: 0.05 }
];

function readGlideRatio() {
  return FLIGHT.liftCoef / Math.max(1e-4, FLIGHT.dragCoef);
}

export function createFlightTuner({ game }) {
  if (!game || !game.player) return null;
  const rig = game.rig;

  const panel = document.createElement('div');
  panel.id = 'flightTuner';
  panel.style.cssText = [
    'position:fixed', 'left:12px', 'bottom:12px', 'z-index:99999',
    'width:270px', 'max-height:78vh', 'overflow:auto',
    'background:rgba(8,10,14,0.86)', 'color:#d8e2ee',
    'font:11px/1.35 ui-monospace,Menlo,monospace',
    'border:1px solid rgba(140,180,220,0.28)', 'border-radius:6px',
    'padding:8px 10px', 'backdrop-filter:blur(4px)'
  ].join(';');

  panel.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px">
      <strong style="letter-spacing:.12em;font-size:10px;color:#9fc2e0">FLIGHT TUNER</strong>
      <button id="tuneReset" style="background:none;border:1px solid rgba(140,180,220,.35);color:#bcd;border-radius:3px;font:inherit;padding:1px 6px;cursor:pointer">reset</button>
    </div>
    <div id="tuneReadout" style="margin-bottom:6px;color:#9fb3c8;white-space:pre-line"></div>
    <label style="display:flex;gap:6px;align-items:center;margin-bottom:6px;color:#bcd;cursor:pointer">
      <input id="tuneDebug" type="checkbox"> show velocity / direction / trajectory
    </label>
  `;

  const rows = [];
  function addRow(control) {
    const row = document.createElement('label');
    row.style.cssText = 'display:block;margin-bottom:5px';
    const head = document.createElement('span');
    head.style.cssText = 'display:flex;justify-content:space-between;color:#b9c9da';
    const name = document.createElement('span');
    name.textContent = control.label;
    const val = document.createElement('span');
    val.style.color = '#ffd28c';
    head.append(name, val);
    const input = document.createElement('input');
    input.type = 'range';
    input.min = control.min;
    input.max = control.max;
    input.step = control.step;
    input.style.cssText = 'width:100%;margin:2px 0 0;accent-color:#ffd28c';
    const fmt = (v) => (Math.abs(v) < 1 && v !== 0 ? v.toFixed(3) : v.toFixed(1)) + (control.unit ? ' ' + control.unit : '');
    function current() {
      if (control.key === 'GLIDE') return readGlideRatio();
      if (control.target === 'rig') return rig[control.key];
      return FLIGHT[control.key];
    }
    function paint() { input.value = String(current()); val.textContent = fmt(current()); }
    input.addEventListener('input', () => {
      const v = parseFloat(input.value);
      if (control.key === 'GLIDE') {
        FLIGHT.liftCoef = FLIGHT.dragCoef * v;
      } else if (control.target === 'rig') {
        rig[control.key] = v;
      } else {
        FLIGHT[control.key] = v;
      }
      val.textContent = fmt(v);
      // keep the derived lift/drag sliders in sync
      for (const r of rows) if (r !== row) r.paint();
    });
    paint();
    row.append(head, input);
    panel.append(row);
    rows.push({ control, paint });
    return row;
  }

  const flightHead = document.createElement('div');
  flightHead.textContent = '— FLIGHT —';
  flightHead.style.cssText = 'color:#5f7d99;margin:4px 0 3px;letter-spacing:.08em';
  panel.append(flightHead);
  for (const c of FLIGHT_CONTROLS) addRow(c);
  const camHead = document.createElement('div');
  camHead.textContent = '— CAMERA —';
  camHead.style.cssText = 'color:#5f7d99;margin:8px 0 3px;letter-spacing:.08em';
  panel.append(camHead);
  for (const c of CAMERA_CONTROLS) addRow(c);

  const readout = panel.querySelector('#tuneReadout');
  const debugToggle = panel.querySelector('#tuneDebug');
  document.body.append(panel);

  // --- Debug visuals: trajectory + velocity + flight direction ---
  const TRAIL_MAX = 420;
  const trailPos = new Float32Array(TRAIL_MAX * 3);
  const trailGeo = new THREE.BufferGeometry();
  trailGeo.setAttribute('position', new THREE.BufferAttribute(trailPos, 3));
  trailGeo.setDrawRange(0, 0);
  const trail = new THREE.Line(trailGeo, new THREE.LineBasicMaterial({ color: 0x8fd3ff, transparent: true, opacity: 0.9, depthWrite: false }));
  trail.frustumCulled = false;
  trail.visible = false;
  game.scene.add(trail);
  const samples = [];

  const vecGeo = new THREE.BufferGeometry();
  vecGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
  const velLine = new THREE.Line(vecGeo, new THREE.LineBasicMaterial({ color: 0xffd28c, depthWrite: false }));
  velLine.frustumCulled = false;
  velLine.visible = false;
  game.scene.add(velLine);

  const dirGeo = new THREE.BufferGeometry();
  dirGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
  const dirLine = new THREE.Line(dirGeo, new THREE.LineBasicMaterial({ color: 0x9dffb0, depthWrite: false }));
  dirLine.frustumCulled = false;
  dirLine.visible = false;
  game.scene.add(dirLine);

  debugToggle.addEventListener('change', () => {
    const on = debugToggle.checked;
    trail.visible = on;
    velLine.visible = on;
    dirLine.visible = on;
    if (!on) { samples.length = 0; trailGeo.setDrawRange(0, 0); }
  });

  panel.querySelector('#tuneReset').addEventListener('click', () => {
    Object.assign(FLIGHT, {
      minSpeed: 8, maxSpeed: 24, gravity: 22, liftCoef: 0.1296, dragCoef: 0.0108,
      thrust: 15.0, pitchResponse: 3.2, speedRecovery: 1.0, bankResponse: 5.0,
      turnRadius: 14, climbPitch: 0.62, divePitch: -0.72, nosePitch: -0.30,
      pullUpPitch: 0.5, updraftLift: 3.0, ceiling: 280
    });
    rig.tuneDamping = 1;
    rig.tuneLookAhead = 1;
    for (const r of rows) r.paint();
  });

  let acc = 0;
  let last = performance.now();
  function tick(now) {
    requestAnimationFrame(tick);
    const dt = Math.min(0.1, (now - last) / 1000);
    last = now;
    acc += dt;
    const p = game.player;
    const o = game.world.origin;

    if (debugToggle.checked) {
      // trajectory sample every ~60ms
      if (acc > 0.06) {
        acc = 0;
        samples.push(p.x, p.y, p.z);
        if (samples.length > TRAIL_MAX * 3) samples.splice(0, 3);
        const n = samples.length / 3;
        for (let i = 0; i < n; i++) {
          trailPos[i * 3] = samples[i * 3] - o.x;
          trailPos[i * 3 + 1] = samples[i * 3 + 1];
          trailPos[i * 3 + 2] = samples[i * 3 + 2] - o.z;
        }
        trailGeo.attributes.position.needsUpdate = true;
        trailGeo.setDrawRange(0, n);
      }
      // velocity vector (orange) and heading direction (green)
      const px = p.x - o.x, py = p.y + 1, pz = p.z - o.z;
      const va = vecGeo.attributes.position.array;
      va[0] = px; va[1] = py; va[2] = pz;
      va[3] = px + p.vx * 1.2; va[4] = py + p.vy * 1.2; va[5] = pz + p.vz * 1.2;
      vecGeo.attributes.position.needsUpdate = true;
      const yaw = p.yaw;
      const pitch = p.pitch || 0;
      const dx = Math.cos(pitch) * Math.sin(yaw);
      const dy = Math.sin(pitch);
      const dz = Math.cos(pitch) * Math.cos(yaw);
      const da = dirGeo.attributes.position.array;
      da[0] = px; da[1] = py; da[2] = pz;
      da[3] = px + dx * 3.5; da[4] = py + dy * 3.5; da[5] = pz + dz * 3.5;
      dirGeo.attributes.position.needsUpdate = true;
    }

    if (acc === 0) {
      readout.textContent =
        `speed ${p.speed.toFixed(1)}  air ${p.airSpeed.toFixed(1)}  vy ${p.vy.toFixed(2)}\n` +
        `pitch ${((p.pitch || 0) * 180 / Math.PI).toFixed(0)}°  bank ${(p.bank || 0).toFixed(2)}  glide ${p.glideRatio ? p.glideRatio.toFixed(1) + ':1' : '—'}\n` +
        `energy ${p.energy.toFixed(0)}/${p.maxEnergy}  flying ${p.flying ? 'yes' : 'no'}  min ${FLIGHT.minSpeed} max ${FLIGHT.maxSpeed}`;
    }
  }
  requestAnimationFrame(tick);

  return { panel };
}
