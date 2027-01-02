import * as React from 'react';
import { create } from 'zustand';
import { sessionBash } from '@/sync/ops';
import { storage } from '@/sync/storage';
import { buildCodeReference, normalizeReaderPath } from './fileReaderStore';

export type DiagnosticSeverity = 'error' | 'warning' | 'info';
export type DiagnosticCheckerPreset = 'auto' | 'typescript' | 'go' | 'rust' | 'python' | 'php';

export interface CodeDiagnostic {
    id: string;
    filePath: string;
    line: number;
    column: number;
    severity: DiagnosticSeverity;
    code?: string;
    message: string;
    source: string;
}

export interface DiagnosticsRunResult {
    checker: string;
    diagnostics: CodeDiagnostic[];
    errorCount: number;
    warningCount: number;
    ranAt: number;
    truncated: boolean;
    error?: string;
    emptyReason?: string;
}

const MAX_DIAGNOSTICS = 200;

export function normalizeDiagnosticPath(rawPath: string, workspaceRoot?: string | null): string {
    let cleaned = rawPath.trim().replace(/^["']|["']$/g, '').replace(/\\/g, '/');
    if (!cleaned) return '';
    if (workspaceRoot) {
        const root = workspaceRoot.trim().replace(/\\/g, '/').replace(/\/+$/, '');
        if (root && cleaned.startsWith(`${root}/`)) {
            cleaned = cleaned.slice(root.length + 1);
        }
    }
    return normalizeReaderPath(cleaned);
}

function normalizeSeverity(raw: string | undefined): DiagnosticSeverity {
    const lower = (raw ?? '').trim().toLowerCase();
    if (lower.startsWith('warn')) return 'warning';
    if (lower.startsWith('info') || lower.startsWith('note') || lower.startsWith('hint')) return 'info';
    return 'error';
}

/**
 * Parses standard compiler & linter diagnostics from TypeScript (`tsc`),
 * Go (`go vet`/`go build`), Rust (`cargo check --message-format=short`),
 * Python (`ruff`/`py_compile`), PHP (`php -l`), and GCC/ESLint style outputs.
 */
export function parseDiagnosticsOutput(
    rawOutput: string,
    sourceLabel: string,
    workspaceRoot?: string | null,
    limit = MAX_DIAGNOSTICS,
): { diagnostics: CodeDiagnostic[]; truncated: boolean } {
    const diagnostics: CodeDiagnostic[] = [];
    const seen = new Set<string>();
    let truncated = false;

    const push = (entry: Omit<CodeDiagnostic, 'id'>) => {
        const filePath = normalizeDiagnosticPath(entry.filePath, workspaceRoot);
        if (!filePath || filePath.startsWith('node_modules/') || entry.line < 1) return;
        const message = entry.message.trim();
        if (!message) return;
        const dedupeKey = `${filePath}:${entry.line}:${entry.column}:${entry.severity}:${entry.code ?? ''}:${message}`;
        if (seen.has(dedupeKey)) return;
        if (diagnostics.length >= limit) {
            truncated = true;
            return;
        }
        seen.add(dedupeKey);
        diagnostics.push({
            ...entry,
            filePath,
            message,
            id: `${diagnostics.length}:${filePath}:${entry.line}:${entry.column}`,
        });
    };

    const lines = rawOutput.split(/\r?\n/);
    for (let i = 0; i < lines.length; i++) {
        const rawLine = lines[i];
        const line = rawLine.trim();
        if (!line) continue;

        // 1. TypeScript classic format: path/file.ts(12,5): error TS2322: Type ...
        let m = line.match(/^(.+?)\((\d+),(\d+)\):\s*(error|warning|info)\s+(TS\d+):\s*(.+)$/i);
        if (m) {
            push({
                filePath: m[1],
                line: Number(m[2]),
                column: Number(m[3]),
                severity: normalizeSeverity(m[4]),
                code: m[5],
                message: m[6],
                source: sourceLabel,
            });
            continue;
        }

        // 2. TypeScript pretty-false / colon format: path/file.ts:12:5 - error TS2322: ...
        m = line.match(/^(.+?):(\d+):(\d+)\s*-\s*(error|warning|info)\s+(TS\d+):\s*(.+)$/i);
        if (m) {
            push({
                filePath: m[1],
                line: Number(m[2]),
                column: Number(m[3]),
                severity: normalizeSeverity(m[4]),
                code: m[5],
                message: m[6],
                source: sourceLabel,
            });
            continue;
        }

        // 3. Rust short format / Clang / ESLint / Pyright: path:line:col: error[E0308]: msg
        m = line.match(/^(.+?):(\d+):(\d+):\s*(error|warning|note|info)(?:\[([A-Za-z0-9_-]+)\])?:\s*(.+)$/i);
        if (m) {
            push({
                filePath: m[1],
                line: Number(m[2]),
                column: Number(m[3]),
                severity: normalizeSeverity(m[4]),
                code: m[5] || undefined,
                message: m[6],
                source: sourceLabel,
            });
            continue;
        }

        // 4. Ruff concise format: path.py:12:5: F401 `os` imported but unused
        m = line.match(/^(.+?\.py):(\d+):(\d+):\s*([A-Z]{1,4}\d+)\s+(.+)$/);
        if (m) {
            const code = m[4];
            push({
                filePath: m[1],
                line: Number(m[2]),
                column: Number(m[3]),
                severity: code.startsWith('E') || code.startsWith('F') ? 'error' : 'warning',
                code,
                message: m[5],
                source: sourceLabel,
            });
            continue;
        }

        // 5. PHP lint: Parse error: syntax error, ... in /path/file.php on line 42
        m = line.match(/^(Parse error|Fatal error|Warning|Deprecated|Notice):\s*(.+?)\s+in\s+(.+?)\s+on\s+line\s+(\d+)$/i);
        if (m) {
            push({
                filePath: m[3],
                line: Number(m[4]),
                column: 1,
                severity: normalizeSeverity(m[1]),
                message: m[2],
                source: sourceLabel,
            });
            continue;
        }

        // 6. Python traceback / py_compile: File "foo.py", line 12
        m = line.match(/^File\s+"([^"]+)",\s+line\s+(\d+)/);
        if (m) {
            // Grab next non-empty error line if present (e.g. SyntaxError: ...)
            let detail = 'Syntax / compile error';
            for (let j = i + 1; j < Math.min(lines.length, i + 4); j++) {
                const candidate = lines[j].trim();
                if (/^[A-Za-z]+Error:/.test(candidate)) {
                    detail = candidate;
                    break;
                }
            }
            push({
                filePath: m[1],
                line: Number(m[2]),
                column: 1,
                severity: 'error',
                message: detail,
                source: sourceLabel,
            });
            continue;
        }

        // 7. Go vet / go build: ./pkg/foo.go:12:5: msg OR pkg/foo.go:12: msg
        m = line.match(/^(\.?\/?[\w./\\-]+\.go):(\d+)(?::(\d+))?:\s*(.+)$/);
        if (m) {
            push({
                filePath: m[1],
                line: Number(m[2]),
                column: m[3] ? Number(m[3]) : 1,
                severity: 'error',
                message: m[4],
                source: sourceLabel,
            });
            continue;
        }
    }

    // Errors before warnings, then grouped by file path and line number.
    const severityRank = (s: DiagnosticSeverity) => (s === 'error' ? 0 : s === 'warning' ? 1 : 2);
    diagnostics.sort((a, b) => (
        a.filePath.localeCompare(b.filePath)
        || a.line - b.line
        || severityRank(a.severity) - severityRank(b.severity)
    ));

    return { diagnostics, truncated };
}

export function buildFixDiagnosticPrompt(
    diag: CodeDiagnostic,
    prefix = '请检查并修复以下编译/静态检查报错：',
): string {
    const ref = buildCodeReference(diag.filePath, diag.line);
    const codeTag = diag.code ? `[${diag.code}] ` : '';
    return `${prefix}\n- ${ref} (${diag.source} ${diag.severity}): ${codeTag}${diag.message}\n`;
}

export function buildFixFileDiagnosticsPrompt(
    filePath: string,
    diagnostics: readonly CodeDiagnostic[],
    prefix = '请检查并修复该文件的以下编译/静态检查报错：',
): string {
    const items = diagnostics.slice(0, 15).map((d) => {
        const ref = buildCodeReference(d.filePath, d.line);
        const codeTag = d.code ? `[${d.code}] ` : '';
        return `- ${ref} (${d.severity}): ${codeTag}${d.message}`;
    });
    const extra = diagnostics.length > 15 ? `\n（其余 ${diagnostics.length - 15} 条报错请一并排查）` : '';
    return `${prefix}\n\`${normalizeReaderPath(filePath)}\`\n${items.join('\n')}${extra}\n`;
}

/**
 * Build a portable single-line `node -e "..."` checker script that works identically
 * across macOS, Linux (`/bin/sh`), and Windows (`cmd.exe`) without shell-specific syntax.
 */
export function buildCheckerCommand(preset: DiagnosticCheckerPreset): string {
    const script = [
        "const fs=require('fs'),cp=require('child_process'),path=require('path');",
        `const preset='${preset}';`,
        "const isWin=process.platform==='win32';",
        "const skip=new Set(['node_modules','.git','vendor','.venv','venv','dist','build','target']);",
        "function findExt(ext,max){const out=[];function walk(d,depth){if(depth>4||out.length>=max)return;let ents;try{ents=fs.readdirSync(d,{withFileTypes:true});}catch{return;}for(const e of ents){if(out.length>=max)return;if(skip.has(e.name))continue;const f=path.join(d,e.name);if(e.isDirectory())walk(f,depth+1);else if(e.isFile()&&e.name.endsWith(ext))out.push(f);}}walk('.',0);return out;}",
        "function run(bin,args){const r=cp.spawnSync(bin,args,{encoding:'utf8',shell:isWin,maxBuffer:4*1024*1024});if(r.error&&r.error.code==='ENOENT')return null;if(r.stdout)process.stdout.write(r.stdout);if(r.stderr)process.stderr.write(r.stderr);return r.status;}",
        "function runTsc(){console.log('__YULOR_CHECKER__:tsc');const local=path.join('node_modules','.bin',isWin?'tsc.cmd':'tsc');if(fs.existsSync(local)){run(local,['--noEmit','--pretty','false']);return;}if(run('tsc',['--noEmit','--pretty','false'])===null)console.log('__YULOR_UNAVAILABLE__:tsc');}",
        "function runGo(){console.log('__YULOR_CHECKER__:go vet');if(run('go',['vet','./...'])===null)console.log('__YULOR_UNAVAILABLE__:go');}",
        "function runRust(){console.log('__YULOR_CHECKER__:cargo check');if(run('cargo',['check','--message-format=short','--color=never'])===null)console.log('__YULOR_UNAVAILABLE__:cargo');}",
        "function runPy(){if(run('ruff',['check','--output-format=concise','.'])!==null){console.log('__YULOR_CHECKER__:ruff');return;}console.log('__YULOR_CHECKER__:python');const files=findExt('.py',120);if(!files.length)return;const py=isWin?'python':'python3';if(run(py,['-m','py_compile',...files])===null&&run('python',['-m','py_compile',...files])===null)console.log('__YULOR_UNAVAILABLE__:python');}",
        "function runPhp(){console.log('__YULOR_CHECKER__:php -l');const files=findExt('.php',120);if(!files.length)return;for(const f of files){const r=cp.spawnSync('php',['-l',f],{encoding:'utf8',shell:isWin});if(r.error&&r.error.code==='ENOENT'){console.log('__YULOR_UNAVAILABLE__:php');return;}const txt=(r.stdout||'')+(r.stderr||'');for(const ln of txt.split(/\\r?\\n/)){if(ln&&!ln.startsWith('No syntax errors detected'))console.log(ln);}}}",
        "if(preset==='typescript')runTsc();",
        "else if(preset==='go')runGo();",
        "else if(preset==='rust')runRust();",
        "else if(preset==='python')runPy();",
        "else if(preset==='php')runPhp();",
        "else if(fs.existsSync('tsconfig.json'))runTsc();",
        "else if(fs.existsSync('go.mod'))runGo();",
        "else if(fs.existsSync('Cargo.toml'))runRust();",
        "else if(fs.existsSync('composer.json')||findExt('.php',1).length)runPhp();",
        "else if(fs.existsSync('pyproject.toml')||fs.existsSync('requirements.txt')||findExt('.py',1).length)runPy();",
        "else console.log('__YULOR_NO_PROJECT__');",
    ].join("");
    return `node -e "${script}"`;
}

export async function runWorkspaceDiagnostics(
    sessionId: string,
    preset: DiagnosticCheckerPreset = 'auto',
): Promise<DiagnosticsRunResult> {
    const session = storage.getState().sessions[sessionId];
    const cwd = session?.metadata?.path;
    if (!cwd) {
        return {
            checker: preset,
            diagnostics: [],
            errorCount: 0,
            warningCount: 0,
            ranAt: Date.now(),
            truncated: false,
            error: 'No workspace path available',
        };
    }

    const res = await sessionBash(sessionId, {
        command: buildCheckerCommand(preset),
        cwd,
        timeout: 45_000,
    });

    if (res.truncated) {
        return {
            checker: preset, diagnostics: [], errorCount: 0, warningCount: 0, ranAt: Date.now(),
            truncated: true, error: 'Diagnostic output was truncated. Run a narrower check.',
        };
    }

    const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
    if (!res.success && !combined.trim()) {
        return {
            checker: preset,
            diagnostics: [],
            errorCount: 0,
            warningCount: 0,
            ranAt: Date.now(),
            truncated: false,
            error: res.error || 'Diagnostic command failed',
        };
    }

    if (combined.includes('__YULOR_NO_PROJECT__')) {
        return {
            checker: 'auto',
            diagnostics: [],
            errorCount: 0,
            warningCount: 0,
            ranAt: Date.now(),
            truncated: false,
            emptyReason: 'no_project',
        };
    }

    const unavailableMatch = combined.match(/__YULOR_UNAVAILABLE__:(\S+)/);
    if (unavailableMatch) {
        return {
            checker: unavailableMatch[1],
            diagnostics: [],
            errorCount: 0,
            warningCount: 0,
            ranAt: Date.now(),
            truncated: false,
            error: `${unavailableMatch[1]} not found in PATH`,
        };
    }

    const checkerMatch = combined.match(/__YULOR_CHECKER__:([^\r\n]+)/);
    const checker = checkerMatch?.[1]?.trim() || preset;
    const cleanedOutput = combined
        .replace(/__YULOR_CHECKER__:[^\r\n]*/g, '')
        .trim();

    const { diagnostics, truncated } = parseDiagnosticsOutput(cleanedOutput, checker, cwd);
    let errorCount = 0;
    let warningCount = 0;
    for (const d of diagnostics) {
        if (d.severity === 'error') errorCount += 1;
        else if (d.severity === 'warning') warningCount += 1;
    }

    return {
        checker,
        diagnostics,
        errorCount,
        warningCount,
        ranAt: Date.now(),
        truncated,
    };
}

interface DiagnosticsStoreState {
    bySession: Record<string, DiagnosticsRunResult>;
    loadingBySession: Record<string, boolean>;
    setLoading: (sessionId: string, loading: boolean) => void;
    setResult: (sessionId: string, result: DiagnosticsRunResult) => void;
    clearSession: (sessionId: string) => void;
}

export const useDiagnosticsStore = create<DiagnosticsStoreState>((set) => ({
    bySession: {},
    loadingBySession: {},
    setLoading: (sessionId, loading) => set((state) => ({
        loadingBySession: { ...state.loadingBySession, [sessionId]: loading },
    })),
    setResult: (sessionId, result) => set((state) => ({
        bySession: { ...state.bySession, [sessionId]: result },
    })),
    clearSession: (sessionId) => set((state) => {
        const nextBy = { ...state.bySession };
        const nextLoading = { ...state.loadingBySession };
        delete nextBy[sessionId];
        delete nextLoading[sessionId];
        return { bySession: nextBy, loadingBySession: nextLoading };
    }),
}));

const EMPTY_DIAGNOSTICS: CodeDiagnostic[] = [];

export function useSessionDiagnostics(sessionId: string): {
    result: DiagnosticsRunResult | null;
    loading: boolean;
} {
    const result = useDiagnosticsStore((state) => state.bySession[sessionId] ?? null);
    const loading = useDiagnosticsStore((state) => Boolean(state.loadingBySession[sessionId]));
    return { result, loading };
}

export function useFileDiagnostics(sessionId: string, filePath: string): CodeDiagnostic[] {
    const norm = normalizeReaderPath(filePath);
    const all = useDiagnosticsStore((state) => state.bySession[sessionId]?.diagnostics ?? EMPTY_DIAGNOSTICS);
    return React.useMemo(() => {
        if (!norm || all.length === 0) return EMPTY_DIAGNOSTICS;
        const matched = all.filter((d) => d.filePath === norm || d.filePath.endsWith(`/${norm}`) || norm.endsWith(`/${d.filePath}`));
        return matched.length > 0 ? matched : EMPTY_DIAGNOSTICS;
    }, [all, norm]);
}
