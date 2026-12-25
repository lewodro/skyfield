import * as THREE from 'three';

/*
 * Uniform objects shared by every material. Mood transitions write here once
 * per frame; individual materials just reference the same objects.
 */
export const shared = {
  uTime: { value: 0 },
  uSunDir: { value: new THREE.Vector3(0.30, 0.20, 0.93).normalize() },
  uSunColor: { value: new THREE.Color(1.0, 0.56, 0.22) },
  uSunIntensity: { value: 2.7 },
  uZenith: { value: new THREE.Color(0.28, 0.44, 0.64) },
  uMid: { value: new THREE.Color(0.62, 0.6, 0.58) },
  uHorizon: { value: new THREE.Color(1.0, 0.8, 0.52) },
  uFogColor: { value: new THREE.Color(1.0, 0.77, 0.5) },
  uFogDensity: { value: 0.0019 },
  uAmbient: { value: 1.0 },
  uAmbientColor: { value: new THREE.Color(0.6, 0.62, 0.62) },
  uGroundColor: { value: new THREE.Color(0.1, 0.17, 0.13) },
  uCloudLit: { value: new THREE.Color(1.0, 0.84, 0.62) },
  uCloudShade: { value: new THREE.Color(0.44, 0.4, 0.58) },
  uCloudCover: { value: 0 },
  uStars: { value: 0 },
  uWind: { value: 1.0 },
  uWindDir: { value: new THREE.Vector2(0.86, 0.32) },
  uFlash: { value: 0 },
  uOrigin: { value: new THREE.Vector2() }
};

export function applyMood(mood) {
  shared.uSunDir.value.set(mood.sunDir[0], mood.sunDir[1], mood.sunDir[2]).normalize();
  shared.uSunColor.value.setRGB(mood.sunColor[0], mood.sunColor[1], mood.sunColor[2]);
  shared.uSunIntensity.value = mood.sunIntensity;
  shared.uZenith.value.setRGB(mood.zenith[0], mood.zenith[1], mood.zenith[2]);
  shared.uMid.value.setRGB(mood.mid[0], mood.mid[1], mood.mid[2]);
  shared.uHorizon.value.setRGB(mood.horizon[0], mood.horizon[1], mood.horizon[2]);
  shared.uFogColor.value.setRGB(mood.fogColor[0], mood.fogColor[1], mood.fogColor[2]);
  shared.uFogDensity.value = mood.fogDensity;
  shared.uAmbient.value = mood.ambient;
  shared.uAmbientColor.value.setRGB(mood.ambientColor[0], mood.ambientColor[1], mood.ambientColor[2]);
  shared.uGroundColor.value.setRGB(mood.groundColor[0], mood.groundColor[1], mood.groundColor[2]);
  shared.uCloudLit.value.setRGB(mood.cloudLit[0], mood.cloudLit[1], mood.cloudLit[2]);
  shared.uCloudShade.value.setRGB(mood.cloudShade[0], mood.cloudShade[1], mood.cloudShade[2]);
  shared.uCloudCover.value = mood.cloudCover;
  shared.uStars.value = mood.stars;
  shared.uWind.value = mood.wind;
  shared.mood = mood;
}
