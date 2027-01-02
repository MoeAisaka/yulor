// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    api: {} as Record<string, ReturnType<typeof vi.fn>>, confirm: vi.fn(async () => true), copy: vi.fn(async () => true), toast: vi.fn(),
    account: { loaded: true, accountId: 'a', isAdmin: true, isCoAdmin: false }, tab: undefined as string | undefined, setParams: vi.fn(), width: 1280, counts: false,
    version: 0, listeners: new Set<() => void>(), prompt: vi.fn(async () => null as string | null), alert: vi.fn(), pick: vi.fn(), token: 'web-token',
}));
/** Reads the mocked surroundings again whenever `change` alters them. */
const useSurroundings = () => React.useSyncExternalStore((listener) => { mocks.listeners.add(listener); return () => mocks.listeners.delete(listener); }, () => mocks.version);
function dom(tag: string) {
    return ({ children, testID, onPress, onChangeText, value, disabled, accessibilityLabel, accessibilityState, accessibilityRole, header, right, style: _style, ...rest }: any) => React.createElement(tag, {
        'data-testid': testID, 'aria-label': accessibilityLabel, role: accessibilityRole, disabled, 'aria-selected': accessibilityState?.selected, 'aria-checked': accessibilityState?.checked,
        ...(onPress ? { onClick: onPress } : {}), ...(onChangeText ? { value: value ?? '', onChange: (event: any) => onChangeText(event.target.value), type: rest.secureTextEntry ? 'password' : undefined } : {}),
    }, tag === 'input' ? undefined : [header, children, right].map((child, index) => React.createElement(React.Fragment, { key: index }, child)));
}
vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (options: any) => options.web ?? options.default }, View: dom('div'), ScrollView: dom('div'), ActivityIndicator: dom('i'), TextInput: dom('input'),
    useWindowDimensions: () => ({ width: mocks.width, height: 900 }), StyleSheet: { hairlineWidth: 1, create: (value: any) => value },
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('expo-clipboard', () => ({ setStringAsync: mocks.copy }));
vi.mock('expo-router', () => ({ useLocalSearchParams: () => { useSurroundings(); return { tab: mocks.tab }; }, useRouter: () => ({ setParams: mocks.setParams }) }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { surface: '#fff', text: '#111', textSecondary: '#666', divider: '#eee' } } }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/Switch', () => ({ Switch: ({ value, onValueChange, testID }: any) => React.createElement('button', { 'data-testid': testID, 'aria-checked': value, onClick: () => onValueChange(!value) }) }));
vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: ({ markdown }: any) => React.createElement('article', null, markdown) }));
vi.mock('@/components/ui/tokens', () => {
    const tone = { fg: 'blue', bg: 'sky', border: 'navy' };
    return {
        uiTones: () => new Proxy({}, { get: () => tone }), uiFont: new Proxy({}, { get: () => ({}) }), uiRadius: {}, uiSpace: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 }, uiHeight: {}, uiEasing: {}, uiStableGutter: {}, touchTarget: () => ({}),
    };
});
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/hooks/usePersonalizationMotion', () => ({ usePersonalizationMotion: () => 'off' }));
vi.mock('@/sync/personalization', () => ({ motionDuration: () => 0 }));
vi.mock('@/modal', () => ({ Modal: { confirm: mocks.confirm, alert: mocks.alert, prompt: mocks.prompt } }));
vi.mock('@/text', () => ({ t: (key: string, params?: { count?: number }) => key.replace('lmc.memory.', '') + (mocks.counts && params?.count !== undefined ? `(${params.count})` : ''), getDateLocale: () => 'en-US' }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => '' }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => null } }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => mocks.account }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: () => 'now' }));
vi.mock('@/sync/apiMemory', async (original) => {
    const real = await original<Record<string, unknown>>();
    return { ...real, ...Object.fromEntries(Object.entries(real).filter(([name, value]) => typeof value === 'function' && !/^(isMemoryAborted|isMemoryAccessLost|MemoryApiError)$/.test(name)).map(([name]) => [name, (...args: unknown[]) => mocks.api[name](...args)])) };
});
vi.mock('./memoryUi', async (original) => ({ ...(await original<Record<string, unknown>>()), pickJsonFile: mocks.pick }));
vi.mock('../elevation', () => ({ lmcSurfaceBorder: () => ({}), lmcElevation: () => ({}) }));
vi.mock('../lmcColors', () => ({ lmcColors: () => new Proxy({}, { get: () => 'gray' }) }));
vi.mock('../Toast', () => ({ showToast: mocks.toast }));
vi.mock('../desktopShell', () => ({ useDesktopPane: () => { useSurroundings(); return { desktop: mocks.width > 800, width: mocks.width }; } }));
vi.mock('../StandalonePage', () => ({ StandalonePage: ({ title, headerRight, children }: any) => React.createElement('main', null, React.createElement('h1', null, title), headerRight, children) }));
vi.mock('../SegmentedTabs', () => ({
    SegmentedTabs: ({ items, selected, onSelect, idPrefix }: any) => React.createElement('nav', null, items.map((item: any) => React.createElement('button', { key: item.value, 'data-testid': `${idPrefix}-tab-${item.value}`, 'aria-selected': item.value === selected, onClick: () => onSelect(item.value) }, item.label))),
}));

import { MemoryApiError, type MemoryItem } from '@/sync/apiMemory';
import { MemoryPage } from './MemoryPage';

const item = (patch: Partial<MemoryItem> = {}): MemoryItem => ({
    id: 'm1', spaceId: 'personal:a', title: 'Release steps', content: '# Steps', labels: ['release'], unitType: 'fact', importance: 0.5, claimStatus: 'asserted', lifecycleState: 'active',
    evolvesFromId: null, evolvesRelation: null, sourceKind: 'manual', sourceRef: null, eventStart: null, eventEnd: null, createdAt: '2027-01-01T00:00:00Z', updatedAt: '2027-01-01T00:00:00Z', ...patch,
});
const token = { id: 'k1', name: 'Codex', tokenKind: 'personal', tokenPrefix: 'ymem_p_abc', pinnedSpaceId: null, allowedTools: null, createdAt: '2027-01-01T00:00:00Z', lastUsedAt: null, expiresAt: null, revokedAt: null };
const http = { type: 'http', url: 'https://example.test/mcp', headers: { Authorization: 'Bearer ymem_p_once' } };
const issued = { ...token, id: 'k2', token: 'ymem_p_once', snippets: { claude: { mcpServers: { memory: http } }, codex: '[mcp_servers.memory]', agy: { mcpServers: { memory: { serverUrl: http.url, headers: http.headers } } } } };
const config = { memoryBackend: 'native', embedding: { enabled: false, timeoutMs: 2500, allowPrivateEndpoint: false, apiKeyConfigured: true, baseUrl: 'https://example.test/v1' } };

