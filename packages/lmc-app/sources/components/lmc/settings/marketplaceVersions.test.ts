import { describe, expect, it, vi } from 'vitest';
import type { MarketplaceItemView, MarketplaceMcpSpec, MarketplaceVersionSnapshot } from '@/sync/apiMarketplace';

const { accountRequest } = vi.hoisted(() => ({ accountRequest: vi.fn(async (..._args: unknown[]) => ({})) }));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => null } }));

import {
    fetchMarketplaceItemVersions,
    rollbackMarketplaceItem,
    updateAdminMarketplaceItem,
    updatePersonalMarketplaceItem,
} from '@/sync/apiMarketplace';
import {
    buildEditPatch,
    createEditDraft,
    describeCredentialEffect,
    describeMcp,
    describeVersionChanges,
    editNeedsReview,
    editTarget,
    hasVersionHistory,
    isFunctionalChange,
    resolveEditSource,
} from './marketplaceVersions';

const item = (patch: Partial<MarketplaceItemView>): MarketplaceItemView => ({
    id: 'mine', kind: 'skill', scope: 'personal', name: 'Review', nameEn: 'Review', description: 'Old', descriptionEn: 'Old',
    version: 2, canEdit: true, editableItemId: 'mine', editableScope: 'personal', fields: [], ...patch,
}) as unknown as MarketplaceItemView;
const mcp: MarketplaceMcpSpec = { serverName: 'tickets', transport: 'http', url: 'https://example.com/mcp', headers: { Authorization: '', 'X-Team': '' }, fields: [], requiredHostTags: ['lan'] } as MarketplaceMcpSpec;
const tickets = item({ id: 'tickets', kind: 'mcp', mcp });
const edit = (source: MarketplaceItemView, change: Partial<ReturnType<typeof createEditDraft>>) => buildEditPatch(source, { ...createEditDraft(source), ...change });

describe('the requests', () => {
    const last = () => { const [url, init] = accountRequest.mock.calls.at(-1) as [string, { method?: string; body?: string } | undefined]; return [init?.method ?? 'GET', url, init?.body ? JSON.parse(init.body) : undefined]; };

    it('go to the place that keeps the item', async () => {
        await fetchMarketplaceItemVersions('a b', 'personal');
        expect(last()).toEqual(['GET', '/v1/lmc/marketplace/custom/a%20b/versions', undefined]);
        await fetchMarketplaceItemVersions('c', 'community');
        expect(last()[1]).toBe('/v1/lmc/marketplace/community/c/versions');
        await fetchMarketplaceItemVersions('t', 'team');
        expect(last()[1]).toBe('/v1/lmc/marketplace/admin/items/t/versions');
        await updatePersonalMarketplaceItem('a', { name: 'N', changeNote: 'why' });
        expect(last()).toEqual(['PATCH', '/v1/lmc/marketplace/custom/a', { name: 'N', changeNote: 'why' }]);
        await updateAdminMarketplaceItem('t', { name: 'N' });
        expect(last()).toEqual(['PATCH', '/v1/lmc/marketplace/admin/items/t', { name: 'N' }]);
        await rollbackMarketplaceItem('a', 'personal', 3, '  ');
        expect(last()).toEqual(['POST', '/v1/lmc/marketplace/custom/a/rollback', { targetVersion: 3 }]);
        await rollbackMarketplaceItem('t', 'team', 1, ` ${'x'.repeat(300)}`);
        expect(last()).toEqual(['POST', '/v1/lmc/marketplace/admin/items/t/rollback', { targetVersion: 1, changeNote: 'x'.repeat(240) }]);
    });
});

