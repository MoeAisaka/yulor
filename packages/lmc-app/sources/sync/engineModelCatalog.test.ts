import { describe, expect, it } from 'vitest';
import { engineForModelKey, engineModelGroups } from './engineModelCatalog';

const t = (key: string) => key;

describe('engineModelGroups', () => {
    it('lists the running engine first and the other one after it', () => {
        const groups = engineModelGroups('claude', null, t)!;
        expect(groups.map((group) => [group.engine, group.current])).toEqual([['claude', true], ['codex', false]]);
        expect(groups[1].models.some((model) => model.key === 'gpt-6-astra')).toBe(true);
    });

    it('shows the other engine’s models on a Codex session too', () => {
        const groups = engineModelGroups('codex', null, t)!;
        expect(groups[0].engine).toBe('codex');
        expect(groups[1].models.some((model) => model.key.startsWith('claude-'))).toBe(true);
    });

    it('prefers the list the running session published over the built-in table', () => {
        const metadata = { models: [{ code: 'house-model', value: 'House model' }] } as any;
        const groups = engineModelGroups('claude', metadata, t)!;
        expect(groups[0].models.map((model) => model.key)).toEqual(['house-model']);
        // The engine that is not running has published nothing, so it keeps ours.
        expect(groups[1].models.length).toBeGreaterThan(1);
    });

    it('offers no switch to an engine that cannot be switched', () => {
        expect(engineModelGroups('gemini', null, t)).toBeNull();
        expect(engineModelGroups(null, null, t)).toBeNull();
    });
});

describe('engineModelGroups with worker-only policy', () => {
    const policy = (modelPolicy: Record<string, unknown>) => ({
        promptReviewLevel: 'strict',
        modelPolicy: {
            allowedModels: {},
            allowedEffortLevels: [],
            allowFastMode: true,
            workerOnlyEngines: [],
            workerOnlyModels: {},
            ...modelPolicy,
        },
        updatedAt: null,
        updatedBy: null,
    }) as any;

    it('drops a worker-only engine from an interactive member session', () => {
        const restricted = policy({ workerOnlyEngines: ['codex'] });
        for (const accountRole of ['member', 'co_admin'] as const) {
            const groups = engineModelGroups('claude', null, t, null, null, restricted, { accountRole, sessionRole: 'interactive' })!;
            expect(groups.map((group) => group.engine)).toEqual(['claude']);
        }
        // Interactive is the default when no session role is given.
        expect(engineModelGroups('claude', null, t, null, null, restricted, { accountRole: 'member' })!.map((g) => g.engine)).toEqual(['claude']);
    });

    it('drops worker-only models and the synthetic default from the other engine', () => {
        const restricted = policy({ workerOnlyModels: { codex: ['gpt-6-astra'] } });
        const groups = engineModelGroups('claude', null, t, null, null, restricted, { accountRole: 'member', sessionRole: 'interactive' })!;
        const codex = groups.find((group) => group.engine === 'codex')!;
        expect(codex.models.length).toBeGreaterThan(0);
        expect(codex.models.some((model) => model.key === 'gpt-6-astra')).toBe(false);
        expect(codex.models.some((model) => model.key === 'default')).toBe(false);
        expect(engineForModelKey(groups, 'gpt-6-astra')).toBeNull();
    });

    it('leaves an administrator with every engine and model', () => {
        const restricted = policy({ workerOnlyEngines: ['codex'], workerOnlyModels: { claude: ['claude-opus-5'] } });
        const open = engineModelGroups('claude', null, t)!;
        const admin = engineModelGroups('claude', null, t, null, null, restricted, { accountRole: 'admin', sessionRole: 'interactive' })!;
        expect(admin.map((group) => [group.engine, group.models.map((model) => model.key)]))
            .toEqual(open.map((group) => [group.engine, group.models.map((model) => model.key)]));
    });

    it('keeps reserved engines for a worker session', () => {
        const restricted = policy({ workerOnlyEngines: ['codex'], workerOnlyModels: { codex: ['gpt-6-astra'] } });
        const groups = engineModelGroups('codex', null, t, null, null, restricted, { accountRole: 'member', sessionRole: 'worker' })!;
        expect(groups[0].engine).toBe('codex');
        expect(groups[0].models.some((model) => model.key === 'gpt-6-astra')).toBe(true);
    });
});

describe('engineForModelKey', () => {
    it('says which engine would have to run a model', () => {
        const groups = engineModelGroups('claude', null, t)!;
        expect(engineForModelKey(groups, 'gpt-6-astra')).toBe('codex');
        expect(engineForModelKey(groups, 'claude-opus-5')).toBe('claude');
        expect(engineForModelKey(groups, 'not-a-model')).toBeNull();
    });
});

 it('offers all three engines only with the new handoff capability', () => {
    const metadata = { sessionCapabilities: { engineHandoff: true }, modelCatalogs: { agy: { models: [{ id: 'gemini-3.8-flash', name: 'Flash', efforts: ['low'], defaultEffort: 'low' }] } } } as any;
    for (const engine of ['claude', 'codex', 'agy']) {
        const groups = engineModelGroups(engine, metadata, t)!;
        expect(groups[0].engine).toBe(engine);
        expect(new Set(groups.map(g => g.engine))).toEqual(new Set(['claude', 'codex', 'agy']));
    }
 });

 it('restricts model groups strictly to authorized engines when allowedEngines is specified', () => {
    const metadata = { sessionCapabilities: { engineHandoff: true }, modelCatalogs: { agy: { models: [{ id: 'gemini-3.8-flash', name: 'Flash', efforts: ['low'], defaultEffort: 'low' }] } } } as any;
    const agyOnly = engineModelGroups('agy', metadata, t, null, ['agy'])!;
    expect(agyOnly.map((g) => g.engine)).toEqual(['agy']);
    expect(engineModelGroups('codex', metadata, t, null, ['agy'])).toBeNull();
    const agyAndCodex = engineModelGroups('agy', metadata, t, null, ['agy', 'codex'])!;
    expect(agyAndCodex.map((g) => g.engine)).toEqual(['agy', 'codex']);
 });

 it('offers server-mediated engine switch groups for sharedDevice sessions even without runner engineHandoff flag', () => {
    const metadata = {
        sharedDevice: true,
        modelCatalogs: {
            agy: { models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['medium', 'high'], defaultEffort: 'high' }] },
        },
    } as any;
    const groups = engineModelGroups('agy', metadata, t, 'gemini-4-neon', ['agy', 'claude'])!;
    expect(groups.map((g) => g.engine)).toEqual(['agy', 'claude']);
    expect(groups[0].current).toBe(true);
    expect(groups[1].current).toBe(false);
    expect(groups[1].models.some((m) => m.key.startsWith('claude-'))).toBe(true);
 });
