export const SHARED_MACHINE_ENGINES = ['agy', 'codex', 'claude'] as const;
export type SharedMachineEngine = (typeof SHARED_MACHINE_ENGINES)[number];
export type OnboardingMachineAction = 'read' | 'execute' | `execute:${SharedMachineEngine}`;

export const SHARED_ENGINE_LABELS: Record<SharedMachineEngine, string> = {
    agy: 'Antigravity',
    codex: 'Codex',
    claude: 'Claude Code',
};

const ENGINE_SET = new Set<string>(SHARED_MACHINE_ENGINES);

/**
 * Resolves which CLI engines a machine grant allows a member to run.
 *
 * Backward-compatible contract with server `policy.ts`:
 * - `['read']` -> `[]` (view only)
 * - `['read', 'execute']` -> all 3 engines `['agy', 'codex', 'claude']`
 * - `['read', 'execute', 'execute:agy']` (or `['read', 'execute:agy']`) -> `['agy']`
 */
export function resolveAllowedMachineEngines(
    rawActions: readonly string[] | null | undefined,
): SharedMachineEngine[] {
    if (!Array.isArray(rawActions) || rawActions.length === 0) return [];
    const scoped = new Set<SharedMachineEngine>();
    for (const action of rawActions) {
        if (typeof action !== 'string' || !action.startsWith('execute:')) continue;
        const engine = action.slice('execute:'.length);
        if (ENGINE_SET.has(engine)) scoped.add(engine as SharedMachineEngine);
    }
    if (scoped.size > 0) {
        return SHARED_MACHINE_ENGINES.filter((engine) => scoped.has(engine));
    }
    return rawActions.includes('execute') ? [...SHARED_MACHINE_ENGINES] : [];
}

export function canExecuteMachine(rawActions: readonly string[] | null | undefined): boolean {
    return resolveAllowedMachineEngines(rawActions).length > 0;
}

export function buildMachineGrantActions(
    canExecute: boolean,
    allowedEngines: readonly SharedMachineEngine[],
): OnboardingMachineAction[] {
    if (!canExecute) return ['read'];
    const selectedSet = new Set(allowedEngines.filter((engine) => ENGINE_SET.has(engine)));
    const ordered = SHARED_MACHINE_ENGINES.filter((engine) => selectedSet.has(engine));
    if (ordered.length === 0) return ['read'];
    if (ordered.length === SHARED_MACHINE_ENGINES.length) return ['read', 'execute'];
    return ['read', 'execute', ...ordered.map((engine) => `execute:${engine}` as const)];
}

export function toggleMachineGrantEngine(
    currentActions: readonly string[],
    engine: SharedMachineEngine,
): OnboardingMachineAction[] {
    const current = resolveAllowedMachineEngines(currentActions);
    const has = current.includes(engine);
    if (has) {
        if (current.length <= 1) {
            return buildMachineGrantActions(true, current);
        }
        return buildMachineGrantActions(true, current.filter((item) => item !== engine));
    }
    return buildMachineGrantActions(true, [...current, engine]);
}

export function formatAllowedMachineEnginesSummary(
    engines: readonly SharedMachineEngine[] | null | undefined,
    allLabel: string,
): string {
    if (!engines || engines.length === 0) return '';
    const ordered = SHARED_MACHINE_ENGINES.filter((engine) => engines.includes(engine));
    if (ordered.length === 0) return '';
    if (ordered.length === SHARED_MACHINE_ENGINES.length) return allLabel;
    return ordered.map((engine) => SHARED_ENGINE_LABELS[engine]).join(' / ');
}
