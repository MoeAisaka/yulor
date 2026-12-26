import { describe, expect, it } from 'vitest';
import { resolveMessageModeMeta, UnsupportedPermissionModeError } from './messageMeta';
import { rigMetadataFixture } from './__testdata__/rigMetadata';

describe('resolveMessageModeMeta', () => {
    it.each([
        ['codex', 'bypassPermissions', 'yolo'],
        ['codex', 'plan', 'read-only'],
        ['codex', 'acceptEdits', 'safe-yolo'],
        ['claude', 'yolo', 'bypassPermissions'],
        ['claude', 'read-only', 'plan'],
        ['claude', 'safe-yolo', 'acceptEdits'],
    ])('sends the %s permission vocabulary for a restored %s pick', (flavor, oldMode, expected) => {
        const meta = resolveMessageModeMeta({
            permissionMode: oldMode, modelMode: null, effortLevel: null,
            metadata: { flavor, version: '1.2.115' },
        } as any);
        expect(meta.permissionMode).toBe(expected);
    });

    it('reasserts the displayed codex defaults after abort clears session overrides', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: null,
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'codex' },
        } as any);

        expect(meta).toEqual({
            permissionMode: 'auto',
            model: 'gpt-6.1-sol',
            effort: 'medium',
        });
    });

    it('does not send a claude model to a codex session after an engine switch', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: null,
            modelMode: 'claude-fable-5-1',
            effortLevel: 'medium',
            metadata: { flavor: 'codex' },
        } as any);

        expect(meta.model).toBe('gpt-6.1-sol');
        expect(meta.effort).toBe('medium');
    });

    it('does not send a codex model to a claude session after the reverse switch', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: null,
            modelMode: 'gpt-6-astra',
            effortLevel: 'max',
            metadata: { flavor: 'claude' },
        } as any);

        expect(meta.model).toBeUndefined();
        expect(meta.effort).toBeUndefined();
    });

    it('still sends a custom model nobody claims', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: null,
            modelMode: 'my-workspace-model',
            effortLevel: 'medium',
            metadata: { flavor: 'codex' },
        } as any);

        expect(meta.model).toBe('my-workspace-model');
    });

    it('uses Default for an unset Codex code default on an old CLI', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: null,
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'codex', version: '1.2.0' },
        } as any);

        expect(meta.permissionMode).toBe('default');
    });

    it('uses Auto for an unset Codex code default on a new CLI', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: null,
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'codex', version: '1.2.1-beta.2' },
        } as any);

        expect(meta.permissionMode).toBe('auto');
    });

    it('keeps an explicit Codex YOLO override on an old CLI', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: null,
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'codex', version: '1.2.0' },
        } as any, {
            agentDefaultOverrides: { codex: { permissionMode: 'yolo' } },
        } as any);

        expect(meta.permissionMode).toBe('yolo');
    });

    // The composer resolves a saved `dontAsk` to Auto because the key is gone
    // from the catalog. Without retiring it at the read path the wire kept
    // sending `dontAsk`, which the CLI's message schema rejects outright.
    it('retires a dontAsk left on an existing session instead of sending it', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: 'dontAsk',
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'claude' },
        } as any);

        expect(meta.permissionMode).toBe('acceptEdits');
    });

    it('retires a saved dontAsk default instead of sending it', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: null,
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'claude' },
        } as any, {
            agentDefaultOverrides: { claude: { permissionMode: 'dontAsk' } },
        } as any);

        expect(meta.permissionMode).toBe('acceptEdits');
    });

    // A session on an old CLI can still carry `auto` — saved before the gate
    // existed, or persisted as an explicit default — and CLIs before 1.2.1-beta.2
    // reject the whole message envelope on it. The resolver refuses loudly:
    // substituting the code default would silently change permissions (for
    // Claude it could change a previously selected mode without consent.
    it('refuses a saved auto for a claude session on an old CLI', () => {
        expect(() => resolveMessageModeMeta({
            permissionMode: 'auto',
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'claude', version: '1.2.1-beta.1' },
        } as any)).toThrow(UnsupportedPermissionModeError);
    });

    it('refuses an auto default override for a codex session on an old CLI', () => {
        expect(() => resolveMessageModeMeta({
            permissionMode: null,
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'codex', version: '1.2.0' },
        } as any, {
            agentDefaultOverrides: { codex: { permissionMode: 'auto' } },
        } as any)).toThrow(UnsupportedPermissionModeError);
    });

    it('refuses an auto default override for a claude session on an old CLI', () => {
        expect(() => resolveMessageModeMeta({
            permissionMode: null,
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'claude', version: '1.2.0' },
        } as any, {
            agentDefaultOverrides: { claude: { permissionMode: 'auto' } },
        } as any)).toThrow(UnsupportedPermissionModeError);
    });

    it('names the mode and CLI version in the refusal', () => {
        try {
            resolveMessageModeMeta({
                permissionMode: 'auto',
                modelMode: null,
                effortLevel: null,
                metadata: { flavor: 'claude', version: '1.2.0' },
            } as any);
            expect.unreachable('should have thrown');
        } catch (error) {
            expect(error).toBeInstanceOf(UnsupportedPermissionModeError);
            expect((error as Error).message).toContain("'auto'");
            expect((error as Error).message).toContain('1.2.0');
        }
    });

    it('sends auto untouched when the session CLI is new enough', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: 'auto',
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'claude', version: '1.2.1-beta.2' },
        } as any);

        expect(meta.permissionMode).toBe('auto');
    });

    it('sends auto when the session reports no CLI version at all', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: 'auto',
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'claude' },
        } as any);

        expect(meta.permissionMode).toBe('auto');
    });

    it('sends explicit per-session overrides', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: 'read-only',
            modelMode: 'gpt-5.6-terra',
            effortLevel: 'high',
            metadata: { flavor: 'codex' },
        } as any);

        expect(meta).toEqual({
            permissionMode: 'read-only',
            model: 'gpt-5.6-terra',
            effort: 'high',
        });
    });

    it('sends settings-level overrides when session has no override', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: null,
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'claude' },
        } as any, {
            agentDefaultOverrides: {
                claude: {
                    permissionMode: 'bypassPermissions',
                    modelMode: 'opus',
                    effortLevel: 'medium',
                },
            },
        } as any);

        expect(meta).toEqual({
            permissionMode: 'bypassPermissions',
            model: 'opus',
            effort: 'medium',
        });
    });

    it('lets session overrides beat settings-level overrides', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: 'default',
            modelMode: 'gpt-5.6-terra',
            effortLevel: 'xhigh',
            metadata: { flavor: 'codex' },
        } as any, {
            agentDefaultOverrides: {
                codex: {
                    permissionMode: 'yolo',
                    modelMode: 'gpt-5.6-luna',
                    effortLevel: 'medium',
                },
            },
        } as any);

        expect(meta).toEqual({
            permissionMode: 'default',
            model: 'gpt-5.6-terra',
            effort: 'xhigh',
        });
    });

    it('passes a custom codex model through unchanged', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: null,
            modelMode: 'my-workspace-model',
            effortLevel: null,
            metadata: { flavor: 'codex' },
        } as any);

        expect(meta).toEqual({
            permissionMode: 'auto',
            model: 'my-workspace-model',
            effort: 'medium',
        });
    });

    it('uses a custom codex model saved in agent settings', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: null,
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'codex' },
        } as any, {
            agentDefaultOverrides: {
                codex: { modelMode: 'my-workspace-model' },
            },
        } as any);

        expect(meta).toEqual({
            permissionMode: 'auto',
            model: 'my-workspace-model',
            effort: 'medium',
        });
    });

    it('fills unset codex fields from settings while preserving session picks', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: 'read-only',
            modelMode: null,
            effortLevel: null,
            metadata: { flavor: 'codex' },
        } as any, {
            agentDefaultOverrides: {
                codex: {
                    permissionMode: 'auto',
                    modelMode: 'gpt-5.6-terra',
                    effortLevel: 'high',
                },
            },
        } as any);

        expect(meta).toEqual({
            permissionMode: 'read-only',
            model: 'gpt-5.6-terra',
            effort: 'high',
        });
    });

    it('treats an explicit claude default model as a reset override', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: null,
            modelMode: 'default',
            effortLevel: null,
            metadata: { flavor: 'claude' },
        } as any);

        expect(meta).toEqual({ model: null });
    });

    it('sends canonical Rig selection metadata using mode code rather than semantic kind', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: 'auto',
            modelMode: 'claude:shared-model',
            effortLevel: 'max',
            metadata: rigMetadataFixture,
        } as any);

        expect(meta).toEqual({
            permissionMode: 'auto',
            model: 'shared-model',
            modelProviderId: 'claude',
            effort: 'max',
        });
        expect(meta.permissionMode).not.toBe('safe-yolo');
    });

    it('does not carry an unsupported reasoning value across a Rig model change', () => {
        const meta = resolveMessageModeMeta({
            permissionMode: null,
            modelMode: 'claude:shared-model',
            effortLevel: 'medium',
            metadata: rigMetadataFixture,
        } as any);

        expect(meta.effort).toBe('high');
    });
    it.each(['none', 'minimal', 'impossible'])('refuses incompatible Astra %s without replacing the selected values', (effort) => {
        const session = { metadata: { flavor: 'codex' }, modelMode: 'gpt-6-astra', effortLevel: effort, permissionMode: 'auto' } as any;
        expect(() => resolveMessageModeMeta(session)).toThrow(/gpt-6-astra.*reasoning effort/);
        expect(session.effortLevel).toBe(effort);
        expect(session.permissionMode).toBe('auto');
    });

    it('validates saved default effort against the selected model', () => {
        expect(() => resolveMessageModeMeta({ metadata: { flavor: 'codex' }, modelMode: 'gpt-6-astra' } as any,
            { agentDefaultOverrides: { codex: { effortLevel: 'minimal' } } } as any)).toThrow(/reasoning effort/);
    });

    it.each(['low', 'medium', 'high', 'xhigh', 'max', 'ultra'])('sends exact Astra %s metadata', (effort) => {
        expect(resolveMessageModeMeta({ metadata: { flavor: 'codex' }, modelMode: 'gpt-6-astra', effortLevel: effort, permissionMode: 'auto' } as any))
            .toEqual({ model: 'gpt-6-astra', effort, permissionMode: 'auto' });
    });

    it('does not apply Astra restrictions to an unknown model', () => {
        expect(resolveMessageModeMeta({ metadata: { flavor: 'codex' }, modelMode: 'custom-model', effortLevel: 'minimal' } as any).effort).toBe('minimal');
    });

});

