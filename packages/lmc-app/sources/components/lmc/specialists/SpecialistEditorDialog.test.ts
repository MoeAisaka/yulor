// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({ sessions: {} as Record<string, any>, locked: [] as string[], isAdmin: false, gated: false, options: {} as any, saveAdmin: vi.fn(), saveMine: vi.fn(), removeAdmin: vi.fn(), removeMine: vi.fn(), upload: vi.fn(), toast: vi.fn() }));
function dom(tag: string) {
    return ({ children, testID, onPress, disabled, source, 'aria-checked': checked }: any) => React.createElement(tag, { 'data-testid': testID, onClick: onPress, disabled, 'data-src': source?.uri, 'aria-checked': checked }, children);
}
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: dom('div'), ScrollView: dom('div'), ActivityIndicator: dom('i'), Image: dom('b'), useWindowDimensions: () => ({ width: 1200 }) }));
vi.mock('expo-clipboard', () => ({ setStringAsync: vi.fn() }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: { status: {} } } }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/Switch', () => ({ Switch: ({ testID, value, onValueChange, disabled }: any) => React.createElement('button', { 'data-testid': testID, 'data-on': String(value), disabled, onClick: () => onValueChange(!value) }) }));
vi.mock('@/components/ui/tokens', () => ({ lmcColors: () => ({}), uiFont: {}, uiRadius: {}, uiStableGutter: {} }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn() } }));
vi.mock('@/text', () => ({ t: (key: string) => key.split('.').pop() }));
vi.mock('@/hooks/usePaneMotion', () => ({ smoothScroll: () => false }));
vi.mock('@/sync/storage', () => ({ useAllSessions: () => Object.values(state.sessions), useSetting: () => state.locked, storage: { getState: () => ({ sessions: state.sessions, settings: { lockedSessionIds: state.locked } }) } }));
vi.mock('@/utils/sessionUtils', () => ({ getSessionName: () => 'Context' }));
vi.mock('@/sync/adminSharingOverview', () => ({ useCurrentLmcAccount: () => ({ accountId: 'me', isAdmin: state.isAdmin }) }));
vi.mock('@/sync/apiBriefings', () => ({ useBriefingAssetUrl: (url: string | null) => url ?? null }));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest: vi.fn() }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => null } }));
vi.mock('@/sync/apiSpecialists', async (original) => ({
    ...(await original<typeof import('@/sync/apiSpecialists')>()),
    fetchSpecialistCreatorOptions: async () => state.options, saveSpecialist: state.saveAdmin, saveMemberSpecialist: state.saveMine,
    isSpecialistCreationGated: () => state.gated,
    removeSpecialist: state.removeAdmin, removeMemberSpecialist: state.removeMine, uploadSpecialistAvatar: state.upload,
}));
vi.mock('../missionUi', () => ({
    MissionButton: ({ label, ...rest }: any) => React.createElement(dom('button'), rest, label),
    MissionField: ({ testID, value, onChangeText, editable }: any) => React.createElement('input', { 'data-testid': testID, value, disabled: editable === false, onChange: (event: any) => onChangeText(event.target.value) }),
    MissionNotice: dom('div'),
    MissionSegmented: ({ testID, value, onChange, options }: any) => React.createElement('div', { 'data-testid': testID, 'data-value': value }, options.map((option: any) => React.createElement('button', { key: option.value, 'data-testid': `${testID}-${option.value}`, disabled: option.disabled, onClick: () => onChange(option.value) }))),
}));
vi.mock('../SmoothCollapsible', () => ({ SmoothChevron: () => null, SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null) }));
vi.mock('../Toast', () => ({ showToast: state.toast }));
vi.mock('../UtilityDialog', () => ({ UtilityDialog: dom('div') }));
vi.mock('./SpecialistPicker', () => ({ SpecialistPicker: ({ testID, value, onChange }: any) => React.createElement('input', { 'data-testid': testID, value: value.join(), onChange: (event: any) => onChange(event.target.value.split(',').filter(Boolean)) }) }));