describe('who can edit what', () => {
    it('needs a server that numbers versions', () => {
        expect(hasVersionHistory(item({}))).toBe(true);
        expect(hasVersionHistory(item({ version: undefined }))).toBe(false);
        for (const scope of ['builtin', 'host', 'local'] as const) expect(hasVersionHistory(item({ scope }))).toBe(false);
        expect(editTarget(item({ canEdit: undefined }))).toBeNull();
        expect(editTarget(item({ scope: 'community', editableItemId: undefined }))).toBeNull();
    });

    it('leads a shared copy back to the item behind it', () => {
        const source = item({ id: 'mine' });
        const shared = item({ id: 'community-1', scope: 'community' });
        expect(resolveEditSource(shared, [shared, source])).toBe(source);
        expect(resolveEditSource(shared, [shared])).toBe(shared);
        expect(editTarget(shared)).toEqual({ id: 'mine', scope: 'personal' });
    });

    it('knows when a change is reviewed', () => {
        const share = (status: string, kind: 'skill' | 'mcp' = 'skill') => item({ kind, personal: { communityShare: { status } as any } });
        expect(editNeedsReview(item({ personal: { communityShare: null } }), false)).toBe(false);
        expect(editNeedsReview(share('taken_down'), false)).toBe(false);
        expect(editNeedsReview(share('published'), false)).toBe(true);
        expect(editNeedsReview(share('published'), true)).toBe(false);
        expect(editNeedsReview(share('published', 'mcp'), true)).toBe(true);
    });
});

describe('what an edit sends', () => {
    it('is nothing without a change', () => {
        for (const source of [tickets, item({ skill: { slug: 's', content: 'text\n' } }), item({ kind: 'mcp', mcp: { serverName: 'x', transport: 'stdio', command: 'npx', args: ['-y', 'a b', 'C:\\x'], env: { KEY: '' }, fields: [] } })]) {
            expect(edit(source, {})).toEqual({});
        }
    });

    it('never drops a stored credential, and sends no value nobody typed', () => {
        const moved = edit(tickets, { url: 'https://example.com/v2' });
        // The server deletes a header whose name is missing, so names stay with a blank value.
        expect(moved).toEqual({ mcp: { ...mcp, url: 'https://example.com/v2', headers: { Authorization: '', 'X-Team': '' } } });
        expect(moved).not.toHaveProperty('secretValues');
        expect(edit(tickets, { secrets: { Authorization: ' Bearer new ' } }).mcp?.headers).toEqual({ Authorization: 'Bearer new', 'X-Team': '' });
        expect(edit(tickets, { secrets: { Authorization: '   ' } })).toEqual({});
        expect(edit(tickets, { addedText: 'authorization: Bearer x\nX-New: 1' }).mcp?.headers).toEqual({ Authorization: 'Bearer x', 'X-Team': '', 'X-New': '1' });
        expect(edit(tickets, { removedHeaders: ['Authorization', 'X-Team'] }).mcp?.headers).toEqual({});
        const local = item({ kind: 'mcp', mcp: { serverName: 'x', transport: 'stdio', command: 'npx', env: { KEY: '' }, fields: [] } });
        expect(edit(local, { command: 'uvx' }).mcp).toEqual({ serverName: 'x', transport: 'stdio', command: 'uvx', env: { KEY: '' }, fields: [] });
    });

    it('keeps the identifiers and everything the form does not show', () => {
        const asked = { ...tickets, mcp: { ...tickets.mcp!, quickAskAllowed: true, quickAskWaitLabel: 'BI Engine' } };
        expect(edit(asked, { url: 'https://b.example' }).mcp).toMatchObject({ quickAskAllowed: true, quickAskWaitLabel: 'BI Engine' });
        // A local command has no such setting.
        expect(edit(asked, { transport: 'stdio', command: 'npx' }).mcp).not.toHaveProperty('quickAskAllowed');
        expect(edit(tickets, { url: 'https://b.example' }).mcp).toMatchObject({ serverName: 'tickets', requiredHostTags: ['lan'] });
        expect(edit(item({ skill: { slug: 's', content: 'a', tags: ['t'] } }), { content: 'b' })).toEqual({ skill: { slug: 's', content: 'b', tags: ['t'] } });
        const workflow = item({ kind: 'workflow', workflow: { slug: 'w', slashCommand: 'go', content: 'Do {{topic}} {{gone}}', requiredMcps: ['m'], requiredSkills: [], inputs: [
            { key: 'topic', label: 'My topic', required: false }, { key: 'gone', label: 'Gone', required: true }, { key: 'extra', label: 'Declared', required: false },
        ] } });
        const next = edit(workflow, { content: 'Do {{topic}} for {{who}}' }).workflow!;
        expect(next).toMatchObject({ slug: 'w', slashCommand: 'go', requiredMcps: ['m'] });
        expect(next.inputs.map((input) => [input.key, input.label])).toEqual([['topic', 'My topic'], ['extra', 'Declared'], ['who', 'who']]);
    });

    it('does not leave an English name behind', () => {
        expect(edit(item({}), { name: 'Audit' })).toEqual({ name: 'Audit', nameEn: 'Audit' });
        const both = item({ name: '审查', nameEn: 'Review', description: '旧', descriptionEn: 'Old' });
        expect(edit(both, { name: '复查' })).toEqual({ name: '复查' });
        expect(edit(both, { nameEn: 'Audit', descriptionEn: '' })).toEqual({ nameEn: 'Audit', descriptionEn: '' });
    });
});

