// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    api: {} as Record<string, ReturnType<typeof vi.fn>>, confirm: vi.fn(async () => true), copy: vi.fn(async () => true), toast: vi.fn(),
    account: { loaded: true, accountId: 'a', isAdmin: true, isCoAdmin: false }, tab: undefined as string | undefined, setParams: vi.fn(), width: 1280,
}));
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
vi.mock('expo-router', () => ({ useLocalSearchParams: () => ({ tab: mocks.tab }), useRouter: () => ({ setParams: mocks.setParams }) }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: { surface: '#fff', text: '#111', textSecondary: '#666', divider: '#eee' } } }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/Switch', () => ({ Switch: ({ value, onValueChange, testID }: any) => React.createElement('button', { 'data-testid': testID, 'aria-checked': value, onClick: () => onValueChange(!value) }) }));
vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: ({ markdown }: any) => React.createElement('article', null, markdown) }));
vi.mock('@/components/ui/tokens', () => {
    const tone = { fg: 'blue', bg: 'sky', border: 'navy' };
    return {
        uiTones: () => new Proxy({}, { get: () => tone }), uiFont: new Proxy({}, { get: () => ({}) }), uiRadius: {}, uiSpace: {}, uiHeight: {}, uiEasing: {}, uiStableGutter: {}, touchTarget: () => ({}),
    };
});
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/hooks/usePersonalizationMotion', () => ({ usePersonalizationMotion: () => 'off' }));
vi.mock('@/sync/personalization', () => ({ motionDuration: () => 0 }));
vi.mock('@/modal', () => ({ Modal: { confirm: mocks.confirm, alert: vi.fn(), prompt: vi.fn() } }));
vi.mock('@/text', () => ({ t: (key: string) => key.replace('lmc.memory.', ''), getDateLocale: () => 'en-US' }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => '' }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => null } }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => mocks.account }));
vi.mock('@/utils/lmc/sessionStatusLine', () => ({ formatRelativeShort: () => 'now' }));
vi.mock('@/sync/apiMemory', async (original) => {
    const real = await original<Record<string, unknown>>();
    return { ...real, ...Object.fromEntries(Object.entries(real).filter(([name, value]) => typeof value === 'function' && !/^(isMemoryAborted|MemoryApiError)$/.test(name)).map(([name]) => [name, (...args: unknown[]) => mocks.api[name](...args)])) };
});
vi.mock('../elevation', () => ({ lmcSurfaceBorder: () => ({}), lmcElevation: () => ({}) }));
vi.mock('../lmcColors', () => ({ lmcColors: () => new Proxy({}, { get: () => 'gray' }) }));
vi.mock('../Toast', () => ({ showToast: mocks.toast }));
vi.mock('../desktopShell', () => ({ useDesktopPane: () => ({ desktop: mocks.width > 800, width: mocks.width }) }));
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
let shown = 0;
const render = async () => { act(() => root.render(React.createElement(MemoryPage, { key: ++shown }))); await settle(); };

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.clearAllMocks();
    Object.assign(mocks, { account: { loaded: true, accountId: 'a', isAdmin: true, isCoAdmin: false }, tab: undefined, width: 1280 });
    mocks.api = {
        listMemorySpaces: vi.fn(async () => [{ id: 'personal:a', kind: 'personal', writable: true }, { id: 'shared-all', kind: 'company', writable: false }, { id: 'service:bot', kind: 'service', writable: false, explicit: true }]),
        getWorkingMemory: vi.fn(async () => []), searchMemories: vi.fn(async () => ({ searchMode: 'lexical_fallback', items: [item()] })), getMemoryById: vi.fn(async () => item()),
        getMemoryConfig: vi.fn(async () => config), updateMemoryConfig: vi.fn(async (input: any) => ({ ...config, ...(input.memoryBackend ? { memoryBackend: input.memoryBackend } : {}) })),
        addMemory: vi.fn(async () => item({ id: 'm2', title: 'New' })), updateMemory: vi.fn(async () => item()), evolveMemory: vi.fn(async () => item({ id: 'm3' })), archiveMemory: vi.fn(async () => item({ lifecycleState: 'archived' })),
        listMcpTokens: vi.fn(async () => [token]), createPersonalMcpToken: vi.fn(async () => issued), revokeMcpToken: vi.fn(async () => ({ revoked: true })), listDistillRuns: vi.fn(async () => []),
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
