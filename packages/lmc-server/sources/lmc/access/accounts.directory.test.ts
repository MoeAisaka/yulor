import { describe, expect, it, vi, beforeEach } from 'vitest';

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
    beforeEach(() => {
        findUniqueMock.mockReset();
        findManyMock.mockReset();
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
});
