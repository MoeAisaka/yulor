import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(__dirname, '../..');
const repoRoot = resolve(appRoot, '../..');
const vendorRoot = resolve(appRoot, 'public/vendor');
const entriesDir = resolve(__dirname, 'vendorEntries');
const manifestPath = resolve(appRoot, '.cache/vendor-manifest.json');
const require = createRequire(import.meta.url);

const strictMode = process.argv.includes('--strict');
const enableLgplHeif = /^(1|true|yes)$/i.test(String(process.env.LMC_ENABLE_LGPL_HEIF || '').trim());
const VENDOR_BUNDLE_REV = 'r1';

function copyFileIfChanged(src, dest) {
    mkdirSync(dirname(dest), { recursive: true });
    let shouldCopy = true;
    try {
        const s1 = statSync(src);
        const s2 = statSync(dest);
        if (s1.size === s2.size && s2.mtimeMs >= s1.mtimeMs) {
            shouldCopy = false;
        }
    } catch {
        // Destination does not exist yet.
    }
    if (shouldCopy) {
        copyFileSync(src, dest);
        return true;
    }
    return false;
}

/** Finds a package directory even when its `exports` map does not expose `./package.json`. */
function findPackageDir(pkgName) {
    const candidates = [
        resolve(appRoot, 'node_modules', pkgName),
        resolve(repoRoot, 'node_modules', pkgName),
    ];
    for (const dir of candidates) {
        if (existsSync(resolve(dir, 'package.json'))) return dir;
    }
    try {
        return dirname(require.resolve(`${pkgName}/package.json`));
    } catch {
        // Fall through to parent traversal from main entry.
    }
    try {
        let cur = dirname(require.resolve(pkgName));
        for (let i = 0; i < 6; i += 1) {
            const pkgFile = resolve(cur, 'package.json');
            if (existsSync(pkgFile)) {
                const parsed = JSON.parse(readFileSync(pkgFile, 'utf8'));
                if (parsed.name === pkgName) return cur;
            }
            const next = dirname(cur);
            if (next === cur) break;
            cur = next;
        }
    } catch {
        // Not installed.
    }
    return null;
}

function readPackageVersion(pkgName, fallback = '') {
    const dir = findPackageDir(pkgName);
    if (!dir) return { dir: null, version: fallback };
    const pkg = JSON.parse(readFileSync(resolve(dir, 'package.json'), 'utf8'));
    return { dir, version: String(pkg.version || fallback) };
}

/** Removes older sibling versioned directories matching `<prefix>-*` except `keepName`. */
function pruneStaleDirs(prefix, keepName) {
    if (!existsSync(vendorRoot)) return;
    for (const name of readdirSync(vendorRoot)) {
        if ((name === prefix || name.startsWith(`${prefix}-`)) && name !== keepName) {
            rmSync(resolve(vendorRoot, name), { recursive: true, force: true });
        }
    }
}

let esbuildMod = null;
function loadEsbuild() {
    if (esbuildMod) return esbuildMod;
    try {
        esbuildMod = require('esbuild');
        return esbuildMod;
    } catch {
        const esbuildDir = findPackageDir('esbuild');
        if (esbuildDir) {
            esbuildMod = require(esbuildDir);
            return esbuildMod;
        }
        return null;
    }
}

const manifest = {
    generatedAt: new Date().toISOString(),
    lgplHeifEnabled: enableLgplHeif,
    versions: {},
    requiredFiles: [],
};

function recordRequired(...relPaths) {
    for (const p of relPaths) manifest.requiredFiles.push(p);
}

function handleError(label, error) {
    const msg = error instanceof Error ? error.message : String(error);
    if (strictMode) {
        console.error(`[prepareWebVendor] FATAL (${label}): ${msg}`);
        process.exitCode = 1;
    } else {
        console.warn(`[prepareWebVendor] Skipping ${label}: ${msg}`);
    }
}

