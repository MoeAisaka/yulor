import { beforeEach, describe, expect, it, vi } from 'vitest';

const m = vi.hoisted(() => ({
    items: [] as any[],
    loaded: true,
    files: vi.fn(),
    commands: vi.fn(),
    refresh: vi.fn(),
    subscribe: vi.fn(),
    toast: vi.fn(),
    open: vi.fn(),
    record: vi.fn(),
    recent: [] as string[],
    specialists: [] as any[],
    colleagues: [] as any[],
    collabRefresh: vi.fn(),
    collabSelect: vi.fn(),
}));
vi.mock('@/components/AgentInputSuggestionView', () => ({ CollaboratorMentionSuggestion: 'Collaborator', CommandSuggestion: 'Command', FileMentionSuggestion: 'File', SkillMentionSuggestion: 'Skill', SkillSetupAction: 'Setup' }));
vi.mock('@/sync/suggestionFile', () => ({ searchFiles: m.files }));
vi.mock('@/sync/suggestionCommands', () => ({ searchCommands: m.commands, isReservedCommand: (name: string) => ['compact', 'review'].includes(name) }));
vi.mock('@/sync/apiMarketplace', () => ({ getMarketplaceStoreSnapshot: () => ({ data: m.loaded ? { items: m.items } : null }), refreshMarketplaceStore: m.refresh, updateMarketplaceSubscription: m.subscribe }));
vi.mock('@/sync/workspaceSkillsStore', () => ({ getCachedWorkspaceSkills: () => [], getConfiguredWorkspaceDirs: () => [], getWorkspaceSkillsEntry: () => undefined, refreshConfiguredWorkspaceSkills: vi.fn() }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => ({ token: 'tok' }) } }));
vi.mock('@/sync/apiSpecialists', () => ({ fetchSpecialists: vi.fn().mockResolvedValue({ specialists: [] }), onSpecialistsRealtime: () => () => {} }));
vi.mock('@/sync/apiLiaison', () => ({ fetchLiaisonDirectory: vi.fn().mockResolvedValue({ available: false, colleagues: [] }), onLiaisonRealtime: () => () => {} }));
vi.mock('@/sync/collaborationMentionStore', async (original) => ({
    ...(await original<any>()),
    refreshCollaborationMentions: m.collabRefresh,
    getCachedMentionSpecialists: () => m.specialists,
    getCachedMentionColleagues: () => m.colleagues,
    getRecentCollaborationMentionKeys: () => [],
    recordCollaborationMentionSelection: m.collabSelect,
}));
vi.mock('@/sync/storage', () => ({ storage: { getState: () => ({ profile: { id: 'a' } }) } }));
vi.mock('@/sync/skillMentionStore', async (original) => ({ ...(await original<any>()), getRecentSkillKeys: () => m.recent, recordRecentSkillUse: m.record }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: m.toast }));
vi.mock('@/components/lmc/MarketplaceDialog', () => ({ openMarketplace: m.open }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en', isChineseLanguage: () => false }));

import { getSuggestions } from './suggestions';

const skill = (slug: string, patch: Record<string, unknown> = {}) => ({ id: `id-${slug}`, kind: 'skill', scope: 'team', name: slug, nameEn: slug, description: '', descriptionEn: '', policy: 'optional', enabled: false, configured: true, missingRequiredFields: [], skill: { slug, content: '' }, ...patch });
const list = async (query: string) => (await getSuggestions('s', query)).map((row) => [row.section, row.text]);
const pick = async (query: string, text: string) => (await getSuggestions('s', query)).find((row) => row.text === text)!;
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('composer suggestions', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        m.loaded = true; m.recent = ['notes'];
        m.specialists = []; m.colleagues = [];
        m.collabRefresh.mockResolvedValue(undefined);
        m.items = [skill('notes', { enabled: true }), skill('data-query', { enabled: true }), skill('charts'), skill('vault', { configured: false }), skill('compact', { enabled: true })];
        m.commands.mockImplementation(async (_s: string, q: string) => ['compact', 'clear', 'data-query'].filter((c) => c.includes(q.split(' ')[0])).map((command) => ({ command })));
        m.files.mockResolvedValue([{ fullPath: 'src/data.ts', filePath: 'src/', fileName: 'data.ts', fileType: 'file' }]);
        m.subscribe.mockResolvedValue({}); m.refresh.mockResolvedValue(undefined);
    });

    it('shows Skills alone, grouped, for the natural trigger', async () => {
        expect(await list('skill')).toEqual([['Recent', '`notes`'], ['Installed', '`data-query`'], ['Installed', '`compact`'], ['Popular', '`charts`'], ['Popular', '`vault`']]);
        expect(await list('技能:chart')).toEqual([['Popular', '`charts`']]);
        expect(m.files).not.toHaveBeenCalled();
    });

    it('keeps commands first under /, lists a Skill once, and never shadows a built-in', async () => {
        const rows = await list('/');
        expect(rows.slice(0, 3)).toEqual([['Commands', '/compact'], ['Commands', '/clear'], ['Recent', '/notes']]);
        expect(rows.filter(([, text]) => text === '/data-query')).toEqual([['Installed', '/data-query']]);
        expect(rows.filter(([, text]) => text === '/compact')).toHaveLength(1);
        expect((await list('/chart'))[0]).toEqual(['Popular', '/charts']);
        expect((await list('/skill'))[0]).toEqual(['Recent', '/notes']);
        // An argument is never offered up for replacement by a Skill.
        expect((await list('/data-query charts')).some(([section]) => section === 'Popular')).toBe(false);
    });

    it('adds named Skills below files under @, and leads with them for @skill', async () => {
        expect(await list('@data')).toEqual([['Files', '@src/data.ts'], ['Installed', '`data-query`']]);
        expect(await list('@zzzz')).toEqual([[undefined, '@src/data.ts']]);
        expect((await list('@skill'))[0]).toEqual(['Recent', '`notes`']);
        m.files.mockRejectedValueOnce(new Error('offline'));
        vi.spyOn(console, 'error').mockImplementationOnce(() => {});
        expect(await list('@data')).toEqual([['Installed', '`data-query`']]);
    });

    it('turns on a popular Skill once when it is chosen, and says so', async () => {
        const row = await pick('skill:charts', '`charts`');
        expect(row.action).toBeUndefined();
        row.onSelect!(); await settle();
        expect(m.subscribe.mock.calls).toEqual([['id-charts', { enabled: true }]]);
        expect(m.refresh).toHaveBeenCalledWith(true);
        expect(m.record).toHaveBeenCalledWith('charts');
        expect(m.toast).toHaveBeenCalledWith('charts is on', 'success');
        (await pick('skill', '`notes`')).onSelect!();
        expect(m.subscribe).toHaveBeenCalledTimes(1);
    });

    it('says when turning on failed', async () => {
        m.subscribe.mockRejectedValueOnce(new Error('no seat'));
        (await pick('skill:charts', '`charts`')).onSelect!(); await settle();
        expect(m.toast).toHaveBeenCalledWith('Could not turn on charts: no seat', 'error');
        expect(m.refresh).not.toHaveBeenCalledWith(true);
    });

    it('never turns on a Skill that still needs setup; its button opens the details', async () => {
        const row = await pick('skill:vault', '`vault`');
        row.onSelect!(); await settle();
        expect(m.subscribe).not.toHaveBeenCalled();
        const action = (row.action as any)();
        expect(action.props.label).toBe('Needs setup');
        action.props.onPress();
        expect(m.open).toHaveBeenCalledWith({ initialTab: 'skill', initialItemId: 'id-vault' });
    });

    it('loads the Marketplace when the first Skill menu opens before it did', async () => {
        m.loaded = false;
        m.refresh.mockImplementationOnce(async () => { m.loaded = true; });
        expect((await list('skill')).length).toBeGreaterThan(0);
    });

    it('shows Digital Specialists and Colleagues above Files under @, suppresses them for file paths, and records selections', async () => {
        m.specialists = [{ id: 'sp_dev', name: 'DevBot', slug: 'devbot', role: 'Dev', duty: 'Issue triage', icon: 'code', avatarUrl: null, activeRuns: 0 }];
        m.colleagues = [{ accountId: 'u_bob', displayName: 'Bob', department: 'Platform', avatarUrl: null, hasActiveSession: true, autoReadOnlyReply: true, openWork: [] }];

        const bare = await list('@');
        expect(bare.slice(0, 3)).toEqual([
            ['Digital Specialists', '@DevBot'],
            ['Colleagues · AI Liaison', '@Bob'],
            ['Files', '@src/data.ts'],
        ]);

        // Selecting a collaborator records it for the session
        const specRow = await pick('@dev', '@DevBot');
        specRow.onSelect?.();
        expect(m.collabSelect).toHaveBeenCalledWith('s', expect.objectContaining({ kind: 'specialist', mentionText: '@DevBot' }));

        // File path queries suppress collaborators cleanly
        const pathRows = await list('@src/data.ts');
        expect(pathRows.some(([sec]) => sec === 'Digital Specialists' || sec === 'Colleagues · AI Liaison')).toBe(false);

        // Restricted contexts disable collaborator mentions completely
        const restricted = (await getSuggestions('s', '@', { enableCollaborators: false })).map((r) => [r.section, r.text]);
        expect(restricted.some(([sec]) => sec === 'Digital Specialists' || sec === 'Colleagues · AI Liaison')).toBe(false);

        // Cold collaborator refresh MUST NEVER block file suggestions
        m.collabRefresh.mockImplementationOnce(() => new Promise(() => {}));
        const nonBlocking = await list('@data');
        expect(nonBlocking.some(([, text]) => text === '@src/data.ts')).toBe(true);
    });
});
