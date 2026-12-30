/** What the specialist screens share: names for states, filters, the edit form and its rules. */
import {
    SPECIALIST_LIMITS, awaitsMe, isActiveRun,
    type DigitalSpecialist, type SpecialistAccessScope, type SpecialistAdminOptions, type SpecialistAgent, type SpecialistEffort, type SpecialistIcon, type SpecialistInput,
    type SpecialistPermissionMode, type SpecialistRun, type SpecialistRunStatus, type SpecialistTriggerKind, type SpecialistWebhookProvider,
} from '@/sync/apiSpecialists';
import type { UiTone } from '@/components/ui/tokens';
import { t } from '@/text';
import { triggerLabel } from './specialistIcons';

export const AGENT_NAMES: Record<SpecialistAgent, string> = { agy: 'Antigravity', claude: 'Claude', codex: 'Codex' };

export type RosterScopeFilter = 'all' | SpecialistAccessScope;

export function specialistAccessScope(specialist: Pick<DigitalSpecialist, 'accessScope' | 'audience'>): SpecialistAccessScope {
    if (specialist.accessScope === 'exclusive' || specialist.accessScope === 'public') return specialist.accessScope;
    return specialist.audience?.mode === 'targeted' ? 'exclusive' : 'public';
}

export function exclusiveScopeSummary(specialist: Pick<DigitalSpecialist, 'audience'>): string {
    const depts = specialist.audience?.deptIds?.length ?? 0;
    const members = specialist.audience?.accountIds?.length ?? 0;
    if (depts === 0 && members === 0) return t('lmc.specialists.exclusiveOwnerOnly');
    const parts: string[] = [];
    if (depts > 0) parts.push(t('lmc.specialists.exclusiveDeptCount', { count: depts }));
    if (members > 0) parts.push(t('lmc.specialists.exclusiveMemberCount', { count: members }));
    return parts.join(' · ');
}

export type RunFilter = 'all' | 'mine' | 'running' | 'done';
/** Waiting runs that someone else decides are still under way for this person. */
export function matchesRunFilter(run: SpecialistRun, filter: RunFilter): boolean {
    switch (filter) {
        case 'all': return true;
        case 'mine': return awaitsMe(run);
        case 'running': return isActiveRun(run) && !awaitsMe(run);
        case 'done': return run.status === 'completed';
    }
}

/** Waiting for me first and a linked run before everything; otherwise the server's order, newest first. */
export function arrangeRuns(runs: readonly SpecialistRun[], filter: RunFilter, specialistId: string | null, focusId: string | null): SpecialistRun[] {
    const rank = (run: SpecialistRun) => (run.id === focusId ? 0 : awaitsMe(run) ? 1 : 2);
    return runs
        .filter((run) => (specialistId === null || run.specialistId === specialistId) && matchesRunFilter(run, filter))
        .map((run, index) => ({ run, index }))
        .sort((a, b) => rank(a.run) - rank(b.run) || a.index - b.index)
        .map(({ run }) => run);
}

export function runStatusView(status: SpecialistRunStatus): { label: string; tone: UiTone } {
    switch (status) {
        case 'queued': return { label: t('lmc.specialists.statusQueued'), tone: 'accent' };
        case 'running': return { label: t('lmc.specialists.statusRunning'), tone: 'accent' };
        case 'needs_approval': return { label: t('lmc.specialists.statusApproval'), tone: 'warning' };
        case 'completed': return { label: t('lmc.specialists.statusDone'), tone: 'success' };
        case 'failed': return { label: t('lmc.specialists.statusFailed'), tone: 'danger' };
        case 'cancelled': return { label: t('lmc.specialists.statusCancelled'), tone: 'neutral' };
    }
}

export { triggerLabel };
export const triggerIcon = (kind: SpecialistTriggerKind) => (kind === 'manual' ? 'person-outline' : kind === 'schedule' ? 'time-outline' : 'flash-outline');

/** The ways in that are switched on. */
export function activeTriggers(specialist: Pick<DigitalSpecialist, 'triggers'>): SpecialistTriggerKind[] {
    const { manualEnabled, schedule, webhook, externalScheduleLabel } = specialist.triggers;
    return [manualEnabled ? 'manual' as const : null, (schedule?.enabled || Boolean(externalScheduleLabel)) ? 'schedule' as const : null, webhook?.enabled ? 'webhook' as const : null].filter((kind) => kind !== null);
}