describe('Antigravity native effort variants', () => {
    const catalog = { runtimeVersion:'1.4.7', capturedAt:1, models:[
        {id:'gemini-3.8-flash',name:'Gemini 3.8 Flash',efforts:['high','low'],defaultEffort:'high',effortModels:{high:'gemini-3.8-flash-high',low:'gemini-3.8-flash-low'}},
        {id:'claude-sonnet-4-6',name:'Claude Sonnet 4.6 (Thinking)',efforts:[]},
    ] };
    it('supplies a native model ID to existing sessions using the device catalog', () => {
        const session = {permissionMode:'bypassPermissions',modelMode:'gemini-3.8-flash',effortLevel:'low',metadata:{flavor:'agy',version:'1.2.122'}} as any;
        expect(resolveMessageModeMeta(session, undefined, {modelDiscovery:true,modelCatalogs:{agy:catalog}} as any)).toMatchObject({model:'gemini-3.8-flash-low',effort:null,permissionMode:'bypassPermissions'});
        expect(resolveMessageModeMeta({...session,modelMode:'claude-sonnet-4-6',effortLevel:null}, undefined, {modelDiscovery:true,modelCatalogs:{agy:catalog}} as any)).toMatchObject({model:'claude-sonnet-4-6',effort:null});
        expect(() => resolveMessageModeMeta({...session,effortLevel:'max'}, undefined, {modelDiscovery:true,modelCatalogs:{agy:catalog}} as any)).toThrow();
    });

    it('preserves a worker native effort over account defaults, while allowing an explicit new effort', () => {
        const model = { id: 'gemini-4-argon', name: 'Gemini 4 Argon', efforts: ['low', 'medium', 'high'],
            aliases: ['gemini-4-argon-low', 'gemini-4-argon-medium', 'gemini-4-argon-high'], defaultEffort: 'low',
            effortModels: { low: 'gemini-4-argon-low', medium: 'gemini-4-argon-medium', high: 'gemini-4-argon-high' } };
        const machine = { modelDiscovery: true, modelCatalogs: { agy: { ...catalog, models: [model] } } } as any;
        const worker = { permissionMode: 'yolo', modelMode: 'gemini-4-argon-high', effortLevel: null,
            metadata: { flavor: 'agy', version: '1.2.130' } } as any;
        const settings = { agentDefaultOverrides: { agy: { effortLevel: 'medium' } } };
        expect(resolveMessageModeMeta(worker, settings, machine)).toMatchObject({ model: 'gemini-4-argon-high', effort: null });
        expect(resolveMessageModeMeta({ ...worker, effortLevel: 'low' }, settings, machine)).toMatchObject({ model: 'gemini-4-argon-low', effort: null });
    });

    it('defaults Gemini 4 family selection to medium even when an older catalog listed high first', () => {
        const model = { id: 'gemini-4-argon', name: 'Gemini 4 Argon', efforts: ['high', 'medium', 'low'],
            aliases: ['gemini-4-argon-high', 'gemini-4-argon-medium', 'gemini-4-argon-low'], defaultEffort: 'high',
            effortModels: { low: 'gemini-4-argon-low', medium: 'gemini-4-argon-medium', high: 'gemini-4-argon-high' } };
        const machine = { modelDiscovery: true, modelCatalogs: { agy: { ...catalog, models: [model] } } } as any;
        const session = { permissionMode: 'default', modelMode: 'gemini-4-argon', effortLevel: null,
            metadata: { flavor: 'agy', version: '1.2.131' } } as any;
        expect(resolveMessageModeMeta(session, undefined, machine)).toMatchObject({ model: 'gemini-4-argon-medium', effort: null });
        expect(resolveMessageModeMeta(session, { agentDefaultOverrides: { agy: { effortLevel: 'high' } } }, machine)).toMatchObject({ model: 'gemini-4-argon-high', effort: null });
    });

    it('routes unset or default agy sessions to Gemini Neon Medium when advertised, while leaving other models on their own default effort', () => {
        const neonCatalog = {
            runtimeVersion: '1.6.4',
            capturedAt: 1,
            stale: false,
            models: [
                {
                    id: 'gemini-4-neon', name: 'Gemini Neon', efforts: ['high', 'xhigh', 'medium', 'low'],
                    aliases: ['gemini-4-neon-high', 'gemini-4-neon-xhigh', 'gemini-4-neon-medium', 'gemini-4-neon-low'],
                    defaultEffort: 'medium',
                    effortModels: { high: 'gemini-4-neon-high', xhigh: 'gemini-4-neon-xhigh', medium: 'gemini-4-neon-medium', low: 'gemini-4-neon-low' },
                },
                {
                    id: 'gemini-helium', name: 'Gemini Helium', efforts: ['high', 'xhigh', 'medium', 'low'],
                    aliases: ['gemini-helium-high', 'gemini-helium-xhigh', 'gemini-helium-medium', 'gemini-helium-low'],
                    defaultEffort: 'high',
                    effortModels: { high: 'gemini-helium-high', xhigh: 'gemini-helium-xhigh', medium: 'gemini-helium-medium', low: 'gemini-helium-low' },
                },
                {
                    id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: ['low', 'medium', 'high'],
                    aliases: ['claude-opus-5-5-low', 'claude-opus-5-5-medium', 'claude-opus-5-5-high'],
                    defaultEffort: 'low',
                    effortModels: { low: 'claude-opus-5-5-low', medium: 'claude-opus-5-5-medium', high: 'claude-opus-5-5-high' },
                },
            ],
        };
        const machine = { modelDiscovery: true, modelCatalogs: { agy: neonCatalog } } as any;
        const base = { permissionMode: 'default', effortLevel: null, metadata: { flavor: 'agy', version: '1.2.345' } };

        expect(resolveMessageModeMeta({ ...base, modelMode: null } as any, undefined, machine))
            .toMatchObject({ model: 'gemini-4-neon-medium', effort: null });
        expect(resolveMessageModeMeta({ ...base, modelMode: 'default' } as any, undefined, machine))
            .toMatchObject({ model: 'gemini-4-neon-medium', effort: null });
        expect(resolveMessageModeMeta({ ...base, modelMode: 'gemini-helium' } as any, undefined, machine))
            .toMatchObject({ model: 'gemini-helium-high', effort: null });
        expect(resolveMessageModeMeta({ ...base, modelMode: 'claude-opus-5-5' } as any, undefined, machine))
            .toMatchObject({ model: 'claude-opus-5-5-low', effort: null });
        expect(resolveMessageModeMeta({ ...base, modelMode: null } as any, undefined, { modelDiscovery: true, modelCatalogs: { agy: { ...neonCatalog, stale: true } } } as any))
            .toEqual({ permissionMode: 'default', effort: null });

        // Restricted member policy excluding Neon: must fall back to Helium's own default effort (High),
        // not Neon's Medium.
        const restrictedPolicy = {
            memberPolicy: {
                promptReviewLevel: 'strict' as const,
                updatedAt: null,
                updatedBy: null,
                modelPolicy: {
                    allowedModels: { agy: ['gemini-helium'] },
                    allowedEffortLevels: [],
                    allowFastMode: true,
                    workerOnlyEngines: [],
                    workerOnlyModels: {},
                },
            },
            accountRole: 'member' as const,
        };
        expect(resolveMessageModeMeta({ ...base, modelMode: null } as any, undefined, machine, restrictedPolicy))
            .toMatchObject({ model: 'gemini-helium-high', effort: null });

        // Stale effort from another engine on an unset/default agy session resolves cleanly to Neon Medium.
        expect(resolveMessageModeMeta({ ...base, modelMode: 'default', effortLevel: 'max' } as any, undefined, machine))
            .toMatchObject({ model: 'gemini-4-neon-medium', effort: null });
    });
});

