import * as THREE from 'three';
import { TONEMAP_GLSL } from './glsl.js';

/*
 * HDR pipeline: scene -> half-float target -> soft bright pass -> separable
 * blur -> ACES composite with vignette and a gentle film grain.
 */
export function createPost(renderer, options = {}) {
  const gl = renderer.getContext();
  const halfFloat = !!(renderer.capabilities.isWebGL2 && (gl.getExtension('EXT_color_buffer_float') || gl.getExtension('EXT_color_buffer_half_float')));
  const type = halfFloat ? THREE.HalfFloatType : THREE.UnsignedByteType;
  const quadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  const quadGeometry = new THREE.PlaneGeometry(2, 2);
  const quadScene = new THREE.Scene();
  const quad = new THREE.Mesh(quadGeometry, null);
  quad.frustumCulled = false;
  quadScene.add(quad);

  function material(fragmentShader, uniforms) {
    return new THREE.ShaderMaterial({
      uniforms,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = vec4(position.xy, 0.0, 1.0);
        }
      `,
      fragmentShader,
      depthTest: false,
      depthWrite: false,
      fog: false
    });
  }

  const brightMaterial = material(/* glsl */ `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D tScene;
    uniform float uThreshold, uKnee;
    void main() {
      vec3 c = texture2D(tScene, vUv).rgb;
      float brightness = max(c.r, max(c.g, c.b));
      float soft = clamp((brightness - uThreshold + uKnee) / (2.0 * uKnee), 0.0, 1.0);
      float contribution = max(soft * soft * uKnee, brightness - uThreshold);
      contribution /= max(brightness, 0.0001);
      gl_FragColor = vec4(c * contribution, 1.0);
    }
  `, {
    tScene: { value: null },
    uThreshold: { value: 0.72 },
    uKnee: { value: 0.28 }
  });

  const blurMaterial = material(/* glsl */ `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D tInput;
    uniform vec2 uDirection;
    void main() {
      vec3 sum = texture2D(tInput, vUv).rgb * 0.227027;
      sum += (texture2D(tInput, vUv + uDirection * 1.384615).rgb + texture2D(tInput, vUv - uDirection * 1.384615).rgb) * 0.316216;
      sum += (texture2D(tInput, vUv + uDirection * 3.230769).rgb + texture2D(tInput, vUv - uDirection * 3.230769).rgb) * 0.070270;
      gl_FragColor = vec4(sum, 1.0);
    }
  `, {
    tInput: { value: null },
    uDirection: { value: new THREE.Vector2() }
  });

  const compositeMaterial = material(/* glsl */ `
    precision highp float;
    varying vec2 vUv;
    uniform sampler2D tScene, tBloom;
    uniform float uExposure, uBloom, uTime, uVignette, uGrain, uSaturation, uFlash;
    ${TONEMAP_GLSL}
    vec3 linearToSRGB(vec3 c) {
      return mix(1.055 * pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) - 0.055, c * 12.92, step(c, vec3(0.0031308)));
    }
    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
    }
    void main() {
      vec3 scene = texture2D(tScene, vUv).rgb;
      vec3 bloom = texture2D(tBloom, vUv).rgb;
      vec3 col = scene + bloom * uBloom;
      col *= uExposure;
      col *= 1.0 + uFlash * 0.38;
      col += vec3(0.012, 0.018, 0.035) * uFlash;
      col = skyfieldACES(col);

      // Slight filmic grade: lift shadows toward teal, warm highlights.
      float lum = dot(col, vec3(0.2126, 0.7152, 0.0722));
      col = mix(vec3(lum), col, uSaturation);
      col += vec3(-0.006, 0.004, 0.014) * (1.0 - smoothstep(0.0, 0.35, lum));
      col += vec3(0.020, 0.008, -0.014) * smoothstep(0.55, 1.0, lum);

      vec2 q = vUv - 0.5;
      float vig = 1.0 - dot(q, q) * uVignette;
      col *= clamp(vig, 0.0, 1.0);

      col = linearToSRGB(clamp(col, 0.0, 1.0));
      float grain = hash(vUv * vec2(1920.0, 1080.0) + fract(uTime) * 61.0) - 0.5;
      col += grain * uGrain;
      gl_FragColor = vec4(col, 1.0);
    }
  `, {
    tScene: { value: null },
    tBloom: { value: null },
    uExposure: { value: 1.1 },
    uBloom: { value: 0.55 },
    uTime: { value: 0 },
    uVignette: { value: 0.42 },
    uGrain: { value: 0.016 },
    uSaturation: { value: 1.06 },
    uFlash: { value: 0 }
  });

  let sceneRT = null;
  let bloomA = null;
  let bloomB = null;
  let width = 1;
  let height = 1;
  let bloomEnabled = options.bloom !== false;
  let msaa = options.msaa ?? 4;
  let pixelRatio = 1;

  function makeTargets(w, h) {
    if (sceneRT) sceneRT.dispose();
    if (bloomA) bloomA.dispose();
    if (bloomB) bloomB.dispose();
    sceneRT = new THREE.WebGLRenderTarget(w, h, {
      type,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: true,
      stencilBuffer: false,
      samples: halfFloat ? msaa : 0
    });
    const bw = Math.max(2, Math.floor(w / 2));
    const bh = Math.max(2, Math.floor(h / 2));
    const bloomOptions = {
      type,
      format: THREE.RGBAFormat,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false
    };
    bloomA = new THREE.WebGLRenderTarget(bw, bh, bloomOptions);
    bloomB = new THREE.WebGLRenderTarget(bw, bh, bloomOptions);
  }

  function setSize(cssWidth, cssHeight, ratio) {
    pixelRatio = ratio;
    renderer.setPixelRatio(1);
    renderer.setSize(Math.round(cssWidth * ratio), Math.round(cssHeight * ratio), false);
    width = Math.max(2, Math.round(cssWidth * ratio));
    height = Math.max(2, Math.round(cssHeight * ratio));
    makeTargets(width, height);
  }

  function pass(mat, target) {
    quad.material = mat;
    renderer.setRenderTarget(target);
    renderer.render(quadScene, quadCamera);
  }

  function render(scene, camera, params = {}) {
    renderer.setRenderTarget(sceneRT);
    renderer.clear(true, true, true);
    renderer.render(scene, camera);

    const doBloom = bloomEnabled && params.bloom !== 0;
    if (doBloom) {
      brightMaterial.uniforms.tScene.value = sceneRT.texture;
      brightMaterial.uniforms.uThreshold.value = params.threshold ?? 0.72;
      pass(brightMaterial, bloomA);

      const blurScale = 1.0;
      for (let i = 0; i < 2; i++) {
        blurMaterial.uniforms.tInput.value = bloomA.texture;
        blurMaterial.uniforms.uDirection.value.set(blurScale / bloomA.width, 0);
        pass(blurMaterial, bloomB);
        blurMaterial.uniforms.tInput.value = bloomB.texture;
        blurMaterial.uniforms.uDirection.value.set(0, blurScale / bloomA.height);
        pass(blurMaterial, bloomA);
      }
    }

    compositeMaterial.uniforms.tScene.value = sceneRT.texture;
    compositeMaterial.uniforms.tBloom.value = bloomA.texture;
    compositeMaterial.uniforms.uBloom.value = doBloom ? params.bloom ?? 0.55 : 0;
    compositeMaterial.uniforms.uExposure.value = params.exposure ?? 1.1;
    compositeMaterial.uniforms.uTime.value = params.time ?? 0;
    compositeMaterial.uniforms.uVignette.value = params.vignette ?? 0.42;
    compositeMaterial.uniforms.uGrain.value = params.grain ?? 0.016;
    compositeMaterial.uniforms.uSaturation.value = params.saturation ?? 1.06;
    compositeMaterial.uniforms.uFlash.value = params.flash ?? 0;
    pass(compositeMaterial, null);
  }

  return {
    render,
    setSize,
    halfFloat,
    get sceneTarget() { return sceneRT; },
    get bloomTarget() { return bloomA; },
    get width() { return width; },
    get height() { return height; },
    setBloom(on) { bloomEnabled = !!on; },
    setMsaa(samples) {
      if (samples !== msaa) {
        msaa = samples;
        makeTargets(width, height);
      }
    }
  };
}