let host: HTMLElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 5)); });
const press = async (id: string) => { if (!$(id)) throw new Error(`nothing to press: ${id}`); act(() => $(id)!.click()); await settle(); };
const type = (id: string, value: string) => act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call($(id), value);
    $(id)!.dispatchEvent(new Event('input', { bubbles: true }));
});
/** The window is resized or another tab is opened, with the page left standing. */
const change = async (patch: Partial<typeof mocks>) => { act(() => { Object.assign(mocks, patch, { version: mocks.version + 1 }); for (const listener of [...mocks.listeners]) listener(); }); await settle(); };
const value = (id: string) => ($(id) as HTMLInputElement).value;
const later = <T,>() => { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
/** A press that started on what was on screen a moment ago: the handler as it was, whatever is shown by now. */
const heldPress = (id: string) => { const node = $(id)! as any; return node[Object.keys(node).find((key) => key.startsWith('__reactProps'))!].onClick as () => void; };
let shown = 0;
const render = async () => { act(() => root.render(React.createElement(MemoryPage, { key: ++shown }))); await settle(); };

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.clearAllMocks();
    Object.assign(mocks, { account: { loaded: true, accountId: 'a', isAdmin: true, isCoAdmin: false }, tab: undefined, width: 1280, counts: false });
    mocks.api = {
        listMemorySpaces: vi.fn(async () => [{ id: 'personal:a', kind: 'personal', writable: true }, { id: 'shared-all', kind: 'company', writable: false }, { id: 'service:bot', kind: 'service', writable: false, explicit: true }]),
        getWorkingMemory: vi.fn(async () => []), searchMemories: vi.fn(async () => ({ searchMode: 'lexical_fallback', items: [item()] })), getMemoryById: vi.fn(async () => item()),
        getMemoryConfig: vi.fn(async () => config), updateMemoryConfig: vi.fn(async (input: any) => ({ ...config, ...(input.memoryBackend ? { memoryBackend: input.memoryBackend } : {}) })),
        addMemory: vi.fn(async () => item({ id: 'm2', title: 'New' })), updateMemory: vi.fn(async () => item()), evolveMemory: vi.fn(async () => item({ id: 'm3' })), archiveMemory: vi.fn(async () => item({ lifecycleState: 'archived' })),
        listMcpTokens: vi.fn(async () => [token]), createPersonalMcpToken: vi.fn(async () => issued), revokeMcpToken: vi.fn(async () => ({ revoked: true })), listDistillRuns: vi.fn(async () => []),
        importFromNmem: vi.fn(), runShadowCompare: vi.fn(), reindexMemoryEmbeddings: vi.fn(async () => 0), createMemorySubspace: vi.fn(), updateWorkingMemory: vi.fn(), restoreMemoryBackup: vi.fn(), browseMemories: vi.fn(async () => ({ items: [], nextCursor: null })),
    };
    host = document.body.appendChild(document.createElement('div'));
    root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('the memory page', () => {
    it('opens the person’s own space and shows one memory in full', async () => {
        await render();
        expect(mocks.api.searchMemories.mock.calls[0][0]).toEqual({ spaceId: 'personal:a', query: '', limit: 100 });
        await press('memory-card-m1');
        expect($('memory-inspector')!.textContent).toContain('# Steps');
        expect($('memory-actions')).not.toBeNull();
        await press('memory-copy-id');
        expect(mocks.copy).toHaveBeenCalledWith('m1');
    });

    it('offers no change at all in a read-only space', async () => {
        mocks.api.searchMemories.mockResolvedValue({ searchMode: 'hybrid', items: [item({ spaceId: 'shared-all' })] });
        mocks.api.getMemoryById.mockResolvedValue(item({ spaceId: 'shared-all' }));
        await render();
        await press('memory-space-shared-all');
        await press('memory-card-m1');
        expect($('memory-inspector')).not.toBeNull();
        for (const id of ['memory-actions', 'memory-edit', 'memory-archive', 'memory-new', 'memory-working-edit']) expect($(id), id).toBeNull();
    });

    it('never asks for what a service keeps', async () => {
        await render();
        mocks.api.searchMemories.mockClear();
        await press('memory-space-service:bot');
        expect($('memory-service-sealed')).not.toBeNull();
        expect(mocks.api.searchMemories).not.toHaveBeenCalled();
    });

    it('asks for archived memories on their own when history is wanted', async () => {
        await render();
        mocks.api.searchMemories.mockClear();
        await press('memory-history');
        expect(mocks.api.searchMemories.mock.calls.map(([input]) => [input.includeSuperseded, input.lifecycleState])).toEqual([[true, undefined], [undefined, 'archived']]);
    });

    it('keeps what was typed when the privacy check refuses it, and says why', async () => {
        mocks.api.addMemory.mockRejectedValue(new MemoryApiError(422, 'memory_privacy_blocked', ['secret']));
        await render();
        await press('memory-new');
        await press('memory-editor-save');
        expect(mocks.api.addMemory).not.toHaveBeenCalled();
        type('memory-field-title', 'New'); type('memory-field-content', 'Body');
        await press('memory-editor-save');
        expect(mocks.api.addMemory.mock.calls[0][0]).toMatchObject({ title: 'New', content: 'Body', unitType: 'fact', spaceId: 'personal:a' });
        expect($('memory-privacy-blocked')!.textContent).toContain('reason_secret');
        expect(($('memory-field-content') as HTMLInputElement).value).toBe('Body');
        mocks.confirm.mockResolvedValueOnce(false);
        await press('memory-space-shared-all');
        expect($('memory-editor')).not.toBeNull();
    });

    it('closes on Escape from inside a field that keeps its keys to itself', async () => {
        await render();
        await press('memory-new');
        for (const phase of ['keydown', 'keyup']) {
            $('memory-field-title')!.addEventListener(phase, (event) => event.stopPropagation());
            act(() => { $('memory-field-title')!.dispatchEvent(new KeyboardEvent(phase, { key: 'Escape', bubbles: true })); });
        }
        await settle();
        expect($('memory-editor')).toBeNull();
    });

    it('follows a memory with a successor', async () => {
        await render();
        await press('memory-card-m1');
        await press('memory-evolve');
        await press('memory-relation-enriches');
        await press('memory-editor-save');
        expect(mocks.api.evolveMemory.mock.calls[0][0]).toMatchObject({ id: 'm1', spaceId: 'personal:a', relation: 'enriches', memory: { title: 'Release steps' } });
    });

    it('explains itself while another backend is active, and leads an administrator to the switch', async () => {
        mocks.api.listMemorySpaces.mockRejectedValue(new MemoryApiError(409, 'native_memory_disabled'));
        await render();
        expect($('memory-external')).not.toBeNull();
        expect($('memory-explorer')).toBeNull();
        await press('memory-external-admin');
        expect(mocks.setParams).toHaveBeenCalledWith({ tab: 'admin' });
    });
});

describe('tokens', () => {
    it('shows a new token once and forgets it', async () => {
        mocks.tab = 'tokens';
        await render();
        await press('memory-token-new-personal');
        type('memory-token-name', 'Laptop');
        await press('memory-token-create');
        expect(mocks.api.createPersonalMcpToken).toHaveBeenCalledWith({ name: 'Laptop', expiresInDays: 90 });
        expect($('memory-token-secret')!.textContent).toContain('ymem_p_once');
        await press('memory-snippet-codex');
        await press('memory-snippet-copy');
        expect(mocks.copy).toHaveBeenLastCalledWith('[mcp_servers.memory]');
        await press('memory-token-done');
        expect(host.textContent).not.toContain('ymem_p_once');
    });
    it('revokes only after a yes', async () => {
        mocks.tab = 'tokens';
        await render();
        mocks.confirm.mockResolvedValueOnce(false);
        await press('memory-token-revoke-k1');
        expect(mocks.api.revokeMcpToken).not.toHaveBeenCalled();
        await press('memory-token-revoke-k1');
        expect(mocks.api.revokeMcpToken).toHaveBeenCalledOnce();
    });
    it('keeps service tokens and governance to those the server lets in', async () => {
        mocks.tab = 'admin';
        mocks.account = { loaded: true, accountId: 'a', isAdmin: false, isCoAdmin: false };
        await render();
        expect([$('memory-tab-admin'), $('memory-admin')]).toEqual([null, null]);
        expect(mocks.api.getMemoryConfig).not.toHaveBeenCalled();
        mocks.tab = 'tokens';
        mocks.account = { ...mocks.account, accountId: 'b', isCoAdmin: true };
        await render();
        expect($('memory-tokens-service')).not.toBeNull();
        expect($('memory-tab-admin')).toBeNull();
    });
    it('can still revoke, but not create, while another backend is active', async () => {
        mocks.tab = 'tokens';
        mocks.api.listMemorySpaces.mockRejectedValue(new MemoryApiError(409, 'native_memory_disabled'));
        await render();
        expect($('memory-token-new-personal')).toBeNull();
        expect($('memory-token-revoke-k1')).not.toBeNull();
    });
});

describe('governance', () => {
    it('switches the backend after a yes and says when the server overrules it', async () => {
        mocks.tab = 'admin';
        mocks.api.updateMemoryConfig.mockResolvedValue(config);
        await render();
        await press('memory-backend-tab-dual-shadow');
        expect(mocks.api.updateMemoryConfig).toHaveBeenCalledWith({ memoryBackend: 'dual-shadow' });
        expect($('memory-backend-overridden')).not.toBeNull();
    });
    it('chooses a space by itself even when the spaces arrive after the settings', async () => {
        mocks.tab = 'admin';
        let arrive: (spaces: unknown[]) => void = () => {};
        mocks.api.listMemorySpaces.mockReturnValue(new Promise((resolve) => { arrive = resolve; }));
        await render();
        expect(($('memory-export') as HTMLButtonElement).disabled).toBe(true);
        arrive([{ id: 'personal:a', kind: 'personal', writable: true }]);
        await settle();
        expect($('memory-import-target-personal:a')!.getAttribute('aria-checked') ?? $('memory-import-target-personal:a')!.getAttribute('aria-selected')).toBe('true');
        expect(($('memory-export') as HTMLButtonElement).disabled).toBe(false);
    });
    it('never shows the saved key and leaves it alone unless one is typed', async () => {
        mocks.tab = 'admin';
        await render();
        expect(($('memory-embedding-key') as HTMLInputElement).value).toBe('');
        await press('memory-embedding-save');
        expect(mocks.api.updateMemoryConfig.mock.calls[0][0].embedding).not.toHaveProperty('apiKey');
        type('memory-embedding-url', 'https://other.test/v1');
        expect(host.textContent).toContain('keyDropped');
    });
});

const snapshot = (summary: string) => ({ id: summary, spaceId: 'personal:a', summary, highlightsJson: '[]', compiledBy: 'manual', compiledAt: '2027-01-01T00:00:00Z' });
const forbidden = () => new MemoryApiError(403, 'memory_forbidden');
const disabled = () => new MemoryApiError(403, 'memory_disabled');

describe('bringing memories over', () => {
    const result = (patch: object = {}) => ({ dryRun: true, wouldInsert: 1, wouldUpdate: 0, inserted: 0, updated: 0, skipped: 0, conflicts: [], ...patch });
    const clash = (...ids: string[]) => ids.map((recordId) => ({ recordId, reason: 'local_modified' }));
    const file = (records: object[]) => ({ name: 'export.json', text: JSON.stringify(records) });
    const sent = (index = -1) => mocks.api.importFromNmem.mock.calls.at(index)![0];
    const disabledButton = (id: string) => ($(id) as HTMLButtonElement).disabled;
    beforeEach(async () => {
        mocks.tab = 'admin';
        mocks.api.listMemorySpaces.mockResolvedValue([{ id: 'personal:a', kind: 'personal', writable: true }, { id: 'personal:a:lab', kind: 'personal', writable: true, explicit: true }]);
        await render();
    });
    const remote = async (key = 'old-key') => { await press('memory-import-from-remote'); type('memory-import-url', 'https://old.test'); if (key) type('memory-import-key', key); };

    it('ignores a preview whose form has changed meanwhile, even back again (P1-1)', async () => {
        const slow = later<unknown>();
        mocks.api.importFromNmem.mockReturnValueOnce(slow.promise);
        await remote();
        await press('memory-import-preview');
        const signal: AbortSignal = mocks.api.importFromNmem.mock.calls[0][1];
        type('memory-import-url', 'https://new.test');
        type('memory-import-url', 'https://old.test');
        expect(signal.aborted).toBe(true);
        slow.resolve(result({ previewToken: 'tok' }));
        await settle();
        expect($('memory-import-commit')).toBeNull();
        expect(disabledButton('memory-import-preview')).toBe(false);
    });

    it('voids the preview on every change of place, source, address or file (P1-1)', async () => {
        mocks.api.importFromNmem.mockResolvedValue(result({ previewToken: 'tok' }));
        mocks.pick.mockResolvedValue(file([{ id: 'a', title: 'A', content: 'a' }]));
        await remote();
        const changes: [string, () => unknown][] = [
            ['target', () => press('memory-import-target-personal:a:lab')], ['source', () => type('memory-import-source', 'other')], ['address', () => type('memory-import-url', 'https://new.test')],
            ['private', () => press('memory-import-private')], ['key', () => type('memory-import-key', 'k')], ['origin', () => press('memory-import-from-file')],
        ];
        for (const [name, alter] of changes) {
            await press('memory-import-preview');
            expect($('memory-import-commit'), name).not.toBeNull();
            await alter(); await settle();
            expect($('memory-import-commit'), name).toBeNull();
        }
        await press('memory-import-pick');
        await press('memory-import-preview');
        expect($('memory-import-commit')).not.toBeNull();
        await press('memory-import-pick');
        expect($('memory-import-commit')).toBeNull();
    });

    it('writes nothing when the form moved on while the question was open (P1-1)', async () => {
        mocks.api.importFromNmem.mockResolvedValue(result({ previewToken: 'tok', conflicts: clash('a') }));
        await remote();
        await press('memory-import-preview');
        await press('memory-conflict-a');
        const answer = later<boolean>();
        mocks.confirm.mockReturnValueOnce(answer.promise);
        await press('memory-import-commit');
        type('memory-import-url', 'https://new.test');
        answer.resolve(true);
        await settle();
        expect(mocks.api.importFromNmem).toHaveBeenCalledOnce();
    });

    it('commits exactly what was previewed and only the ticked records, without the key (P1-2, P1-3)', async () => {
        mocks.api.importFromNmem.mockResolvedValueOnce(result({ previewToken: 'tok', previewDigest: 'd', conflicts: [...clash('a', 'b', '#3'), { recordId: 'c', reason: 'parent_conflict' }] }));
        await remote();
        await press('memory-import-preview');
        expect(sent()).toMatchObject({ dryRun: true, remote: { baseUrl: 'https://old.test', apiKey: 'old-key' } });
        expect([disabledButton('memory-conflict-#3'), disabledButton('memory-conflict-c')]).toEqual([true, true]);
        await press('memory-conflict-a');
        mocks.api.importFromNmem.mockResolvedValueOnce(result({ inserted: 1, updated: 1, conflicts: clash('b') }));
        await press('memory-import-commit');
        expect(sent()).toEqual({ spaceId: 'personal:a', sourceSpaceId: 'default', dryRun: false, remote: { baseUrl: 'https://old.test' }, previewToken: 'tok', previewDigest: 'd', overwriteRecordIds: ['a'] });
        expect($('memory-import-done')).not.toBeNull();
        expect(value('memory-import-key')).toBe('');
    });

    it('asks for a new preview when the old one no longer holds (P1-2)', async () => {
        mocks.api.importFromNmem.mockResolvedValueOnce(result({ previewToken: 'tok', conflicts: clash('a') }));
        await remote();
        await press('memory-import-preview');
        await press('memory-conflict-a');
        mocks.api.importFromNmem.mockRejectedValueOnce(new MemoryApiError(409, 'memory_import_stale_preview'));
        await press('memory-import-commit');
        expect($('memory-import-stale')!.textContent).toContain('error_memory_import_stale_preview');
        expect($('memory-import-commit')).toBeNull();
        mocks.api.importFromNmem.mockResolvedValueOnce(result({ previewToken: 'tok2', conflicts: clash('a') }));
        await press('memory-import-preview');
        expect($('memory-import-stale')).toBeNull();
        expect($('memory-conflict-a')!.getAttribute('aria-checked')).toBe('false');
    });

    it('never carries a key over to another address or another visit (P1-3)', async () => {
        await remote();
        type('memory-import-url', 'https://old.test/');
        expect(value('memory-import-key')).toBe('');
        type('memory-import-key', 'again');
        await press('memory-import-from-file');
        await press('memory-import-from-remote');
        expect(value('memory-import-key')).toBe('');
        type('memory-import-key', 'again');
        await change({ tab: 'tokens' });
        await change({ tab: 'admin' });
        await press('memory-import-from-remote');
        expect(value('memory-import-key')).toBe('');
    });

    it('asks before an earlier version is overwritten along with a blocked one, and only then (P2-1)', async () => {
        mocks.pick.mockResolvedValue(file([{ id: 'a', title: 'A', content: 'a' }, { id: 'b', title: 'B', content: 'b', evolves_from: 'a' }, { id: 'c', title: 'C', content: 'c', evolves_from: 'a' }]));
        mocks.api.importFromNmem.mockResolvedValue(result({ conflicts: [...clash('a', 'c'), { recordId: 'b', reason: 'parent_conflict' }] }));
        await press('memory-import-pick');
        await press('memory-import-preview');
        const on = () => ['a', 'b', 'c'].filter((id) => $(`memory-conflict-${id}`)!.getAttribute('aria-checked') === 'true');
        await press('memory-conflict-c');
        expect(on()).toEqual(['c']);
        expect(mocks.confirm).not.toHaveBeenCalled();
        mocks.confirm.mockResolvedValueOnce(false);
        await press('memory-conflict-b');
        expect(on()).toEqual(['c']);
        await press('memory-conflict-b');
        expect(on()).toEqual(['a', 'b', 'c']);
        await press('memory-import-commit');
        expect(sent()).toMatchObject({ dryRun: false, overwriteRecordIds: ['c', 'a'] });
        expect(sent()).not.toHaveProperty('overwriteLocal');
    });

    it('reaches every conflict, page by page (P2-1)', async () => {
        mocks.api.importFromNmem.mockResolvedValue(result({ previewToken: 'tok', conflicts: clash(...Array.from({ length: 250 }, (_, index) => `r${index}`)) }));
        await remote();
        await press('memory-import-preview');
        const rows = () => [...host.querySelectorAll('[data-testid^="memory-conflict-r"]')].map((row) => row.getAttribute('data-testid'));
        const seen = new Set(rows());
        await press('memory-conflicts-next'); rows().forEach((row) => seen.add(row));
        await press('memory-conflicts-next'); rows().forEach((row) => seen.add(row));
        expect([seen.size, disabledButton('memory-conflicts-next')]).toEqual([250, true]);
        await press('memory-conflict-r249');
        await press('memory-import-commit');
        expect(sent().overwriteRecordIds).toEqual(['r249']);
    });
});

describe('what was typed', () => {
    it('outlives a resize, another tab and a closed door (P2-2)', async () => {
        await render();
        await press('memory-new');
        type('memory-field-title', 'Draft');
        for (const [width, frame] of [[1280, 'memory-pane'], [1000, 'memory-sheet'], [390, 'memory-sheet'], [1280, 'memory-pane']] as const) {
            await change({ width });
            expect([$(frame) !== null, value('memory-field-title')], String(width)).toEqual([true, 'Draft']);
        }
        await change({ tab: 'tokens' });
        await change({ tab: 'admin' });
        await change({ tab: undefined });
        expect(value('memory-field-title')).toBe('Draft');
        mocks.api.listMemorySpaces.mockRejectedValue(new MemoryApiError(409, 'native_memory_disabled'));
        await change({ tab: 'tokens' });
        await change({ tab: undefined });
        expect($('memory-external')).not.toBeNull();
        expect([$('memory-field-title'), $('memory-card-m1')]).toEqual([null, null]);
        expect($('memory-editor-closed')).not.toBeNull();
        mocks.api.listMemorySpaces.mockResolvedValue([{ id: 'personal:a', kind: 'personal', writable: true }]);
        await change({ tab: 'tokens' });
        await change({ tab: undefined });
        expect(value('memory-field-title')).toBe('Draft');
        expect(mocks.confirm).not.toHaveBeenCalled();
    });

    it('is asked about once before another space takes over, working memory included (P2-2)', async () => {
        await render();
        await press('memory-working-edit');
        type('memory-working-summary', 'Typed');
        await change({ width: 390 });
        await change({ width: 1280, tab: 'tokens' });
        await change({ tab: undefined });
        expect(value('memory-working-summary')).toBe('Typed');
        await press('memory-new');
        type('memory-field-title', 'Draft');
        mocks.confirm.mockResolvedValueOnce(false);
        await press('memory-space-shared-all');
        expect([value('memory-working-summary'), value('memory-field-title')]).toEqual(['Typed', 'Draft']);
        expect(mocks.confirm).toHaveBeenCalledOnce();
        await press('memory-space-shared-all');
        expect(mocks.confirm).toHaveBeenCalledTimes(2);
        expect([$('memory-editor'), $('memory-working-summary')]).toEqual([null, null]);
    });

    it('counts for working memory alone as well, typed or on its way (P2-2)', async () => {
        const slow = later<unknown>();
        mocks.api.updateWorkingMemory.mockReturnValue(slow.promise);
        await render();
        await press('memory-working-edit');
        type('memory-working-summary', 'Typed');
        mocks.confirm.mockResolvedValueOnce(false);
        await press('memory-space-shared-all');
        expect(value('memory-working-summary')).toBe('Typed');
        expect(mocks.confirm).toHaveBeenCalledOnce();
        await press('memory-working-save');
        await press('memory-space-shared-all');
        expect(mocks.alert).toHaveBeenCalledWith('savingTitle', 'savingBody');
        slow.resolve(snapshot('Typed'));
        await settle();
        expect($('memory-working')!.textContent).toContain('Typed');
    });

    it('is not let go of while it is being saved (P2-2)', async () => {
        const slow = later<MemoryItem>();
        mocks.api.addMemory.mockReturnValue(slow.promise);
        await render();
        await press('memory-new');
        type('memory-field-title', 'New'); type('memory-field-content', 'Body');
        await press('memory-editor-save');
        await press('memory-space-shared-all');
        expect(mocks.alert).toHaveBeenCalledWith('savingTitle', 'savingBody');
        expect(mocks.confirm).not.toHaveBeenCalled();
        await change({ width: 390, tab: 'tokens' });
        slow.resolve(item({ id: 'm2', title: 'New' }));
        await settle();
        expect(mocks.toast).toHaveBeenCalledWith('saved', 'success');
        await change({ tab: undefined });
        expect($('memory-editor')).toBeNull();
    });

    it('leaves labels alone unless they are changed one by one (P2-9)', async () => {
        const own = item({ labels: ['a,b', 'c'] });
        mocks.api.searchMemories.mockResolvedValue({ searchMode: 'hybrid', items: [own] });
        mocks.api.getMemoryById.mockResolvedValue(own);
        await render();
        await press('memory-card-m1');
        await press('memory-edit');
        type('memory-field-title', 'Renamed');
        await press('memory-editor-save');
        expect(mocks.api.updateMemory.mock.calls[0][0].patch).toEqual({ title: 'Renamed' });
        await press('memory-edit');
        await press('memory-label-remove-1');
        type('memory-field-labels', 'x, y');
        await press('memory-label-add');
        await press('memory-editor-save');
        expect(mocks.api.updateMemory.mock.calls[1][0].patch).toEqual({ labels: ['a,b', 'x, y'] });
    });
});

describe('what the server closes', () => {
    it('takes the text and every action off the screen and asks again what is open (P2-3)', async () => {
        for (const error of [new MemoryApiError(401, 'unauthorized'), forbidden(), new MemoryApiError(409, 'native_memory_disabled')]) {
            await render();
            await press('memory-card-m1');
            expect($('memory-inspector')!.textContent).toContain('# Steps');
            mocks.api.getMemoryById.mockRejectedValue(error);
            mocks.api.searchMemories.mockRejectedValue(error);
            const asked = [mocks.api.listMemorySpaces.mock.calls.length, mocks.api.getMemoryConfig.mock.calls.length];
            await change({ tab: 'tokens' });
            const before = mocks.api.listMemorySpaces.mock.calls.length;
            await change({ tab: undefined });
            expect(host.textContent, error.code).not.toContain('# Steps');
            expect([$('memory-actions'), $('memory-card-m1')], error.code).toEqual([null, null]);
            expect($('memory-inspector-error'), error.code).not.toBeNull();
            expect(mocks.api.listMemorySpaces.mock.calls.length).toBeGreaterThan(before + 1);
            expect(mocks.api.getMemoryConfig.mock.calls.length).toBeGreaterThan(asked[1]);
            mocks.api.getMemoryById.mockResolvedValue(item());
            mocks.api.searchMemories.mockResolvedValue({ searchMode: 'hybrid', items: [item()] });
        }
    });

    it('drops the list’s own copy too when opening a memory is refused (P2-3)', async () => {
        mocks.api.getMemoryById.mockRejectedValue(forbidden());
        await render();
        await press('memory-card-m1');
        expect($('memory-inspector-error')).not.toBeNull();
        expect([$('memory-actions'), $('memory-card-m1')]).toEqual([null, null]);
        expect(host.textContent).not.toContain('Steps');
    });

    it('reads a memory again when a change to it is refused (P2-3)', async () => {
        await render();
        await press('memory-card-m1');
        mocks.api.archiveMemory.mockRejectedValue(forbidden());
        mocks.api.getMemoryById.mockRejectedValue(forbidden());
        await press('memory-archive');
        expect($('memory-actions')).toBeNull();
    });

    it('says so when a memory could not be read again, and keeps the list’s copy (P2-3)', async () => {
        mocks.api.getMemoryById.mockRejectedValue(new MemoryApiError(0, 'network'));
        await render();
        await press('memory-card-m1');
        expect($('memory-inspector-error')!.textContent).toContain('error_network');
        expect($('memory-inspector')!.textContent).toContain('# Steps');
    });

    it('clears the list when searching is refused (P2-3)', async () => {
        await render();
        mocks.api.searchMemories.mockRejectedValue(forbidden());
        await press('memory-type-fact');
        expect($('memory-card-m1')).toBeNull();
        expect($('memory-list-error')).not.toBeNull();
    });

    it('still lists and revokes tokens while memory is off for the account (P2-4)', async () => {
        mocks.tab = 'tokens';
        mocks.api.listMemorySpaces.mockRejectedValue(disabled());
        await render();
        expect(host.querySelectorAll('[data-testid="memory-disabled"]')).toHaveLength(1);
        expect($('memory-tokens-paused-personal')!.textContent).toContain('tokensPausedDisabled');
        expect([$('memory-token-new-personal'), $('memory-token-new-service')]).toEqual([null, null]);
        await press('memory-token-revoke-k1');
        expect(mocks.api.revokeMcpToken).toHaveBeenCalledOnce();
    });
});

describe('answers out of order', () => {
    it('drops a comparison made for other questions or another space (P2-5)', async () => {
        mocks.tab = 'admin';
        const answer = { spaceId: 'shared-all', limit: 5, results: [], overlapAtK: 1, latencyMs: { native: { p50: 1, p95: 1, count: 1 }, external: { p50: 1, p95: 1, count: 1 } } };
        await render();
        for (const alter of [() => type('memory-shadow-queries', 'other'), () => press('memory-shadow-space-personal:a')]) {
            type('memory-shadow-queries', 'first');
            const slow = later<unknown>();
            mocks.api.runShadowCompare.mockReturnValueOnce(slow.promise);
            await press('memory-shadow-run');
            await alter();
            slow.resolve(answer);
            await settle();
            expect($('memory-shadow-result')).toBeNull();
        }
        mocks.api.runShadowCompare.mockResolvedValueOnce(answer);
        await press('memory-shadow-run');
        expect($('memory-shadow-result')).not.toBeNull();
        type('memory-shadow-queries', 'again');
        expect($('memory-shadow-result')).toBeNull();
    });

    it('never puts an older reading over a saved working memory (P2-6)', async () => {
        const [all, one] = [later<unknown>(), later<unknown>()];
        mocks.api.getWorkingMemory.mockImplementation((spaceId?: string) => (spaceId ? one : all).promise);
        mocks.api.updateWorkingMemory.mockResolvedValue(snapshot('Saved'));
        await render();
        await press('memory-working-edit');
        type('memory-working-summary', 'Saved');
        await press('memory-working-save');
        all.resolve([snapshot('Old')]); one.resolve([snapshot('Old')]);
        await settle();
        expect($('memory-working')!.textContent).toContain('Saved');
        expect($('memory-working')!.textContent).not.toContain('Old');
    });
});

describe('settings', () => {
    const embedded = { ...config, embedding: { ...config.embedding, enabled: true, model: 'demo' } };
    it('are in effect, and the typed key gone, before indexing starts; leaving stops it (P2-7)', async () => {
        mocks.tab = 'admin';
        mocks.api.getMemoryConfig.mockResolvedValue(embedded);
        mocks.api.updateMemoryConfig.mockResolvedValue({ ...embedded, embedding: { ...embedded.embedding, model: 'newer' } });
        const slow = later<number>();
        mocks.api.reindexMemoryEmbeddings.mockReturnValue(slow.promise);
        await render();
        type('memory-embedding-key', 'typed-key');
        await press('memory-embedding-rebuild');
        expect([value('memory-embedding-key'), value('memory-embedding-model')]).toEqual(['', 'newer']);
        const [spaces, { signal, onProgress }] = mocks.api.reindexMemoryEmbeddings.mock.calls[0];
        expect(spaces).toEqual(['personal:a', 'shared-all']);
        act(() => onProgress(7));
        expect($('memory-reindexing')).not.toBeNull();
        expect(signal.aborted).toBe(false);
        await change({ tab: 'tokens' });
        expect(signal.aborted).toBe(true);
    });

    it('keep the new address when only the indexing fails (P2-7)', async () => {
        mocks.tab = 'admin';
        mocks.api.getMemoryConfig.mockResolvedValue(embedded);
        mocks.api.updateMemoryConfig.mockResolvedValue(embedded);
        mocks.api.reindexMemoryEmbeddings.mockRejectedValue(new MemoryApiError(503, 'reindex_stalled'));
        await render();
        type('memory-embedding-key', 'typed-key');
        await press('memory-embedding-rebuild');
        expect($('memory-reindex-error')).not.toBeNull();
        expect(value('memory-embedding-key')).toBe('');
    });

    it('count even when the person left before the switch was through (P2-8)', async () => {
        mocks.tab = 'admin';
        const slow = later<unknown>();
        mocks.api.updateMemoryConfig.mockReturnValue(slow.promise);
        await render();
        await press('memory-backend-tab-dual-shadow');
        await change({ tab: undefined });
        slow.resolve({ ...config, memoryBackend: 'dual-shadow' });
        await settle();
        expect($('memory-dual')).not.toBeNull();
        mocks.api.getMemoryConfig.mockResolvedValue({ ...config, memoryBackend: 'dual-shadow' });
        await change({ tab: 'admin' });
        expect($('memory-backend-tab-dual-shadow')!.getAttribute('aria-selected')).toBe('true');
    });

    it('are read again on the way in and when the server says it is switched off (P2-8)', async () => {
        await render();
        const count = () => mocks.api.getMemoryConfig.mock.calls.length;
        let before = count();
        mocks.api.getMemoryConfig.mockResolvedValue({ ...config, memoryBackend: 'external-nmem' });
        await change({ tab: 'admin' });
        expect(count()).toBeGreaterThan(before);
        expect($('memory-backend-tab-external-nmem')!.getAttribute('aria-selected')).toBe('true');
        before = count();
        mocks.api.listMemorySpaces.mockRejectedValue(new MemoryApiError(409, 'native_memory_disabled'));
        await change({ tab: undefined });
        expect($('memory-external')).not.toBeNull();
        expect(count()).toBeGreaterThan(before);
    });
});

describe('scope and spaces', () => {
    it('tells what a token reaches, on the form and in the list, with a single space too (P1-4)', async () => {
        mocks.tab = 'tokens';
        mocks.api.listMcpTokens.mockResolvedValue([token, { ...token, id: 'k3', pinnedSpaceId: 'personal:a' }]);
        await render();
        expect([$('memory-token-scope-k1')!.textContent, $('memory-token-scope-k3')!.textContent]).toEqual(['scopeOwnAdmin', 'scopePinned']);
        await press('memory-token-new-personal');
        expect($('memory-token-scope-text')!.textContent).toBe('scopeOwnAdmin');
        await press('memory-token-scope-personal:a');
        expect($('memory-token-scope-text')!.textContent).toBe('scopePinned');
        type('memory-token-name', 'Pinned');
        await press('memory-token-create');
        expect(mocks.api.createPersonalMcpToken).toHaveBeenCalledWith({ name: 'Pinned', expiresInDays: 90, pinnedSpaceId: 'personal:a' });
        mocks.account = { loaded: true, accountId: 'b', isAdmin: false, isCoAdmin: true };
        await render();
        expect($('memory-token-scope-k1')!.textContent).toBe('scopeOwn');
    });

    it('reads the whole list again after a new space and opens exactly that one (P2-11)', async () => {
        const own = [{ id: 'personal:a', kind: 'personal', writable: true }, { id: 'personal:a:x:lab', kind: 'personal', writable: true, explicit: true }, { id: 'personal:a:lab', kind: 'personal', writable: true, explicit: true }];
        mocks.prompt.mockResolvedValue('lab');
        await render();
        mocks.api.createMemorySubspace.mockResolvedValue(own);
        mocks.api.listMemorySpaces.mockResolvedValue([...own, { id: 'service:bot', kind: 'service', writable: false, explicit: true }]);
        await press('memory-new-subspace');
        expect($('memory-space-service:bot')).not.toBeNull();
        expect(mocks.api.searchMemories.mock.calls.at(-1)![0].spaceId).toBe('personal:a:lab');
    });

    it('keeps the spaces already known when only reading them again fails (P2-11)', async () => {
        mocks.prompt.mockResolvedValue('lab');
        await render();
        mocks.api.createMemorySubspace.mockResolvedValue([{ id: 'personal:a', kind: 'personal', writable: true }, { id: 'personal:a:lab', kind: 'personal', writable: true, explicit: true }]);
        mocks.api.listMemorySpaces.mockRejectedValue(new MemoryApiError(0, 'network'));
        await press('memory-new-subspace');
        expect($('memory-space-service:bot')).not.toBeNull();
        expect($('memory-space-personal:a:lab')).not.toBeNull();
    });
});

describe('a draft whose space closes', () => {
    const own = { id: 'personal:a', kind: 'personal', writable: true };
    const team = (writable: boolean) => ({ id: 'dept:1', kind: 'dept', writable });
    /** The server answers the next look at the spaces like this. */
    const spacesAre = async (spaces: unknown[] | Error) => {
        if (spaces instanceof Error) mocks.api.listMemorySpaces.mockRejectedValue(spaces); else mocks.api.listMemorySpaces.mockResolvedValue(spaces);
        await change({ tab: 'tokens' });
        await change({ tab: undefined });
    };
    beforeEach(async () => {
        mocks.api.listMemorySpaces.mockResolvedValue([own, team(true)]);
        mocks.api.searchMemories.mockImplementation(async ({ spaceId }: any) => ({ searchMode: 'hybrid', items: [item({ spaceId: spaceId ?? 'personal:a' })] }));
        mocks.api.getMemoryById.mockImplementation(async ({ spaceId }: any) => item({ spaceId }));
        mocks.api.getWorkingMemory.mockResolvedValue([{ ...snapshot('Team summary'), spaceId: 'dept:1' }]);
        await render();
        await press('memory-space-dept:1');
    });
    const editMemory = async () => { await press('memory-card-m1'); await press('memory-edit'); type('memory-field-title', 'Mine'); };
    const editSummary = async () => { await press('memory-working-edit'); type('memory-working-summary', 'My summary'); };

    for (const [name, answer] of [['memory is turned off', disabled()], ['another backend takes over', new MemoryApiError(409, 'native_memory_disabled')], ['the space is taken away', [own]]] as const) {
        it(`hides the text and its buttons when ${name}, and brings them back (P2-A)`, async () => {
            await editSummary();
            await editMemory();
            const [saveMemory, saveSummary] = [heldPress('memory-editor-save'), heldPress('memory-working-save')];
            await spacesAre(answer as unknown[] | Error);
            for (const id of ['memory-editor-save', 'memory-field-title', 'memory-field-content', 'memory-working-save', 'memory-working-summary', 'memory-working-edit']) expect($(id), id).toBeNull();
            expect([$('memory-editor-closed'), $('memory-working-closed')]).not.toContain(null);
            expect(host.innerHTML).not.toMatch(/# Steps|Team summary|My summary/);
            act(() => { saveMemory(); saveSummary(); });
            await settle();
            expect(mocks.api.updateMemory).not.toHaveBeenCalled();
            expect(mocks.api.updateWorkingMemory).not.toHaveBeenCalled();
            await spacesAre([own, team(true)]);
            expect([value('memory-field-title'), value('memory-field-content'), value('memory-working-summary')]).toEqual(['Mine', '# Steps', 'My summary']);
            expect(mocks.confirm).not.toHaveBeenCalled();
            await press('memory-editor-save');
            expect(mocks.api.updateMemory.mock.calls[0][0]).toMatchObject({ spaceId: 'dept:1', patch: { title: 'Mine' } });
        });
    }

    it('keeps the text but takes saving away when the space turns read-only (P2-A)', async () => {
        await editSummary();
        await editMemory();
        const [saveMemory, saveSummary] = [heldPress('memory-editor-save'), heldPress('memory-working-save')];
        await spacesAre([own, team(false)]);
        expect([value('memory-field-title'), value('memory-working-summary')]).toEqual(['Mine', 'My summary']);
        expect([$('memory-editor-save'), $('memory-working-save')]).toEqual([null, null]);
        expect([$('memory-editor-readonly'), $('memory-working-readonly')]).not.toContain(null);
        act(() => { saveMemory(); saveSummary(); });
        await settle();
        expect(mocks.api.updateMemory).not.toHaveBeenCalled();
        expect(mocks.api.updateWorkingMemory).not.toHaveBeenCalled();
    });

    it('lets a new memory go to another space when its own turns read-only (P2-A)', async () => {
        await press('memory-new');
        type('memory-field-title', 'New'); type('memory-field-content', 'Body');
        await spacesAre([own, team(false)]);
        for (const id of ['memory-editor-save', 'memory-field-title', 'memory-field-content']) expect($(id), id).toBeNull();
        await press('memory-editor-space-personal:a');
        await press('memory-editor-save');
        expect(mocks.api.addMemory.mock.calls[0][0]).toMatchObject({ title: 'New', spaceId: 'personal:a' });
    });

    it('keeps a new memory out of sight until it has a space again, and never sends it to the one taken away (P2-A1)', async () => {
        await press('memory-new');
        type('memory-field-title', 'New'); type('memory-field-content', 'Body');
        const held = heldPress('memory-editor-save');
        const fire = async () => { act(() => held()); await settle(); expect(mocks.api.addMemory).not.toHaveBeenCalled(); };
        await spacesAre([own]);
        expect($('memory-editor-closed')).not.toBeNull();
        for (const id of ['memory-editor-save', 'memory-field-title', 'memory-field-content', 'memory-editor-space-dept:1']) expect($(id), id).toBeNull();
        await fire();
        await press('memory-editor-space-personal:a');
        expect([value('memory-field-title'), value('memory-field-content')]).toEqual(['New', 'Body']);
        // Writable again, but for another space than the one the press was for.
        await fire();
        await press('memory-editor-save');
        expect(mocks.api.addMemory.mock.calls.map(([sent]: any) => [sent.title, sent.spaceId])).toEqual([['New', 'personal:a']]);
    });

    it('does not take up a press from before access was lost once it is back, nor one from a closed editor (P2-A1)', async () => {
        await editMemory();
        const before = heldPress('memory-editor-save');
        await spacesAre(disabled());
        await spacesAre([own, team(true)]);
        act(() => before());
        await settle();
        const last = heldPress('memory-editor-save');
        mocks.confirm.mockResolvedValue(true);
        await press('memory-space-personal:a');
        expect($('memory-editor')).toBeNull();
        act(() => last());
        await settle();
        expect(mocks.api.updateMemory).not.toHaveBeenCalled();
    });

    it('sends no summary from a banner that is gone, even an untouched one (P2-A2)', async () => {
        await press('memory-working-edit');
        const held = heldPress('memory-working-save');
        await press('memory-space-personal:a');
        expect($('memory-working-save')).toBeNull();
        act(() => held());
        await settle();
        expect(mocks.confirm).not.toHaveBeenCalled();
        expect(mocks.api.updateWorkingMemory).not.toHaveBeenCalled();
    });

    it('asks before a hidden draft is given up (P2-A)', async () => {
        await editSummary();
        await spacesAre([own]);
        mocks.confirm.mockResolvedValueOnce(false);
        await press('memory-working-discard');
        expect($('memory-working-closed')).not.toBeNull();
        await press('memory-working-discard');
        expect($('memory-working-closed')).toBeNull();
    });
});

describe('a remote record that follows another', () => {
    it('promises neither a number nor that it stays out once anything is ticked (P2-B)', async () => {
        mocks.tab = 'admin';
        mocks.api.importFromNmem.mockResolvedValueOnce({ dryRun: true, wouldInsert: 1, wouldUpdate: 0, inserted: 0, updated: 0, skipped: 3, previewToken: 'tok', conflicts: [{ recordId: 'a', reason: 'local_modified' }, { recordId: 'b', reason: 'local_modified' }, { recordId: 'c', reason: 'parent_conflict' }] });
        await render();
        await press('memory-import-from-remote');
        type('memory-import-url', 'https://old.test');
        await press('memory-import-preview');
        expect($('memory-conflict-c')!.textContent).toContain('conflictFollowsShort');
        expect($('memory-conflict-c')!.textContent).not.toContain('keepLocal');
        // With nothing ticked no earlier version gives way, so the number is exact.
        expect([$('memory-import-commit')!.textContent, $('memory-import-followers')]).toEqual(['importCommit', null]);
        await press('memory-conflict-a');
        expect($('memory-import-commit')!.textContent).toBe('importCommitAtLeast');
        expect($('memory-import-followers')).not.toBeNull();
        expect([$('memory-conflict-b')!.textContent, $('memory-conflict-c')!.textContent].map((text) => /keepLocal/.test(text!))).toEqual([true, false]);
        mocks.api.importFromNmem.mockResolvedValueOnce({ dryRun: false, wouldInsert: 0, wouldUpdate: 0, inserted: 2, updated: 1, skipped: 1, conflicts: [{ recordId: 'b', reason: 'local_modified' }] });
        await press('memory-import-commit');
        expect((mocks.confirm.mock.calls.at(-1) as unknown[])[1]).toContain('importFollowers');
        expect(mocks.api.importFromNmem.mock.calls.at(-1)![0].overwriteRecordIds).toEqual(['a']);
    });
});

describe('the question before a mixed import', () => {
    it('names the least that comes in, next to what is replaced and what depends (P2-B)', async () => {
        Object.assign(mocks, { tab: 'admin', counts: true });
        mocks.api.importFromNmem.mockResolvedValueOnce({ dryRun: true, wouldInsert: 5, wouldUpdate: 2, inserted: 0, updated: 0, skipped: 2, previewToken: 'tok', conflicts: [{ recordId: 'a', reason: 'local_modified' }, { recordId: 'c', reason: 'parent_conflict' }] });
        await render();
        await press('memory-import-from-remote');
        type('memory-import-url', 'https://old.test');
        await press('memory-import-preview');
        await press('memory-conflict-a');
        mocks.confirm.mockResolvedValueOnce(false);
        await press('memory-import-commit');
        expect((mocks.confirm.mock.calls.at(-1) as unknown[])[1]).toBe('overwriteBody(1)\n\nimportCommitAtLeast(8)\n\nimportFollowers(1)');
    });
});

describe('memories written in bulk', () => {
    const lab = 'personal:a:lab';
    const done = { dryRun: false, wouldInsert: 0, wouldUpdate: 0, inserted: 1, updated: 0, skipped: 0, conflicts: [] };
    const startImport = async () => {
        mocks.pick.mockResolvedValue({ name: 'export.json', text: JSON.stringify([{ id: 'a', title: 'A', content: 'a' }]) });
        mocks.api.importFromNmem.mockResolvedValueOnce({ ...done, dryRun: true, wouldInsert: 1, inserted: 0 });
        await press('memory-import-pick');
        await press('memory-import-preview');
        await press('memory-import-commit');
    };
    const startRestore = async () => {
        mocks.pick.mockResolvedValue({ name: 'backup.json', text: JSON.stringify({ format: 'yulor-memory-v1', space: { id: lab }, units: [1], embeddings: [], runs: [] }) });
        await press('memory-restore-backup');
    };
    beforeEach(async () => {
        mocks.api.listMemorySpaces.mockResolvedValue([{ id: 'personal:a', kind: 'personal', writable: true }, { id: lab, kind: 'personal', writable: true, explicit: true }]);
        mocks.api.searchMemories.mockResolvedValue({ searchMode: 'hybrid', items: Array.from({ length: 100 }, (_, index) => item({ id: `m${index}`, spaceId: lab })) });
        mocks.api.getWorkingMemory.mockImplementation(async (spaceId?: string) => (spaceId === lab ? [{ ...snapshot('Before'), spaceId: lab }] : []));
        mocks.api.browseMemories.mockResolvedValue({ items: [{ id: 'old', title: 'Old entry', unitType: 'fact', updatedAt: '2027-01-01T00:00:00Z' }], nextCursor: null });
        await render();
        await press(`memory-space-${lab}`);
        await press('memory-browse-all');
        expect(host.textContent).toContain('Old entry');
    });
    for (const [name, start, call] of [['an import', startImport, 'importFromNmem'], ['a restore', startRestore, 'restoreMemoryBackup']] as const) {
        for (const early of [false, true]) {
            it(`show up in an explicit space after ${name}${early ? ' that ends once the person is back' : ''}, with the draft untouched (P2-C)`, async () => {
                await press('memory-working-edit');
                type('memory-working-summary', 'Draft');
                await change({ tab: 'admin' });
                const slow = later<unknown>();
                const begin = mocks.api[call];
                if (call === 'restoreMemoryBackup') begin.mockReturnValueOnce(slow.promise);
                else begin.mockImplementation(async (input: any) => (input.dryRun ? { ...done, dryRun: true, wouldInsert: 1, inserted: 0 } : slow.promise));
                await start();
                if (early) await change({ tab: undefined });
                mocks.api.getWorkingMemory.mockImplementation(async (spaceId?: string) => (spaceId === lab ? [{ ...snapshot('After'), spaceId: lab }] : []));
                mocks.api.browseMemories.mockResolvedValue({ items: [{ id: 'new', title: 'New entry', unitType: 'fact', updatedAt: '2027-01-01T00:00:00Z' }], nextCursor: null });
                slow.resolve(call === 'restoreMemoryBackup' ? { restored: 1 } : done);
                await settle();
                if (!early) await change({ tab: undefined });
                expect(host.textContent).toContain('New entry');
                expect(host.textContent).not.toContain('Old entry');
                expect(value('memory-working-summary')).toBe('Draft');
                mocks.confirm.mockResolvedValue(true);
                await press('memory-working-cancel');
                expect($('memory-working')!.textContent).toContain('After');
            });
        }
    }

    /** An import that ends while the person is back in front of what they had open. */
    const importWhile = async (reading: Promise<MemoryItem>) => {
        await change({ tab: 'admin' });
        const slow = later<unknown>();
        mocks.api.importFromNmem.mockImplementation(async (input: any) => (input.dryRun ? { ...done, dryRun: true, wouldInsert: 1, inserted: 0 } : slow.promise));
        await startImport();
        await change({ tab: undefined });
        const held = $('memory-edit') && heldPress('memory-edit');
        mocks.api.getMemoryById.mockReturnValue(reading);
        slow.resolve(done);
        await settle();
        return held;
    };

    it('are read again by an open memory, which takes no change until the new text is there (P2-C)', async () => {
        mocks.api.getMemoryById.mockResolvedValue(item({ id: 'm0', spaceId: lab, content: 'Before' }));
        await press('memory-type-fact');
        await press('memory-card-m0');
        expect($('memory-edit')!.hasAttribute('disabled')).toBe(false);
        const fresh = later<MemoryItem>();
        const held = await importWhile(fresh.promise);
        expect(['memory-edit', 'memory-evolve'].map((id) => $(id)!.hasAttribute('disabled'))).toEqual([true, true]);
        act(() => held!());
        await settle();
        expect($('memory-editor')).toBeNull();
        fresh.resolve(item({ id: 'm0', spaceId: lab, content: 'After' }));
        await settle();
        expect($('memory-inspector')!.textContent).toContain('After');
        await press('memory-edit');
        expect(value('memory-field-content')).toBe('After');
    });

    it('leave an editor that is already open as it is (P2-C)', async () => {
        mocks.api.getMemoryById.mockResolvedValue(item({ id: 'm0', spaceId: lab, content: 'Before' }));
        await press('memory-type-fact');
        await press('memory-card-m0');
        await press('memory-edit');
        type('memory-field-title', 'Mine');
        await importWhile(Promise.resolve(item({ id: 'm0', spaceId: lab, content: 'After' })));
        expect([value('memory-field-title'), value('memory-field-content')]).toEqual(['Mine', 'Before']);
    });
});

describe('indexing under settings that changed', () => {
    const embedded = (model: string) => ({ ...config, embedding: { ...config.embedding, enabled: true, model } });
    const begin = async () => {
        mocks.tab = 'admin';
        mocks.api.getMemoryConfig.mockResolvedValue(embedded('one'));
        mocks.api.updateMemoryConfig.mockResolvedValue(embedded('one'));
        const slow = later<number>();
        mocks.api.reindexMemoryEmbeddings.mockReturnValueOnce(slow.promise);
        await render();
        await press('memory-embedding-rebuild');
        const { signal, onProgress } = mocks.api.reindexMemoryEmbeddings.mock.calls.at(-1)![1] as { signal: AbortSignal; onProgress: (count: number) => void };
        act(() => onProgress(3));
        expect($('memory-reindexing')).not.toBeNull();
        return { slow, signal, onProgress };
    };
    const silent = async ({ slow, onProgress }: Awaited<ReturnType<typeof begin>>) => {
        act(() => onProgress(9));
        slow.resolve(9);
        await settle();
        expect([$('memory-reindexing'), $('memory-reindexed'), $('memory-reindex-error')]).toEqual([null, null, null]);
    };

    it('stops before the new ones are sent and never reports for them (P2-D)', async () => {
        const first = await begin();
        let stoppedFirst = false;
        mocks.api.updateMemoryConfig.mockImplementation(async () => { stoppedFirst = first.signal.aborted; return embedded('two'); });
        type('memory-embedding-model', 'two');
        type('memory-embedding-key', 'typed-key');
        await press('memory-embedding-save');
        expect(stoppedFirst).toBe(true);
        expect([value('memory-embedding-key'), value('memory-embedding-model')]).toEqual(['', 'two']);
        await silent(first);
        // The next one starts clean and speaks for itself.
        mocks.api.reindexMemoryEmbeddings.mockResolvedValueOnce(4);
        await press('memory-embedding-rebuild');
        expect($('memory-reindexed')).not.toBeNull();
        expect(mocks.api.reindexMemoryEmbeddings).toHaveBeenCalledTimes(2);
    });

    it('stops when somebody else’s change is read (P2-D)', async () => {
        const first = await begin();
        mocks.api.getMemoryConfig.mockResolvedValue(embedded('theirs'));
        mocks.api.listMemorySpaces.mockRejectedValue(new MemoryApiError(0, 'network'));
        mocks.api.listDistillRuns.mockRejectedValue(forbidden());
        await press('memory-runs-refresh');
        expect(value('memory-embedding-model')).toBe('theirs');
        expect(first.signal.aborted).toBe(true);
        await silent(first);
    });
});
