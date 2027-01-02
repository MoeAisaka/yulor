import { describe, expect, it, vi } from 'vitest';

vi.mock('@/text', () => ({ t: (key: string, args?: Record<string, unknown>) => key.replace('lmc.memory.', '') + (args ? JSON.stringify(args) : '') }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => '' }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => null } }));

import { MemoryApiError, type MemoryItem, type MemorySpace, type NmemRecord } from '@/sync/apiMemory';
import * as m from './memoryModel';

const space = (id: string, kind: MemorySpace['kind'], writable = true, more: Partial<MemorySpace> = {}): MemorySpace => ({ id, kind, writable, ...more });
const spaces = [space('service:bot', 'service', false, { explicit: true }), space('shared-all', 'company', false), space('dept:42', 'dept', false), space('personal:a', 'personal'), space('personal:a:lab', 'personal', true, { explicit: true })];
const item = (patch: Partial<MemoryItem> = {}): MemoryItem => ({
    id: 'm1', spaceId: 'personal:a', title: 'T', content: 'C', labels: ['x'], unitType: 'fact', importance: 0.5, claimStatus: 'asserted', lifecycleState: 'active',
    evolvesFromId: null, evolvesRelation: null, sourceKind: 'manual', sourceRef: null, eventStart: null, eventEnd: null, createdAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z', ...patch,
});
const record = (id: string, more: Partial<NmemRecord> = {}): NmemRecord => ({ id, title: id, content: id, ...more });

describe('spaces', () => {
    it('lists a person first and opens their own space', () => {
        expect(m.groupSpaces(spaces).map((group) => group.kind)).toEqual(['personal', 'dept', 'company', 'service']);
        expect(m.defaultSpace(spaces)?.id).toBe('personal:a');
        expect(m.defaultSpace([])).toBeNull();
    });
    it('numbers departments only when there is more than one', () => {
        expect(m.spaceLabel(spaces[2], spaces)).toBe('deptOne');
        expect(m.spaceLabel(spaces[2], [...spaces, space('dept:7', 'dept')])).toBe('deptNamed{"name":"42"}');
        expect([m.spaceLabel(spaces[3]), m.spaceLabel(spaces[4]), m.spaceLabel(spaces[0])]).toEqual(['mySpace', 'lab', 'bot']);
    });
    it('offers changes only where the server takes them', () => {
        expect(m.canEditMemory(item(), spaces)).toBe(true);
        expect(m.canEditMemory(item({ spaceId: 'shared-all' }), spaces)).toBe(false);
        expect(m.canEditMemory(item({ spaceId: 'unknown' }), spaces)).toBe(false);
        expect(m.canEditMemory(item({ sourceKind: 'resource_hub' }), spaces)).toBe(false);
        expect(m.isDirectoryOnly(spaces[0])).toBe(true);
    });
    it('reads highlights of both makers and survives a broken list', () => {
        expect(m.parseHighlights('["a",{"id":"m1","title":"b"},7]')).toEqual([{ text: 'a' }, { text: 'b', id: 'm1' }]);
        expect(m.parseHighlights('{')).toEqual([]);
    });
});