import { Modal } from '@/modal';
import { openSpecialistEditor, SpecialistEditorDialog } from './SpecialistEditorDialog';

const machine = (id: string, ownership: string, extra = {}) => ({ id, name: id, online: true, defaultDirectory: `/${id}`, agents: ['agy', 'claude', 'codex'], ownership, ...extra });
let host: HTMLDivElement;
let root: Root;
const close = vi.fn();
const $ = <T extends HTMLElement = HTMLButtonElement>(id: string) => host.querySelector<T>(`[data-testid="${id}"]`);
const press = (id: string) => act(async () => { $(id)!.click(); });
const type = (id: string, value: string) => act(async () => {
    const input = $<HTMLInputElement>(id)!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
});
const open = (specialist: any = null) => act(async () => { root.render(React.createElement(SpecialistEditorDialog, { specialist, defaultTemplate: '', onClose: close })); });
const fill = async () => { await type('specialist-name', 'Ana'); await type('specialist-role', 'QA'); await type('specialist-duty', 'Checks'); };
const stored = { id: 'sp_1', name: 'Ana', role: 'QA', duty: 'Checks', description: '', icon: 'shield', enabled: true, ownerAccountId: 'me', ownerName: 'Me', approverAccountIds: [], shareTier: 'exclusive', memoryScope: 'personal_only', businessLine: 'general', samplePrompt: '', canEdit: true, canDelete: true, publishReviewStatus: 'none',
    audience: { mode: 'targeted', deptIds: [], accountIds: [], excludeAccountIds: [] }, execution: { machineId: 'host', directory: '/host', agent: 'agy', useWorktree: false, permissionMode: 'read-only', allowedMarketplaceItemIds: [], systemInstructions: '' }, triggers: { manualEnabled: true, schedule: null, webhook: null }, delivery: { showInReadingRoom: true, notifyOwnerOnComplete: false } };

beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.clearAllMocks();
    Object.assign(state, { sessions: { business: { id: 'business', metadata: {} } }, locked: [], isAdmin: false, gated: false, options: { isAdmin: false, canReviewPublish: false, quota: { used: 1, max: 6 }, ownDepartment: { id: 'd', name: 'D' }, machines: [machine('host', 'cluster', { lockDirectory: true }), machine('pc', 'personal')], members: [], departments: [{ id: 'd', name: 'D' }], marketplaceItems: [], defaultWebhookTemplate: 'T' } });
    for (const save of [state.saveAdmin, state.saveMine]) save.mockImplementation(async () => ({ specialist: stored }));
    host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('a member at the editor', () => {
    it('creates within the shared host’s limits, through self-service, without what only administrators set', async () => {
        await open();
        expect(host.textContent).toContain('specSharing');
        expect($('specialist-notify')).toBeNull();
        expect($('specialist-delivery-hint')?.textContent).toBe('notifyOwnerHint');
        for (const id of ['specialist-fallback-agy', 'specialist-owner', 'specialist-webhook', 'specialist-reading-room', 'specialist-child-workers', 'specialist-hr', 'specialist-worktree', 'specialist-members']) expect($(id)).toBeNull();
        expect([$('specialist-directory')!.disabled, $('specialist-tier-department')!.disabled]).toEqual([true, false]);
        expect($('specialist-permission')!.dataset.value).toBe('yolo');
        await fill();
        await press('specialist-tier-public');
        expect([
            $('specialist-memory')!.dataset.value,
            $('specialist-memory-personal_only')!.disabled,
            $('specialist-memory-department_readonly')!.disabled,
            $('specialist-memory-public_shared_only')!.disabled,
        ]).toEqual(['public_shared_only', true, true, false]);
        state.saveMine.mockResolvedValueOnce({ specialist: { ...stored, publishReviewStatus: 'pending' } });
        await press('specialist-save');
        const [id, input] = state.saveMine.mock.lastCall!;
        expect([id, input.shareTier, input.execution.permissionMode, 'directory' in input.execution]).toEqual([null, 'public', 'yolo', false]);
        expect(state.toast).toHaveBeenCalledWith('submittedForReview', 'success');
        expect([state.saveAdmin.mock.calls.length, close.mock.calls.length]).toEqual([0, 1]);
    });

    it('never gets the blank form while Cyber HR takes requests, yet still edits their own', async () => {
        state.gated = true;
        openSpecialistEditor(null);
        expect(Modal.show).not.toHaveBeenCalled();
        openSpecialistEditor(stored as any);
        expect(Modal.show).toHaveBeenCalledTimes(1);
        state.gated = false;
        openSpecialistEditor(null);
        expect(Modal.show).toHaveBeenCalledTimes(2);
    });

    it('neither sees nor sends the Cyber HR role', async () => {
        await open({ ...stored, isHrSpecialist: true });
        expect($('specialist-hr')).toBeNull();
        await type('specialist-sample-prompt', 'Try me');
        await press('specialist-save');
        expect(state.saveMine).toHaveBeenLastCalledWith('sp_1', { samplePrompt: 'Try me' });
    });

    it('keeps one on a personal computer to its owner', async () => {
        await open();
        await press('specialist-tier-department');
        await type('specialist-machine', 'pc');
        expect($('specialist-tier')!.dataset.value).toBe('exclusive');
        expect([$('specialist-tier-department')!.disabled, $('specialist-tier-public')!.disabled, $('specialist-directory')!.disabled]).toEqual([true, true, false]);
    });

    it('sends only what changed, and deletes through self-service', async () => {
        await open(stored);
        await type('specialist-sample-prompt', 'Try me');
        await press('specialist-save');
        expect(state.saveMine).toHaveBeenLastCalledWith('sp_1', { samplePrompt: 'Try me' });
        await act(async () => { root.render(null); });
        await open(stored);
        await press('specialist-delete');
        await press('specialist-delete-confirm');
        expect([state.removeMine.mock.calls, state.removeAdmin.mock.calls]).toEqual([[['sp_1']], []]);
    });

    it('uploads a picture, shows it at once, and refuses the wrong kind or size', async () => {
        await open();
        const choose = (file: File) => act(async () => {
            const input = $<HTMLInputElement>('specialist-avatar-input')!;
            Object.defineProperty(input, 'files', { value: [file], configurable: true });
            input.dispatchEvent(new Event('change', { bubbles: true }));
            await new Promise((resolve) => setTimeout(resolve, 20));
        });
        await choose(new File(['x'], 'a.gif', { type: 'image/gif' }));
        expect($('specialist-avatar-error')!.textContent).toBe('errAvatarType');
        await choose(new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'a.png', { type: 'image/png' }));
        expect([$('specialist-avatar-error')!.textContent, state.upload.mock.calls.length]).toEqual(['errAvatarSize', 0]);
        state.upload.mockResolvedValueOnce({ avatarFile: 'a.png', avatarUrl: '/a.png' });
        await choose(new File(['x'], 'a.png', { type: 'image/png' }));
        expect(state.upload.mock.lastCall![0]).toMatch(/^data:image\/png;base64,/);
        expect($('specialist-avatar-preview')!.querySelector('b')!.dataset.src).toMatch(/^data:image\/png/);
        await fill();
        await press('specialist-save');
        expect(state.saveMine.mock.lastCall![1].avatarFile).toBe('a.png');
    });
});

