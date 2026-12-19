import { copyFileSync, cpSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(__dirname, '../..');
const require = createRequire(import.meta.url);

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

try {
    const src = require.resolve('mermaid/dist/mermaid.min.js');
    const dest = resolve(appRoot, 'public/vendor/mermaid-11.min.js');
    if (copyFileIfChanged(src, dest)) {
        console.log(`[prepareWebVendor] Copied mermaid.min.js -> public/vendor/mermaid-11.min.js`);
    }
} catch (error) {
    console.warn('[prepareWebVendor] Skipping mermaid vendor copy:', error instanceof Error ? error.message : String(error));
}

try {
    const pdfPkgPath = require.resolve('pdfjs-dist/package.json');
    const pdfPkg = JSON.parse(readFileSync(pdfPkgPath, 'utf8'));
    const pdfVersion = String(pdfPkg.version || '6.5.438');
    const pdfDirName = `pdfjs-${pdfVersion}`;
    const pdfRoot = dirname(pdfPkgPath);
    const pdfOut = resolve(appRoot, 'public/vendor', pdfDirName);
    rmSync(resolve(appRoot, 'public/vendor/pdfjs'), { recursive: true, force: true });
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

    if (copiedMain || copiedWorker) {
        console.log(`[prepareWebVendor] Prepared self-hosted pdfjs-dist -> public/vendor/${pdfDirName}/`);
    }
} catch (error) {
    console.warn('[prepareWebVendor] Skipping pdfjs-dist vendor copy:', error instanceof Error ? error.message : String(error));
}

try {
    let src;
    try {
        src = require.resolve('@lottiefiles/dotlottie-web/dist/dotlottie-player.wasm');
    } catch {
        const reactRequire = createRequire(require.resolve('@lottiefiles/dotlottie-react/package.json'));
        src = reactRequire.resolve('@lottiefiles/dotlottie-web/dist/dotlottie-player.wasm');
    }
    if (copyFileIfChanged(src, resolve(appRoot, 'public/vendor/dotlottie/dotlottie-player.wasm'))) {
        console.log('[prepareWebVendor] Copied dotlottie-player.wasm -> public/vendor/dotlottie/');
    }
} catch (error) {
    console.warn('[prepareWebVendor] Skipping dotlottie vendor copy:', error instanceof Error ? error.message : String(error));
}