async function bundleEntry({ label, pkgName, prefix, entryFile, outFile, format, extraFiles = [] }) {
    const entryPath = resolve(entriesDir, entryFile);
    if (!existsSync(entryPath)) {
        if (strictMode) throw new Error(`Missing vendor entry ${entryPath}`);
        return;
    }
    const { dir, version } = readPackageVersion(pkgName);
    if (!dir || !version) throw new Error(`Package ${pkgName} not found`);
    const esbuild = loadEsbuild();
    if (!esbuild) throw new Error('esbuild not installed');

    const dirName = `${prefix}-${version}-${VENDOR_BUNDLE_REV}`;
    pruneStaleDirs(prefix, dirName);
    const outDir = resolve(vendorRoot, dirName);
    mkdirSync(outDir, { recursive: true });

    const outPath = resolve(outDir, outFile);
    await esbuild.build({
        entryPoints: [entryPath],
        bundle: true,
        minify: true,
        format,
        platform: 'browser',
        target: ['es2020'],
        outfile: outPath,
        nodePaths: [resolve(appRoot, 'node_modules'), resolve(repoRoot, 'node_modules')],
        logLevel: 'silent',
    });

    const relFiles = [`${dirName}/${outFile}`];
    for (const extra of extraFiles) {
        copyFileIfChanged(extra.src, resolve(outDir, extra.dest));
        relFiles.push(`${dirName}/${extra.dest}`);
    }
    manifest.versions[prefix] = version;
    recordRequired(...relFiles);
    console.log(`[prepareWebVendor] Built ${label} -> public/vendor/${dirName}/`);
}

// 1. Mermaid
try {
    const src = require.resolve('mermaid/dist/mermaid.min.js');
    const dest = resolve(vendorRoot, 'mermaid-11.min.js');
    if (copyFileIfChanged(src, dest)) {
        console.log('[prepareWebVendor] Copied mermaid.min.js -> public/vendor/mermaid-11.min.js');
    }
    recordRequired('mermaid-11.min.js');
} catch (error) {
    handleError('mermaid', error);
}

// 2. Self-hosted versioned pdfjs-dist
try {
    const { dir: pdfRoot, version: pdfVersion } = readPackageVersion('pdfjs-dist', '6.5.438');
    if (!pdfRoot) throw new Error('pdfjs-dist not found');
    const pdfDirName = `pdfjs-${pdfVersion}`;
    pruneStaleDirs('pdfjs', pdfDirName);
    const pdfOut = resolve(vendorRoot, pdfDirName);
    mkdirSync(pdfOut, { recursive: true });

    const copiedMain = copyFileIfChanged(
        resolve(pdfRoot, 'legacy/build/pdf.min.mjs'),
        resolve(pdfOut, 'pdf.min.js'),
    );
    const copiedWorker = copyFileIfChanged(
        resolve(pdfRoot, 'legacy/build/pdf.worker.min.mjs'),
        resolve(pdfOut, 'pdf.worker.min.js'),
    );
    cpSync(resolve(pdfRoot, 'cmaps'), resolve(pdfOut, 'cmaps'), { recursive: true, force: true });
    cpSync(resolve(pdfRoot, 'standard_fonts'), resolve(pdfOut, 'standard_fonts'), { recursive: true, force: true });
    rmSync(resolve(pdfOut, 'wasm'), { recursive: true, force: true });
    cpSync(resolve(pdfRoot, 'wasm'), resolve(pdfOut, 'wasm'), {
        recursive: true,
        force: true,
        filter: (src) => !/(?:quickjs-eval|LICENSE_QUICKJS)/i.test(src),
    });

    const loaderSource = [
        "import * as pdfjsLib from './pdf.min.js';",
        `pdfjsLib.GlobalWorkerOptions.workerSrc = '/vendor/${pdfDirName}/pdf.worker.min.js';`,
        'window.__yulorPdfJs = pdfjsLib;',
        "window.dispatchEvent(new CustomEvent('yulor:pdfjs-ready'));",
        '',
    ].join('\n');
    writeFileSync(resolve(pdfOut, 'loader.js'), loaderSource, 'utf8');
    manifest.versions.pdfjs = pdfVersion;
    recordRequired(`${pdfDirName}/loader.js`, `${pdfDirName}/pdf.min.js`, `${pdfDirName}/pdf.worker.min.js`);

    if (copiedMain || copiedWorker) {
        console.log(`[prepareWebVendor] Prepared self-hosted pdfjs-dist -> public/vendor/${pdfDirName}/`);
    }
} catch (error) {
    handleError('pdfjs-dist', error);
}