describe('an administrator at the editor', () => {
    beforeEach(() => { state.isAdmin = true; state.options.isAdmin = true; });

    it.each([[], ['agy']].map(allowedEngines => ({ allowedEngines })))('preserves $allowedEngines on an unrelated edit', async ({ allowedEngines }) => {
        await open({ ...stored, execution: { ...stored.execution, allowedEngines } });
        await type('specialist-duty', 'Review changes');
        await press('specialist-save');
        expect(state.saveAdmin.mock.lastCall![1]).toMatchObject({ duty: 'Review changes', execution: { allowedEngines } });
    });

    it('restores the stored backup after switching primary away and back', async () => {
        await open({ ...stored, execution: { ...stored.execution, allowedEngines: ['agy', 'claude'] } });
        await press('specialist-agent-claude');
        await press('specialist-agent-agy');
        expect($('specialist-fallback-claude')!.getAttribute('aria-checked')).toBe('true');
        await press('specialist-save');
        expect(state.saveAdmin.mock.lastCall![1].execution.allowedEngines).toEqual(['agy', 'claude']);
    });

    it('resets a primary-only policy after explicitly adding and clearing a backup', async () => {
        await open({ ...stored, execution: { ...stored.execution, allowedEngines: ['agy'] } });
        await press('specialist-fallback-claude');
        await press('specialist-fallback-claude');
        await press('specialist-save');
        expect(state.saveAdmin.mock.lastCall![1].execution.allowedEngines).toBeNull();
    });

    it('clears the last backup on an existing specialist even when the account view loads late', async () => {
        state.isAdmin = false;
        await open({ ...stored, execution: { ...stored.execution, allowedEngines: ['agy', 'claude'] } });
        expect($('specialist-fallback-claude')!.getAttribute('aria-checked')).toBe('true');
        await press('specialist-fallback-claude');
        await press('specialist-save');
        expect(state.saveAdmin.mock.lastCall![1].execution.allowedEngines).toBeNull();
    });

    it('locks the primary and saves only explicitly selected backups', async () => {
        await open();
        await fill();
        expect($('specialist-fallback-agy')!.disabled).toBe(true);
        expect($('specialist-fallback-agy')!.getAttribute('aria-checked')).toBe('true');
        await press('specialist-fallback-codex');
        await press('specialist-fallback-claude');
        await press('specialist-fallback-codex');
        await press('specialist-agent-codex');
        expect($('specialist-fallback-codex')!.disabled).toBe(true);
        expect($('specialist-fallback-agy')!.getAttribute('aria-checked')).toBe('false');
        await press('specialist-save');
        expect(state.saveAdmin.mock.lastCall![1].execution.allowedEngines).toEqual(['codex', 'claude']);
    });

    it('may authorize a cluster lead for a public audience', async () => {
        await open();
        await fill();
        expect([$('specialist-owner') !== null, $('specialist-webhook') !== null, $('specialist-child-workers')!.disabled]).toEqual([true, true, false]);
        await press('specialist-child-workers');
        await press('specialist-save');
        expect(state.saveAdmin.mock.lastCall![1]).toMatchObject({ ownerAccountId: 'me', accessScope: 'exclusive', execution: { allowChildWorkers: true } });
        await press('specialist-tier-public');
        expect([$('specialist-child-workers')!.disabled, $('specialist-child-workers')!.dataset.on]).toEqual([false, 'true']);
    });

    it('appoints and dismisses Cyber HR, and otherwise says nothing of the role', async () => {
        await open();
        await fill();
        await press('specialist-save');
        expect(state.saveAdmin.mock.lastCall![1]).not.toHaveProperty('isHrSpecialist');
        await act(async () => { root.render(null); });
        await open();
        await fill();
        await press('specialist-hr');
        await press('specialist-save');
        expect(state.saveAdmin.mock.lastCall![1].isHrSpecialist).toBe(true);
        await act(async () => { root.render(null); });
        await open({ ...stored, isHrSpecialist: true });
        expect($('specialist-hr')!.dataset.on).toBe('true');
        await press('specialist-hr');
        await press('specialist-save');
        expect(state.saveAdmin.mock.lastCall![1].isHrSpecialist).toBe(false);
    });

    it('sees the present tier of a pending request even if known as administrator only from the server', async () => {
        state.isAdmin = false;
        await open({ ...stored, publishReviewStatus: 'pending' });
        expect($('specialist-tier')!.dataset.value).toBe('exclusive');
        await press('specialist-save');
        expect(state.saveAdmin.mock.lastCall![1]).toMatchObject({ accessScope: 'exclusive', audience: { mode: 'targeted' } });
    });
});

