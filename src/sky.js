import * as THREE from 'three';
import { FOG_GLSL, NOISE_GLSL } from './glsl.js';
import { mulberry32 } from './noise.js';
import { shared } from './shared.js';

/*
 * Sky dome, stars and the layered cloud sea that fills the valleys.
 * The dome and stars follow the camera; clouds are anchored in world space.
 */
export function createSky(scene) {
  const group = new THREE.Group();
  group.name = 'sky';
  scene.add(group);

  const skyMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uTime: shared.uTime,
      uSunDir: shared.uSunDir,
      uSunColor: shared.uSunColor,
      uSunIntensity: shared.uSunIntensity,
      uZenith: shared.uZenith,
      uMid: shared.uMid,
      uHorizon: shared.uHorizon,
      uFogColor: shared.uFogColor,
      uCloudLit: shared.uCloudLit,
      uCloudShade: shared.uCloudShade,
      uCloudCover: shared.uCloudCover,
      uWind: shared.uWind,
      uFlash: shared.uFlash,
      uSkyClouds: { value: 1 }
    },
    vertexShader: /* glsl */ `
      varying vec3 vDir;
      void main() {
        vDir = position;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vDir;
      uniform float uTime, uSunIntensity, uWind, uCloudCover, uSkyClouds, uFlash;
      uniform vec3 uSunDir, uSunColor, uZenith, uMid, uHorizon, uFogColor, uCloudLit, uCloudShade;
      ${NOISE_GLSL}
      void main() {
        vec3 dir = normalize(vDir);
        float e = dir.y;

        vec3 col = mix(uHorizon, uMid, smoothstep(-0.03, 0.11, e));
        col = mix(col, uZenith, smoothstep(0.02, 0.24, e));
        col = mix(uFogColor, col, smoothstep(-0.14, 0.012, e));

        float sd = max(dot(dir, uSunDir), 0.0);
        col += uSunColor * pow(sd, 4.0) * 0.16 * (1.0 - smoothstep(-0.05, 0.50, e));
        col += uSunColor * pow(sd, 18.0) * 0.42;
        col += mix(uSunColor, vec3(1.0, 0.90, 0.72), 0.4) * pow(sd, 90.0) * 1.3;
        float haze = smoothstep(0.18, -0.02, e) * (0.22 + 0.18 * sd);
        col = mix(col, mix(uFogColor, uHorizon, 0.45), haze);

        if (e > 0.004 && uSkyClouds > 0.5) {
          vec2 p = dir.xz / (e + 0.16) * 0.92 + vec2(uTime * 0.007, uTime * 0.0028) * uWind;
          float f = fbm(p * 1.3);
          float g = fbm(p * 3.2 + 7.1);
          float cover = smoothstep(0.47 + uCloudCover, 0.72 + uCloudCover * 0.55, f * 0.8 + g * 0.2);
          float lit = smoothstep(0.30, 0.84, f + sd * 0.20);
          vec3 ccol = mix(uCloudShade, uCloudLit, lit);
          ccol += uSunColor * pow(sd, 7.0) * 0.38;
          ccol = mix(ccol, uHorizon, smoothstep(0.0, 0.10, 0.10 - e) * 0.5);
          float fade = smoothstep(0.004, 0.11, e);
          col = mix(col, ccol, cover * fade * 0.86);
        }

        col += vec3(0.5, 0.58, 0.78) * uFlash * 0.5;
        float disc = smoothstep(0.99964, 0.99988, sd);
        col += uSunColor * disc * uSunIntensity * 13.0;
        gl_FragColor = vec4(col, 1.0);
      }
    `,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    fog: false
  });
  const skyMesh = new THREE.Mesh(new THREE.SphereGeometry(2600, 40, 20), skyMaterial);
  skyMesh.frustumCulled = false;
  skyMesh.renderOrder = -100;
  group.add(skyMesh);

  /* Stars fade in for dawn/dusk/night. */
  const starCount = 900;
  const starPositions = new Float32Array(starCount * 3);
  const starColors = new Float32Array(starCount * 3);
  const random = mulberry32(90210);
  for (let i = 0; i < starCount; i++) {
    const theta = random() * Math.PI * 2;
    const y = 0.06 + random() * 0.94;
    const radius = Math.sqrt(Math.max(0, 1 - y * y));
    const r = 2350;
    starPositions[i * 3] = Math.cos(theta) * radius * r;
    starPositions[i * 3 + 1] = y * r;
    starPositions[i * 3 + 2] = Math.sin(theta) * radius * r;
    const warm = random();
    const brightness = 0.45 + random() * 0.55;
    starColors[i * 3] = brightness * (0.85 + warm * 0.15);
    starColors[i * 3 + 1] = brightness * (0.88 + warm * 0.05);
    starColors[i * 3 + 2] = brightness * (1.0 - warm * 0.18);
  }
  const starGeometry = new THREE.BufferGeometry();
  starGeometry.setAttribute('position', new THREE.BufferAttribute(starPositions, 3));
  starGeometry.setAttribute('color', new THREE.BufferAttribute(starColors, 3));
  const starMaterial = new THREE.PointsMaterial({
    size: 2.1,
    sizeAttenuation: false,
    vertexColors: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    fog: false
  });
  const stars = new THREE.Points(starGeometry, starMaterial);
  stars.frustumCulled = false;
  stars.renderOrder = -90;
  group.add(stars);

  /* Cloud sea: three stacked sheets with different scales and drift. */
  const cloudLayers = [];
  const layerSpecs = [
    { y: 27, opacity: 0.86, phase: 0.0, density: 1.0 },
    { y: 20, opacity: 0.62, phase: 41.3, density: 0.94 },
    { y: 13, opacity: 0.42, phase: 93.7, density: 0.86 }
  ];
  const cloudGeometry = new THREE.PlaneGeometry(5200, 5200, 1, 1).rotateX(-Math.PI / 2);
  for (const spec of layerSpecs) {
    const uniforms = {
      uTime: shared.uTime,
      uWind: shared.uWind,
      uCenter: { value: new THREE.Vector2() },
      uPhase: { value: spec.phase },
      uOpacity: { value: spec.opacity },
      uDensity: { value: spec.density },
      uSunDir: shared.uSunDir,
      uSunColor: shared.uSunColor,
      uCloudLit: shared.uCloudLit,
      uCloudShade: shared.uCloudShade,
      uFogColor: shared.uFogColor,
      uFogDensity: shared.uFogDensity,
      uFlash: shared.uFlash
    };
    const material = new THREE.ShaderMaterial({
      uniforms,
      vertexShader: /* glsl */ `
        uniform vec2 uCenter;
        varying vec2 vWorld;
        varying vec3 vView;
        void main() {
          vec4 world = modelMatrix * vec4(position, 1.0);
          vWorld = uCenter + position.xz;
          vView = world.xyz - cameraPosition;
          gl_Position = projectionMatrix * viewMatrix * world;
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec2 vWorld;
        varying vec3 vView;
        uniform float uTime, uWind, uOpacity, uDensity, uPhase, uFlash;
        uniform vec3 uSunDir, uSunColor, uCloudLit, uCloudShade;
        ${NOISE_GLSL}
        ${FOG_GLSL}
        void main() {
          vec2 p = vWorld + vec2(uPhase * 3.17, uPhase);
          float drift = uTime * 0.010 * uWind;
          float n = fbm(p * 0.0032 + vec2(drift, drift * 0.35));
          float n2 = fbm(p * 0.0105 - vec2(drift * 1.6, -drift * 0.6) + 13.0);
          float f = n * 0.74 + n2 * 0.26;
          float density = smoothstep(0.34, 0.57, f + (uDensity - 1.0) * 0.25);
          float dist = length(vView);
          float fade = 1.0 - smoothstep(650.0, 2100.0, dist);
          float alpha = density * uOpacity * fade;
          vec3 col = mix(uCloudShade, uCloudLit, smoothstep(0.22, 0.84, f + n2 * 0.12));
          vec3 viewDir = normalize(vView);
          float toward = pow(max(dot(viewDir, uSunDir), 0.0), 6.0);
          col += uSunColor * toward * 0.28;
          col += vec3(0.55, 0.64, 0.88) * uFlash * 1.15;
          float fog = skyfieldFog(dist * 0.55);
          alpha *= 1.0 - fog * 0.82;
          col = mix(col, uFogColor, fog * 0.42);
          if (alpha < 0.003) discard;
          gl_FragColor = vec4(col, alpha);
        }
      `,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      side: THREE.DoubleSide,
      fog: false
    });
    const mesh = new THREE.Mesh(cloudGeometry, material);
    mesh.frustumCulled = false;
    mesh.renderOrder = 20;
    mesh.position.y = spec.y;
    group.add(mesh);
    cloudLayers.push({ mesh, uniforms, y: spec.y });
  }

  function update(camera) {
    skyMesh.position.copy(camera.position);
    stars.position.copy(camera.position);
    starMaterial.opacity = Math.min(1, shared.uStars.value * 1.15);
    stars.visible = starMaterial.opacity > 0.01;
    const cx = camera.position.x;
    const cz = camera.position.z;
    for (const layer of cloudLayers) {
      layer.mesh.position.x = cx;
      layer.mesh.position.z = cz;
      layer.mesh.position.y = layer.y;
      layer.uniforms.uCenter.value.set(cx, cz);
    }
  }

  function setClouds(count) {
    for (let i = 0; i < cloudLayers.length; i++) {
      cloudLayers[i].mesh.visible = i < count;
    }
  }

  /* Diagnostic quality skips the procedural sky clouds to stay light on software GL. */
  function setDetail(on) {
    skyMaterial.uniforms.uSkyClouds.value = on ? 1 : 0;
  }

  /* Distant island silhouettes sit on the horizon so flight has depth. They
   * follow the camera in XZ and stay fogged, never competing with the near field. */
  const islandCount = 8;
  const islandMeshes = [];
  const islandRandom = mulberry32(7719);
  const islandMaterial = new THREE.ShaderMaterial({
    uniforms: {
      uFogColor: shared.uFogColor,
      uFogDensity: shared.uFogDensity,
      uHorizon: shared.uHorizon,
      uSunDir: shared.uSunDir,
      uSunColor: shared.uSunColor,
      uAmbientColor: shared.uAmbientColor,
      uAmbient: shared.uAmbient
    },
    vertexShader: /* glsl */ `
      varying vec3 vView;
      varying vec3 vNormal;
      void main() {
        vec4 world = modelMatrix * vec4(position, 1.0);
        vView = world.xyz - cameraPosition;
        vNormal = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * world;
      }
    `,
    fragmentShader: /* glsl */ `
      precision highp float;
      varying vec3 vView;
      varying vec3 vNormal;
      uniform vec3 uFogColor, uHorizon, uSunDir, uSunColor, uAmbientColor;
      uniform float uFogDensity, uAmbient;
      ${FOG_GLSL}
      void main() {
        float dist = length(vView);
        vec3 n = normalize(vNormal);
        float diff = max(dot(n, uSunDir), 0.0);
        vec3 land = mix(uHorizon, uAmbientColor, 0.35) * (uAmbient * 0.42 + diff * 0.28);
        float fog = clamp(skyfieldFog(dist * 0.42) + 0.28, 0.0, 1.0);
        gl_FragColor = vec4(mix(land, uFogColor, fog), 1.0);
      }
    `,
    fog: false
  });
  for (let i = 0; i < islandCount; i++) {
    const angle = (i / islandCount) * Math.PI * 2 + islandRandom() * 0.4;
    const radius = 980 + islandRandom() * 420;
    const width = 90 + islandRandom() * 140;
    const height = 28 + islandRandom() * 46;
    const geo = new THREE.ConeGeometry(width * 0.5, height, 7, 1);
    geo.translate(0, height * 0.28, 0);
    const mesh = new THREE.Mesh(geo, islandMaterial);
    mesh.frustumCulled = false;
    mesh.renderOrder = -40;
    mesh.userData.angle = angle;
    mesh.userData.radius = radius;
    mesh.userData.baseY = 8 + islandRandom() * 18;
    group.add(mesh);
    islandMeshes.push(mesh);
  }

  function setIslands(qualityKey) {
    const want = qualityKey === 'minimal' ? 0 : qualityKey === 'low' ? 4 : qualityKey === 'high' ? 8 : 6;
    for (let i = 0; i < islandMeshes.length; i++) islandMeshes[i].visible = i < want;
  }
  setIslands('medium');

  const _prevUpdate = update;
  function updateWithIslands(camera) {
    _prevUpdate(camera);
    const cx = camera.position.x;
    const cz = camera.position.z;
    for (const mesh of islandMeshes) {
      if (!mesh.visible) continue;
      mesh.position.set(
        cx + Math.cos(mesh.userData.angle) * mesh.userData.radius,
        mesh.userData.baseY,
        cz + Math.sin(mesh.userData.angle) * mesh.userData.radius
      );
    }
  }

  return { group, update: updateWithIslands, setClouds, setDetail, setIslands, skyMaterial, stars };
}
