import { describe, expect, it } from 'vitest';
import type { EffectiveMemberPolicy } from '@/sync/apiAccounts';
import {
    clampSessionModeToPolicy,
    isWorkerSessionMetadata,
    resolvePolicySafeSessionSelection,
    resolveSessionAccess,
    type PolicyGuardMachine,
} from './policySessionGuard';

function policyWith(patch: Partial<EffectiveMemberPolicy['modelPolicy']>): EffectiveMemberPolicy {
    return {
        promptReviewLevel: 'strict',
        modelPolicy: { allowedModels: {}, allowedEffortLevels: [], allowFastMode: true, workerOnlyEngines: [], workerOnlyModels: {}, ...patch },
        updatedAt: null,
        updatedBy: null,
    };
}

const claudeMeta = {
    path: '/p', host: 'h', flavor: 'claude', version: '1.2.280',
    modelCatalogs: { claude: { models: [
        { id: 'claude-opus-5-5', name: 'Opus', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high', supportsFastMode: true, isDefault: true },
        { id: 'claude-sonnet-5-5', name: 'Sonnet', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
        { id: 'claude-haiku-5-5', name: 'Haiku', efforts: ['low'] },
    ] } },
} as any;

const clamp = (selection: any, policy: EffectiveMemberPolicy | null, context: any = {}, metadata = claudeMeta) => clampSessionModeToPolicy({
    flavor: metadata.flavor,
    metadata,
    selection: { modelKey: undefined, effort: undefined, fastMode: undefined, ...selection },
    defaultModelKey: metadata.flavor === 'claude' ? 'claude-opus-5-5' : 'default',
    preferredEffort: 'medium',
    context: { memberPolicy: policy, accountRole: 'member', ...context },
});

describe('isWorkerSessionMetadata', () => {
    it('is true only for a delegated Worker', () => {
        expect(isWorkerSessionMetadata({ orchestration: { role: 'worker', hub: { sessionId: 'h', boundAt: 1, by: 'auto' } } } as any)).toBe(true);
        expect(isWorkerSessionMetadata({ orchestration: { role: 'hub', workers: [] } } as any)).toBe(false);
        expect(isWorkerSessionMetadata({} as any)).toBe(false);
        expect(isWorkerSessionMetadata(null)).toBe(false);
    });
});

describe('clampSessionModeToPolicy', () => {
    it('leaves an allowed or ungoverned pick exactly as it was', () => {
        const pick = { modelKey: 'claude-opus-5-5', effort: 'max', fastMode: true };
        const strict = policyWith({ allowedModels: { claude: ['claude-haiku-5-5'] }, allowFastMode: false, allowedEffortLevels: ['low'] });
        expect(clamp(pick, null)).toMatchObject({ ...pick, modelChanged: false, effortChanged: false, fastModeChanged: false });
        expect(clamp(pick, strict, { accountRole: 'admin' })).toMatchObject({ ...pick, modelChanged: false });
        expect(clamp(pick, policyWith({}))).toMatchObject({ ...pick, modelChanged: false, effortChanged: false });
        expect(clamp({}, policyWith({}))).toMatchObject({ modelKey: undefined, effort: undefined, fastMode: undefined });
    });

    it('replaces a revoked model with the engine default, else the first allowed one', () => {
        expect(clamp({ modelKey: 'claude-haiku-5-5' }, policyWith({ allowedModels: { claude: ['claude-opus-5-5', 'claude-sonnet-5-5'] } })))
            .toMatchObject({ modelKey: 'claude-opus-5-5', modelChanged: true });
        expect(clamp({ modelKey: 'claude-opus-5-5' }, policyWith({ allowedModels: { claude: ['claude-sonnet-5-5'] } })))
            .toMatchObject({ modelKey: 'claude-sonnet-5-5', modelChanged: true });
        // Nothing picked, but the default it would run on is gone.
        expect(clamp({}, policyWith({ allowedModels: { claude: ['claude-sonnet-5-5'] } }))).toMatchObject({ modelKey: 'claude-sonnet-5-5', modelChanged: true });
    });

    it('drops a model reserved for Workers from a chat, and keeps it for the Worker itself', () => {
        const policy = policyWith({ workerOnlyModels: { claude: ['claude-opus-5-5'] } });
        expect(clamp({ modelKey: 'claude-opus-5-5' }, policy)).toMatchObject({ modelKey: 'claude-sonnet-5-5', modelChanged: true });
        expect(clamp({ modelKey: 'claude-opus-5-5' }, policy, { isWorkerSession: true })).toMatchObject({ modelKey: 'claude-opus-5-5', modelChanged: false });
        // A model the catalog has not learned yet is not reserved, so it stays.
        expect(clamp({ modelKey: 'claude-next' }, policy)).toMatchObject({ modelKey: 'claude-next', modelChanged: false });
    });

    it('reports when the engine has no interactive model left', () => {
        expect(clamp({ modelKey: 'claude-opus-5-5' }, policyWith({ workerOnlyEngines: ['claude'] }))).toMatchObject({ noAllowedModel: true, modelChanged: false });
    });

    it('lowers effort to the highest level still allowed for the resolved model', () => {
        expect(clamp({ modelKey: 'claude-opus-5-5', effort: 'max' }, policyWith({ allowedEffortLevels: ['high', 'low', 'medium'] })))
            .toMatchObject({ effort: 'high', effortChanged: true, modelChanged: false });
        // The per-model rule of the model it falls back to decides, not the revoked one's.
        const policy = policyWith({
            allowedModels: { claude: ['claude-sonnet-5-5'] },
            modelEffortLevels: { claude: { 'claude-sonnet-5-5': ['low', 'medium'] } },
        });
        expect(clamp({ modelKey: 'claude-opus-5-5', effort: 'xhigh' }, policy)).toMatchObject({ modelKey: 'claude-sonnet-5-5', effort: 'medium' });
        // An unset effort still runs at the default, which may be off limits too.
        expect(clamp({ modelKey: 'claude-opus-5-5' }, policyWith({ allowedEffortLevels: ['low'] }))).toMatchObject({ effort: 'low', effortChanged: true });
    });

    it('moves effort to the new model default when that model lacks the old level', () => {
        expect(clamp({ modelKey: 'claude-opus-5-5', effort: 'max' }, policyWith({ allowedModels: { claude: ['claude-sonnet-5-5'] } })))
            .toMatchObject({ modelKey: 'claude-sonnet-5-5', effort: 'medium', effortChanged: true });
    });

    it('turns Fast Mode off when it is withdrawn or the new model lacks it', () => {
        expect(clamp({ modelKey: 'claude-opus-5-5', fastMode: true }, policyWith({ allowFastMode: false }))).toMatchObject({ fastMode: false, fastModeChanged: true });
        expect(clamp({ modelKey: 'claude-opus-5-5', fastMode: true }, policyWith({ allowedModels: { claude: ['claude-haiku-5-5'] } }))).toMatchObject({ fastMode: false });
        expect(clamp({ modelKey: 'claude-opus-5-5', fastMode: false }, policyWith({ allowFastMode: false }))).toMatchObject({ fastMode: false, fastModeChanged: false });
    });
});

describe('clampSessionModeToPolicy same-family upgrade', () => {
    const nextMeta = {
        ...claudeMeta,
        modelCatalogs: { claude: { models: [
            { id: 'claude-opus-5-6', name: 'Opus', efforts: ['low', 'medium', 'high', 'xhigh', 'max'], defaultEffort: 'high', supportsFastMode: true, isDefault: true },
            { id: 'claude-sonnet-5-6', name: 'Sonnet', efforts: ['low', 'medium', 'high'], defaultEffort: 'medium' },
            { id: 'claude-haiku-5-5', name: 'Haiku', efforts: ['low'] },
        ] } },
    } as any;
    const upgrade = (modelKey: string, allowed: string[]) =>
        clamp({ modelKey, effort: 'high' }, policyWith({ allowedModels: { claude: allowed } }), {}, nextMeta);
    const everything = ['claude-opus-5-6', 'claude-sonnet-5-6', 'claude-haiku-5-5'];

    it('moves a retired version up within its family, not to the engine default', () => {
        expect(upgrade('claude-sonnet-5-5', everything)).toMatchObject({ modelKey: 'claude-sonnet-5-6', modelChanged: true, effort: 'high', noAllowedModel: false });
        expect(upgrade('claude-opus-5-5', ['claude-sonnet-5-6', 'claude-opus-5-6'])).toMatchObject({ modelKey: 'claude-opus-5-6', modelChanged: true });
    });

    it('never jumps tiers: with no newer version of that family it falls back as before', () => {
        expect(upgrade('claude-sonnet-5-5', ['claude-haiku-5-5', 'claude-opus-5-6'])).toMatchObject({ modelKey: 'claude-opus-5-6' });
        // No newer Opus: the engine default takes over, not whichever newer model happens to be listed.
        expect(upgrade('claude-opus-5-5', ['claude-haiku-5-5', 'claude-sonnet-5-6'])).toMatchObject({ modelKey: 'claude-sonnet-5-6' });
        expect(upgrade('claude-haiku-5-1', ['claude-opus-5-6', 'claude-haiku-5-5'])).toMatchObject({ modelKey: 'claude-haiku-5-5' });
    });

    it('leaves a version that is still allowed where it is', () => {
        expect(upgrade('claude-haiku-5-5', everything)).toMatchObject({ modelKey: 'claude-haiku-5-5', modelChanged: false });
    });
});

describe('resolveSessionAccess', () => {
    const machine = (id: string, engines: string[], patch: Partial<PolicyGuardMachine> = {}): PolicyGuardMachine => (
        { id, name: id.toUpperCase(), active: true, canExecute: true, allowedEngines: engines, ...patch }
    );
    const access = (machines: PolicyGuardMachine[], patch: any = {}) => resolveSessionAccess({
        flavor: 'codex', machineId: 'm1', isSharedDeviceSession: true, sharedMachines: machines, sharedMachinesLoaded: true,
        context: { memberPolicy: policyWith({}), accountRole: 'member' }, ...patch,
    });

    it('says nothing until the device list has loaded, or for a session on an own device', () => {
        expect(access([], { sharedMachinesLoaded: false })).toEqual({ kind: 'ok' });
        expect(access([], { isSharedDeviceSession: false })).toEqual({ kind: 'ok' });
        expect(access([], { flavor: 'gemini' })).toEqual({ kind: 'ok' });
    });

    it('stays put while the device and engine are authorized, even offline', () => {
        expect(access([machine('m1', ['codex'], { active: false }), machine('m2', ['codex'])])).toEqual({ kind: 'ok' });
    });

    it('moves to another device for the same engine, online ones first', () => {
        expect(access([machine('m2', ['codex'], { active: false }), machine('m3', ['codex'], { displayName: 'Studio' })]))
            .toEqual({ kind: 'relocate_device', targetMachineId: 'm3', targetMachineName: 'Studio' });
        // The device is still shared, only this engine was withdrawn from it.
        expect(access([machine('m1', ['claude']), machine('m2', ['codex'])])).toMatchObject({ kind: 'relocate_device', targetMachineId: 'm2' });
        expect(access([machine('m1', ['codex'], { canExecute: false }), machine('m2', ['codex'])])).toMatchObject({ kind: 'relocate_device' });
    });

    it('offers another engine when this one is gone or reserved for Workers, Antigravity first', () => {
        expect(access([machine('m1', ['claude', 'agy'])])).toMatchObject({ kind: 'switch_engine', fallbackEngine: 'agy' });
        const reserved = { context: { memberPolicy: policyWith({ workerOnlyEngines: ['codex', 'agy'] }), accountRole: 'member' } };
        expect(access([machine('m1', ['claude', 'agy', 'codex'])], reserved)).toMatchObject({ kind: 'switch_engine', fallbackEngine: 'claude' });
    });

    it('names a fallback model the member may actually use', () => {
        const context = { memberPolicy: policyWith({ allowedModels: { claude: ['claude-sonnet-5-5'] } }), accountRole: 'member' };
        expect(access([machine('m2', ['claude'], { modelCatalogs: claudeMeta.modelCatalogs })], { context }))
            .toEqual({ kind: 'switch_engine', fallbackEngine: 'claude', fallbackModel: 'claude-sonnet-5-5' });
    });

    it('blocks only when no device or no interactive engine is left', () => {
        expect(access([])).toEqual({ kind: 'blocked_no_device' });
        expect(access([machine('m1', ['codex'], { canExecute: false })])).toEqual({ kind: 'blocked_no_device' });
        const context = { memberPolicy: policyWith({ workerOnlyEngines: ['codex', 'claude'] }), accountRole: 'member' };
        expect(access([machine('m1', ['codex', 'claude'])], { context })).toEqual({ kind: 'blocked_no_engine' });
    });

    it('leaves Workers to their hub and never applies engine rules to administrators', () => {
        const memberPolicy = policyWith({ workerOnlyEngines: ['codex'] });
        expect(access([], { context: { memberPolicy, accountRole: 'member', isWorkerSession: true } })).toEqual({ kind: 'ok' });
        expect(access([machine('m1', ['codex'])], { context: { memberPolicy, accountRole: 'admin' } })).toEqual({ kind: 'ok' });
    });

    it('answers mode and access together', () => {
        const result = resolvePolicySafeSessionSelection({
            flavor: 'claude', metadata: claudeMeta, machineId: 'gone', isSharedDeviceSession: true,
            selection: { modelKey: 'claude-opus-5-5', effort: 'high', fastMode: null },
            defaultModelKey: 'claude-opus-5-5', preferredEffort: 'medium',
            sharedMachines: [machine('m2', ['claude'])], sharedMachinesLoaded: true,
            context: { memberPolicy: policyWith({ allowedModels: { claude: ['claude-haiku-5-5'] } }), accountRole: 'member' },
        });
        expect(result).toMatchObject({ modeAdjusted: true, mode: { modelKey: 'claude-haiku-5-5', effort: 'low' }, access: { kind: 'relocate_device' } });
    });
});