describe('the badge poster', () => {
    const choose = (file: File) => act(async () => {
        const input = $<HTMLInputElement>('specialist-poster-input')!;
        Object.defineProperty(input, 'files', { value: [file], configurable: true });
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await new Promise((resolve) => setTimeout(resolve, 20));
    });

    it('is uploaded beside the avatar, previewed, saved on its own field, and can be taken off again', async () => {
        await open(stored);
        expect($('specialist-poster-preview')!.querySelector('b')).toBeNull();
        await choose(new File([new Uint8Array(4 * 1024 * 1024 + 1)], 'p.png', { type: 'image/png' }));
        expect($('specialist-poster-error')!.textContent).toBe('errAvatarSize');
        state.upload.mockResolvedValueOnce({ avatarFile: 'poster.png', avatarUrl: '/poster.png' });
        await choose(new File(['x'], 'p.png', { type: 'image/png' }));
        expect($('specialist-poster-preview')!.querySelector('b')!.dataset.src).toMatch(/^data:image\/png/);
        expect([$('specialist-avatar-preview')!.querySelector('b'), $('specialist-poster-upload')!.textContent]).toEqual([null, 'posterReplace']);
        await press('specialist-save');
        expect(state.saveMine).toHaveBeenLastCalledWith('sp_1', { posterFile: 'poster.png' });
        await act(async () => { root.render(null); });
        await open({ ...stored, posterFile: 'poster.png', posterUrl: '/poster.png' });
        expect($('specialist-poster-preview')!.querySelector('b')!.dataset.src).toBe('/poster.png');
        await press('specialist-poster-remove');
        await press('specialist-save');
        expect(state.saveMine).toHaveBeenLastCalledWith('sp_1', { posterFile: null });
    });
});

describe('working without asking', () => {
    const modes = ['yolo', 'read-only', 'default'];
    const admin = () => Object.assign(state, { isAdmin: true, options: { ...state.options, isAdmin: true } });
    const choices = () => modes.map((mode) => $(`specialist-permission-${mode}`)?.disabled);

    it.each([['a member', false, 'host'], ['a member', false, 'pc'], ['an administrator', true, 'host'], ['an administrator', true, 'pc']] as const)('is where %s starts (admin: %s) on %s, with all three modes open', async (_who, isAdmin, machineId) => {
        if (isAdmin) admin();
        await open();
        await fill();
        await type('specialist-machine', machineId);
        expect([$('specialist-permission')!.dataset.value, choices()]).toEqual(['yolo', [false, false, false]]);
        expect($('specialist-permission-hint')!.textContent!.trim()).toBe('permissionYoloHint');
        const save = isAdmin ? state.saveAdmin : state.saveMine;
        await press('specialist-save');
        expect(save.mock.lastCall![1].execution).toMatchObject({ machineId, permissionMode: 'yolo' });
    });

    it('lets a member settle for less on a shared host, and sends just that', async () => {
        for (const mode of ['read-only', 'default']) {
            await open();
            await fill();
            await press(`specialist-permission-${mode}`);
            await press('specialist-save');
            const { execution } = state.saveMine.mock.lastCall![1];
            expect([execution.permissionMode, execution.useWorktree, 'directory' in execution]).toEqual([mode, false, false]);
            await act(async () => { root.render(null); });
        }
    });

    it('stays when the specialist is shared, and never changes one that was given less', async () => {
        admin();
        await open();
        await fill();
        for (const tier of ['department', 'public']) {
            await press(`specialist-tier-${tier}`);
            expect([$('specialist-permission')!.dataset.value, choices()]).toEqual(['yolo', [false, false, false]]);
        }
        await press('specialist-save');
        expect(state.saveAdmin.mock.lastCall![1]).toMatchObject({ accessScope: 'public', execution: { permissionMode: 'yolo' } });
        await act(async () => { root.render(null); });
        await open(stored);
        expect($('specialist-permission')!.dataset.value).toBe('read-only');
        await press('specialist-save');
        expect(state.saveAdmin.mock.lastCall![1].execution.permissionMode).toBe('read-only');
    });
});

