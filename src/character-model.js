import * as THREE from 'three';
import { GLTFLoader } from '../vendor/GLTFLoader.js';
import { createCape } from './cape.js';
import { clamp, smoothstep } from './noise.js';

/*
 * The Skyfield traveller, built from the CC0 KayKit "Rogue Hooded" model
 * (Kay Lousberg, CC0 1.0). The procedural rig is replaced by a real rigged
 * GLB: 41 joints, one skinned mesh split into six material groups, and 76
 * shared animation clips.
 *
 * Grounded movement plays KayKit clips through an AnimationMixer; flight is a
 * small procedural pose layer on the (near-identity-rest) torso/leg/head
 * bones, blended smoothly so transitions never snap. The model's static cape
 * and its weapon meshes are hidden — a physical cloth cape is attached
 * separately.
 */

const MODEL_URL = './vendor/kaykit-hooded-rogue.glb';
const SCALE = 0.7;
const FACING_YAW = 0; // model faces +Z (chest forward); flip to Math.PI if needed

const HIDDEN = new Set([
  'Knife_Offhand', '1H_Crossbow', '2H_Crossbow', 'Knife', 'Throwable',
  'Rogue_Cape'
]);

function makeGlowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,250,235,1)');
  g.addColorStop(0.25, 'rgba(255,214,150,0.6)');
  g.addColorStop(0.6, 'rgba(255,170,90,0.16)');
  g.addColorStop(1, 'rgba(255,150,60,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const t = new THREE.CanvasTexture(canvas);
  t.colorSpace = THREE.NoColorSpace;
  return t;
}

function makeShadowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(64, 64, 2, 64, 64, 62);
  g.addColorStop(0, 'rgba(0,0,0,0.82)');
  g.addColorStop(0.45, 'rgba(0,0,0,0.42)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

/* Procedural flight pose: near-identity-rest torso/leg/head bones are rotated
 * around clean local axes so we never fight the rig's authored arm rotations. */
function applyFlightPose(b, state, t) {
  const dive = clamp((state.vy || 0) / -9, 0, 1) * (state.diving ? 1 : 0.6);
  const climb = clamp((state.vy || 0) / 7, 0, 1);
  const bank = clamp(state.bank || 0, -0.7, 0.7);

  const torsoPitch = 0.28 - dive * 1.05 + climb * 0.35; // glide lean -> dive forward -> climb up
  const torsoRoll = -bank * 0.55;
  const headPitch = 0.12 + dive * 0.4 - climb * 0.25;
  const legPitch = -0.5 - dive * 0.5 + climb * 0.2;     // legs trail, tuck in a dive

  const q = new THREE.Quaternion();
  const axis = new THREE.Vector3();

  if (b.spine) b.spine.quaternion.slerp(q.setFromAxisAngle(axis.set(1, 0, 0), torsoPitch), t);
  if (b.chest) b.chest.quaternion.slerp(q.setFromAxisAngle(axis.set(1, 0, 0), torsoPitch * 0.35), t);
  if (b.head) b.head.quaternion.slerp(q.setFromAxisAngle(axis.set(1, 0, 0), headPitch), t);

  // Whole-torso roll for banking (apply to chest around local -Z to lean into the turn).
  if (b.chest) {
    const cur = b.chest.quaternion;
    const pitch = new THREE.Quaternion().setFromAxisAngle(axis.set(1, 0, 0), torsoPitch * 0.35);
    const roll = new THREE.Quaternion().setFromAxisAngle(axis.set(0, 0, 1), torsoRoll);
    pitch.multiply(roll);
    cur.slerp(pitch, t);
  }

  for (const side of ['l', 'r']) {
    const upper = b['upperleg.' + side];
    if (upper) {
      upper.quaternion.slerp(q.setFromAxisAngle(axis.set(1, 0, 0), legPitch), t);
    }
    const lower = b['lowerleg.' + side];
    if (lower) {
      lower.quaternion.slerp(q.setFromAxisAngle(axis.set(1, 0, 0), dive * 0.9 + climb * 0.25), t);
    }
  }
}

export function createCharacter(scene, shared, group) {
  const controller = {
    group,
    body: group,
    cape: null,
    ready: false,
    model: null,
    mixer: null,
    bones: {},
    actions: {},
    _flight: 0,
    _groundPose: []
  };

  // Contact shadow (kept outside the body group, in world space).
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(1.9, 1.9),
    new THREE.MeshBasicMaterial({ map: makeShadowTexture(), transparent: true, depthWrite: false, opacity: 0.34, color: new THREE.Color(0.02, 0.03, 0.02), fog: false })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.renderOrder = 4;
  scene.add(shadow);
  controller.shadow = shadow;

  // Physical cloth cape (independent of the GLB) with a soul-reactive hem.
  const cape = createCape(shared);
  group.add(cape.mesh);
  controller.cape = cape.mesh;

  const loader = new GLTFLoader();
  loader.load(MODEL_URL,
    (gltf) => {
      const model = gltf.scene;
      model.traverse((o) => { if (o.isMesh && HIDDEN.has(o.name)) o.visible = false; });
      model.scale.setScalar(SCALE);
      group.add(model);
      controller.model = model;

      let skinnedMesh = null;
      model.traverse((o) => { if (o.isSkinnedMesh && !skinnedMesh) skinnedMesh = o; });
      if (skinnedMesh) {
        controller.skeleton = skinnedMesh.skeleton;
        for (const bone of skinnedMesh.skeleton.bones) controller.bones[bone.name] = bone;
      }

      controller.mixer = new THREE.AnimationMixer(model);
      const clip = (name) => {
        const c = gltf.animations.find((a) => a.name === name);
        return c ? controller.mixer.clipAction(c) : null;
      };
      controller.actions = {
        idle: clip('Idle'),
        walk: clip('Walking_A'),
        run: clip('Running_A'),
        jumpStart: clip('Jump_Start'),
        jumpFall: clip('Jump_Full_Long'),
        jumpLand: clip('Jump_Land')
      };
      for (const a of Object.values(controller.actions)) if (a) { a.enabled = true; a.setEffectiveWeight(0); a.play(); }

      // Warm ember lantern on the chest (keeps the back-light identity).
      const chest = controller.bones.chest;
      const emberAnchor = chest || model;
      const glow = new THREE.Sprite(new THREE.SpriteMaterial({
        map: makeGlowTexture(), color: new THREE.Color(1.0, 0.72, 0.38),
        transparent: true, depthWrite: false, blending: THREE.AdditiveBlending, fog: false
      }));
      glow.scale.set(0.5, 0.5, 1);
      glow.position.set(0, 0.3, -0.45);
      emberAnchor.add(glow);
      controller._glow = glow;

      controller.ready = true;
    },
    undefined,
    (err) => console.error('[Skyfield] character model failed to load:', err)
  );

  function update(state, dt) {
    dt = clamp(dt, 0, 0.05);
    const time = state.time ?? 0;
    const origin = state.origin ?? { x: 0, z: 0 };
    group.position.set(state.x - origin.x, state.y, state.z - origin.z);
    group.rotation.y = state.yaw + FACING_YAW;

    const flying = !!state.flying;
    const grounded = !!state.grounded;
    const speed = state.groundSpeed ?? Math.hypot(state.vx || 0, state.vz || 0);

    // Cloth cape runs every frame regardless of model load state.
    cape.update(dt, {
      time,
      yaw: state.yaw ?? 0,
      vx: state.vx ?? 0,
      vy: state.vy ?? 0,
      vz: state.vz ?? 0,
      souls: state.souls ?? 0
    });

    // Smooth flight blend.
    this._flight += ((flying ? 1 : 0) - this._flight) * (1 - Math.exp(-6 * dt));

    if (!controller.ready) {
      // Keep the shadow visible even before the model arrives.
      updateShadow(state);
      return;
    }

    if (this._flight < 0.5) {
      // Grounded: drive the KayKit mixer.
      controller.mixer.update(dt);
      const a = controller.actions;
      const idleW = grounded ? 1 : 0;
      const moveW = grounded && speed > 0.5 ? 1 : 0;
      const runW = grounded && speed > 6.2 ? 1 : 0;
      const airW = grounded ? 0 : 1;
      const set = (act, w) => { if (act) act.setEffectiveWeight(w); };
      set(a.idle, idleW * (1 - moveW));
      set(a.walk, moveW * (1 - runW));
      set(a.run, runW);
      set(a.jumpStart, 0);
      set(a.jumpFall, airW);
      set(a.jumpLand, 0);
    } else {
      // Flight: pause the mixer and pose the bones procedurally.
      applyFlightPose(controller.bones, state, this._flight);
    }

    updateShadow(state);
  }

  function updateShadow(state) {
    const altitude = Math.max(0, state.y - (state.groundY ?? state.y));
    const alpha = 0.34 * (1 - smoothstep(0, 13, altitude));
    shadow.material.opacity = alpha;
    shadow.visible = alpha > 0.01;
    if (shadow.visible) {
      const spread = 1 + Math.min(2.2, altitude * 0.075);
      shadow.position.set(state.x - (state.origin?.x ?? 0), (state.groundY ?? state.y) + 0.06, state.z - (state.origin?.z ?? 0));
      shadow.scale.set(spread, spread, 1);
    }
  }

  controller.update = update.bind(controller);
  return controller;
}