describe('a memory', () => {
    it('previews as plain text, tables included', () => {
        expect(m.memoryPreview('## Plan\n\n1. **Run** `tests`\n\n| A | B |\n|---|---|\n| c | d |\n\n[site](https://a.test)')).toBe('Plan Run tests A B c d site');
        expect(m.memoryPreview('x'.repeat(300)).length).toBe(221);
    });
    it('refuses what the server would', () => {
        const draft = { ...m.emptyDraft(), title: 'T', content: 'C' };
        expect(m.checkDraft(draft)).toBeNull();
        expect(m.checkDraft({ ...draft, title: ' ' })).toBe('title');
        expect(m.checkDraft({ ...draft, content: '' })).toBe('content');
        expect(m.checkDraft({ ...draft, labels: ['x'.repeat(129)] })).toBe('labels');
        expect(m.checkDraft({ ...draft, eventStart: '2027-02-30' })).toBe('date');
        expect(m.checkDraft({ ...draft, eventStart: '2027-02-02', eventEnd: '2027-02-01' })).toBe('dateOrder');
    });
    it('sends only what an edit changed', () => {
        expect(m.draftPatch(item(), m.draftOf(item()))).toBeNull();
        expect(m.draftPatch(item(), { ...m.draftOf(item()), title: 'N', newLabel: ' y ' })).toEqual({ title: 'N', labels: ['x', 'y'] });
        expect(m.draftPatch(item({ eventStart: '2027-01-01' }), { ...m.draftOf(item()), eventStart: '' })).toEqual({ eventStart: null });
    });
    it('never takes a label with a comma in it apart', () => {
        const own = item({ labels: ['a,b', 'c，d'] });
        expect(m.draftPatch(own, { ...m.draftOf(own), title: 'N' })).toEqual({ title: 'N' });
        expect(m.draftPatch(own, { ...m.draftOf(own), newLabel: 'e, f' })).toEqual({ labels: ['a,b', 'c，d', 'e, f'] });
        expect(m.addLabel(['a'], ' a ')).toEqual(['a']);
    });
    it('keeps one of each when two lists meet', () => {
        expect(m.mergeMemories([item()], [item(), item({ id: 'm2', lifecycleState: 'archived' })]).map(({ id }) => id).sort()).toEqual(['m1', 'm2']);
    });
    it('explains a refusal without repeating the text', () => {
        expect(m.memoryErrorText(new MemoryApiError(409, 'native_memory_disabled'))).toBe('error_native_memory_disabled');
        expect(m.memoryErrorText(new MemoryApiError(500, 'something_new'))).toBe('error_unknown');
        expect(m.memoryErrorText(new Error('secret'))).toBe('error_unknown');
        expect(m.privacyReasonLabel('secret')).toBe('reason_secret');
    });
});

describe('tokens', () => {
    it('says where a token writes and what it only reads, as the server has it', () => {
        const text = (pinned: string | null, readOnly: boolean, admin: boolean) => m.tokenScopeText({ pinned, readOnly, admin });
        expect([text('Lab', false, false), text('Lab', false, true), text('Lab', true, true)]).toEqual(['scopePinned{"name":"Lab"}', 'scopePinned{"name":"Lab"}', 'scopePinnedReadOnly{"name":"Lab"}']);
        expect([text(null, false, false), text(null, false, true), text(null, true, true)]).toEqual(['scopeOwn', 'scopeOwnAdmin', 'scopeOwnReadOnly']);
    });
    it('knows what still works', () => {
        const now = Date.parse('2027-01-02T00:00:00Z');
        expect(m.tokenState({ revokedAt: null, expiresAt: null }, now)).toBe('active');
        expect(m.tokenState({ revokedAt: null, expiresAt: '2027-01-01T00:00:00Z' }, now)).toBe('expired');
        expect(m.tokenState({ revokedAt: '2027-01-01T00:00:00Z', expiresAt: null }, now)).toBe('revoked');
        expect(m.isReadOnlyToken({ allowedTools: null })).toBe(false);
        expect(m.isReadOnlyToken({ allowedTools: ['memory_search', 'memory_add'] })).toBe(false);
        expect(m.isReadOnlyToken({ allowedTools: m.READ_ONLY_TOOLS })).toBe(true);
    });
    it('keeps reserved names away from services', () => {
        expect(['openclaw', 'service:bot-1'].every(m.isServiceSpaceId)).toBe(true);
        expect(['shared-all', 'exec-conf', 'dept-42', 'personal-a', 'Bot', '1bot', '', 'a b'].some(m.isServiceSpaceId)).toBe(false);
    });
    it('lays out the server’s own configuration for each client', () => {
        const http = { type: 'http' as const, url: 'https://example.test/mcp', headers: { Authorization: 'Bearer k' } };
        const personal = m.configSnippets({ tokenKind: 'personal', snippets: { claude: { mcpServers: { yulor: http } }, codex: '[mcp_servers.yulor]', agy: { mcpServers: { yulor: { serverUrl: http.url, headers: http.headers } } } } });
        expect(personal.map(({ key, file }) => [key, file])).toEqual([['claude', '~/.claude.json'], ['codex', '~/.codex/config.toml'], ['agy', 'mcp_config.json'], ['generic', null]]);
        expect(JSON.parse(personal[0].text)).toEqual({ mcpServers: { yulor: http } });
        expect(personal[1].text).toBe('[mcp_servers.yulor]');
        expect(JSON.parse(personal[3].text)).toEqual(http);
        const service = m.configSnippets({ tokenKind: 'service', snippets: { openclaw: { mcp: { servers: { yulor: { transport: 'streamable-http', url: http.url, headers: http.headers } } } }, generic: http } });
        expect(service.map(({ key }) => key)).toEqual(['openclaw', 'generic']);
    });
});

