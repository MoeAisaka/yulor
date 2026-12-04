import { describe, expect, it, vi } from 'vitest';

vi.mock('@/sync/ops', () => ({ sessionBash: vi.fn() }));
vi.mock('@/sync/storage', () => ({ storage: { getState: () => ({ sessions: {} }) } }));

import {
    formatRelativeUnixTime,
    parseGitBlamePorcelain,
    parseGitLogOutput,
    toRepoRelativePath,
} from './codeGitHistory';

describe('codeGitHistory', () => {
    it('parses git blame --porcelain output including repeated commit SHAs and uncommitted lines', () => {
        const porcelain = [
            'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 1 1 2',
            'author Alice',
            'author-time 1700000000',
            'summary Initial commit',
            '\tconst a = 1;',
            'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa 2 2',
            '\tconst b = 2;',
            '0000000000000000000000000000000000000000 3 3 1',
            'author Not Committed Yet',
            'author-time 1700000100',
            'summary Version of file',
            '\tconst c = 3;',
        ].join('\n');

        const lines = parseGitBlamePorcelain(porcelain);
        expect(lines).toHaveLength(3);
        expect(lines[0]).toMatchObject({
            line: 1,
            shortSha: 'aaaaaaa',
            author: 'Alice',
            summary: 'Initial commit',
            content: 'const a = 1;',
            isUncommitted: false,
        });
        expect(lines[1]).toMatchObject({
            line: 2,
            shortSha: 'aaaaaaa',
            author: 'Alice',
            summary: 'Initial commit',
            content: 'const b = 2;',
        });
        expect(lines[2]).toMatchObject({
            line: 3,
            shortSha: 'working',
            isUncommitted: true,
            content: 'const c = 3;',
        });
    });

    it('parses git log delimited rows and rejects path traversal outside session root', () => {
        const logOut = [
            '1234567890abcdef1234567890abcdef12345678\x1f1234567\x1fBob\x1f1700000000\x1ffix: edge case',
            'abcdef1234567890abcdef1234567890abcdef12\x1fabcdef1\x1fCarol\x1f1699900000\x1ffeat: initial',
        ].join('\n');
        const commits = parseGitLogOutput(logOut);
        expect(commits).toHaveLength(2);
        expect(commits[0]).toEqual({
            sha: '1234567890abcdef1234567890abcdef12345678',
            shortSha: '1234567',
            author: 'Bob',
            timestamp: 1700000000,
            subject: 'fix: edge case',
        });

        expect(toRepoRelativePath('/repo/src/index.ts', '/repo')).toBe('src/index.ts');
        expect(toRepoRelativePath('../secret.txt', '/repo')).toBeNull();
        expect(toRepoRelativePath('/etc/passwd', '/repo')).toBeNull();
        expect(formatRelativeUnixTime(1000, 1000 * 1000 + 3600 * 2 * 1000)).toBe('2h');
    });
});
