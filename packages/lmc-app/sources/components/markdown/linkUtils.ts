import { getFileLanguage } from '@/utils/lmc/codeLanguage';

const HTTP_URL_PATTERN = /^https?:\/\//i;

export function isHttpMarkdownLink(url: string): boolean {
    return HTTP_URL_PATTERN.test(url.trim());
}

/**
 * A file the transcript points at.
 *
 * Agents name their output in prose — "written to packages/app/x.ts" — and the
 * path was dead text, so reading it meant asking where the file was and then
 * copying the answer. The path is resolved on the device the session runs on,
 * against that session's working directory, so a relative one is passed along
 * as written.
 */
export interface FileReference {
    path: string;
    /** From a `file.ts:42` or `file.ts#L42-L50` suffix; the position is not part of the name. */
    line: number | null;
}

/** Everything a prose-scanned path may contain: no whitespace, no CJK sentence punctuation. */
const PATH_CHARACTER = '[^\\s<>"\'`|*?，。；：！？、（）【】「」『』]';
const CANDIDATE = new RegExp(`${PATH_CHARACTER}*\\/${PATH_CHARACTER}*`, 'g');
const HASH_LINE_SUFFIX = /#L(\d+)(?:C\d+)?(?:-L?\d+(?:C\d+)?)?$/i;
const POSITION_SUFFIX = /:(\d+)(?::\d+)?$/;
// An extension starts with a letter, so a version (v1.2.3) is not a filename.
const FILE_EXTENSION = /\.[A-Za-z][A-Za-z0-9]{0,11}$/;
// Bare single-dot tokens like `.png`, `.jpeg`, `.gif`, `.jfif`, `.md` name
// file formats rather than files. Keep only genuine well-known single-dot
// config dotfiles; multi-dot dotfiles (`.env.local`, `.claude.json`) already
// have a non-empty stem before their final extension (`lastDot > 0`).
const KNOWN_BARE_DOTFILES = new Set([
    '.env', '.gitignore', '.gitattributes', '.gitmodules', '.dockerignore',
    '.editorconfig', '.eslintrc', '.prettierrc', '.stylelintrc', '.npmrc',
    '.yarnrc', '.nvmrc', '.babelrc', '.browserslistrc', '.bashrc', '.zshrc',
    '.bash_profile', '.zprofile', '.profile', '.vimrc', '.htaccess',
    '.mailmap', '.clang-format', '.flake8', '.pylintrc', '.rubocop',
    '.python-version', '.node-version', '.tool-versions',
]);
/** Project files an agent names without a directory because they sit at the root. */
const KNOWN_ROOT_CONFIG_FILES = new Set([
    'package.json', 'tsconfig.json', 'jsconfig.json', 'readme.md', 'agents.md', 'claude.md', 'changelog.md', 'license.md',
    'yulor.yaml', 'yulor.yml', 'docker-compose.yml', 'docker-compose.yaml', 'compose.yml', 'compose.yaml',
    'compose.production.yaml', 'pyproject.toml', 'cargo.toml', 'go.mod', 'go.sum', 'requirements.txt', 'gemfile.lock',
    'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'package-lock.json', 'yarn.lock', 'app.config.js', 'app.config.ts',
    'vite.config.ts', 'vite.config.js', 'vitest.config.ts', 'next.config.js', 'next.config.ts', 'next.config.mjs',
    'tailwind.config.js', 'tailwind.config.ts', 'eslint.config.js', 'eslint.config.mjs', 'makefile', 'dockerfile',
]);
const OTHER_SCHEME = /^[a-z][a-z0-9+.-]*:/i;
const TRAILING_PUNCTUATION = '.,;:!?)]}>\'"';

function safeDecodePath(value: string): string {
    if (!value.includes('%')) return value;
    try {
        return decodeURIComponent(value);
    } catch {
        return value;
    }
}

/**
 * Reads a link target as a file, or returns null when it is anything else.
 *
 * Deliberately strict about naming a file: a target without an extension is a
 * heading anchor, a directory, or prose, and opening those fails in a way the
 * reader cannot act on. Explicit `file://` URIs and absolute paths may contain
 * spaces (or `%20` percent-encoding) as produced by macOS/Windows workspaces,
 * and IDE `#L10-L20` line anchors are extracted alongside `:42` suffixes.
 */
