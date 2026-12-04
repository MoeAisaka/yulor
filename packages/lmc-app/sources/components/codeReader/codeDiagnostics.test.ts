import { execSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@/sync/ops', () => ({ sessionBash: vi.fn() }));
vi.mock('@/sync/storage', () => ({ storage: { getState: () => ({ sessions: {} }) } }));

import {
    buildCheckerCommand,
    buildFixDiagnosticPrompt,
    buildFixFileDiagnosticsPrompt,
    parseDiagnosticsOutput,
} from './codeDiagnostics';

describe('codeDiagnostics', () => {
    it('parses TypeScript, Go, Rust, Ruff, Python, and PHP diagnostics accurately', () => {
        const raw = [
            'src/app.ts(12,5): error TS2322: Type "string" is not assignable to type "number".',
            '/workspace/src/util.ts:8:3 - warning TS6133: "unused" is declared but never read.',
            'src/main.rs:42:9: error[E0308]: mismatched types',
            'app/worker.py:19:1: F401 `os` imported but unused',
            'app/worker.py:25:5: W291 trailing whitespace',
            'Parse error: syntax error, unexpected token "}" in /workspace/src/Controller.php on line 88',
            'File "/workspace/scripts/run.py", line 7',
            '    def broken(',
            'SyntaxError: unexpected EOF while parsing',
            './pkg/server.go:31:14: undefined: missingFn',
            'node_modules/pkg/index.ts(1,1): error TS1005: should be ignored',
        ].join('\n');

        const { diagnostics, truncated } = parseDiagnosticsOutput(raw, 'multi', '/workspace');
        expect(truncated).toBe(false);
        expect(diagnostics.map((d) => [d.filePath, d.line, d.column, d.severity, d.code ?? null, d.message])).toEqual([
            ['app/worker.py', 19, 1, 'error', 'F401', '`os` imported but unused'],
            ['app/worker.py', 25, 5, 'warning', 'W291', 'trailing whitespace'],
            ['pkg/server.go', 31, 14, 'error', null, 'undefined: missingFn'],
            ['scripts/run.py', 7, 1, 'error', null, 'SyntaxError: unexpected EOF while parsing'],
            ['src/app.ts', 12, 5, 'error', 'TS2322', 'Type "string" is not assignable to type "number".'],
            ['src/Controller.php', 88, 1, 'error', null, 'syntax error, unexpected token "}"'],
            ['src/main.rs', 42, 9, 'error', 'E0308', 'mismatched types'],
            ['src/util.ts', 8, 3, 'warning', 'TS6133', '"unused" is declared but never read.'],
        ]);
    });

    it('deduplicates repeated entries and respects the result cap', () => {
        const dup = [
            'src/a.ts(1,1): error TS1000: boom',
            'src/a.ts(1,1): error TS1000: boom',
            'src/b.ts(2,1): error TS1001: bam',
            'src/c.ts(3,1): error TS1002: pow',
        ].join('\n');
        const res = parseDiagnosticsOutput(dup, 'tsc', null, 2);
        expect(res.truncated).toBe(true);
        expect(res.diagnostics).toHaveLength(2);
    });

    it('builds single-diagnostic and file-level Fix-with-Agent prompts', () => {
        const diag = {
            id: '0:src/a.ts:12:5',
            filePath: 'src/a.ts',
            line: 12,
            column: 5,
            severity: 'error' as const,
            code: 'TS2322',
            message: 'Type mismatch',
            source: 'tsc',
        };
        const single = buildFixDiagnosticPrompt(diag, 'Fix this:');
        expect(single).toContain('Fix this:');
        expect(single).toContain('@src/a.ts#L12');
        expect(single).toContain('[TS2322] Type mismatch');

        const many = Array.from({ length: 17 }, (_, idx) => ({
            ...diag,
            id: `${idx}`,
            line: idx + 1,
        }));
        const multi = buildFixFileDiagnosticsPrompt('src/a.ts', many, 'Fix file:');
        expect(multi).toContain('`src/a.ts`');
        expect(multi).toContain('@src/a.ts#L15');
        expect(multi).toContain('2');
    });

    it('generates a portable single-line node command that executes cleanly in an empty directory', () => {
        const cmd = buildCheckerCommand('auto');
        expect(cmd.startsWith('node -e "')).toBe(true);
        expect(cmd).not.toContain('\n');

        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'yulor-diag-test-'));
        try {
            const out = execSync(cmd, { cwd: tmpDir, encoding: 'utf8' });
            expect(out.trim()).toBe('__YULOR_NO_PROJECT__');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});
