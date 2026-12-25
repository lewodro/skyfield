import * as THREE from 'three';
import { clamp, smoothstep } from './noise.js';
import { CharacterStateMachine, damp } from './character.js';
import { createClothCape, createClothHem } from './cloth.js';

/*
 * The traveller: a refined hooded figure with an articulated skeleton and a
 * real animation state machine.
 *
 * Skeleton (in body-local space, feet at y = 0, forward = +Z):
 *   body
 *     hips                 (y ~ 0.92)  -> legs, chest, robe
 *       chest              (upper body, counter-rotates) -> arms, head, scarf, ember
 *       legL / legR        (hip -> knee -> ankle -> boot)
 *       robe               (skirt, sways)
 *     hem                  (cloth-simulated robe hem, around the legs)
 *     cape                 (cloth-simulated cape, pinned to the shoulders)
 *
 * The body group is positioned at (x - origin.x, y, z - origin.z) and yawed by
 * the group. All limb angles are blended from the CharacterStateMachine
 * weights, which are already cross-faded, so nothing ever snaps.
 */

const TWO_PI = Math.PI * 2;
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
  group.add(body);

  /* --------------------------------------------------------------- */
  /* Materials                                                        */
  /* --------------------------------------------------------------- */

  const robeMat = new THREE.MeshLambertMaterial({ color: lin(0.72, 0.62, 0.48), side: THREE.DoubleSide });
  const tunicMat = new THREE.MeshLambertMaterial({ color: lin(0.10, 0.21, 0.30), side: THREE.DoubleSide });
  const hoodMat = new THREE.MeshLambertMaterial({ color: lin(0.12, 0.16, 0.36), side: THREE.DoubleSide });
  const skinMat = new THREE.MeshLambertMaterial({ color: lin(0.86, 0.68, 0.52) });
  const scarfMat = new THREE.MeshLambertMaterial({ color: lin(0.74, 0.22, 0.30) });
  const bootMat = new THREE.MeshLambertMaterial({ color: lin(0.10, 0.075, 0.06) });
  const goldMat = new THREE.MeshLambertMaterial({ color: lin(0.95, 0.68, 0.28), emissive: lin(0.16, 0.08, 0.01) });
  const beltMat = new THREE.MeshLambertMaterial({ color: lin(0.22, 0.14, 0.09) });

  /* --------------------------------------------------------------- */
  /* Skeleton                                                         */
  /* --------------------------------------------------------------- */

  const HIPS_Y = 0.92;

  const hips = new THREE.Group();
  hips.position.y = HIPS_Y;
  body.add(hips);

  const chest = new THREE.Group();
  hips.add(chest);

  // Torso / tunic (upper body).
  const tunic = new THREE.Mesh(new THREE.CylinderGeometry(0.145, 0.20, 0.46, 12, 1, true), tunicMat);
  tunic.position.y = 0.21;
  chest.add(tunic);

  // Robe skirt (sits on the hips, sways).
  const robe = new THREE.Mesh(new THREE.CylinderGeometry(0.20, 0.33, 0.50, 14, 1, true), robeMat);
  robe.position.y = -0.22;
  hips.add(robe);

  // Belt with a gold buckle.
  const belt = new THREE.Mesh(new THREE.TorusGeometry(0.205, 0.02, 6, 18), beltMat);
  belt.rotation.x = Math.PI / 2;
  belt.position.y = 0.03;
  hips.add(belt);
  const buckle = new THREE.Mesh(new THREE.BoxGeometry(0.05, 0.05, 0.03), goldMat);
  buckle.position.set(0, 0.04, 0.205);
  hips.add(buckle);

  // Head + hood (counter-rotates to stay level).
  const headGroup = new THREE.Group();
  headGroup.position.y = 0.54;
  chest.add(headGroup);
  const head = new THREE.Mesh(new THREE.SphereGeometry(0.115, 14, 12), skinMat);
  head.position.y = 0.07;
  headGroup.add(head);
  const hood = new THREE.Mesh(new THREE.SphereGeometry(0.155, 14, 10, 0, Math.PI * 2, 0, Math.PI * 0.66), hoodMat);
  hood.position.set(0, 0.085, -0.01);
  hood.rotation.x = -0.28;
  headGroup.add(hood);
  const hoodBack = new THREE.Mesh(new THREE.ConeGeometry(0.13, 0.32, 10, 1, true), hoodMat);
  hoodBack.position.set(0, 0.04, -0.11);
  hoodBack.rotation.x = -0.5;
  headGroup.add(hoodBack);

  // Scarf collar.
  const scarf = new THREE.Mesh(new THREE.TorusGeometry(0.16, 0.05, 8, 18), scarfMat);
  scarf.rotation.x = Math.PI / 2;
  scarf.position.y = 0.49;
  chest.add(scarf);

  // Arms: shoulder -> upper -> elbow -> forearm -> hand.
  const arms = [];
  for (const side of [-1, 1]) {
    const shoulder = new THREE.Group();
    shoulder.position.set(side * 0.21, 0.42, 0);
    const upper = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.05, 0.30, 8), tunicMat);
    upper.position.y = -0.15;
    shoulder.add(upper);
    const elbow = new THREE.Group();
    elbow.position.y = -0.30;
    shoulder.add(elbow);
    const fore = new THREE.Mesh(new THREE.CylinderGeometry(0.03, 0.038, 0.26, 8), tunicMat);
    fore.position.y = -0.13;
    elbow.add(fore);
    const hand = new THREE.Mesh(new THREE.SphereGeometry(0.05, 8, 6), skinMat);
    hand.position.y = -0.30;
    elbow.add(hand);
    chest.add(shoulder);
    arms.push({ shoulder, elbow, side });
  }

  // Legs: hip -> thigh -> knee -> shin -> ankle -> boot.
  const legs = [];
  for (const side of [-1, 1]) {
    const hip = new THREE.Group();
    hip.position.set(side * 0.11, 0, 0);
    const thigh = new THREE.Mesh(new THREE.CylinderGeometry(0.062, 0.05, 0.42, 8), robeMat);
    thigh.position.y = -0.21;
    hip.add(thigh);
    const knee = new THREE.Group();
    knee.position.y = -0.42;
    hip.add(knee);
    const shin = new THREE.Mesh(new THREE.CylinderGeometry(0.042, 0.046, 0.36, 8), robeMat);
    shin.position.y = -0.18;
    knee.add(shin);
    const ankle = new THREE.Group();
    ankle.position.y = -0.36;
    knee.add(ankle);
    const boot = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.055, 0.16, 7), bootMat);
    boot.position.y = -0.06;
    ankle.add(boot);
    const toe = new THREE.Mesh(new THREE.BoxGeometry(0.075, 0.05, 0.14), bootMat);
    toe.position.set(0, -0.13, 0.06);
    ankle.add(toe);
    hips.add(hip);
    legs.push({ hip, knee, ankle, side });
  }

  // Back lantern (the warm ember).
  const ember = new THREE.Mesh(new THREE.OctahedronGeometry(0.05, 0), new THREE.MeshBasicMaterial({ color: lin(2.4, 1.55, 0.62) }));
  ember.position.set(0, 0.28, -0.24);
  chest.add(ember);

  const glow = new THREE.Sprite(new THREE.SpriteMaterial({
    map: makeGlowTexture(),
    color: lin(1.0, 0.72, 0.38),
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false
  }));
  glow.scale.set(0.66, 0.66, 1);
  glow.position.set(0, 0.28, -0.26);
  chest.add(glow);

  /* --------------------------------------------------------------- */
  /* Cloth (cape + robe hem)                                          */
  /* --------------------------------------------------------------- */

  const cape = createClothCape(shared);
  body.add(cape.mesh);
  const hem = createClothHem(shared);
  body.add(hem.mesh);

  /* --------------------------------------------------------------- */
  /* Soft contact shadow                                              */
  /* --------------------------------------------------------------- */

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

  /* --------------------------------------------------------------- */
  /* Animation state                                                  */
  /* --------------------------------------------------------------- */

  const sm = new CharacterStateMachine();

  // Continuous, frame-rate independent smoothing.
  let smoothLean = 0;
  let smoothBank = 0;
  let smoothBob = 0;
  let prevVel = new THREE.Vector3();
  const velocity = new THREE.Vector3();
  const acceleration = new THREE.Vector3();
  const bodyQ = new THREE.Quaternion();
  const ambientWind = new THREE.Vector3();
  let hasPrevVel = false;

  /* --------------------------------------------------------------- */
  /* Update                                                           */
  /* --------------------------------------------------------------- */

  function update(state, dt) {
    dt = clamp(dt, 0, 0.05);
    const time = state.time ?? 0;
    const ox = state.origin?.x ?? 0;
    const oz = state.origin?.z ?? 0;

    const x = state.x ?? 0;
    const y = state.y ?? 0;
    const z = state.z ?? 0;
    const vx = state.vx ?? 0;
    const vy = state.vy ?? 0;
    const vz = state.vz ?? 0;
    const yaw = state.yaw ?? 0;
    const flying = !!state.flying;
    const grounded = !!state.grounded;
    const speed = state.speed ?? Math.hypot(vx, vy, vz);
    const groundSpeed = state.groundSpeed ?? (grounded ? Math.hypot(vx, vz) : 0);
    const walkPhase = state.walkPhase ?? 0;
    const bankIn = state.bank ?? 0;
    const energy = state.energy ?? 100;
    const updraft = state.updraft ?? 0;

    group.position.set(x - ox, y, z - oz);
    group.rotation.y = yaw;

    // Advance the state machine (its weights are already cross-faded).
    sm.update({ grounded, flying, speed, groundSpeed, vy, energy, updraft, lastLanding: state.lastLanding }, dt);
    const w = sm.weights;
    const land = sm.land;
    const impact = sm.impact;

    const wGround = w.idle + w.walk + w.run;
    const airborne = 1 - wGround;
    const walkAmt = w.walk + w.run;
    const speedNorm = clamp(speed / 12, 0, 1.25);

    /* --- Body lean (weighted across states) ---------------------- */
    const targetLean =
      w.idle * 0.0 +
      w.walk * 0.07 +
      w.run * 0.22 +
      w.jump * (-0.18) +
      w.fall * 0.12 +
      w.glide * clamp(speedNorm * 0.30 + 0.06, 0, 0.55) +
      w.climb * (-0.30) +
      w.dive * 0.95 +
      w.stall * 0.16;

    smoothLean = damp(smoothLean, targetLean, 6.0, dt);
    smoothBank = damp(smoothBank, clamp(bankIn, -0.5, 0.5), 5.0, dt);
    body.rotation.x = smoothLean;
    body.rotation.z = smoothBank;

    /* --- Bob / breathing / landing squash ------------------------- */
    const step = Math.abs(Math.sin(walkPhase));
    const bobTarget = grounded ? step * (0.05 * w.walk + 0.075 * w.run) : 0;
    smoothBob = damp(smoothBob, bobTarget, 12.0, dt);
    const breathe = Math.sin(time * 1.7) * 0.012 * w.idle;
    const squash = -land * 0.12 - impact * 0.03;
    body.position.y = smoothBob + breathe + squash;

    /* --- Hip sway + chest counter-rotation ------------------------ */
    const swayX = Math.sin(walkPhase) * 0.035 * walkAmt + Math.sin(walkPhase * 0.5) * 0.012 * walkAmt;
    hips.position.x = swayX + w.glide * 0.02;
    hips.rotation.z = Math.sin(walkPhase) * 0.05 * walkAmt + smoothBank * 0.15;
    chest.rotation.y = damp(chest.rotation.y, -Math.sin(walkPhase) * 0.10 * walkAmt + bankIn * 0.2, 6.0, dt);
    chest.rotation.x = damp(chest.rotation.x, w.run * 0.10 - smoothLean * 0.35, 6.0, dt);

    /* --- Head stays level, counter to body lean -------------------- */
    headGroup.rotation.x = damp(headGroup.rotation.x, -smoothLean * 0.55 + w.run * 0.04, 6.0, dt);
    headGroup.rotation.z = damp(headGroup.rotation.z, -smoothBank * 0.5, 6.0, dt);
    headGroup.rotation.y = damp(headGroup.rotation.y, Math.sin(walkPhase) * 0.06 * walkAmt, 5.0, dt);

    /* --- Legs ------------------------------------------------------ */
    for (const { hip, knee, ankle, side } of legs) {
      const ph = ((walkPhase / TWO_PI) + (side > 0 ? 0 : 0.5)) % 1;
      const lift = Math.sin(Math.PI * (ph < 0.5 ? ph * 2 : 0));
      const hipPitch = Math.sin(TWO_PI * ph) * 0.5 + Math.sin(4 * Math.PI * ph) * 0.12;
      const kneeBend = 0.10 + lift * 0.8;
      const anklePitch = lift * 0.25;

      const airLegX =
        w.glide * 0.35 + w.dive * 0.6 + w.climb * 0.2 +
        w.jump * 0.4 + w.fall * 0.25 + w.stall * 0.3;
      const airKnee =
        w.dive * 0.6 + w.climb * 0.35 + w.glide * 0.3 +
        w.stall * 0.3 + w.jump * 0.5 + w.fall * 0.35;
      const legSpread = w.glide * 0.12 + w.dive * 0.05;

      hip.rotation.x = -hipPitch * walkAmt * (1 - airborne) + airLegX;
      hip.rotation.z = side * legSpread;
      knee.rotation.x = kneeBend * walkAmt * (1 - airborne) + airKnee + w.idle * 0.04;
      ankle.rotation.x = -anklePitch * walkAmt * (1 - airborne) - (w.glide * 0.2 + w.dive * 0.3);
      ankle.position.y = walkAmt * lift * 0.07 * (1 - airborne);
    }

    /* --- Arms ------------------------------------------------------ */
    for (const { shoulder, elbow, side } of arms) {
      const aph = ((walkPhase / TWO_PI) + (side > 0 ? 0.5 : 0)) % 1;
      const armSwing = Math.sin(TWO_PI * aph) * 0.8;
      const elbowBend = 0.35 + Math.max(0, Math.sin(TWO_PI * aph + 0.5)) * 0.35;

      const airArmX =
        w.glide * (-0.35) + w.dive * 0.6 + w.climb * (-2.6) +
        w.jump * (-1.3) + w.fall * (-0.7) + w.stall * (-0.2);
      const airArmZ = side * (
        -(w.glide * (1.15 + speedNorm * 0.3) + w.stall * 0.75 + w.fall * 0.55 + w.jump * 0.4) +
        w.climb * 0.35 + w.dive * 0.2
      );
      const airElbow =
        w.dive * 0.7 + w.climb * 0.35 + w.glide * 0.3 +
        w.stall * 0.6 + w.jump * 0.6 + w.fall * 0.5;

      shoulder.rotation.x = -armSwing * walkAmt * (1 - airborne) + airArmX;
      shoulder.rotation.z = side * (-0.06) * wGround + airArmZ;
      elbow.rotation.x = elbowBend * walkAmt * (1 - airborne) + airElbow + w.idle * 0.12;
    }

    /* --- Ember lantern -------------------------------------------- */
    ember.rotation.y = time * 1.1;
    ember.position.y = 0.28 + Math.sin(time * 2.2) * 0.02;
    glow.position.y = ember.position.y;
    const pulse = 0.9 + 0.1 * Math.sin(time * 2.7);
    glow.scale.set(0.66 * pulse, 0.66 * pulse, 1);

    /* --- Cloth ---------------------------------------------------- */
    velocity.set(vx, vy, vz);
    if (hasPrevVel && dt > 1e-4) {
      acceleration.copy(velocity).sub(prevVel).divideScalar(dt);
    } else {
      acceleration.set(0, 0, 0);
    }
    prevVel.copy(velocity);
    hasPrevVel = true;

    group.updateMatrixWorld(true);
    bodyQ.setFromRotationMatrix(body.matrixWorld);

    // Modulate cloth response by state.
    const clothLift = flying
      ? (w.glide * speedNorm * 4.0 + w.fall * 1.5 + w.dive * 1.0)
      : (w.jump * 1.5 + w.fall * 1.5);
    const clothTurb = 0.25 + speedNorm * 0.5 + (flying ? 0.5 : 0) + updraft * 0.6;
    const clothFlutter = grounded ? (w.walk * 1.5 + w.run * 2.5) : 0.5;
    const windSpeed = shared.uWind.value;
    ambientWind.set(Math.sin(time * 0.3) * 0.6 + windSpeed * 0.5, 0, Math.cos(time * 0.23) * 0.4);

    const env = {
      time,
      dt,
      bodyQuat: bodyQ,
      velocity,
      acceleration,
      drag: 1.8,
      lift: clothLift,
      turbulence: clothTurb,
      flutter: clothFlutter,
      wind: ambientWind
    };
    cape.update(dt, env);
    hem.update(dt, { ...env, drag: 2.5, lift: clothLift * 0.4, turbulence: clothTurb * 0.7, flutter: clothFlutter * 0.6 });

    /* --- Contact shadow ------------------------------------------- */
    const altitude = Math.max(0, y - (state.groundY ?? y));
    const shadowAlpha = 0.36 * (1 - smoothstep(0, 13, altitude));
    shadow.material.opacity = shadowAlpha;
    shadow.visible = shadowAlpha > 0.01;
    if (shadow.visible) {
      const spread = 1 + Math.min(2.2, altitude * 0.075);
      shadow.position.set(x - ox, (state.groundY ?? y) + 0.06, z - oz);
      shadow.scale.set(spread, spread, 1);
    }
  }

  return { group, body, cape: cape.mesh, shadow, update };
}