export function specialistErrorText(error: unknown): string {
    switch ((error as { code?: string } | null)?.code) {
        case 'specialist_busy': return t('lmc.specialists.errBusy');
        case 'approval_id_mismatch':
        case 'no_pending_approval':
        case 'specialist_run_terminal': return t('lmc.specialists.errSettled');
        case 'specialist_disabled': return t('lmc.specialists.errPaused');
        case 'manual_dispatch_disabled': return t('lmc.specialists.errNoManual');
        case 'specialist_not_found':
        case 'specialist_run_not_found': return t('lmc.specialists.errGone');
        case 'approver_required':
        case 'cancel_forbidden':
        case 'admin_only': return t('lmc.specialists.errForbidden');
        case 'invalid_cron_expression': return t('lmc.specialists.needCron');
        case 'invalid_timezone': return t('lmc.specialists.errTimezone');
        case 'specialist_limit_reached': return t('lmc.specialists.errLimit');
        case 'rate_limited': return t('lmc.liaison.errRate');
        default: {
            const { name, message } = (error ?? {}) as { name?: string; message?: string };
            if (name === 'TimeoutError' || name === 'AbortError') return t('lmc.specialists.errTimeout');
            return message || t('lmc.sharing.actionFailed');
        }
    }
}

// ---------------------------------------------------------------------------
// The edit form
// ---------------------------------------------------------------------------

export interface SpecialistForm {
    name: string;
    role: string;
    duty: string;
    description: string;
    icon: SpecialistIcon;
    enabled: boolean;
    ownerId: string;
    approverIds: string[];
    targeted: boolean;
    deptIds: string[];
    memberIds: string[];
    machineId: string;
    directory: string;
    agent: SpecialistAgent;
    model: string;
    effort: SpecialistEffort | '';
    useWorktree: boolean;
    permissionMode: SpecialistPermissionMode;
    itemIds: string[];
    instructions: string;
    manual: boolean;
    scheduled: boolean;
    cron: string;
    timezone: string;
    schedulePrompt: string;
    webhook: boolean;
    provider: SpecialistWebhookProvider;
    template: string;
    showInReadingRoom: boolean;
    notifyOwner: boolean;
}

export const CRON_PRESETS = { daily: '0 9 * * *', weekdays: '0 9 * * 1-5', weekly: '0 9 * * 1', hourly: '0 * * * *' } as const;

