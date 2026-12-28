import { findBestSameFamilyUpgrade, findCatalogModel } from 'lmc-wire';
import {
    getAvailableModels,
    getCatalogDefaultEffort,
    getDefaultModelKey,
    getEffortLevelsForModel,
    supportsModelFastMode,
    type ModelMode,
} from '@/components/modelModeOptions';
import type { AccountRole, EffectiveMemberPolicy, PolicyEngine } from '@/sync/apiAccounts';
import type { Metadata } from '@/sync/storageTypes';
import {
    asPolicyEngine,
    filterModelsByPolicy,
    isEffortAllowedByPolicy,
    isEngineWorkerOnly,
    isFastModeAllowedByPolicy,
    isModelWorkerOnly,
    resolveAllowedEffortsForModel,
} from './memberModelPolicy';

/** Preferred order when the engine a session runs on is no longer available to the member. */
const FALLBACK_ENGINE_ORDER: readonly PolicyEngine[] = ['agy', 'claude', 'codex'];

const identityTranslate = (key: string) => key;

/** Only a session a hub delegated counts as a Worker; hubs and ordinary chats are interactive. */
export function isWorkerSessionMetadata(metadata: Pick<Metadata, 'orchestration'> | null | undefined): boolean {
    return metadata?.orchestration?.role === 'worker';
}

export type SessionPolicyContext = {
    memberPolicy?: EffectiveMemberPolicy | null;
    accountRole?: AccountRole | null;
    isWorkerSession?: boolean;
};

export type SessionModeSelection = {
    modelKey: string | null | undefined;
    effort: string | null | undefined;
    fastMode: boolean | null | undefined;
};

export type ClampedSessionMode = SessionModeSelection & {
    modelChanged: boolean;
    effortChanged: boolean;
    fastModeChanged: boolean;
    /** True when the member may not run any model of this engine interactively. */
    noAllowedModel: boolean;
};

/** Administrators are superordinate and older servers send no policy: neither is ever clamped. */
function policyApplies(context: SessionPolicyContext | null | undefined): boolean {
    return Boolean(context?.memberPolicy) && context?.accountRole !== 'admin' && context?.accountRole !== 'executive';
}

const EFFORT_RANK = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'];

/** The closest thing to a level that was withdrawn: the highest one the model has and the rule still allows. */
function highestAllowedEffort(supported: readonly string[], rule: readonly string[]): string | null {
    const allowed = supported.filter((level) => rule.some((item) => item.trim().toLowerCase() === level.toLowerCase()));
    return allowed.reduce<string | null>((best, level) => (
        best === null || EFFORT_RANK.indexOf(level.toLowerCase()) > EFFORT_RANK.indexOf(best.toLowerCase()) ? level : best
    ), null);
}

function matchesModelKey(model: ModelMode, key: string): boolean {
    return model.key === key || model.modelId === key || Boolean(model.aliases?.includes(key));
}

/**
 * Brings a model, effort and Fast Mode pick inside what the member may use now.
 *
 * Returns the input untouched whenever it is still allowed, so an unrestricted
 * session keeps the exact values it would have sent before.
 */
