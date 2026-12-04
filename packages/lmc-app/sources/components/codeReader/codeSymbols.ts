import { searchRepoContent, type RipgrepHit } from './ripgrepSearch';
import { sessionReadFile } from '@/sync/ops';
import { decodeBase64ToBytes } from '@/utils/lmc/fileKinds';

export type CodeSymbolKind =
    | 'class'
    | 'interface'
    | 'type'
    | 'enum'
    | 'struct'
    | 'function'
    | 'method'
    | 'const'
    | 'heading';

export interface CodeSymbol {
    name: string;
    kind: CodeSymbolKind;
    line: number;
    level?: number;
}

export interface SymbolSearchResult {
    symbol: string;
    definitions: RipgrepHit[];
    imports: RipgrepHit[];
    references: RipgrepHit[];
    truncated: boolean;
    error?: string;
}

export interface SymbolDefinitionPreview {
    path: string;
    startLine: number;
    endLine: number;
    targetLine: number;
    snippet: string;
}

const KEYWORD_BLACKLIST = new Set([
    'if', 'else', 'for', 'while', 'switch', 'case', 'catch', 'try', 'finally',
    'return', 'throw', 'new', 'typeof', 'instanceof', 'await', 'async', 'yield',
    'import', 'export', 'from', 'default', 'const', 'let', 'var', 'function',
    'class', 'interface', 'type', 'enum', 'struct', 'trait', 'impl', 'pub',
    'fn', 'def', 'func', 'package', 'public', 'private', 'protected', 'static',
    'readonly', 'override', 'abstract', 'void', 'null', 'undefined', 'true',
    'false', 'this', 'super', 'self', 'Self', 'None', 'True', 'False', 'nil',
    'and', 'or', 'not', 'in', 'is', 'of', 'as', 'with', 'do', 'break', 'continue',
    'constructor',
]);

export function isValidIdentifier(raw: string): boolean {
    const trimmed = raw.trim();
    if (trimmed.length < 2 || trimmed.length > 80) return false;
    if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(trimmed)) return false;
    if (KEYWORD_BLACKLIST.has(trimmed)) return false;
    return true;
}

export function extractIdentifierAtOffset(lineText: string, colOffset: number): string | null {
    if (!lineText) return null;
    const clamped = Math.max(0, Math.min(colOffset, lineText.length - 1));
    const isWordChar = (ch: string) => /[A-Za-z0-9_$]/.test(ch);
    let idx = clamped;
    if (!isWordChar(lineText[idx]) && idx > 0 && isWordChar(lineText[idx - 1])) {
        idx -= 1;
    }
    if (!isWordChar(lineText[idx])) return null;
    let start = idx;
    while (start > 0 && isWordChar(lineText[start - 1])) start -= 1;
    let end = idx + 1;
    while (end < lineText.length && isWordChar(lineText[end])) end += 1;
    const candidate = lineText.slice(start, end);
    return isValidIdentifier(candidate) ? candidate : null;
}

