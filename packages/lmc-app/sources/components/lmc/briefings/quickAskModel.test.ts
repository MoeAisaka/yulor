import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    setModes: vi.fn(),
    updateMeta: vi.fn().mockResolvedValue(undefined),
    overview: {
        loaded: true,
        isAdmin: false,
        accountRole: 'member' as 'admin' | 'co_admin' | 'member' | null,
        effectivePolicy: null as any,
    },
    store: {
        sessions: {} as Record<string, any>,
        machines: {} as Record<string, any>,
    },
}));

vi.mock('@/sync/ops', () => ({ sessionSetAgentModes: mocks.setModes, sessionUpdateMetadata: mocks.updateMeta }));
vi.mock('@/sync/storage', () => ({ storage: { getState: () => mocks.store } }));
vi.mock('@/sync/adminSharingOverview', () => ({ getAdminSharingOverviewSnapshot: () => mocks.overview }));
vi.mock('@/text', () => ({ t: (k: string) => k }));

import {
    canMachineRunQuickAskGemini,
    isQuickAskGeminiModelId,
    isUnpromotedQuickAskGeminiSession,
    resolveDeepChatGeminiProfile,
    resolveQuickAskGeminiProfile,
    upgradeQuickAskSessionToDeep,
} from './quickAskModel';

const agyCatalogMachine = (models: Array<{ id: string; name?: string; efforts?: string[]; defaultEffort?: string }>, agyAvailable = true) => ({
    id: 'm-agy',
    active: true,
    activeAt: Date.now(),
    metadata: {
        cliAvailability: { agy: agyAvailable, codex: true, claude: true },
        modelCatalogs: {
            agy: {
                models: models.map((m) => ({
                    id: m.id,
                    name: m.name ?? m.id,
                    efforts: m.efforts ?? ['low', 'medium', 'high', 'xhigh'],
                    defaultEffort: m.defaultEffort ?? 'medium',
                })),
            },
        },
    },
}) as any;