export function localTimezone(): string {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

export function formFor(specialist: DigitalSpecialist | null, me: string | null, defaultTemplate: string): SpecialistForm {
    const { execution, triggers, delivery, audience } = specialist ?? {};
    return {
        name: specialist?.name ?? '',
        role: specialist?.role ?? '',
        duty: specialist?.duty ?? '',
        description: specialist?.description ?? '',
        icon: specialist?.icon ?? 'sparkles',
        enabled: specialist?.enabled ?? true,
        ownerId: specialist?.ownerAccountId ?? me ?? '',
        approverIds: specialist?.approverAccountIds ?? [],
        targeted: audience?.mode === 'targeted',
        deptIds: audience?.deptIds ?? [],
        memberIds: audience?.accountIds ?? [],
        machineId: execution?.machineId ?? '',
        directory: execution?.directory ?? '',
        agent: execution?.agent ?? 'agy',
        model: execution?.model ?? '',
        effort: execution?.effort ?? '',
        useWorktree: execution?.useWorktree ?? false,
        permissionMode: execution?.permissionMode ?? 'default',
        itemIds: execution?.allowedMarketplaceItemIds ?? [],
        instructions: execution?.systemInstructions ?? '',
        manual: triggers?.manualEnabled ?? true,
        scheduled: triggers?.schedule?.enabled ?? false,
        cron: triggers?.schedule?.cronExpression ?? CRON_PRESETS.daily,
        timezone: triggers?.schedule?.timezone ?? localTimezone(),
        schedulePrompt: triggers?.schedule?.prompt ?? '',
        webhook: triggers?.webhook?.enabled ?? false,
        provider: triggers?.webhook?.provider ?? 'generic',
        template: triggers?.webhook?.promptTemplate ?? defaultTemplate,
        showInReadingRoom: delivery?.showInReadingRoom ?? true,
        notifyOwner: delivery?.notifyOwnerOnComplete ?? false,
    };
}

/** Choosing a machine fills in its folder, unless the person already wrote one of their own. */
export function pickMachine(form: SpecialistForm, machineId: string, machines: SpecialistAdminOptions['machines']): SpecialistForm {
    const next = machines.find((machine) => machine.id === machineId);
    const previous = machines.find((machine) => machine.id === form.machineId);
    const untouched = !form.directory.trim() || form.directory === previous?.defaultDirectory;
    return {
        ...form,
        machineId,
        directory: untouched ? next?.defaultDirectory ?? '' : form.directory,
        agent: next && next.agents.length > 0 && !next.agents.includes(form.agent) ? next.agents[0] : form.agent,
    };
}

export type SpecialistFormProblem = { field: 'name' | 'role' | 'duty' | 'audience' | 'machine' | 'directory' | 'cron' | 'schedulePrompt'; text: string };
/** The first thing that keeps the form from being saved, in reading order. */
export function formProblem(form: SpecialistForm): SpecialistFormProblem | null {
    const short = (value: string) => value.trim().length < 2;
    if (short(form.name)) return { field: 'name', text: t('lmc.specialists.needName') };
    if (short(form.role)) return { field: 'role', text: t('lmc.specialists.needRole') };
    if (short(form.duty)) return { field: 'duty', text: t('lmc.specialists.needDuty') };
    if (!form.machineId) return { field: 'machine', text: t('lmc.specialists.needMachine') };
    if (!form.directory.trim()) return { field: 'directory', text: t('lmc.specialists.needDirectory') };
    if (form.scheduled && form.cron.trim().split(/\s+/).length !== 5) return { field: 'cron', text: t('lmc.specialists.needCron') };
    if (form.scheduled && !form.schedulePrompt.trim()) return { field: 'schedulePrompt', text: t('lmc.specialists.needSchedulePrompt') };
    return null;
}

/** The form as the server takes it. What was switched off keeps its settings if it had any. */
export function inputFrom(form: SpecialistForm, before: DigitalSpecialist | null): SpecialistInput {
    const cron = form.cron.trim().replace(/\s+/g, ' ');
    const prompt = form.schedulePrompt.trim();
    const model = form.model.trim();
    const template = form.template.trim();
    const keepSchedule = form.scheduled || (before?.triggers.schedule != null && prompt !== '' && cron.split(' ').length === 5);
    return {
        name: form.name.trim(),
        role: form.role.trim(),
        duty: form.duty.trim(),
        description: form.description.trim(),
        icon: form.icon,
        enabled: form.enabled,
        ...(form.ownerId ? { ownerAccountId: form.ownerId } : {}),
        approverAccountIds: form.approverIds.filter((id) => id !== form.ownerId).slice(0, SPECIALIST_LIMITS.approvers),
        accessScope: form.targeted ? 'exclusive' : 'public',
        audience: form.targeted
            ? { mode: 'targeted', deptIds: form.deptIds, accountIds: form.memberIds, excludeAccountIds: before?.audience.excludeAccountIds ?? [] }
            : { mode: 'all', deptIds: [], accountIds: [], excludeAccountIds: [] },
        execution: {
            machineId: form.machineId,
            directory: form.directory.trim(),
            agent: form.agent,
            // An empty model or effort clears the stored one; a new specialist simply has none.
            ...(model || before ? { model } : {}),
            ...(form.effort ? { effort: form.effort } : before ? { effort: null } : {}),
            useWorktree: form.useWorktree,
            permissionMode: form.permissionMode,
            allowedMarketplaceItemIds: form.itemIds.slice(0, SPECIALIST_LIMITS.items),
            systemInstructions: form.instructions.trim(),
        },
        triggers: {
            manualEnabled: form.manual,
            schedule: keepSchedule ? { enabled: form.scheduled, cronExpression: cron, timezone: form.timezone, prompt } : null,
            webhook: form.webhook || before?.triggers.webhook
                ? { enabled: form.webhook, provider: form.provider, ...(template ? { promptTemplate: template } : {}) }
                : null,
        },
        delivery: { showInReadingRoom: form.showInReadingRoom, notifyOwnerOnComplete: form.notifyOwner },
    };
}