export function extractFileSymbols(content: string, language: string | null): CodeSymbol[] {
    if (!content) return [];
    const lines = content.split(/\r?\n/);
    const symbols: CodeSymbol[] = [];
    const lang = (language ?? '').toLowerCase();

    if (lang === 'markdown') {
        let inFence = false;
        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (/^\s*(?:```|~~~)/.test(line)) {
                inFence = !inFence;
                continue;
            }
            if (inFence) continue;
            const heading = line.match(/^(#{1,4})\s+(.+?)\s*#*$/);
            if (heading) {
                symbols.push({
                    name: heading[2].trim(),
                    kind: 'heading',
                    line: i + 1,
                    level: heading[1].length,
                });
            }
        }
        return symbols;
    }

    const push = (name: string | undefined, kind: CodeSymbolKind, line: number, level = 0) => {
        if (!name || KEYWORD_BLACKLIST.has(name)) return;
        symbols.push({ name, kind, line, level });
    };

    for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const trimmed = line.trim();
        if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('#')) {
            continue;
        }
        const indent = line.length - line.trimStart().length;
        const lineNum = i + 1;

        if (lang === 'python') {
            let m = line.match(/^(\s*)class\s+([A-Za-z_][A-Za-z0-9_]*)/);
            if (m) {
                push(m[2], 'class', lineNum, m[1].length > 0 ? 1 : 0);
                continue;
            }
            m = line.match(/^(\s*)(?:async\s+)?def\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
            if (m) {
                push(m[2], m[1].length > 0 ? 'method' : 'function', lineNum, m[1].length > 0 ? 1 : 0);
                continue;
            }
            continue;
        }

        if (lang === 'go') {
            let m = line.match(/^type\s+([A-Za-z_][A-Za-z0-9_]*)\s+(struct|interface)\b/);
            if (m) {
                push(m[1], m[2] === 'interface' ? 'interface' : 'struct', lineNum);
                continue;
            }
            m = line.match(/^func\s+\([^)]+\)\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/);
            if (m) {
                push(m[1], 'method', lineNum, 1);
                continue;
            }
            m = line.match(/^func\s+([A-Za-z_][A-Za-z0-9_]*)\s*(?:\[[^\]]+\])?\s*\(/);
            if (m) {
                push(m[1], 'function', lineNum);
                continue;
            }
            continue;
        }

        if (lang === 'rust') {
            let m = line.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(struct|enum|trait)\s+([A-Za-z_][A-Za-z0-9_]*)/);
            if (m) {
                const kind: CodeSymbolKind = m[1] === 'enum' ? 'enum' : m[1] === 'trait' ? 'interface' : 'struct';
                push(m[2], kind, lineNum);
                continue;
            }
            m = line.match(/^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?fn\s+([A-Za-z_][A-Za-z0-9_]*)/);
            if (m) {
                push(m[1], indent > 0 ? 'method' : 'function', lineNum, indent > 0 ? 1 : 0);
                continue;
            }
            continue;
        }

        if (lang === 'sql') {
            const m = line.match(/^\s*create\s+(?:or\s+replace\s+)?(?:temp(?:orary)?\s+)?(table|view|function|procedure|index)\s+(?:if\s+not\s+exists\s+)?([`"'\[]?[A-Za-z0-9_.\-]+[`"'\]]?)/i);
            if (m) {
                const rawKind = m[1].toLowerCase();
                const kind: CodeSymbolKind = rawKind === 'function' || rawKind === 'procedure' ? 'function' : 'struct';
                push(m[2].replace(/[`"'\[\]]/g, ''), kind, lineNum);
            }
            continue;
        }

        if (lang === 'php') {
            let m = line.match(/^\s*(?:final\s+|abstract\s+|readonly\s+)*(class|interface|trait|enum)\s+([A-Za-z_][A-Za-z0-9_]*)/i);
            if (m) {
                const rawKind = m[1].toLowerCase();
                const kind: CodeSymbolKind = rawKind === 'interface' || rawKind === 'trait'
                    ? 'interface'
                    : rawKind === 'enum'
                        ? 'enum'
                        : 'class';
                push(m[2], kind, lineNum);
                continue;
            }
            m = line.match(/^\s*(?:(?:public|private|protected|static|final|abstract)\s+)*function\s+&?\s*([A-Za-z_][A-Za-z0-9_]*)\s*\(/i);
            if (m) {
                push(m[1], indent > 0 ? 'method' : 'function', lineNum, indent > 0 ? 1 : 0);
                continue;
            }
            m = line.match(/^\s*(?:(?:public|private|protected)\s+)?const\s+([A-Za-z_][A-Za-z0-9_]*)\s*=/i);
            if (m) {
                push(m[1], 'const', lineNum, indent > 0 ? 1 : 0);
                continue;
            }
            continue;
        }

        // JS / TS / Java / Kotlin / C# / Swift / PHP / Ruby / C++ / generic fallback
        let m = line.match(/^\s*(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:abstract\s+|final\s+|public\s+|private\s+|protected\s+)?class\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
        if (m) {
            push(m[1], 'class', lineNum);
            continue;
        }
        m = line.match(/^\s*(?:export\s+)?(?:declare\s+)?(?:public\s+|private\s+|protected\s+)?interface\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
        if (m) {
            push(m[1], 'interface', lineNum);
            continue;
        }
        m = line.match(/^\s*(?:export\s+)?(?:declare\s+)?type\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*=/);
        if (m) {
            push(m[1], 'type', lineNum);
            continue;
        }
        m = line.match(/^\s*(?:export\s+)?(?:declare\s+)?(?:const\s+)?enum\s+([A-Za-z_$][A-Za-z0-9_$]*)/);
        if (m) {
            push(m[1], 'enum', lineNum);
            continue;
        }
        m = line.match(/^\s*(?:export\s+(?:default\s+)?)?(?:declare\s+)?(?:async\s+)?function\*?\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*\(/);
        if (m) {
            push(m[1], 'function', lineNum);
            continue;
        }
        // Exported / top-level const arrow functions, memoized components, Zustand stores, or top-level constants
        m = line.match(/^(?:export\s+)?(?:const|let)\s+([A-Za-z_$][A-Za-z0-9_$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\(|React\.memo|memo\(|forwardRef|create<|create\(|function\b)/);
        if (m) {
            push(m[1], 'function', lineNum);
            continue;
        }
        m = line.match(/^export\s+const\s+([A-Za-z_$][A-Za-z0-9_$]*)\b/);
        if (m) {
            push(m[1], 'const', lineNum);
            continue;
        }
        // Swift / Kotlin / PHP / Ruby functions
        m = line.match(/^\s*(?:public\s+|private\s+|internal\s+|protected\s+|static\s+|override\s+|suspend\s+|async\s+)*(?:fun|func|def)\s+([A-Za-z_][A-Za-z0-9_]*)\s*[<(]/);
        if (m) {
            push(m[1], indent > 0 ? 'method' : 'function', lineNum, indent > 0 ? 1 : 0);
            continue;
        }
        // Class method in TS/JS/Java/C# (indented, ends with `{`)
        if (indent >= 2 && indent <= 8) {
            m = line.match(/^\s+(?:public\s+|private\s+|protected\s+|static\s+|readonly\s+|override\s+|async\s+|get\s+|set\s+)*([A-Za-z_$][A-Za-z0-9_$]*)\s*(?:<[^>]*>)?\s*\([^;]*\)\s*(?::\s*[^={]+)?\{\s*$/);
            if (m && !KEYWORD_BLACKLIST.has(m[1])) {
                push(m[1], 'method', lineNum, 1);
            }
        }
    }

    return symbols;
}

function escapeRegExp(str: string): string {
    return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export function isLikelyDefinitionLine(symbol: string, lineText: string): boolean {
    const escaped = escapeRegExp(symbol);
    const trimmed = lineText.trim();
    if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('#')) {
        return false;
    }
    if (/^\s*import\b/.test(trimmed)) return false;

    const patterns: RegExp[] = [
        new RegExp(`\\b(?:function\\*?|class|interface|type|enum|struct|trait|def|func|fun|fn)\\s+${escaped}\\b`),
        new RegExp(`\\b(?:export\\s+)?(?:const|let|var)\\s+${escaped}\\s*(?::[^=]+)?=`),
        new RegExp(`^func\\s+\\([^)]+\\)\\s*${escaped}\\b`),
        new RegExp(`^(?:public|private|protected|static|async|override|get|set|\\s)*${escaped}\\s*(?:<[^>]*>)?\\s*\\([^;]*\\)\\s*(?::\\s*[^={]+)?\\{`),
        new RegExp(`^${escaped}\\s*:\\s*(?:async\\s*)?(?:\\(|function\\b)`),
    ];
    return patterns.some((re) => re.test(trimmed));
}

export function isLikelyImportLine(lineText: string): boolean {
    const trimmed = lineText.trim();
    if (!trimmed) return false;
    return /^(?:import\b|from\s+\S+\s+import\b|export\s+(?:type\s+)?\{[^}]*\}\s+from\b|use\s+[A-Za-z0-9_\\:]+|require(?:_once)?\b|include(?:_once)?\b|#include\b)/.test(trimmed);
}

export function classifySymbolHits(
    symbol: string,
    hits: RipgrepHit[],
    currentPath?: string | null,
): { definitions: RipgrepHit[]; imports: RipgrepHit[]; references: RipgrepHit[] } {
    const normalizedCurrent = currentPath ? currentPath.replace(/\\/g, '/').replace(/^\.\//, '') : null;
    const definitions: RipgrepHit[] = [];
    const imports: RipgrepHit[] = [];
    const references: RipgrepHit[] = [];

    for (const hit of hits) {
        if (isLikelyDefinitionLine(symbol, hit.text)) {
            definitions.push(hit);
        } else if (isLikelyImportLine(hit.text)) {
            imports.push(hit);
        } else {
            references.push(hit);
        }
    }

    const sortWithCurrentFirst = (a: RipgrepHit, b: RipgrepHit) => {
        if (normalizedCurrent) {
            const aSame = a.path === normalizedCurrent ? 0 : 1;
            const bSame = b.path === normalizedCurrent ? 0 : 1;
            if (aSame !== bSame) return aSame - bSame;
        }
        const cmp = a.path.localeCompare(b.path);
        return cmp !== 0 ? cmp : a.line - b.line;
    };

    definitions.sort(sortWithCurrentFirst);
    imports.sort(sortWithCurrentFirst);
    references.sort(sortWithCurrentFirst);
    return { definitions, imports, references };
}

export async function loadDefinitionPreview(
    sessionId: string,
    hit: RipgrepHit,
): Promise<SymbolDefinitionPreview | null> {
    try {
        const res = await sessionReadFile(sessionId, hit.path);
        if (!res.success || !res.content) return null;
        const decoded = new TextDecoder().decode(decodeBase64ToBytes(res.content));
        const lines = decoded.split(/\r?\n/);
        const targetIdx = Math.max(0, Math.min(lines.length - 1, hit.line - 1));
        // Walk up slightly to include leading JSDoc / docstring / attribute comments
        let startIdx = Math.max(0, targetIdx - 5);
        while (startIdx < targetIdx && !lines[startIdx].trim()) {
            startIdx += 1;
        }
        const endIdx = Math.min(lines.length - 1, targetIdx + 6);
        const snippet = lines.slice(startIdx, endIdx + 1).join('\n');
        return {
            path: hit.path,
            startLine: startIdx + 1,
            endLine: endIdx + 1,
            targetLine: hit.line,
            snippet,
        };
    } catch {
        return null;
    }
}

export async function searchCodeSymbol(
    sessionId: string,
    symbol: string,
    currentPath?: string | null,
): Promise<SymbolSearchResult> {
    const clean = symbol.trim();
    if (!isValidIdentifier(clean)) {
        return { symbol: clean, definitions: [], imports: [], references: [], truncated: false };
    }

    const res = await searchRepoContent(sessionId, {
        query: clean,
        caseSensitive: true,
        regex: false,
        wholeWord: true,
        maxHits: 200,
        maxPerFile: 20,
    });

    if (res.error) {
        return {
            symbol: clean,
            definitions: [],
            imports: [],
            references: [],
            truncated: false,
            error: res.error,
        };
    }

    const flatHits = res.groups.flatMap((g) => g.hits);
    const { definitions, imports, references } = classifySymbolHits(clean, flatHits, currentPath);
    return {
        symbol: clean,
        definitions,
        imports,
        references,
        truncated: res.truncated,
    };
}