export function parseFileReference(target: string): FileReference | null {
    let path = target.trim();
    if (!path) return null;

    let isExplicitFileScheme = false;
    if (/^file:\/\//i.test(path)) {
        isExplicitFileScheme = true;
        path = path.slice('file://'.length);
        // Handle Windows file:///C:/...
        if (/^\/[A-Za-z]:\//.test(path)) {
            path = path.slice(1);
        }
    } else if (OTHER_SCHEME.test(path)) {
        return null;
    }

    let line: number | null = null;
    const hashLine = path.match(HASH_LINE_SUFFIX);
    if (hashLine) {
        line = Number(hashLine[1]);
        path = path.slice(0, hashLine.index);
    } else if (path.includes('#')) {
        // Non-line fragment anchor (e.g. #anchor or page.md#section) is not a file line ref
        return null;
    }

    if (isExplicitFileScheme || path.startsWith('/') || path.startsWith('~/') || path.startsWith('./') || path.startsWith('../')) {
        path = safeDecodePath(path);
    }

    const position = path.match(POSITION_SUFFIX);
    if (position) {
        if (line === null) line = Number(position[1]);
        path = path.slice(0, position.index);
    }

    if (!path || /[\r\n\t]/.test(path)) return null;
    const allowSpaces = isExplicitFileScheme || path.startsWith('/') || /^[A-Za-z]:[\\/]/.test(path);
    if (!allowSpaces && /\s/.test(path)) return null;

    const slashIndex = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'));
    const name = path.slice(slashIndex + 1);
    if (!name || !FILE_EXTENSION.test(name)) return null;
    const lastDot = name.lastIndexOf('.');
    if (lastDot <= 0 && !isExplicitFileScheme && !KNOWN_BARE_DOTFILES.has(name.toLowerCase())) {
        return null;
    }
    return { path, line };
}

/**
 * Reads backtick code as a file only when it is clearly meant as one.
 *
 * Inline code is also how agents write example names (`output.txt`,
 * `capture.pcap`). Linking those sent readers to files that never existed, so
 * a bare name needs a directory, a line anchor, a `file://` scheme or a
 * well-known root config name. Explicit `[label](target)` links are unaffected.
 */
export function parseInlineCodeFileReference(code: string): FileReference | null {
    const target = code.trim();
    // `foo.ts:42` looks like a URL scheme to parseFileReference, so its anchor is read here.
    const position = /^([^\s:/\\]+):(\d+)(?::\d+)?$/.exec(target);
    if (position) {
        const bare = parseFileReference(position[1]);
        // `example.com:443` has the same shape; only a source or text extension makes it a line.
        return bare && (getFileLanguage(bare.path) || /\.txt$/i.test(bare.path)) ? { path: bare.path, line: Number(position[2]) } : null;
    }
    const reference = parseFileReference(target);
    if (!reference) return null;
    if (/^file:\/\//i.test(target) || /[\\/]/.test(reference.path) || reference.line !== null) return reference;
    const name = reference.path.toLowerCase();
    return KNOWN_ROOT_CONFIG_FILES.has(name) || name.startsWith('.env') || KNOWN_BARE_DOTFILES.has(name) ? reference : null;
}

/** Link target for inline code, in a form `parseFileReference` reads back; null when it stays plain code. */
export function inlineCodeFileTarget(code: string): string | null {
    const reference = parseInlineCodeFileReference(code);
    if (!reference) return null;
    return parseFileReference(code) ? code : `${reference.path}#L${reference.line}`;
}

/** Drops the sentence's punctuation, keeping a `:42` or `#L42` that belongs to the path. */
function trimTrailingPunctuation(token: string): string {
    let end = token.length;
    while (end > 0 && TRAILING_PUNCTUATION.includes(token[end - 1])) end -= 1;
    return token.slice(0, end);
}

/**
 * Finds the paths written into a run of plain prose.
 *
 * Stricter than `parseFileReference` by one rule: the path must have a
 * directory in it. Prose is full of words that end in something extension-
 * shaped — node.js, README.md, v2.1 — and linking those on sight would send
 * readers to files that do not exist. A path someone actually typed to be
 * followed almost always says where it is.
 */
export function findFileReferences(text: string): { index: number; length: number; reference: FileReference }[] {
    const found: { index: number; length: number; reference: FileReference }[] = [];
    CANDIDATE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CANDIDATE.exec(text)) !== null) {
        if (!match[0]) { CANDIDATE.lastIndex += 1; continue; }
        const token = trimTrailingPunctuation(match[0]);
        if (!token.includes('/')) continue;
        const reference = parseFileReference(token);
        if (reference) found.push({ index: match.index, length: token.length, reference });
    }
    return found;
}
