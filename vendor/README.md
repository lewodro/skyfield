# Vendored dependencies

Skyfield has no package manager and no build step. Two MIT-licensed libraries are checked in so the game works offline:

- **`three.module.min.js`** — three.js r170.
  Copyright 2010-2024 Three.js Authors. MIT License. Upstream: https://threejs.org (https://github.com/mrdoob/three.js)
- **`fieldwork-core.js`** — Fieldwork Core 2.0 (the UMD build from the root of https://github.com/lewodro/fieldwork).
  Copyright (c) 2026 Fieldwork contributors. MIT License. It supplies `LIGHTING`, `FLORA`, terrain/wind maths and the shared scene tables used by Skyfield's moods and naming.
- **`GLTFLoader.js`** + **`BufferGeometryUtils.js`** — three.js r170 example loaders (unmodified except `GLTFLoader.js`'s relative `BufferGeometryUtils` import path).
  Copyright 2010-2024 Three.js Authors. MIT License. Upstream: https://github.com/mrdoob/three.js
- **`kaykit-hooded-rogue.glb`** — the Skyfield traveller. KayKit "Rogue Hooded" by Kay Lousberg.
  CC0 1.0 (public domain). Source: https://github.com/KayKit-Game-Assets/KayKit-Character-Pack-Adventures-1.0

Both are unmodified copies. Their full license texts live in the upstream repositories.
