/**
 * One spelling per file: tool calls report absolute paths, git reports relative
 * ones, and Windows hosts use backslashes. Paths outside the root stay absolute.
 */
export function toSessionRelativePath(path: string, sessionRoot: string | null | undefined): string {
    const clean = path.trim().replace(/\\/g, '/').replace(/^(\.\/)+/, '');
    const root = sessionRoot?.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (!root) return clean;
    // Windows paths are case-insensitive, drive letter included.
    const windows = /^[A-Za-z]:/.test(root);
    const head = clean.slice(0, root.length + 1);
    const prefix = `${root}/`;
    const inside = windows ? head.toLowerCase() === prefix.toLowerCase() : head === prefix;
    return inside ? clean.slice(prefix.length) : clean;
}
