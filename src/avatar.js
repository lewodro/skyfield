import * as THREE from 'three';
import { clamp, smoothstep } from './noise.js';
import { CharacterAnimator, damp } from './character.js';
import { blendPose, poseBuffer, BONE_COUNT } from './pose.js';
import { createRig, solveLegIK } from './rig.js';
import { createClothCape, createClothHem } from './cloth.js';

/*
 * The traveller: a rigged, skinned, hooded figure with a real skeleton, a
 * clip/blend animation controller, procedural foot IK, and a rebuilt
 * aerodynamically-driven cloth cape.
 *
 *   group (position + yaw)
 *     body (bob + banking roll)
 *       skinnedMesh (skeleton lives underneath it)
 *       cape (cloth, pinned to the cloak-anchor bones)
 *       hem   (cloth robe skirt)
 *
 * Bone posing comes from src/pose.js (pure clip poses blended from the
 * CharacterAnimator weights); src/rig.js owns the skeleton + merged body
 * geometry + shader materials + two-bone foot IK.
 */

const CAPE_COLS = 12;
const lin = (r, g, b) => new THREE.Color().setRGB(r, g, b);

function makeGlowTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const ctx = canvas.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  g.addColorStop(0, 'rgba(255,250,235,1)');
  g.addColorStop(0.25, 'rgba(255,214,150,0.65)');
  g.addColorStop(0.6, 'rgba(255,170,90,0.18)');
  g.addColorStop(1, 'rgba(255,150,60,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.NoColorSpace;
  return texture;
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

export function createAvatar(scene, shared) {
  const group = new THREE.Group();
  group.name = 'traveller';
  scene.add(group);

  const body = new THREE.Group();
  body.name = 'travellerBodyGroup';
  group.add(body);

  /* ---------------- Skeleton + skinned body ---------------- */
  const rig = createRig(shared);
  body.add(rig.mesh);

  /* ---------------- Back lantern (ember) + glow ---------------- */
  const ember = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.05, 0),
    new THREE.MeshBasicMaterial({ color: lin(2.4, 1.55, 0.62), fog: false })
  );
  ember.position.set(0, 0.0, -0.20);
  rig.bones.chest.add(ember);

  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: makeGlowTexture(),
    color: lin(1.0, 0.72, 0.38),
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false
  }));
  glow.scale.set(0.66, 0.66, 1);
  glow.position.set(0, 0.0, -0.22);
  rig.bones.chest.add(glow);

  /* ---------------- Cloth (cape + robe hem) ---------------- */
  const cape = createClothCape(shared, { cols: CAPE_COLS });
  body.add(cape.mesh);
  const hem = createClothHem(shared);
  body.add(hem.mesh);

  /* ---------------- Soft contact shadow ---------------- */
  const shadow = new THREE.Mesh(
    new THREE.PlaneGeometry(1.9, 1.9),
    new THREE.MeshBasicMaterial({
      map: makeShadowTexture(),
      transparent: true,
      depthWrite: false,
      opacity: 0.34,
      color: lin(0.02, 0.03, 0.02),
      fog: false
    })
  );
  shadow.rotation.x = -Math.PI / 2;
  shadow.renderOrder = 4;
  scene.add(shadow);

  /* ---------------- Animation state ---------------- */
  const anim = new CharacterAnimator();
  const poseBuf = poseBuffer();

  let smoothBob = 0;
  let smoothBank = 0;

  const ctx = { phase: 0, time: 0, speedNorm: 0, bank: 0 };

  const velocity = new THREE.Vector3();
  const prevVel = new THREE.Vector3();
  const acceleration = new THREE.Vector3();
  const bodyQ = new THREE.Quaternion();
  const invBodyQ = new THREE.Quaternion();
  const bodyPos = new THREE.Vector3();
  const footWorld = new THREE.Vector3();
  const footTarget = new THREE.Vector3();
  const anchorWorld = new THREE.Vector3();
  const anchorL = new THREE.Vector3();
  const anchorT = new THREE.Vector3();
  const anchorR = new THREE.Vector3();
  const anchorA = new THREE.Vector3();
  const anchors = new Float32Array(CAPE_COLS * 3);

  const poseThighQ = new THREE.Quaternion();
  const poseShinQ = new THREE.Quaternion();
  let hasPrevVel = false;

  // Preallocated per-frame state (allocation-free hot path).
  const animState = {
    grounded: false, flying: false, speed: 0, groundSpeed: 0, vy: 0,
    energy: 100, updraft: 0, bank: 0, altitude: 0, lastLanding: 0,
    diving: false, soulInteraction: 0
  };
  const envCape = {
    time: 0, dt: 0, bodyQuat: bodyQ, velocity, acceleration,
    drag: 1.8, lift: 0, turbulence: 0.3, flutter: 0,
    windDir: shared.uWindDir.value, windMag: 0, pressure: 0.55, skinFriction: 1.4,
    anchors
  };
  const envHem = {
    time: 0, dt: 0, bodyQuat: bodyQ, velocity, acceleration,
    drag: 2.2, lift: 0, turbulence: 0.2, flutter: 0,
    windDir: shared.uWindDir.value, windMag: 0, pressure: 0.3, skinFriction: 1.8
  };

  function footIK(side, groundBlend) {
    const s = side < 0 ? 'L' : 'R';
    const thigh = rig.bones['thigh' + s];
    const shin = rig.bones['shin' + s];
    poseThighQ.copy(thigh.quaternion);
    poseShinQ.copy(shin.quaternion);
    solveLegIK(rig, side, footTarget);
    thigh.quaternion.slerpQuaternions(poseThighQ, thigh.quaternion, groundBlend);
    shin.quaternion.slerpQuaternions(poseShinQ, shin.quaternion, groundBlend);
  }

  function update(state, dt) {
    dt = clamp(dt, 0, 0.05);
    const time = state.time ?? 0;
    const ox = state.origin?.x ?? 0;
    const oz = state.origin?.z ?? 0;

    const x = state.x ?? 0, y = state.y ?? 0, z = state.z ?? 0;
    const vx = state.vx ?? 0, vy = state.vy ?? 0, vz = state.vz ?? 0;
    const yaw = state.yaw ?? 0;
    const flying = !!state.flying;
    const grounded = !!state.grounded;
    const speed = state.speed ?? Math.hypot(vx, vy, vz);
    const groundSpeed = state.groundSpeed ?? (grounded ? Math.hypot(vx, vz) : 0);
    const bankIn = state.bank ?? 0;
    const energy = state.energy ?? 100;
    const updraft = state.updraft ?? 0;
    const groundY = state.groundY ?? y;
    const altitude = state.altitude ?? Math.max(0, y - groundY);

    group.position.set(x - ox, y, z - oz);
    group.rotation.y = yaw;

    /* --- Controller + pose ------------------------------------ */
    animState.grounded = grounded;
    animState.flying = flying;
    animState.speed = speed;
    animState.groundSpeed = groundSpeed;
    animState.vy = vy;
    animState.energy = energy;
    animState.updraft = updraft;
    animState.bank = bankIn;
    animState.altitude = altitude;
    animState.lastLanding = state.lastLanding ?? 0;
    animState.diving = state.diving ?? false;
    animState.soulInteraction = state.soulInteraction ?? 0;
    anim.update(animState, dt);

    const wIdle = anim.w('idle'), wWalk = anim.w('walk'), wRun = anim.w('run');
    const wGlide = anim.w('glide'), wDive = anim.w('dive'), wFall = anim.w('freefall');

    /* Body bob / breathing / landing squash. */
    const step = Math.abs(Math.sin(anim.phase));
    const bobTarget = grounded ? step * (0.05 * wWalk + 0.075 * wRun) : 0;
    smoothBob = damp(smoothBob, bobTarget, 12, dt);
    const breathe = Math.sin(time * 1.7) * 0.012 * wIdle;
    const squash = -anim.landing * 0.1;
    body.position.y = smoothBob + breathe + squash;

    /* Whole-body banking roll (glider leans into turns). */
    smoothBank = damp(smoothBank, clamp(bankIn, -0.5, 0.5) * 0.55, 6, dt);
    body.rotation.z = smoothBank;

    /* Blend clips into bone rotations. */
    ctx.phase = anim.phase;
    ctx.time = time;
    ctx.speedNorm = clamp(speed / 12, 0, 1.25);
    ctx.bank = bankIn;
    blendPose(anim, ctx, poseBuf);
    for (let i = 0; i < BONE_COUNT; i++) {
      rig.list[i].rotation.set(poseBuf[i * 3], poseBuf[i * 3 + 1], poseBuf[i * 3 + 2]);
    }
    // Hood sway in the wind (identity from the pose, add a gentle drift).
    rig.bones.hood.rotation.z += Math.sin(time * 0.6) * 0.045 * (0.4 + shared.uWind.value * 0.3);

    group.updateMatrixWorld(true);

    /* --- Foot IK (plant feet on uneven terrain) --------------- */
    const groundBlend = clamp(wIdle + wWalk + wRun, 0, 1);
    if (groundBlend > 0.02) {
      for (const side of [-1, 1]) {
        const foot = rig.bones[side < 0 ? 'footL' : 'footR'];
        foot.getWorldPosition(footWorld);
        const gy = (typeof state.terrainHeightAt === 'function')
          ? state.terrainHeightAt(footWorld.x, footWorld.z)
          : groundY;
        footTarget.set(footWorld.x, gy + 0.015, footWorld.z);
        footIK(side, groundBlend);
      }
    }

    /* --- Cloth environment ------------------------------------ */
    velocity.set(vx, vy, vz);
    if (hasPrevVel && dt > 1e-4) acceleration.copy(velocity).sub(prevVel).divideScalar(dt);
    else acceleration.set(0, 0, 0);
    prevVel.copy(velocity);
    hasPrevVel = true;

    bodyQ.setFromRotationMatrix(body.matrixWorld);
    invBodyQ.copy(bodyQ).invert();
    body.getWorldPosition(bodyPos);

    // Cloak anchors: interpolate the cape top row across the three bones.
    rig.bones.capeL.getWorldPosition(anchorWorld);
    anchorL.copy(anchorWorld).sub(bodyPos).applyQuaternion(invBodyQ);
    rig.bones.capeTop.getWorldPosition(anchorWorld);
    anchorT.copy(anchorWorld).sub(bodyPos).applyQuaternion(invBodyQ);
    rig.bones.capeR.getWorldPosition(anchorWorld);
    anchorR.copy(anchorWorld).sub(bodyPos).applyQuaternion(invBodyQ);
    for (let c = 0; c < CAPE_COLS; c++) {
      const t = c / (CAPE_COLS - 1);
      if (t < 0.5) { anchorA.copy(anchorL).lerp(anchorT, t * 2); }
      else { anchorA.copy(anchorT).lerp(anchorR, (t - 0.5) * 2); }
      anchors[c * 3] = anchorA.x;
      anchors[c * 3 + 1] = anchorA.y;
      anchors[c * 3 + 2] = anchorA.z;
    }

    const speedNorm = ctx.speedNorm;
    const clothLift = flying
      ? (wGlide * speedNorm * 4.0 + wFall * 1.5 + wDive * 1.0)
      : (wFall * 1.5);
    const clothTurb = 0.25 + speedNorm * 0.5 + (flying ? 0.5 : 0) + updraft * 0.6;
    const clothFlutter = grounded ? (wWalk * 1.5 + wRun * 2.5) : 0.5;

    envCape.time = time;
    envCape.dt = dt;
    envCape.lift = clothLift;
    envCape.turbulence = clothTurb;
    envCape.flutter = clothFlutter;
    envCape.windMag = shared.uWind.value * 3.0;
    envCape.pressure = 0.55 + speedNorm * 0.25;
    cape.update(dt, envCape);

    envHem.time = time;
    envHem.dt = dt;
    envHem.lift = clothLift * 0.4;
    envHem.turbulence = clothTurb * 0.7;
    envHem.flutter = clothFlutter * 0.6;
    envHem.windMag = shared.uWind.value * 3.0;
    hem.update(dt, envHem);

    /* --- Ember lantern ---------------------------------------- */
    ember.rotation.y = time * 1.1;
    ember.position.y = Math.sin(time * 2.2) * 0.02;
    glow.position.y = ember.position.y;
    const pulse = 0.9 + 0.1 * Math.sin(time * 2.7);
    glow.scale.set(0.66 * pulse, 0.66 * pulse, 1);

    /* --- Contact shadow --------------------------------------- */
    const alt = Math.max(0, y - groundY);
    const shadowAlpha = 0.36 * (1 - smoothstep(0, 13, alt));
    shadow.material.opacity = shadowAlpha;
    shadow.visible = shadowAlpha > 0.01;
    if (shadow.visible) {
      const spread = 1 + Math.min(2.2, alt * 0.075);
      shadow.position.set(x - ox, groundY + 0.06, z - oz);
      shadow.scale.set(spread, spread, 1);
    }
  }

  return { group, body, cape: cape.mesh, shadow, update };
}