export function clampSessionModeToPolicy(input: {
    flavor: string | null | undefined;
    /** Session metadata with the device's model catalogs already merged in. */
    metadata: Metadata | null | undefined;
    selection: SessionModeSelection;
    /** The engine default used when nothing was picked. */
    defaultModelKey?: string | null;
    preferredEffort?: string | null;
    context: SessionPolicyContext | null | undefined;
}): ClampedSessionMode {
    const { flavor, metadata, selection, context } = input;
    const unchanged: ClampedSessionMode = {
        ...selection, modelChanged: false, effortChanged: false, fastModeChanged: false, noAllowedModel: false,
    };
    const engine = asPolicyEngine(flavor);
    if (!engine || !policyApplies(context)) return unchanged;
    const policy = context!.memberPolicy!;
    const accountRole = context!.accountRole ?? null;
    const sessionRole = context!.isWorkerSession ? 'worker' as const : 'interactive' as const;

    const picked = selection.modelKey?.trim() || null;
    // A catalog lists a native effort variant (`model-high`) only under its base model.
    const pickedCatalog = picked ? findCatalogModel(metadata?.modelCatalogs?.[engine], picked) : undefined;
    const models = getAvailableModels(engine, metadata, identityTranslate as never, picked);
    const allowed = filterModelsByPolicy(engine, models, policy, { accountRole, sessionRole });
    const findAllowed = (key: string | null | undefined) => {
        if (!key) return undefined;
        const direct = allowed.find((model) => matchesModelKey(model, key));
        if (direct) return direct;
        const base = findCatalogModel(metadata?.modelCatalogs?.[engine], key);
        return base ? allowed.find((model) => model.key === base.id) : undefined;
    };

    let modelKey = selection.modelKey;
    let modelChanged = false;
    const effectiveKey = picked ?? input.defaultModelKey ?? null;
    const restrictsModels = allowed !== models;
    if (restrictsModels) {
        const reserved = sessionRole === 'interactive' && effectiveKey !== null
            && (isModelWorkerOnly(engine, effectiveKey, policy, accountRole)
                || Boolean(pickedCatalog && isModelWorkerOnly(engine, pickedCatalog.id, policy, accountRole)));
        // Without an allowlist only the reserved models are off limits: a model
        // this device's catalog does not list yet stays the member's own choice.
        const unlisted = effectiveKey !== null && effectiveKey !== 'default'
            && !(policy.modelPolicy.allowedModels?.[engine]?.length);
        const stillAllowed = !reserved && (unlisted || Boolean(findAllowed(effectiveKey)));
        if (!stillAllowed) {
            const usable = allowed.filter((model) => !model.disabled && !model.unavailable);
            // A retired version moves up within its own family before any default, which may be another tier.
            const upgrade = findBestSameFamilyUpgrade(pickedCatalog?.id ?? effectiveKey, usable.map((model) => model.key));
            const fallback = usable.find((model) => model.key === upgrade)
                ?? findAllowed(input.defaultModelKey)
                ?? findAllowed(getDefaultModelKey(engine))
                ?? usable[0];
            if (!fallback) return { ...unchanged, noAllowedModel: true };
            modelKey = fallback.key;
            modelChanged = modelKey !== selection.modelKey;
        }
    }

    const resolvedModelKey = (modelChanged ? modelKey : effectiveKey) || 'default';
    const supported = getEffortLevelsForModel(engine, resolvedModelKey, metadata, identityTranslate as never);
    const rule = resolveAllowedEffortsForModel(policy, engine, resolvedModelKey);
    let effort = selection.effort;
    let effortChanged = false;
    if (rule || modelChanged) {
        const catalogDefault = getCatalogDefaultEffort(engine, resolvedModelKey, metadata, input.preferredEffort);
        // An unset pick still runs at the engine default, which the rule may not allow either.
        const current = selection.effort ?? (rule ? catalogDefault : null);
        const fits = !current || (
            isEffortAllowedByPolicy(current, policy, engine, resolvedModelKey)
            && (!modelChanged || supported.length === 0 || supported.some((level) => level.key === current))
        );
        if (!fits) {
            effort = rule ? highestAllowedEffort(supported.map((level) => level.key), rule) : (catalogDefault ?? null);
            effortChanged = effort !== selection.effort;
        }
    }

    let fastMode = selection.fastMode;
    let fastModeChanged = false;
    if (selection.fastMode === true
        && (!isFastModeAllowedByPolicy(policy) || (modelChanged && !supportsModelFastMode(engine, resolvedModelKey, metadata)))) {
        fastMode = false;
        fastModeChanged = true;
    }
    return { modelKey, effort, fastMode, modelChanged, effortChanged, fastModeChanged, noAllowedModel: false };
}

export type PolicyGuardMachine = {
    id: string;
    name?: string;
    displayName?: string;
    active: boolean;
    canExecute: boolean;
    allowedEngines?: readonly string[];
    cliAvailability?: { agy?: boolean; codex?: boolean; claude?: boolean };
    modelCatalogs?: unknown;
};

export type SessionAccessResolution =
    | { kind: 'ok' }
    | { kind: 'relocate_device'; targetMachineId: string; targetMachineName: string | null }
    | { kind: 'switch_engine'; fallbackEngine: PolicyEngine; fallbackModel: string | null }
    | { kind: 'blocked_no_device' }
    | { kind: 'blocked_no_engine' };

