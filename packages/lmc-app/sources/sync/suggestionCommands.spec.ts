import { describe, expect, it, vi } from 'vitest';
import type { Session } from './storageTypes';

const mockSessions: Record<string, Partial<Session>> = {};

vi.mock('./storage', () => ({
    storage: {
        getState: () => ({ sessions: mockSessions }),
    },
}));

const mockMarketplaceItems = vi.hoisted(() => ({ items: [] as any[] }));

vi.mock('./apiMarketplace', () => ({
    getMarketplaceStoreSnapshot: () => ({
        loaded: true,
        loading: false,
        error: null,
        data: { items: mockMarketplaceItems.items },
    }),
}));

vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
}));

import { getAllCommands } from './suggestionCommands';

describe('suggestionCommands', () => {
    it('includes /goal in the default slash command suggestions', () => {
        const commands = getAllCommands('missing-session');

        expect(commands).toEqual(expect.arrayContaining([
            expect.objectContaining({
                command: 'goal',
                description: 'Set a session goal',
            }),
        ]));
    });

    it('includes skills from session metadata in slash command suggestions', () => {
        mockSessions['codex-session'] = {
            metadata: {
                path: '/tmp/project',
                host: 'localhost',
                skills: ['plan-to-beads', 'superpowers:brainstorming'],
            },
        } as Partial<Session>;

        const commands = getAllCommands('codex-session');

        expect(commands).toEqual(expect.arrayContaining([
            expect.objectContaining({ command: 'plan-to-beads' }),
            expect.objectContaining({ command: 'superpowers:brainstorming' }),
        ]));
    });

    it('surfaces enabled Marketplace workflows in slash command suggestions', () => {
        mockMarketplaceItems.items = [
            {
                id: 'wf-prd',
                kind: 'workflow',
                slug: 'prd-review',
                name: 'PRD 评审',
                nameEn: 'PRD Review',
                description: '检查需求遗漏与验收口径',
                enabled: true,
                policy: 'optional',
                workflow: { slashCommand: 'prd-review', content: 'Review PRD' },
            },
            {
                id: 'wf-off',
                kind: 'workflow',
                slug: 'disabled-wf',
                name: '禁用流程',
                enabled: false,
                policy: 'optional',
                workflow: { slashCommand: 'disabled-wf', content: 'Off' },
            },
        ];

        const commands = getAllCommands('codex-session');

        expect(commands).toEqual(expect.arrayContaining([
            expect.objectContaining({
                command: 'prd-review',
                description: 'PRD 评审 · 检查需求遗漏与验收口径',
            }),
        ]));
        expect(commands.find((c) => c.command === 'disabled-wf')).toBeUndefined();
    });
});
