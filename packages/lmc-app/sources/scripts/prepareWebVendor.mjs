import { copyFileSync, mkdirSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const appRoot = resolve(__dirname, '../..');
const require = createRequire(import.meta.url);

try {
    const src = require.resolve('mermaid/dist/mermaid.min.js');
    const outDir = resolve(appRoot, 'public/vendor');
    const dest = resolve(outDir, 'mermaid-11.min.js');
    mkdirSync(outDir, { recursive: true });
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
        console.log(`[prepareWebVendor] Copied mermaid.min.js -> public/vendor/mermaid-11.min.js`);
    }
} catch (error) {
    console.warn('[prepareWebVendor] Skipping mermaid vendor copy:', error instanceof Error ? error.message : String(error));
}
