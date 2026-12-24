/**
 * Test-only: lets Node load the bundled pictures the app `require`s (`@/assets/…/*.webp`).
 * Metro resolves those at build time; under Vitest the same `require` reaches Node, which knows
 * neither the `@/` alias nor image files. Import this first in a test that renders the real
 * illustrated cosmetics; each picture then loads as its own file path.
 */
import Module from 'node:module';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

type Patched = typeof Module & {
    __yulorBundledImages?: boolean;
    _resolveFilename: (request: string, ...rest: unknown[]) => string;
    _extensions: Record<string, (module: { exports: unknown }, filename: string) => void>;
};

const patched = Module as Patched;
if (!patched.__yulorBundledImages) {
    patched.__yulorBundledImages = true;
    // Under jsdom `import.meta.url` is not a file URL; the suite then runs from the app package root.
    let sources = resolve(process.cwd(), 'sources');
    try { sources = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../..'); } catch { /* keep the fallback */ }
    const resolveFilename = patched._resolveFilename;
    patched._resolveFilename = function (this: unknown, request: string, ...rest: unknown[]) {
        return resolveFilename.call(this, request.startsWith('@/assets/') ? resolve(sources, request.slice(2)) : request, ...rest);
    };
    for (const extension of ['.webp', '.png', '.jpg']) {
        patched._extensions[extension] ??= (module, filename) => { module.exports = filename; };
    }
}
