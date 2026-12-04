import { realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';

function tryCanonicalPath(targetPath: string): string {
    const resolved = resolve(targetPath);
    let current = resolved;
    const suffix: string[] = [];
    while (true) {
        try {
            const realBase = realpathSync(current);
            return suffix.length > 0 ? join(realBase, ...suffix.reverse()) : realBase;
        } catch {
            const parent = dirname(current);
            if (parent === current) return resolved;
            suffix.push(basename(current));
            current = parent;
        }
    }
}

/**
 * Returns true if `targetPath` resolves to `rootDir` itself or a descendant inside `rootDir`,
 * following symlinks for any existing ancestor to defeat symlink and `..` escapes.
 */
export function isInsideRoot(targetPath: string, rootDir: string): boolean {
    const rel = relative(tryCanonicalPath(rootDir), tryCanonicalPath(targetPath));
    return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}