describe('how versions differ', () => {
    const base: MarketplaceVersionSnapshot = { name: 'A', description: 'B', category: 'custom', skill: { slug: 's', content: 'one\ntwo\n' } };

    it('is said in a few words, seen from the current version', () => {
        expect(describeVersionChanges(base, { ...base }, true)).toEqual([]);
        expect(describeVersionChanges({ ...base, name: 'Z', skill: { slug: 's', content: 'one\n' } }, base, true)).toEqual(['名称', '正文 +0 −1 行']);
        expect(describeVersionChanges({ ...base, skill: { slug: 's', content: 'one\ntwo\nthree\n' } }, base, false)).toEqual(['text +1 −0 lines']);
        const connection = (patch: Partial<MarketplaceMcpSpec>): MarketplaceVersionSnapshot => ({ name: 'A', description: 'B', category: 'custom', mcp: { ...mcp, ...patch } });
        expect(describeVersionChanges(connection({ url: 'https://old.example', headers: { Authorization: '' } }), connection({}), false)).toEqual(['address', 'headers']);
        expect(describeVersionChanges(connection({ quickAskAllowed: true } as any), connection({}), false)).toEqual(['Quick Ask']);
        expect(describeVersionChanges(connection({ requiredHostTags: ['other'] } as any), connection({}), false)).toEqual(['other settings']);
    });

    it('tells a new name from new behaviour', () => {
        expect(isFunctionalChange({ ...base, name: 'Z' }, base)).toBe(false);
        expect(isFunctionalChange({ ...base, skill: { slug: 's', content: 'x' } }, base)).toBe(true);
    });

    it('names the credentials a restore costs', () => {
        const at = (headers: string[]) => ({ ...base, skill: undefined, mcp: { ...mcp, headers: Object.fromEntries(headers.map((name) => [name, ''])) } });
        expect(describeCredentialEffect(at(['A']), at(['A']), 'personal', true)).toBe('已加密的凭据不变。');
        expect(describeCredentialEffect(at(['A']), at(['A', 'B']), 'personal', true)).toBe('B 的凭据会被删除。');
        expect(describeCredentialEffect(at(['A', 'C']), at(['B']), 'team', false)).toBe('The stored value of B is deleted. A, C needs its value entered again.');
        expect(describeCredentialEffect(at([]), at([]), 'community', false)).toContain('deleted');
        expect(describeCredentialEffect(base, base, 'personal', true)).toBeNull();
    });

    it('lists a connection without any credential', () => {
        expect(describeMcp(mcp, false)).toEqual([
            { label: 'Name', value: 'tickets' }, { label: 'Transport', value: 'HTTP' }, { label: 'Address', value: 'https://example.com/mcp' }, { label: 'Headers', value: 'Authorization, X-Team' },
        ]);
        expect(describeMcp({ ...mcp, url: undefined }, true)).toContainEqual({ label: '地址', value: '由凭据提供，已隐藏' });
    });
});
