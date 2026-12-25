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
const SCALE = 0.85;
const FACING_YAW = 0; // model faces +Z (chest forward); flip to Math.PI if needed
const PIVOT_Y = 0.72; // body-rotation pivot height (waist/chest) for prone flight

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

/* Procedural flight pose layered on top of the prone body pivot. The whole
 * body is pitched forward by `pivot.rotation.x` (wingsuit glide); here we only
 * lift the head to look ahead and add a slight torso arch. Legs/arms keep the
 * frozen mixer pose (arms out = wings) because their rest rotations are
 * non-identity. */
function applyFlightPose(b, state, t, bodyPitch) {
  const dive = clamp((state.vy || 0) / -9, 0, 1) * (state.diving ? 1 : 0.6);
  const climb = clamp((state.vy || 0) / 7, 0, 1);
  const q = new THREE.Quaternion();
  const axis = new THREE.Vector3();

  const headPitch = clamp(-bodyPitch * 0.62 - dive * 0.15 + climb * 0.3, -1.05, 0.25);
  if (b.head) b.head.quaternion.slerp(q.setFromAxisAngle(axis.set(1, 0, 0), headPitch), t);
  if (b.spine) b.spine.quaternion.slerp(q.setFromAxisAngle(axis.set(1, 0, 0), -0.1 - dive * 0.2 + climb * 0.25), t);
  if (b.chest) b.chest.quaternion.slerp(q.setFromAxisAngle(axis.set(1, 0, 0), -0.05 + climb * 0.1), t);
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
    _pitch: 0,
    _roll: 0,
    _groundPose: []
  };

  // Body pivot: the model sits inside it so flight can pitch/roll the whole
  // body prone like a wingsuit, without pitching the cape or the shadow.
  const pivot = new THREE.Group();
  pivot.position.y = PIVOT_Y;
  group.add(pivot);
  controller.pivot = pivot;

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
  const cape = createCape(shared, {
    topY: 1.02, bottomY: 0.16, topHalfWidth: 0.25, bottomHalfWidth: 0.5,
    torsoY0: 0.3, torsoY1: 1.15, torsoR: 0.22
  });
  group.add(cape.mesh);
  controller.cape = cape.mesh;

  const loader = new GLTFLoader();
  loader.load(MODEL_URL,
    (gltf) => {
      const model = gltf.scene;
      model.traverse((o) => { if (o.isMesh && HIDDEN.has(o.name)) o.visible = false; });
      model.scale.setScalar(SCALE);
      model.position.y = -PIVOT_Y;
      pivot.add(model);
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

    // Prone wingsuit pitch (whole body) + modest bank roll. Smoothed so the
    // body never snaps or wobbles.
    const dive = clamp((state.vy || 0) / -9, 0, 1) * (state.diving ? 1 : 0.6);
    const climb = clamp((state.vy || 0) / 7, 0, 1);
    const targetPitch = flying ? 1.08 + dive * 0.32 - climb * 0.55 : 0;
    this._pitch += (targetPitch - this._pitch) * (1 - Math.exp(-5 * dt));
    const targetRoll = flying ? -clamp(state.bank || 0, -0.6, 0.6) * 0.5 : 0;
    this._roll += (targetRoll - this._roll) * (1 - Math.exp(-4 * dt));
    if (pivot) {
      pivot.rotation.x = this._pitch;
      pivot.rotation.z = this._roll;
    }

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
      // Flight: pause the mixer and pose the head/torso on top of the prone pivot.
      applyFlightPose(controller.bones, state, this._flight, this._pitch);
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