it('updates linked business sessions without changing other configuration', async () => {
    await open(stored);
    await type('specialist-context', 'business');
    await press('specialist-save');
    expect(state.saveMine).toHaveBeenCalledWith('sp_1', { boundContextSessionIds: ['business'] });
});

describe('linked conversations at the moment of saving', () => {
    const save = async (specialist: any, ids: string) => {
        await open(specialist);
        await type('specialist-context', ids);
    };

    it.each([
        ['confidential', { metadata: { confidential: true } }],
        ['shared by somebody else', { metadata: {}, shared: true }],
        ['isolated', { metadata: { peerCollaborationIsolated: true } }],
        ['a specialist\u2019s own', { metadata: {}, identityKind: 'specialist' }],
        ['a worker', { metadata: { orchestration: { role: 'worker' } } }],
        ['gone', null],
    ])('refuses one that became unavailable after it was chosen: %s', async (_why, now) => {
        await save(stored, 'business');
        state.sessions = now ? { business: { id: 'business', ...now } } : {};
        await press('specialist-save');
        expect(state.saveMine).not.toHaveBeenCalled();
        expect(host.textContent).toContain('contextUnavailable');
        await type('specialist-context', '');
        expect(host.textContent).not.toContain('contextUnavailable');
    });

    it('refuses one locked meanwhile, for administrators too', async () => {
        state.isAdmin = true;
        state.options.isAdmin = true;
        await save(stored, 'business');
        state.locked = ['business'];
        await press('specialist-save');
        expect([state.saveAdmin.mock.calls.length, host.textContent!.includes('contextUnavailable')]).toEqual([0, true]);
    });

    it('refuses new links once the specialist is shared', async () => {
        await save(stored, 'business');
        await press('specialist-tier-department');
        await press('specialist-save');
        expect(state.saveMine).not.toHaveBeenCalled();
    });

    it('always lets go of links, whatever became of them', async () => {
        state.sessions = {};
        await save({ ...stored, boundContextSessionIds: ['old'] }, '');
        await press('specialist-save');
        expect(state.saveMine).toHaveBeenCalledWith('sp_1', { boundContextSessionIds: [] });
    });
});

describe('choosing the owner', () => {
    beforeEach(() => { state.isAdmin = true; state.options.isAdmin = true; });

    it('keeps linked conversations when the present owner is chosen again', async () => {
        await open({ ...stored, boundContextSessionIds: ['business'], approverAccountIds: ['boss'] });
        await type('specialist-owner', 'me,');
        // The field is a plain input here, so the same choice has to pass through another text.
        expect($<HTMLInputElement>('specialist-context')!.value).toBe('business');
        await press('specialist-save');
        expect(state.saveAdmin.mock.lastCall![1]).toMatchObject({ ownerAccountId: 'me', boundContextSessionIds: ['business'], approverAccountIds: ['boss'] });
    });

    it('drops them when somebody else takes over', async () => {
        await open({ ...stored, boundContextSessionIds: ['business'] });
        await type('specialist-owner', 'other');
        await type('specialist-owner', 'me');
        expect($<HTMLInputElement>('specialist-context')!.value).toBe('');
    });
});
