import type { Metadata } from './storageTypes';
import type { ModelMode } from '@/components/modelModeOptions';
import { getAvailableModels } from '@/components/modelModeOptions';
import type { SwitchableEngine } from './engineSwitch';
import type { AccountRole, EffectiveMemberPolicy } from './apiAccounts';
import { filterEnginesForInteractive, filterModelsByPolicy, type ModelPolicySessionRole } from '@/utils/lmc/memberModelPolicy';

export type EngineModelGroup = {
    engine: SwitchableEngine;
    /** The engine's own name, as the transcript and the handoff spell it. */
    label: string;
    /** True for the engine actually running the session. */
    current: boolean;
    models: ModelMode[];
};

export const ENGINE_NAMES: Record<SwitchableEngine, string> = { claude: 'Claude Code', codex: 'Codex', agy: 'Antigravity' };

/**
 * Every model a session could be answered by, grouped by the engine that would
 * run it.
 *
 * Picking a model is how a session changes engine, so the list has to show both
 * engines at once. The device discovers both catalogs, with compatibility
 * tables retained for older Agents and unavailable discovery.
 *
 * Returns null for anything that is not a plain Claude or Codex session. Rig,
 * Gemini and the rest have one engine for life, and offering to switch them
 * would offer something no runner implements.
 *
 * `options` carries the viewer's account role and the kind of session being
 * configured. A non-admin interactive session never sees an engine or model
 * reserved for Workers, except the session's own engine: a Worker session that
 * is merely being viewed keeps its group (empty groups are dropped as before).
 */
export function engineModelGroups(
    flavor: string | null | undefined,
    metadata: Metadata | null | undefined,
    translate: (key: any) => string,
    selectedKey?: string | null,
    allowedEngines?: readonly SwitchableEngine[] | null,
    modelPolicy?: EffectiveMemberPolicy | null,
    options?: { accountRole?: AccountRole | null; sessionRole?: ModelPolicySessionRole },
): EngineModelGroup[] | null {
    if (flavor !== 'claude' && flavor !== 'codex' && flavor !== 'agy') return null;
    const supportsAgyHandoff = Boolean(metadata?.sessionCapabilities?.engineHandoff || metadata?.sharedDevice);
    if (flavor === 'agy' && !supportsAgyHandoff) return null;
    const allowedSet = allowedEngines ? new Set<SwitchableEngine>(allowedEngines) : null;
    if (allowedSet && !allowedSet.has(flavor)) return null;
    const engines: SwitchableEngine[] = ['claude', 'codex'];
    if (supportsAgyHandoff && metadata?.modelCatalogs?.agy?.models.length) engines.push('agy');
    if (!engines.includes(flavor)) engines.unshift(flavor);
    const grantedEngines = allowedSet ? engines.filter((engine) => allowedSet.has(engine)) : engines;
    const filteredEngines = options?.sessionRole === 'worker'
        ? grantedEngines
        : filterEnginesForInteractive(grantedEngines, modelPolicy, options?.accountRole);
    return ([flavor, ...filteredEngines.filter(engine => engine !== flavor)] as SwitchableEngine[]).map(engine => ({
        engine, label: ENGINE_NAMES[engine], current: engine === flavor,
        models: filterModelsByPolicy(
            engine,
            getAvailableModels(engine, engine === flavor ? metadata : { ...metadata, models: undefined } as Metadata, translate, engine === flavor ? selectedKey : undefined),
            modelPolicy,
            options,
        ),
    })).filter(group => group.models.length > 0);

}

/** The engine that would run a given model key, or null when no group claims it. */
export function engineForModelKey(groups: EngineModelGroup[], key: string): SwitchableEngine | null {
    for (const group of groups) {
        if (group.models.some((model) => model.key === key || model.aliases?.includes(key))) return group.engine;
    }
    return null;
}
