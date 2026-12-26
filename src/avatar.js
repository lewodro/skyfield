import * as THREE from 'three';
import { createRig } from './rig.js';
import { CharacterAnimator } from './character.js';
import { blendPose, poseBuffer } from './pose.js';
import { createCape } from './cape.js';
import { clamp, smoothstep } from './noise.js';

/*
 * The traveller: an original hooded adventurer built as one skinned
 * procedural mesh. Walk, run, jump, glide, flight and landing come from
 * CharacterAnimator + the pose blender. A Verlet cape trails from the
 * shoulders and reacts to airspeed, wind, banking and boosts.
 *
 * Contract (unchanged for game.js): createAvatar(scene, shared) -> an object
 * with an `update(state, dt)` method.
 */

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

function makeLantern() {
  const group = new THREE.Group();
  const body = new THREE.Mesh(
    new THREE.CylinderGeometry(0.035, 0.042, 0.09, 8),
    new THREE.MeshBasicMaterial({ color: new THREE.Color(0.95, 0.72, 0.32), fog: false })
  );
  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: makeGlowTexture(),
    color: new THREE.Color(1.0, 0.74, 0.38),
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false
  }));
  glow.scale.set(0.28, 0.28, 1);
  group.add(body, glow);
  group.position.set(0.16, 0.78, 0.08);
  return { group, glow };
}

export function createAvatar(scene, shared) {
  const group = new THREE.Group();
  group.name = 'traveller';
  scene.add(group);

  const rig = createRig(shared);
  group.add(rig.mesh);

  const cape = createCape(shared, {
    topY: 1.22, bottomY: 0.28, topHalfWidth: 0.22, bottomHalfWidth: 0.46,
    torsoY0: 0.42, torsoY1: 1.28, torsoR: 0.2
  });
  group.add(cape.mesh);

  const lantern = makeLantern();
  group.add(lantern.group);

  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(1.9, 1.9),
    new THREE.MeshBasicMaterial({
      map: makeShadowTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.34,
      color: new THREE.Color(0.02, 0.03, 0.02),
      fog: false
    })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.renderOrder = 4;
  scene.add(shadow);

  const animator = new CharacterAnimator();
  const pose = poseBuffer();
  const euler = new THREE.Euler();
  let flightLean = 0;
  let bankLean = 0;

  function applyPose() {
    for (let i = 0; i < rig.list.length; i++) {
      const bone = rig.list[i];
      euler.set(pose[i * 3], pose[i * 3 + 1], pose[i * 3 + 2], 'XYZ');
      bone.quaternion.setFromEuler(euler);
    }
  }

  function update(state, dt) {
    dt = clamp(dt, 0, 0.05);
    const time = state.time ?? 0;
    const origin = state.origin ?? { x: 0, z: 0 };
    group.position.set(state.x - origin.x, state.y, state.z - origin.z);
    group.rotation.y = state.yaw ?? 0;

    animator.update(state, dt);
    blendPose(animator, {
      phase: state.walkPhase ?? animator.phase,
      time,
      speedNorm: animator.speedNorm,
      bank: state.bank ?? 0
    }, pose);
    applyPose();

    const flying = !!state.flying;
    const dive = clamp((state.vy || 0) / -9, 0, 1) * (state.diving ? 1 : 0.55);
    const climb = clamp((state.vy || 0) / 7, 0, 1);
    const targetLean = flying ? 0.18 + dive * 0.42 - climb * 0.22 : 0;
    flightLean += (targetLean - flightLean) * (1 - Math.exp(-5 * dt));
    const targetBank = flying ? -clamp(state.bank || 0, -0.6, 0.6) * 0.85 : clamp(-(state.bank || 0) * 0.4, -0.12, 0.12);
    bankLean += (targetBank - bankLean) * (1 - Math.exp(-5.5 * dt));
    rig.mesh.rotation.x = flightLean;
    rig.mesh.rotation.z = bankLean;

    cape.update(dt, {
      time,
      yaw: state.yaw ?? 0,
      vx: state.vx ?? 0,
      vy: state.vy ?? 0,
      vz: state.vz ?? 0,
      bank: state.bank ?? 0,
      boost: flying && (state.vy || 0) > 1.2 ? 1 : 0,
      souls: state.souls ?? 0
    });

    const energy = clamp((state.energy ?? 100) / 100, 0.25, 1.2);
    lantern.glow.material.opacity = 0.45 + 0.4 * energy;
    lantern.group.position.y = 0.78 + Math.sin(time * 2.1) * 0.012;

    const altitude = Math.max(0, state.y - (state.groundY ?? state.y));
    const alpha = 0.34 * (1 - smoothstep(0, 13, altitude));
    shadow.material.opacity = alpha;
    shadow.visible = alpha > 0.01;
    if (shadow.visible) {
      const spread = 1 + Math.min(2.2, altitude * 0.075);
      shadow.position.set(state.x - origin.x, (state.groundY ?? state.y) + 0.06, state.z - origin.z);
      shadow.scale.set(spread, spread, 1);
    }
  }

  return {
    group,
    body: rig.mesh,
    cape: cape.mesh,
    shadow,
    update
  };
}
