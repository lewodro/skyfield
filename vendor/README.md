# Vendored dependencies

Skyfield has no package manager and no build step. Two MIT-licensed libraries are checked in so the game works offline:

- **`three.module.min.js`** — three.js r170.
  Copyright 2010-2024 Three.js Authors. MIT License. Upstream: https://threejs.org (https://github.com/mrdoob/three.js)
- **`fieldwork-core.js`** — Fieldwork Core 2.0 (the UMD build from the root of https://github.com/lewodro/fieldwork).
  Copyright (c) 2026 Fieldwork contributors. MIT License. It supplies `LIGHTING`, `FLORA`, terrain/wind maths and the shared scene tables used by Skyfield's moods and naming.

Both are unmodified copies. Their license texts are reproduced in the upstream repositories and summarized in the root [LICENSE](../LICENSE).