// 3. Self-hosted versioned dotlottie wasm (replaces legacy unversioned /vendor/dotlottie/)
try {
    let dotDir = findPackageDir('@lottiefiles/dotlottie-web');
    if (!dotDir) {
        const reactRequire = createRequire(require.resolve('@lottiefiles/dotlottie-react/package.json'));
        dotDir = dirname(reactRequire.resolve('@lottiefiles/dotlottie-web/package.json'));
    }
    const dotPkg = JSON.parse(readFileSync(resolve(dotDir, 'package.json'), 'utf8'));
    const dotVersion = String(dotPkg.version || '0.49.0');
    const dotDirName = `dotlottie-${dotVersion}`;
    pruneStaleDirs('dotlottie', dotDirName);
    const src = resolve(dotDir, 'dist/dotlottie-player.wasm');
    if (copyFileIfChanged(src, resolve(vendorRoot, dotDirName, 'dotlottie-player.wasm'))) {
        console.log(`[prepareWebVendor] Copied dotlottie-player.wasm -> public/vendor/${dotDirName}/`);
    }
    manifest.versions.dotlottie = dotVersion;
    recordRequired(`${dotDirName}/dotlottie-player.wasm`);
} catch (error) {
    handleError('dotlottie', error);
}

// 4. Phase 2 MIT Workers & 3D Viewer (all esbuild pre-bundled, zero main-bundle bloat)
try {
    await bundleEntry({
        label: 'PSD worker (ag-psd)',
        pkgName: 'ag-psd',
        prefix: 'psd',
        entryFile: 'psdWorker.mjs',
        outFile: 'worker.js',
        format: 'iife',
    });
} catch (error) {
    handleError('ag-psd', error);
}

try {
    await bundleEntry({
        label: 'TIFF worker (utif2)',
        pkgName: 'utif2',
        prefix: 'tiff',
        entryFile: 'tiffWorker.mjs',
        outFile: 'worker.js',
        format: 'iife',
    });
} catch (error) {
    handleError('utif2', error);
}

try {
    const { dir: sqlDir, version: sqlVersion } = readPackageVersion('sql.js');
    const workerEntry = resolve(entriesDir, 'sqljsWorker.mjs');
    if (existsSync(workerEntry)) {
        if (!sqlDir || !sqlVersion) throw new Error('sql.js not found');
        const dirName = `sqljs-${sqlVersion}-${VENDOR_BUNDLE_REV}`;
        pruneStaleDirs('sqljs', dirName);
        const outDir = resolve(vendorRoot, dirName);
        mkdirSync(outDir, { recursive: true });
        copyFileIfChanged(resolve(sqlDir, 'dist/sql-wasm-browser.js'), resolve(outDir, 'sql-wasm-browser.js'));
        copyFileIfChanged(resolve(sqlDir, 'dist/sql-wasm-browser.wasm'), resolve(outDir, 'sql-wasm-browser.wasm'));
        copyFileIfChanged(workerEntry, resolve(outDir, 'worker.js'));
        manifest.versions.sqljs = sqlVersion;
        recordRequired(`${dirName}/worker.js`, `${dirName}/sql-wasm-browser.js`, `${dirName}/sql-wasm-browser.wasm`);
        console.log(`[prepareWebVendor] Prepared SQLite worker (sql.js) -> public/vendor/${dirName}/`);
    } else if (strictMode) {
        throw new Error(`Missing ${workerEntry}`);
    }
} catch (error) {
    handleError('sql.js', error);
}

