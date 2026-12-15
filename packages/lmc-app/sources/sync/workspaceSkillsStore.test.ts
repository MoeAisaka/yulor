import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
    scan: vi.fn(),
    state: { profile: { id: 'acc-1' } as any, settings: { sshDeviceWorkspaceDirs: {} as Record<string, string[]> } },
}));

vi.mock('react', async (orig) => ({ ...(await orig<typeof import('react')>()), useState: vi.fn(), useEffect: vi.fn() }));
vi.mock('./apiAccounts', () => ({ scanBoundSshDeviceWorkspaceSkills: h.scan }));
vi.mock('./storage', () => ({ storage: Object.assign((sel: (s: any) => unknown) => sel(h.state), { getState: () => h.state }) }));

import {
    WORKSPACE_SKILLS_MAX_ENTRIES,
    WORKSPACE_SKILLS_TTL_MS,
    expandWorkspaceSkillPrompt,
    getCachedWorkspaceSkills,
    refreshConfiguredWorkspaceSkills,
    resetWorkspaceSkillsStoreForTest,
    scanWorkspaceSkills,
} from './workspaceSkillsStore';

const ok = (names: string[], workspacePath = 'C:/p') => ({
    ok: true as const, alias: 'a', workspacePath, truncated: false, transport: 'ssh' as const, scannedAt: 'x',
    skills: names.map((name) => ({ name, description: `${name} d`, source: 'claude-skill' as const, path: `${workspacePath}/.claude/skills/${name}/SKILL.md`, relativePath: `.claude/skills/${name}/SKILL.md` })),
});

describe('workspaceSkillsStore', () => {
    beforeEach(() => {
        vi.useRealTimers();
        resetWorkspaceSkillsStoreForTest();
        h.scan.mockReset();
        h.state.profile = { id: 'acc-1' };
        h.state.settings = { sshDeviceWorkspaceDirs: { a: ['C:/p'] } };
    });

    it('scans a linked folder, tags skills with their alias, and serves a fresh cache without another request', async () => {
        h.scan.mockResolvedValue(ok(['deploy-notes']));
        await scanWorkspaceSkills('a', 'C:/p');
        await scanWorkspaceSkills('a', 'C:/p');
        expect(h.scan).toHaveBeenCalledTimes(1);
        expect(h.scan).toHaveBeenCalledWith('a', { path: 'C:/p' });
        expect(getCachedWorkspaceSkills()).toEqual([expect.objectContaining({ name: 'deploy-notes', alias: 'a', workspacePath: 'C:/p' })]);
        await scanWorkspaceSkills('a', 'C:/p', true);
        expect(h.scan).toHaveBeenCalledTimes(2);
    });

    it('expires after five minutes and shares one in-flight request', async () => {
        vi.useFakeTimers();
        h.scan.mockResolvedValue(ok(['x']));
        await Promise.all([scanWorkspaceSkills('a', 'C:/p'), scanWorkspaceSkills('a', 'C:/p')]);
        expect(h.scan).toHaveBeenCalledTimes(1);
        vi.advanceTimersByTime(WORKSPACE_SKILLS_TTL_MS + 1);
        await scanWorkspaceSkills('a', 'C:/p');
        expect(h.scan).toHaveBeenCalledTimes(2);
    });

    it('only exposes skills of folders that are still linked, and keeps failures out of the skill list', async () => {
        h.scan.mockResolvedValueOnce(ok(['kept'])).mockResolvedValueOnce({ ok: false, error: 'offline', blocked: true });
        await scanWorkspaceSkills('a', 'C:/p');
        const failed = await scanWorkspaceSkills('a', 'C:/gone');
        expect(failed.error).toBe('offline');
        expect(getCachedWorkspaceSkills().map((s) => s.name)).toEqual(['kept']);
        h.state.settings = { sshDeviceWorkspaceDirs: {} }; // unlinked
        expect(getCachedWorkspaceSkills()).toEqual([]);
    });

    it('drops everything when the active account changes, and ignores a scan that finishes under another account', async () => {
        h.scan.mockResolvedValue(ok(['mine']));
        await scanWorkspaceSkills('a', 'C:/p');
        expect(getCachedWorkspaceSkills()).toHaveLength(1);
        h.state.profile = { id: 'acc-2' };
        expect(getCachedWorkspaceSkills()).toEqual([]);

        let finish!: (v: unknown) => void;
        h.scan.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
        const pending = scanWorkspaceSkills('a', 'C:/p', true);
        h.state.profile = { id: 'acc-3' };
        finish(ok(['late']));
        await pending;
        expect(getCachedWorkspaceSkills()).toEqual([]);
    });

    it('keeps at most 24 workspace entries', async () => {
        h.scan.mockResolvedValue(ok([]));
        const paths = Array.from({ length: WORKSPACE_SKILLS_MAX_ENTRIES + 6 }, (_, i) => `C:/p${i}`);
        h.state.settings = { sshDeviceWorkspaceDirs: { a: paths.slice(0, 8) } };
        for (const p of paths) await scanWorkspaceSkills('a', p);
        // Only the newest 24 survive; the oldest scans must run again.
        h.scan.mockClear();
        await scanWorkspaceSkills('a', paths[0]!);
        expect(h.scan).toHaveBeenCalledTimes(1);
        h.scan.mockClear();
        await scanWorkspaceSkills('a', paths[paths.length - 1]!);
        expect(h.scan).not.toHaveBeenCalled();
    });

    it('refreshConfiguredWorkspaceSkills scans every linked folder and never throws', async () => {
        h.state.settings = { sshDeviceWorkspaceDirs: { a: ['C:/p', 'C:/q'], b: ['/w'] } };
        h.scan.mockRejectedValueOnce(new Error('boom')).mockResolvedValue(ok([]));
        await expect(refreshConfiguredWorkspaceSkills(true)).resolves.toBeUndefined();
        expect(h.scan).toHaveBeenCalledTimes(3);
    });
});

describe('expandWorkspaceSkillPrompt', () => {
    const skills = [{ name: 'deploy-notes', description: '', source: 'claude-skill' as const, path: 'C:/p/.claude/skills/deploy-notes/SKILL.md', relativePath: 'x', alias: 'office-win', workspacePath: 'C:/p' }];
    const hint = '\n\n[Personal PC Workspace Skill: alias="office-win", path="C:/p/.claude/skills/deploy-notes/SKILL.md"] — Read this skill file from the bound personal PC via lan_companion(fs_read) or ssh and follow its instructions.';

    it('appends the file pointer for /name followed by end or whitespace', () => {
        expect(expandWorkspaceSkillPrompt('/deploy-notes', skills)).toBe('/deploy-notes' + hint);
        expect(expandWorkspaceSkillPrompt('/deploy-notes ship it\nnow', skills)).toBe('/deploy-notes ship it\nnow' + hint);
    });

    it('leaves everything else alone', () => {
        expect(expandWorkspaceSkillPrompt('/deploy-notesX', skills)).toBe('/deploy-notesX');
        expect(expandWorkspaceSkillPrompt('use /deploy-notes', skills)).toBe('use /deploy-notes');
        expect(expandWorkspaceSkillPrompt('/unknown', skills)).toBe('/unknown');
        expect(expandWorkspaceSkillPrompt('plain', skills)).toBe('plain');
        for (const builtIn of ['compact', 'clear', 'goal', 'mcp', 'skills']) {
            const shadow = [{ ...skills[0]!, name: builtIn }];
            expect(expandWorkspaceSkillPrompt(`/${builtIn} x`, shadow)).toBe(`/${builtIn} x`);
        }
    });
});