function machineAuthorizes(machine: PolicyGuardMachine, engine: PolicyEngine): boolean {
    if (!machine.canExecute) return false;
    if (machine.allowedEngines && !machine.allowedEngines.includes(engine)) return false;
    return machine.cliAvailability?.[engine] !== false;
}

/** Online machines first; order within each group is the server's. */
function pickMachine(machines: readonly PolicyGuardMachine[], engine: PolicyEngine): PolicyGuardMachine | undefined {
    const authorized = machines.filter((machine) => machineAuthorizes(machine, engine));
    return authorized.find((machine) => machine.active) ?? authorized[0];
}

/** First model the member may use interactively with this engine, read from the machine that would run it. */
function firstInteractiveModel(engine: PolicyEngine, machine: PolicyGuardMachine, policy: EffectiveMemberPolicy | null, accountRole: AccountRole | null): string | null | undefined {
    const metadata = { path: '', host: '', flavor: engine, modelCatalogs: machine.modelCatalogs } as unknown as Metadata;
    const allowed = filterModelsByPolicy(engine, getAvailableModels(engine, metadata, identityTranslate as never), policy, { accountRole });
    if (allowed.length === 0) return undefined;
    const preferred = allowed.find((model) => model.key === getDefaultModelKey(engine))
        ?? allowed.find((model) => model.key !== 'default');
    return preferred?.key ?? null;
}

/**
 * Whether the member may still run this session where it is, and if not, the
 * least disruptive way on. Answers `ok` until the shared-machine list has
 * loaded, so a session never flashes a revocation notice while starting up.
 */
export function resolveSessionAccess(input: {
    flavor: string | null | undefined;
    machineId: string | null | undefined;
    isSharedDeviceSession: boolean;
    sharedMachines: readonly PolicyGuardMachine[];
    sharedMachinesLoaded: boolean;
    context: SessionPolicyContext | null | undefined;
}): SessionAccessResolution {
    const engine = asPolicyEngine(input.flavor);
    const context = input.context;
    if (!engine || !input.isSharedDeviceSession || !input.sharedMachinesLoaded) return { kind: 'ok' };
    // A hub manages its Workers; their engines are not subject to the interactive rules.
    if (context?.isWorkerSession) return { kind: 'ok' };
    const accountRole = context?.accountRole ?? null;
    const policy = (accountRole === 'admin' || accountRole === 'executive') ? null : context?.memberPolicy ?? null;
    const machines = input.sharedMachines.filter((machine) => machine.canExecute);
    if (machines.length === 0) return { kind: 'blocked_no_device' };

    const engineOpen = !isEngineWorkerOnly(engine, policy, accountRole);
    if (engineOpen) {
        const current = machines.find((machine) => machine.id === input.machineId);
        // A CLI merely missing on the current host is the host's problem, not a revocation.
        if (current && (!current.allowedEngines || current.allowedEngines.includes(engine))) return { kind: 'ok' };
        const target = pickMachine(machines, engine);
        if (target) {
            return { kind: 'relocate_device', targetMachineId: target.id, targetMachineName: target.displayName || target.name || null };
        }
    }

    for (const candidate of FALLBACK_ENGINE_ORDER) {
        if (candidate === engine || isEngineWorkerOnly(candidate, policy, accountRole)) continue;
        const target = pickMachine(machines, candidate);
        if (!target) continue;
        const model = firstInteractiveModel(candidate, target, policy, accountRole);
        if (model === undefined) continue;
        return { kind: 'switch_engine', fallbackEngine: candidate, fallbackModel: model };
    }
    return { kind: 'blocked_no_engine' };
}

export type PolicySafeSessionSelection = {
    mode: ClampedSessionMode;
    access: SessionAccessResolution;
    /** Something the member picked earlier was replaced and should be saved and mentioned. */
    modeAdjusted: boolean;
};

/** The single answer the chat page and the send path share. */
export function resolvePolicySafeSessionSelection(
    input: Parameters<typeof clampSessionModeToPolicy>[0] & Omit<Parameters<typeof resolveSessionAccess>[0], 'flavor' | 'context'>,
): PolicySafeSessionSelection {
    const mode = clampSessionModeToPolicy(input);
    const access = resolveSessionAccess(input);
    return { mode, access, modeAdjusted: mode.modelChanged || mode.effortChanged || mode.fastModeChanged };
}