try {
    await bundleEntry({
        label: 'Parquet worker (hyparquet)',
        pkgName: 'hyparquet',
        prefix: 'parquet',
        entryFile: 'parquetWorker.mjs',
        outFile: 'worker.js',
        format: 'iife',
    });
} catch (error) {
    handleError('hyparquet', error);
}

try {
    await bundleEntry({
        label: '3D Viewer module (three)',
        pkgName: 'three',
        prefix: 'viewer3d',
        entryFile: 'viewer3dEntry.mjs',
        outFile: 'viewer3d.min.js',
        format: 'esm',
    });
    const threeVersion = manifest.versions.viewer3d;
    if (threeVersion) {
        const dirName = `viewer3d-${threeVersion}-${VENDOR_BUNDLE_REV}`;
        const loaderSource = [
            "import * as threeViewer from './viewer3d.min.js';",
            'window.__yulorViewer3d = threeViewer;',
            "window.dispatchEvent(new CustomEvent('yulor:viewer3d-ready'));",
            '',
        ].join('\n');
        writeFileSync(resolve(vendorRoot, dirName, 'loader.js'), loaderSource, 'utf8');
        recordRequired(`${dirName}/loader.js`);
    }
} catch (error) {
    handleError('three', error);
}

// 5. Optional standalone LGPL-3.0 HEIF decoder (strictly opt-in via LMC_ENABLE_LGPL_HEIF=1).
// When disabled (default pure-MIT build), any stale libheif-* vendor folder is removed so
// zero LGPL artifacts ship in default open-source builds.
try {
    if (!enableLgplHeif) {
        pruneStaleDirs('libheif', '');
    } else {
        const { dir: heifDir, version: heifVersion } = readPackageVersion('libheif-js');
        const workerEntry = resolve(entriesDir, 'heifWorker.mjs');
        if (!heifDir || !heifVersion) throw new Error('libheif-js not found');
        if (!existsSync(workerEntry)) throw new Error(`Missing ${workerEntry}`);
        const dirName = `libheif-${heifVersion}-${VENDOR_BUNDLE_REV}`;
        pruneStaleDirs('libheif', dirName);
        const outDir = resolve(vendorRoot, dirName);
        mkdirSync(outDir, { recursive: true });
        // Copy upstream LGPL-3.0 libheif.js + libheif.wasm + LICENSE verbatim and unmodified
        // so the dynamic runtime plugin stays independently replaceable per LGPL-3.0.
        copyFileIfChanged(resolve(heifDir, 'libheif-wasm/libheif.js'), resolve(outDir, 'libheif.js'));
        copyFileIfChanged(resolve(heifDir, 'libheif-wasm/libheif.wasm'), resolve(outDir, 'libheif.wasm'));
        copyFileIfChanged(resolve(heifDir, 'libheif-wasm/LICENSE'), resolve(outDir, 'LICENSE-LGPL-3.0'));
        const noticesPath = resolve(repoRoot, 'THIRD_PARTY_NOTICES.md');
        if (existsSync(noticesPath)) {
            copyFileIfChanged(noticesPath, resolve(outDir, 'THIRD_PARTY_NOTICES.md'));
            recordRequired(`${dirName}/THIRD_PARTY_NOTICES.md`);
        }
        copyFileIfChanged(workerEntry, resolve(outDir, 'worker.js'));
        manifest.versions.libheif = heifVersion;
        recordRequired(
            `${dirName}/worker.js`,
            `${dirName}/libheif.js`,
            `${dirName}/libheif.wasm`,
            `${dirName}/LICENSE-LGPL-3.0`,
        );
        console.log(`[prepareWebVendor] Prepared optional LGPL-3.0 libheif-js -> public/vendor/${dirName}/`);
    }
} catch (error) {
    handleError('libheif-js', error);
}

// Write build-time-only manifest outside public/vendor/ so it is never served under 1-year immutable caching.
mkdirSync(dirname(manifestPath), { recursive: true });
writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, 'utf8');
