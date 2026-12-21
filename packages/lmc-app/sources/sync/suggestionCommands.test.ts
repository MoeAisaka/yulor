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

const mockWorkspace = vi.hoisted(() => ({
    skills: [] as any[],
    dirs: [] as Array<{ alias: string; path: string }>,
    scanned: new Set<string>(),
    refresh: vi.fn(),
}));
vi.mock('./workspaceSkillsStore', () => ({
    getCachedWorkspaceSkills: () => mockWorkspace.skills,
    getConfiguredWorkspaceDirs: () => mockWorkspace.dirs,
    getWorkspaceSkillsEntry: (alias: string, path: string) => (mockWorkspace.scanned.has(`${alias}:${path}`) ? {} : undefined),
    refreshConfiguredWorkspaceSkills: mockWorkspace.refresh,
}));

vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
}));

import { getAllCommands, searchCommands } from './suggestionCommands';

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

    it('offers /autopilot, and finds it from its first letters', async () => {
        expect(getAllCommands('missing-session').filter((item) => item.command === 'autopilot')).toHaveLength(1);
        expect((await searchCommands('missing-session', 'auto'))[0]).toMatchObject({ command: 'autopilot', description: expect.any(String) });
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

    it('adds enabled Marketplace skills and cached Personal PC workspace skills with origin badges', async () => {
        mockMarketplaceItems.items = [
            { id: 'sk-1', kind: 'skill', enabled: true, policy: 'default_on', name: '代码评审', nameEn: 'Code review', description: '检查改动', skill: { slug: 'code-review' } },
            { id: 'sk-off', kind: 'skill', enabled: false, policy: 'optional', name: 'x', nameEn: 'x', skill: { slug: 'disabled-skill' } },
            { id: 'sk-blocked', kind: 'skill', enabled: true, policy: 'disabled', name: 'y', nameEn: 'y', skill: { slug: 'blocked-skill' } },
        ];
        mockWorkspace.skills = [
            { name: 'deploy-notes', description: '', relativePath: '.claude/skills/deploy-notes/SKILL.md', alias: 'office-win', path: 'C:/p/.claude/skills/deploy-notes/SKILL.md', workspacePath: 'C:/p', source: 'claude-skill' },
            { name: 'compact', description: 'shadowing a built-in', relativePath: 'x', alias: 'office-win', path: 'p', workspacePath: 'C:/p', source: 'claude-command' },
        ];
        mockWorkspace.dirs = [{ alias: 'office-win', path: 'C:/p' }];
        const commands = getAllCommands('missing-session');
        const byName = (name: string) => commands.find((c) => c.command === name);
        expect(byName('code-review')).toMatchObject({ badge: '技能', description: '代码评审 · 检查改动' });
        expect(byName('disabled-skill')).toBeUndefined();
        expect(byName('blocked-skill')).toBeUndefined();
        expect(byName('deploy-notes')).toMatchObject({ badge: '工作区 · office-win', description: '.claude/skills/deploy-notes/SKILL.md' });
        // A workspace skill can never replace a built-in command.
        expect(commands.filter((c) => c.command === 'compact')).toHaveLength(1);
        expect(byName('compact')!.badge).toBeUndefined();
        // Linked folder without a scan yet: refresh starts in the background, once cached it does not.
        expect(mockWorkspace.refresh).toHaveBeenCalledWith(false);
        mockWorkspace.refresh.mockClear();
        mockWorkspace.scanned.add('office-win:C:/p');
        getAllCommands('missing-session');
        expect(mockWorkspace.refresh).not.toHaveBeenCalled();

        // The origin badge is searchable too.
        const found = await searchCommands('missing-session', 'office-win');
        expect(found.map((c) => c.command)).toContain('deploy-notes');
        mockMarketplaceItems.items = [];
        mockWorkspace.skills = [];
        mockWorkspace.dirs = [];
    });
});
