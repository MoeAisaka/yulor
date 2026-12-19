/**
 * Language id for a path, shared by the workspace viewer and saved-file
 * previews. Ids without a highlighter still name the file in the language pill.
 */
const LANGUAGES: Record<string, string> = {
    js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
    ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
    py: 'python',
    html: 'html', htm: 'html', vue: 'html', svelte: 'html',
    css: 'css', scss: 'css', less: 'css',
    json: 'json', jsonl: 'json', ndjson: 'json',
    md: 'markdown', markdown: 'markdown',
    xml: 'xml', svg: 'xml', plist: 'xml',
    yaml: 'yaml', yml: 'yaml',
    sh: 'bash', bash: 'bash', zsh: 'bash', env: 'bash',
    sql: 'sql', go: 'go', rs: 'rust', rust: 'rust', java: 'java',
    c: 'c', h: 'c', cpp: 'cpp', cc: 'cpp', cxx: 'cpp', hpp: 'cpp',
    php: 'php', rb: 'ruby', swift: 'swift', kt: 'kotlin', kts: 'kotlin',
    prisma: 'graphql', graphql: 'graphql', gql: 'graphql', proto: 'protobuf',
    toml: 'toml', lock: 'toml', ini: 'ini', conf: 'ini', cfg: 'ini', properties: 'ini', editorconfig: 'ini', npmrc: 'ini',
    dockerfile: 'docker', tf: 'hcl', hcl: 'hcl', gradle: 'groovy', cmake: 'cmake', nix: 'nix', zig: 'zig', lua: 'lua', r: 'r',
    dart: 'dart', scala: 'scala', ex: 'elixir', exs: 'elixir', clj: 'clojure', hs: 'haskell', ml: 'ocaml',
    sol: 'solidity', wgsl: 'wgsl', glsl: 'glsl',
    diff: 'diff', patch: 'diff', log: 'log', srt: 'subtitles', vtt: 'subtitles', ass: 'subtitles',
    ics: 'icalendar', vcf: 'vcard', eml: 'email',
};

const NAMES: Record<string, string> = {
    dockerfile: 'docker', makefile: 'makefile', 'cmakelists.txt': 'cmake', 'yarn.lock': 'yaml', 'package-lock.json': 'json',
};

export function getFileLanguage(path: string): string | null {
    const base = path.split(/[\\/]/).pop()?.toLowerCase() ?? '';
    if (Object.hasOwn(NAMES, base)) return NAMES[base];
    if (base === '.env' || base.startsWith('.env.')) return 'bash';
    const ext = base.split('.').pop() ?? '';
    return Object.hasOwn(LANGUAGES, ext) ? LANGUAGES[ext] : null;
}