describe('bringing memories over', () => {
    it('reads the shapes an export comes in and drops what the server refuses', () => {
        expect(m.parseNmemExport('{"memories":[{"id":"a","title":"t","content":"c","extra":1,"metadata":{"unit_type":"fact"}}]}')).toEqual([{ id: 'a', title: 't', content: 'c', unit_type: 'fact' }]);
        expect(m.parseNmemExport('[{"id":"a","title":"t","content":"c"}]')).toHaveLength(1);
        for (const bad of ['', '{}', '[]', '[1]', '[{"id":"a"}]']) expect(m.parseNmemExport(bad), bad).toBeNull();
    });
    it('suggests only sources the server lets into a space', () => {
        expect(m.importSources(space('dept:42', 'dept')).options).toEqual(['dept-42', 'dept:42']);
        expect(m.importSources(space('shared-all', 'company')).options).toEqual(['shared-all']);
        expect(m.importSources(space('personal:a', 'personal'))).toEqual({ options: [], suggested: 'default' });
    });
    it('ties a conflict to an earlier version only when that is what holds it back', () => {
        const records = [record('a'), record('b', { evolves_from: 'a' }), record('c', { evolves_from: 'b' }), record('d', { evolves_from: 'a' }), record('e', { evolves_from: 'gone' })];
        const choices = m.conflictChoices([
            { recordId: 'a', reason: 'local_modified' }, { recordId: 'b', reason: 'parent_conflict' }, { recordId: '#3', reason: 'parent_conflict' },
            { recordId: 'd', reason: 'local_modified' }, { recordId: 'e', reason: 'parent_conflict' },
        ], records);
        expect(Object.fromEntries(choices)).toEqual({
            a: { kind: 'own', overwriteId: 'a' }, b: { kind: 'follows', root: 'a' }, '#3': { kind: 'follows', root: 'a' }, d: { kind: 'own', overwriteId: 'd' }, e: { kind: 'parent_missing' },
        });
        const taken = (...approved: string[]) => [...choices].filter(([, choice]) => m.isConflictTaken(choice, new Set(approved))).map(([id]) => id);
        // Both were edited here: agreeing to the child says nothing about its parent.
        expect(taken('d')).toEqual(['d']);
        expect(taken('a')).toEqual(['a', 'b', '#3']);
    });
    it('survives records that follow each other in a circle', () => {
        const records = [record('a', { evolves_from: 'b' }), record('b', { evolves_from: 'a' })];
        expect(m.conflictChoices([{ recordId: 'a', reason: 'parent_conflict' }, { recordId: 'b', reason: 'parent_conflict' }], records).get('a')).toEqual({ kind: 'parent_missing' });
    });
    it('offers of a remote import only what can be named', () => {
        const choices = m.conflictChoices([{ recordId: 'a', reason: 'local_modified' }, { recordId: 'b', reason: 'parent_conflict' }, { recordId: '#3', reason: 'local_modified' }], null);
        expect([...choices.values()].map(({ kind }) => kind)).toEqual(['own', 'follows_unknown', 'withheld']);
    });
    it('finds a record by its place when its id was withheld', () => {
        expect(m.recordIndex([record('a'), record('b')], '#2')).toBe(1);
        expect(m.recordIndex([record('a')], '#9')).toBe(-1);
    });
    it('knows a backup from any other file', () => {
        expect(m.readBackupHeader('{"format":"yulor-memory-v1","space":{"id":"s"},"units":[1],"embeddings":[],"runs":[]}')).toEqual({ spaceId: 's', units: 1, runs: 0 });
        for (const bad of ['{', '{}', '{"format":"yulor-memory-v2"}']) expect(m.readBackupHeader(bad)).toBeNull();
        expect(m.parseQueries(' a \n\nb\na')).toEqual(['a', 'b']);
    });
});
