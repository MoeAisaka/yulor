# Third-Party Open-Source Notices

Yulor itself is licensed under the **MIT License** (see `LICENSE`).

## Default MIT Build Preview Dependencies

The default pure-MIT web build bundles or self-hosts permissive third-party libraries for online file preview (including `pdfjs-dist` Apache-2.0, `mermaid` MIT, `@lottiefiles/dotlottie-web` MIT, `ag-psd` MIT, `utif2` MIT, `sql.js` MIT, `hyparquet` / `hyparquet-compressors` MIT, and `three` MIT).

## Optional Standalone LGPL-3.0 Plugin (`LMC_ENABLE_LGPL_HEIF=1`)

By default (`LMC_ENABLE_LGPL_HEIF=0`), Yulor builds contain **zero LGPL-licensed artifacts** and preview `.heic`/`.heif` files solely via the browser's native `<img>` decoder (for example on Safari / iOS).

When a deployment explicitly sets `LMC_ENABLE_LGPL_HEIF=1` at build time, `prepareWebVendor.mjs` stages the unmodified upstream `libheif-js` WebAssembly package (`libheif.js` + `libheif.wasm`, compiling `libheif` and `libde265`) into a separate, dynamically-loaded, independently replaceable directory `/vendor/libheif-<version>/` alongside the full `LICENSE-LGPL-3.0` notice:

- **Package**: `libheif-js` (LGPL-3.0) — https://github.com/catdad-experiments/libheif-js
- **Upstream C/C++ libraries**:
  - `libheif` (LGPL-3.0) — https://github.com/strukturag/libheif
  - `libde265` (LGPL-3.0) — https://github.com/strukturag/libde265
- **Replaceability**: End users and operators may modify or replace `/vendor/libheif-<version>/libheif.js` and `/vendor/libheif-<version>/libheif.wasm` directly without recompiling Yulor.
