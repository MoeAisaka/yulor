import { describe, expect, it } from 'vitest';
import type { GitFileStatus, GitStatusFiles } from '@/sync/gitStatusFiles';
import type { Message } from '@/sync/typesMessage';
import {
    computeDiffScopeCounts,
    extractLastTurnTouchedPaths,
    filterDiffFilesByScope,
    formatDiffReviewFeedback,
    normalizeRepoRelativePath,
} from './diffReview';

function makeFile(fullPath: string, isStaged = false): GitFileStatus {
    return {
        fileName: fullPath.split('/').pop() ?? fullPath,
        filePath: fullPath.includes('/') ? fullPath.slice(0, fullPath.lastIndexOf('/')) : '',
        fullPath,
        status: 'modified',
        isStaged,
        linesAdded: 2,
        linesRemoved: 1,
    };
}

function makeUserMessage(id: string, text: string): Message {
    return { kind: 'user-text', id, localId: null, createdAt: 1, text };
}

function makeToolMessage(id: string, name: string, input: any): Message {
    return {
        kind: 'tool-call',
        id,
        localId: null,
        createdAt: 2,
        children: [],
        tool: {
            name,
            state: 'completed',
            input,
            createdAt: 2,
            startedAt: 2,
            completedAt: 3,
            description: null,
        },
    };
}

describe('diffReview helpers', () => {
    it('normalizes absolute and relative paths against session root', () => {
        expect(normalizeRepoRelativePath('/repo/src/a.ts', '/repo')).toBe('src/a.ts');
        expect(normalizeRepoRelativePath('./src\\b.ts', '/repo')).toBe('src/b.ts');
    });

    it('extracts only files edited after the latest user turn', () => {
        const messages: Message[] = [
            makeUserMessage('u1', 'first'),
            makeToolMessage('t1', 'Edit', { file_path: '/repo/src/old.ts' }),
            makeUserMessage('u2', 'second'),
            makeToolMessage('t2', 'Read', { file_path: '/repo/src/readOnly.ts' }),
            makeToolMessage('t3', 'Write', { file_path: '/repo/src/new.ts' }),
            makeToolMessage('t4', 'apply_patch', {
                patch: '*** Begin Patch\n*** Update File: src/patched.ts\n@@\n-a\n+b\n*** End Patch',
            }),
        ];

        const touched = extractLastTurnTouchedPaths(messages, '/repo');
        expect(Array.from(touched).sort()).toEqual(['src/new.ts', 'src/patched.ts']);
    });

    it('filters and counts diff scopes cleanly', () => {
        const status: GitStatusFiles = {
            stagedFiles: [makeFile('src/a.ts', true)],
            unstagedFiles: [makeFile('src/a.ts', false), makeFile('src/b.ts', false)],
            branch: 'main',
            totalStaged: 1,
            totalUnstaged: 2,
        };
        const touched = new Set(['src/b.ts']);

        expect(computeDiffScopeCounts(status, touched)).toEqual({
            all: 2,
            lastTurn: 1,
            unstaged: 2,
            staged: 1,
        });
        expect(filterDiffFilesByScope(status, 'all', touched).map((f) => f.fullPath)).toEqual(['src/a.ts', 'src/b.ts']);
        expect(filterDiffFilesByScope(status, 'lastTurn', touched).map((f) => f.fullPath)).toEqual(['src/b.ts']);
        expect(filterDiffFilesByScope(status, 'staged', touched).map((f) => f.fullPath)).toEqual(['src/a.ts']);
        expect(filterDiffFilesByScope(status, 'unstaged', touched).map((f) => f.fullPath)).toEqual(['src/a.ts', 'src/b.ts']);
    });

    it('formats grouped line comments into structured review markdown', () => {
        const md = formatDiffReviewFeedback([
            {
                id: 'c2',
                filePath: 'src/b.ts',
                side: 'new',
                lineNumber: 20,
                lineText: 'const x = foo();',
                body: '检查 null 返回值',
                createdAt: 2,
            },
            {
                id: 'c1',
                filePath: 'src/a.ts',
                side: 'old',
                lineNumber: 5,
                lineText: 'return oldVal;',
                body: '确认兼容旧格式',
                createdAt: 1,
            },
        ]);

        expect(md).toContain('### `src/a.ts`');
        expect(md).toContain('- **old L5** (`return oldVal;`): 确认兼容旧格式');
        expect(md).toContain('### `src/b.ts`');
        expect(md).toContain('- **L20** (`const x = foo();`): 检查 null 返回值');
    });
});
