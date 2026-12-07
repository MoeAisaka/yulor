import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { memberPolicyStore } from './memberPolicies';

const findUniqueMock = vi.fn();
const findManyMock = vi.fn();

vi.mock('@/storage/db', () => ({
    db: {
        account: {
            findUnique: (...args: unknown[]) => findUniqueMock(...args),
            findMany: (...args: unknown[]) => findManyMock(...args),
        },
    },
}));

vi.mock('@/storage/files', () => ({
    getPublicUrl: (path: string) => `https://yulor.example/files/${path}`,
}));

import { accountsService } from './accounts';

describe('accountsService.directory', () => {
    const prevDataDir = process.env.DATA_DIR;
    let tempDir = '';

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'lmc-dir-note-'));
        process.env.DATA_DIR = tempDir;
        findUniqueMock.mockReset();
        findManyMock.mockReset();
    });

    afterEach(() => {
        if (prevDataDir === undefined) delete process.env.DATA_DIR;
        else process.env.DATA_DIR = prevDataDir;
        if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    });

    it('returns safe displayName and resolved avatarUrl alongside id and username', async () => {
        findUniqueMock.mockResolvedValue({
            id: 'acc-1',
            username: 'owner',
            role: 'admin',
            enabled: true,
            accessVersion: 1,
        });
        findManyMock.mockResolvedValue([
            {
                id: 'acc-1',
                username: 'MoeAisaka',
                firstName: 'Aisaka',
                lastName: 'Moe',
                avatar: { path: 'avatars/acc-1/pic.webp', width: 128, height: 128 },
            },
            {
                id: 'acc-2',
                username: 'alice',
                firstName: null,
                lastName: null,
                avatar: null,
            },
            {
                id: 'acc-3',
                username: 'bob',
                firstName: 'Bob',
                lastName: '',
                avatar: { url: 'https://cdn.example/bob.png' },
            },
        ]);

        const rows = await accountsService.directory('acc-1');
        expect(rows).toEqual([
            {
                id: 'acc-1',
                username: 'MoeAisaka',
                displayName: 'Aisaka Moe',
                avatarUrl: 'https://yulor.example/files/avatars/acc-1/pic.webp',
            },
            {
                id: 'acc-2',
                username: 'alice',
                displayName: null,
                avatarUrl: null,
            },
            {
                id: 'acc-3',
                username: 'bob',
                displayName: 'Bob',
                avatarUrl: 'https://cdn.example/bob.png',
            },
        ]);
    });

    it('exposes adminNote strictly to admin callers and hides it from regular members', async () => {
        memberPolicyStore.setAdminNote('acc-2', '小铁', 'acc-1');
        findManyMock.mockResolvedValue([
            { id: 'acc-1', username: 'owner', firstName: null, lastName: null, avatar: null },
            { id: 'acc-2', username: 'maotiezhu', firstName: null, lastName: null, avatar: null },
        ]);

        // Admin caller sees adminNote
        findUniqueMock.mockResolvedValueOnce({ id: 'acc-1', username: 'owner', role: 'admin', enabled: true, accessVersion: 1 });
        const adminRows = await accountsService.directory('acc-1');
        expect(adminRows).toEqual([
            { id: 'acc-1', username: 'owner', displayName: null, avatarUrl: null },
            { id: 'acc-2', username: 'maotiezhu', displayName: null, avatarUrl: null, adminNote: '小铁' },
        ]);

        // Non-admin member does NOT see adminNote
        findUniqueMock.mockResolvedValueOnce({ id: 'acc-2', username: 'maotiezhu', role: 'member', enabled: true, accessVersion: 1 });
        const memberRows = await accountsService.directory('acc-2');
        expect(memberRows).toEqual([
            { id: 'acc-1', username: 'owner', displayName: null, avatarUrl: null },
            { id: 'acc-2', username: 'maotiezhu', displayName: null, avatarUrl: null },
        ]);
    });
});