describe('quickAskModel', () => {
    it('filters strictly to Gemini conversation models (never Codex, Claude, or orchestrator)', () => {
        expect(isQuickAskGeminiModelId('gemini-4-hydrogen')).toBe(true);
        expect(isQuickAskGeminiModelId('gemini-helium')).toBe(true);
        expect(isQuickAskGeminiModelId('gemini-4-neon')).toBe(true);
        expect(isQuickAskGeminiModelId('gemini-pro-orchestrator-neon')).toBe(false);
        expect(isQuickAskGeminiModelId('claude-opus-5-5')).toBe(false);
        expect(isQuickAskGeminiModelId('gpt-6.1-sol')).toBe(false);
        expect(isQuickAskGeminiModelId('default')).toBe(false);
    });

    it('picks the fastest Gemini model (Hydrogen -> Helium -> Neon) with low effort for Quick Ask', () => {
        const fullMachine = agyCatalogMachine([
            { id: 'gemini-4-neon', name: 'Gemini Neon' },
            { id: 'gemini-4-carbon', name: 'Gemini Carbon' },
            { id: 'gemini-helium', name: 'Gemini Helium' },
            { id: 'gemini-4-hydrogen', name: 'Gemini Hydrogen' },
            { id: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
        ]);
        expect(resolveQuickAskGeminiProfile({ machine: fullMachine })).toEqual({
            modelMode: 'gemini-4-hydrogen',
            effortLevel: 'low',
        });

        const noHydrogenMachine = agyCatalogMachine([
            { id: 'gemini-4-neon' },
            { id: 'gemini-helium' },
        ]);
        expect(resolveQuickAskGeminiProfile({ machine: noHydrogenMachine })).toEqual({
            modelMode: 'gemini-helium',
            effortLevel: 'low',
        });

        // Respects member policy allowlist and effort restrictions.
        const restrictedPolicy = {
            modelPolicy: {
                allowedModels: { agy: ['gemini-4-neon'] },
                allowedEffortLevels: ['medium', 'high'],
                modelEffortLevels: { agy: { 'gemini-4-neon': ['medium', 'high'] } },
                workerOnlyEngines: [],
                workerOnlyModels: {},
            },
        } as any;
        expect(resolveQuickAskGeminiProfile({ machine: fullMachine, policy: restrictedPolicy, accountRole: 'member' })).toEqual({
            modelMode: 'gemini-4-neon',
            effortLevel: 'medium',
        });
    });

    it('picks Gemini Neon with high effort for Deep Chat handoff while honoring policy caps', () => {
        const fullMachine = agyCatalogMachine([
            { id: 'gemini-4-hydrogen' },
            { id: 'gemini-helium' },
            { id: 'gemini-4-neon' },
            { id: 'gemini-4-carbon' },
        ]);
        expect(resolveDeepChatGeminiProfile({ machine: fullMachine })).toEqual({
            modelMode: 'gemini-4-neon',
            effortLevel: 'high',
        });

        // Cold cluster session (no local machine catalog): still targets gemini-4-neon + high.
        expect(resolveDeepChatGeminiProfile({})).toEqual({
            modelMode: 'gemini-4-neon',
            effortLevel: 'high',
        });

        // Policy capping Neon to medium effort stays compliant.
        const cappedPolicy = {
            modelPolicy: {
                allowedModels: { agy: ['gemini-4-neon', 'gemini-4-hydrogen'] },
                allowedEffortLevels: ['low', 'medium'],
                modelEffortLevels: { agy: { 'gemini-4-neon': ['low', 'medium'] } },
                workerOnlyEngines: [],
                workerOnlyModels: {},
            },
        } as any;
        expect(resolveDeepChatGeminiProfile({ machine: fullMachine, policy: cappedPolicy, accountRole: 'member' })).toEqual({
            modelMode: 'gemini-4-neon',
            effortLevel: 'medium',
        });
    });

    it('checks machine Gemini availability and upgrades only Gemini sessions on deep handoff', () => {
        expect(canMachineRunQuickAskGemini(agyCatalogMachine([], true))).toBe(true);
        expect(canMachineRunQuickAskGemini(agyCatalogMachine([], false))).toBe(false);

        mocks.setModes.mockReset();
        mocks.overview.effectivePolicy = null;
        mocks.store.machines = { 'm-agy': agyCatalogMachine([{ id: 'gemini-4-hydrogen' }, { id: 'gemini-4-neon' }]) };
        mocks.store.sessions = {
            's-agy': { id: 's-agy', metadata: { flavor: 'agy', machineId: 'm-agy' } },
            's-codex': { id: 's-codex', metadata: { flavor: 'codex', machineId: 'm-agy' } },
        };

        expect(upgradeQuickAskSessionToDeep('s-agy')).toEqual({ modelMode: 'gemini-4-neon', effortLevel: 'high' });
        expect(mocks.setModes).toHaveBeenCalledWith('s-agy', { modelMode: 'gemini-4-neon', effortLevel: 'high' });

        mocks.setModes.mockReset();
        expect(upgradeQuickAskSessionToDeep('s-codex')).toBeNull();
        expect(mocks.setModes).not.toHaveBeenCalled();

        // Cluster-only member (no local machine entry) uses sharedCluster.modelCatalogs.
        mocks.setModes.mockReset();
        mocks.store.machines = {};
        (mocks.store as any).sharedCluster = {
            modelCatalogs: {
                agy: {
                    models: [
                        { id: 'gemini-4-hydrogen', name: 'Gemini Hydrogen', efforts: ['low', 'medium'] },
                        { id: 'gemini-4-neon', name: 'Gemini Neon', efforts: ['medium', 'high', 'xhigh'] },
                    ],
                },
            },
        };
        mocks.store.sessions = {
            's-cluster': { id: 's-cluster', metadata: { flavor: 'agy', machineId: 'cluster-node-1' } },
        };
        expect(upgradeQuickAskSessionToDeep('s-cluster')).toEqual({ modelMode: 'gemini-4-neon', effortLevel: 'high' });
        expect(mocks.setModes).toHaveBeenCalledWith('s-cluster', { modelMode: 'gemini-4-neon', effortLevel: 'high' });
    });

    it('returns empty profile when policy leaves no permitted Gemini model, honors empty efforts, and uses stale catalogs', () => {
        const fullMachine = agyCatalogMachine([
            { id: 'gemini-4-hydrogen' },
            { id: 'gemini-4-neon' },
        ]);
        const claudeOnlyPolicy = {
            modelPolicy: {
                allowedModels: { agy: ['claude-opus-5-5'] },
                allowedEffortLevels: ['low', 'medium', 'high'],
                modelEffortLevels: {},
                workerOnlyEngines: [],
                workerOnlyModels: {},
            },
        } as any;
        expect(resolveQuickAskGeminiProfile({ machine: fullMachine, policy: claudeOnlyPolicy, accountRole: 'member' })).toEqual({});
        expect(resolveDeepChatGeminiProfile({ policy: claudeOnlyPolicy, accountRole: 'member' })).toEqual({});

        const missingNeonMachine = agyCatalogMachine([{ id: 'gemini-4-hydrogen' }]);
        const neonOnlyPolicy = {
            modelPolicy: {
                allowedModels: { agy: ['gemini-4-neon'] },
                allowedEffortLevels: ['low', 'medium', 'high'],
                modelEffortLevels: {},
                workerOnlyEngines: [],
                workerOnlyModels: {},
            },
        } as any;
        expect(resolveQuickAskGeminiProfile({ machine: missingNeonMachine, policy: neonOnlyPolicy, accountRole: 'member' })).toEqual({});

        // Model explicitly advertising no efforts (`[]`) must not be sent an effort parameter.
        const noEffortMachine = agyCatalogMachine([{ id: 'gemini-4-hydrogen', efforts: [] }]);
        expect(resolveQuickAskGeminiProfile({ machine: noEffortMachine })).toEqual({ modelMode: 'gemini-4-hydrogen' });

        // Stale catalog's Gemini IDs are preferred over fabricating unadvertised fallback models.
        const staleMachine = {
            id: 'm-stale',
            active: true,
            activeAt: Date.now(),
            metadata: {
                cliAvailability: { agy: true },
                modelCatalogs: {
                    agy: {
                        stale: true,
                        models: [{ id: 'gemini-helium', name: 'Gemini Helium', efforts: ['low', 'medium'] }],
                    },
                },
            },
        } as any;
        expect(resolveQuickAskGeminiProfile({ machine: staleMachine })).toEqual({
            modelMode: 'gemini-helium',
            effortLevel: 'low',
        });
    });

    it('detects unpromoted Quick Ask Gemini sessions (metadata or tracked, including effort-suffixed IDs) and waits for metadata hydration', () => {
        const makeSession = (over: any = {}) => ({
            id: 's1',
            metadata: { flavor: 'agy', modelMode: 'gemini-4-hydrogen-low', loungeQuickAsk: { mode: 'quick_ask' } },
            ...over,
        }) as any;

        expect(isUnpromotedQuickAskGeminiSession(makeSession(), false, false)).toBe(true);
        expect(isUnpromotedQuickAskGeminiSession(makeSession(), false, true)).toBe(false);
        expect(isUnpromotedQuickAskGeminiSession(makeSession({ metadata: { flavor: 'agy', modelMode: 'gemini-4-hydrogen', effortLevel: 'low' } }), true, false)).toBe(true);
        expect(isUnpromotedQuickAskGeminiSession(makeSession({ metadata: { flavor: 'agy', modelMode: 'gemini-4-hydrogen', effortLevel: 'low' } }), false, false)).toBe(false);
        expect(isUnpromotedQuickAskGeminiSession(makeSession({ metadata: { flavor: 'agy', modelMode: 'gemini-4-neon-low', loungeQuickAsk: { mode: 'quick_ask' } } }), false, false)).toBe(true);
        expect(isUnpromotedQuickAskGeminiSession(makeSession({ metadata: { flavor: 'agy', modelMode: 'gemini-4-neon', effortLevel: 'high', loungeQuickAsk: { mode: 'quick_ask' } } }), false, false)).toBe(false);
        expect(isUnpromotedQuickAskGeminiSession(makeSession({ metadata: { flavor: 'agy', modelMode: 'gemini-4-hydrogen', effortLevel: 'low', loungeQuickAsk: { mode: 'quick_ask' }, quickAskPromotedAt: 12345 } }), false, false)).toBe(false);
        expect(isUnpromotedQuickAskGeminiSession(makeSession({ metadata: { flavor: 'codex', modelMode: 'gpt-5.6-terra', effortLevel: 'low' } }), true, false)).toBe(false);

        // Waiting for hydration or policy load: missing session, null metadata, or unloaded policy returns null without mutating modes.
        mocks.setModes.mockReset();
        mocks.updateMeta.mockReset();
        mocks.store.sessions = {
            's-empty': { id: 's-empty', metadata: null },
            's-ready': { id: 's-ready', metadata: { flavor: 'agy', modelMode: 'gemini-4-hydrogen', effortLevel: 'low' } },
        };
        expect(upgradeQuickAskSessionToDeep('s-missing')).toBeNull();
        expect(upgradeQuickAskSessionToDeep('s-empty')).toBeNull();
        mocks.overview.loaded = false;
        expect(upgradeQuickAskSessionToDeep('s-ready')).toBeNull();
        expect(mocks.setModes).not.toHaveBeenCalled();

        // Once policy is loaded, upgrades modes and persists cross-device quickAskPromotedAt marker.
        mocks.overview.loaded = true;
        expect(upgradeQuickAskSessionToDeep('s-ready')).toEqual({ modelMode: 'gemini-4-neon', effortLevel: 'high' });
        expect(mocks.setModes).toHaveBeenCalledWith('s-ready', { modelMode: 'gemini-4-neon', effortLevel: 'high' });
        expect(mocks.updateMeta).toHaveBeenCalledWith('s-ready', expect.any(Function));
    });
});
