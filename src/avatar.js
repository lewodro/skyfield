import * as THREE from 'three';
import { createCharacter } from './character-model.js';

/*
 * The traveller: a rigged, skinned KayKit character (CC0) with skeletal
 * animation for grounded movement, procedural flight posing, and a soft
 * contact shadow. This replaces the earlier procedural primitive rig.
 *
 * Contract (unchanged for game.js): createAvatar(scene, shared) -> an object
 * with an `update(state, dt)` method. Everything else is internal.
 */
export function createAvatar(scene, shared) {
  const group = new THREE.Group();
  group.name = 'traveller';
  scene.add(group);

  const controller = createCharacter(scene, shared, group);

  return {
    group,
    get body() { return controller.group; },
    get cape() { return controller.cape; },
    get shadow() { return controller.shadow; },
    update: (state, dt) => controller.update(state, dt)
  };
}
