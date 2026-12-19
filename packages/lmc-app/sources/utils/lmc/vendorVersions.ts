/**
 * Single source of truth for self-hosted, versioned `/vendor/<pkg>-<ver>[-<rev>]/` asset paths.
 *
 * Every path is versioned — and Yulor-built workers carry a Yulor revision suffix
 * (`VENDOR_BUNDLE_REV`) — so Fastify's 1-year `immutable` `/vendor/` cache never
 * serves stale vendor or worker bundles across upgrades.
 */

export const VENDOR_BUNDLE_REV = 'r1';

export const VENDOR_VERSIONS = {
    pdfjs: '6.5.438',
    dotlottie: '0.49.0',
    psd: '34.2.8',
    tiff: '4.1.0',
    sqljs: '1.17.0',
    parquet: '1.35.2',
    viewer3d: '0.187.0',
    libheif: '1.23.7',
} as const;

export const VENDOR_URLS = {
    pdfjsBase: `/vendor/pdfjs-${VENDOR_VERSIONS.pdfjs}/`,
    dotlottieWasm: `/vendor/dotlottie-${VENDOR_VERSIONS.dotlottie}/dotlottie-player.wasm`,
    psdWorker: `/vendor/psd-${VENDOR_VERSIONS.psd}-${VENDOR_BUNDLE_REV}/worker.js`,
    tiffWorker: `/vendor/tiff-${VENDOR_VERSIONS.tiff}-${VENDOR_BUNDLE_REV}/worker.js`,
    sqljsWorker: `/vendor/sqljs-${VENDOR_VERSIONS.sqljs}-${VENDOR_BUNDLE_REV}/worker.js`,
    parquetWorker: `/vendor/parquet-${VENDOR_VERSIONS.parquet}-${VENDOR_BUNDLE_REV}/worker.js`,
    viewer3dModule: `/vendor/viewer3d-${VENDOR_VERSIONS.viewer3d}-${VENDOR_BUNDLE_REV}/viewer3d.min.js`,
    viewer3dLoader: `/vendor/viewer3d-${VENDOR_VERSIONS.viewer3d}-${VENDOR_BUNDLE_REV}/loader.js`,
    /** Optional standalone LGPL-3.0 HEIF decoder (present only when built with `LMC_ENABLE_LGPL_HEIF=1`). */
    libheifWorker: `/vendor/libheif-${VENDOR_VERSIONS.libheif}-${VENDOR_BUNDLE_REV}/worker.js`,
} as const;