describe('resolveMessageModeMeta fastMode gating', () => {
    it('forwards fastMode=true for Claude Opus and Codex models, and drops or disables it on unsupported models', () => {
        const opusMeta = resolveMessageModeMeta({
            permissionMode: 'default',
            modelMode: 'claude-opus-4-6',
            effortLevel: 'high',
            fastMode: true,
            metadata: { flavor: 'claude' },
        } as any);
        expect(opusMeta.fastMode).toBe(true);

        const codexMeta = resolveMessageModeMeta({
            permissionMode: 'auto',
            modelMode: 'gpt-5.4',
            effortLevel: 'medium',
            fastMode: true,
            metadata: { flavor: 'codex' },
        } as any);
        expect(codexMeta.fastMode).toBe(true);

        const sonnetMeta = resolveMessageModeMeta({
            permissionMode: 'default',
            modelMode: 'claude-sonnet-4-6',
            effortLevel: 'high',
            fastMode: true,
            metadata: { flavor: 'claude', fastMode: true },
        } as any);
        expect(sonnetMeta.fastMode).toBe(false);

        const agyMeta = resolveMessageModeMeta({
            permissionMode: 'default',
            modelMode: 'gemini-3-flash-preview',
            effortLevel: null,
            fastMode: true,
            metadata: { flavor: 'agy', version: '1.2.141' },
        } as any);
        expect(agyMeta.fastMode).toBeUndefined();
    });

    describe('with the sender\'s policy', () => {
        const policy = (patch: object) => ({
            accountRole: 'member' as const,
            memberPolicy: {
                promptReviewLevel: 'strict', updatedAt: null, updatedBy: null,
                modelPolicy: { allowedModels: {}, allowedEffortLevels: [], allowFastMode: true, workerOnlyEngines: [], workerOnlyModels: {}, ...patch },
            } as any,
        });
        const agySession = (modelMode: string | null, effortLevel: string | null) => ({
            permissionMode: null, modelMode, effortLevel,
            metadata: { flavor: 'agy', version: '1.2.280', modelCatalogs: { agy: { models: [
                { id: 'gemini-4-neon', name: 'Neon', efforts: ['low', 'medium', 'high'], effortModels: { low: 'neon-low', medium: 'neon-medium', high: 'neon-high' } },
                { id: 'gemini-4-hydrogen', name: 'Hydrogen', efforts: ['low', 'high'], effortModels: { low: 'hydrogen-low', high: 'hydrogen-high' } },
            ] } } },
        } as any);

        it('never sends a revoked or Worker-only model, effort or Fast Mode', () => {
            const session = { permissionMode: null, modelMode: 'gpt-6-astra', effortLevel: 'xhigh', fastMode: true, metadata: { flavor: 'codex' } } as any;
            const context = policy({ workerOnlyModels: { codex: ['gpt-6-astra'] }, allowedEffortLevels: ['low', 'medium'], allowFastMode: false });
            expect(resolveMessageModeMeta(session, undefined, null, context)).toMatchObject({ model: 'gpt-6.1-sol', effort: 'medium', fastMode: false });
            expect(resolveMessageModeMeta(session, undefined, null, { ...context, isWorkerSession: true }).model).toBe('gpt-6-astra');
            expect(resolveMessageModeMeta(session, undefined, null, { ...context, accountRole: 'admin' })).toMatchObject({ model: 'gpt-6-astra', effort: 'xhigh' });
        });

        it('resolves the native Antigravity variant from the clamped model and effort', () => {
            expect(resolveMessageModeMeta(agySession('gemini-4-neon', 'high'), undefined, null, policy({ allowedEffortLevels: ['low', 'medium'] })))
                .toMatchObject({ model: 'neon-medium', effort: null });
            expect(resolveMessageModeMeta(agySession('gemini-4-neon', 'medium'), undefined, null, policy({ allowedModels: { agy: ['gemini-4-hydrogen'] } })).model)
                .toBe('hydrogen-high');
            expect(resolveMessageModeMeta(agySession('gemini-4-neon', 'medium')).model).toBe('neon-medium');
        });
    });
});
