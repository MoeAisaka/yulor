/** What the specialist screens share: names for states, filters, the edit form and its rules. */
import {
    SPECIALIST_LIMITS, awaitsMe, isActiveRun,
    type DigitalSpecialist, type SpecialistAccessScope, type SpecialistAgent, type SpecialistBusinessLine, type SpecialistCreatorOptions, type SpecialistEffort, type SpecialistIcon,
    type SpecialistInput, type SpecialistMachineOption, type SpecialistMemberInput, type SpecialistMemberPatch, type SpecialistMemoryScope, type SpecialistPermissionMode, type SpecialistRun, type SpecialistRunStatus,
    type SpecialistShareTier, type SpecialistTriggerKind, type SpecialistWebhookProvider,
} from '@/sync/apiSpecialists';
import type { UiTone } from '@/components/ui/tokens';
import { t } from '@/text';
import { triggerLabel } from './specialistIcons';
import { specialistShareTier } from './specialistLabels';

export const AGENT_NAMES: Record<SpecialistAgent, string> = { agy: 'Antigravity', claude: 'Claude', codex: 'Codex' };

export type RosterScopeFilter = 'all' | 'review' | SpecialistShareTier;
export type RosterLineFilter = 'all' | SpecialistBusinessLine;
export const awaitsPublishReview = (specialist: Pick<DigitalSpecialist, 'publishReviewStatus'>) => specialist.publishReviewStatus === 'pending';

export function matchesRosterFilter(specialist: DigitalSpecialist, scope: RosterScopeFilter, line: RosterLineFilter): boolean {
    if (line !== 'all' && (specialist.businessLine ?? 'general') !== line) return false;
    return scope === 'all' || (scope === 'review' ? awaitsPublishReview(specialist) : specialistShareTier(specialist) === scope);
}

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
        case 'specialist_edit_forbidden':
        case 'specialist_delete_forbidden':
        case 'specialist_review_forbidden':
        case 'admin_only': return t('lmc.specialists.errForbidden');
        case 'invalid_cron_expression': return t('lmc.specialists.needCron');
        case 'invalid_timezone': return t('lmc.specialists.errTimezone');
        case 'specialist_publish_not_pending': return t('lmc.specialists.errSettled');
        case 'member_specialist_quota_reached': return t('lmc.specialists.errQuota');
        case 'hr_intake_required': return t('lmc.specialists.errHrIntake');
        case 'personal_machine_exclusive_only': return t('lmc.specialists.needPersonalExclusive');
        case 'personal_memory_not_shareable': return t('lmc.specialists.needSharedMemory');
        case 'department_required': return t('lmc.specialists.needDepartment');
        case 'lead_specialist_admin_exclusive_only': return t('lmc.specialists.childWorkersUnavailable');
        case 'cluster_permission_readonly_only': return t('lmc.specialists.machineClusterHint');
        case 'avatar_too_large': return t('lmc.specialists.errAvatarSize');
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
    businessLine: SpecialistBusinessLine;
    samplePrompt: string;
    icon: SpecialistIcon;
    /** Set only by an upload or a removal here; left out, the stored picture stays. */
    avatarFile?: string | null;
    avatarUrl: string | null;
    /** The 3:4 picture for the full badge, by the same rule. */
    posterFile?: string | null;
    posterUrl: string | null;
    enabled: boolean;
    /** Administrators only; never sent for a member. */
    isHrSpecialist: boolean;
    ownerId: string;
    approverIds: string[];
    shareTier: SpecialistShareTier;
    deptIds: string[];
    memberIds: string[];
    machineId: string;
    directory: string;
    agent: SpecialistAgent;
    fallbackEngines: SpecialistAgent[];
    fallbackEnginesEdited?: boolean;
    model: string;
    effort: SpecialistEffort | '';
    useWorktree: boolean;
    permissionMode: SpecialistPermissionMode;
    boundContextSessionIds: string[];
    memoryScope: SpecialistMemoryScope;
    allowChildWorkers: boolean;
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

/** What the person at the form may do; the server holds the same lines. */
export interface FormRules {
    /** Without full administrator rights: only one's own specialist, inside what one already has. */
    member: boolean;
    machines: readonly SpecialistMachineOption[];
    ownDepartment: SpecialistCreatorOptions['ownDepartment'];
}

export const CRON_PRESETS = { daily: '0 9 * * *', weekdays: '0 9 * * 1-5', weekly: '0 9 * * 1', hourly: '0 * * * *' } as const;

export function localTimezone(): string {
    try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'; } catch { return 'UTC'; }
}

const TIER_MEMORY: Record<SpecialistShareTier, SpecialistMemoryScope> = { exclusive: 'personal_only', department: 'department_readonly', public: 'public_shared_only' };

export function formFor(specialist: DigitalSpecialist | null, me: string | null, defaultTemplate: string, member = false): SpecialistForm {
    const { execution, triggers, delivery, audience } = specialist ?? {};
    const current = specialist ? specialistShareTier(specialist) : 'exclusive';
    return {
        name: specialist?.name ?? '',
        role: specialist?.role ?? '',
        duty: specialist?.duty ?? '',
        description: specialist?.description ?? '',
        businessLine: specialist?.businessLine ?? 'general',
        samplePrompt: specialist?.samplePrompt ?? '',
        icon: specialist?.icon ?? 'sparkles',
        avatarUrl: specialist?.avatarUrl ?? null,
        posterUrl: specialist?.posterUrl ?? null,
        enabled: specialist?.enabled ?? true,
        isHrSpecialist: specialist?.isHrSpecialist === true,
        ownerId: specialist?.ownerAccountId ?? me ?? '',
        approverIds: specialist?.approverAccountIds ?? [],
        // An owner sees what they asked for. An administrator sees what is so, or saving would approve the request.
        shareTier: member && specialist && awaitsPublishReview(specialist) ? 'public' : current,
        deptIds: audience?.deptIds ?? [],
        memberIds: audience?.accountIds ?? [],
        machineId: execution?.machineId ?? '',
        directory: execution?.directory ?? '',
        agent: execution?.agent ?? 'agy',
        fallbackEngines: member ? [] : (execution?.allowedEngines ?? []).filter(agent => agent !== execution?.agent),
        model: execution?.model ?? '',
        effort: execution?.effort ?? '',
        useWorktree: execution?.useWorktree ?? false,
        // A new one works on its own wherever it runs. One that exists keeps what it was given, and an old record without a mode asks first.
        permissionMode: specialist ? execution?.permissionMode ?? 'default' : 'yolo',
        boundContextSessionIds: specialist?.boundContextSessionIds ?? [],
        memoryScope: specialist?.memoryScope ?? TIER_MEMORY[current],
        allowChildWorkers: execution?.allowChildWorkers ?? false,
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

/** Another circle of people brings the memory that suits it. */
export function pickTier(form: SpecialistForm, shareTier: SpecialistShareTier): SpecialistForm {
    return shareTier === form.shareTier ? form : { ...form, shareTier, memoryScope: TIER_MEMORY[shareTier] };
}

// Keep stored backups selected while the admin previews a different primary.
export function backupsForPrimary(form: SpecialistForm, primary: SpecialistAgent) {
    return form.fallbackEnginesEdited ? form.fallbackEngines.filter(agent => agent !== primary) : form.fallbackEngines;
}

/** Choosing a machine fills in its folder, unless the person already wrote one of their own. */
export function pickMachine(form: SpecialistForm, machineId: string, machines: readonly SpecialistMachineOption[], member = false): SpecialistForm {
    const next = machines.find((machine) => machine.id === machineId);
    const previous = machines.find((machine) => machine.id === form.machineId);
    const untouched = next?.lockDirectory || !form.directory.trim() || form.directory === previous?.defaultDirectory;
    const picked: SpecialistForm = {
        ...form,
        machineId,
        directory: untouched ? next?.defaultDirectory ?? '' : form.directory,
        agent: next && next.agents.length > 0 && !next.agents.includes(form.agent) ? next.agents[0] : form.agent,
    };
    if (!member) return { ...picked, fallbackEngines: backupsForPrimary(form, picked.agent) };
    if (next?.ownership === 'cluster') return { ...picked, useWorktree: false };
    return pickTier(picked, 'exclusive');
}

/** The admin editor also allows shared leads on isolated cluster machines. */
export function mayLeadWorkers(form: SpecialistForm, me: string | null, before: DigitalSpecialist | null): boolean {
    if (form.shareTier !== 'exclusive') return me !== null;
    // One that already leads was checked by the server, other administrators in it included, and stays so while its people do.
    if (before?.execution.allowChildWorkers === true && before.ownerAccountId === form.ownerId && form.memberIds.every((id) => before.audience.accountIds.includes(id))) return true;
    return me !== null && form.ownerId === me && form.memberIds.every((id) => id === form.ownerId);
}

export function isMemoryScopeAllowedForTier(scope: SpecialistMemoryScope, shareTier: SpecialistShareTier): boolean {
    if (shareTier === 'public') return scope === 'public_shared_only';
    if (shareTier === 'department') return scope !== 'personal_only';
    return true;
}

export type SpecialistFormProblem = { field: 'name' | 'role' | 'duty' | 'audience' | 'memory' | 'machine' | 'directory' | 'cron' | 'schedulePrompt'; text: string };
/** The first thing that keeps the form from being saved, in reading order. */
export function formProblem(form: SpecialistForm, rules?: FormRules): SpecialistFormProblem | null {
    const short = (value: string) => value.trim().length < 2;
    const machine = rules?.machines.find((item) => item.id === form.machineId);
    if (short(form.name)) return { field: 'name', text: t('lmc.specialists.needName') };
    if (short(form.role)) return { field: 'role', text: t('lmc.specialists.needRole') };
    if (short(form.duty)) return { field: 'duty', text: t('lmc.specialists.needDuty') };
    if (!form.machineId) return { field: 'machine', text: t('lmc.specialists.needMachine') };
    if (form.shareTier === 'department' && (rules?.member ? !rules.ownDepartment : form.deptIds.length === 0)) return { field: 'audience', text: t('lmc.specialists.needDepartment') };
    if (rules?.member && form.shareTier !== 'exclusive' && machine?.ownership === 'personal') return { field: 'audience', text: t('lmc.specialists.needPersonalExclusive') };
    if (!isMemoryScopeAllowedForTier(form.memoryScope, form.shareTier)) return { field: 'memory', text: t('lmc.specialists.needSharedMemory') };
    if (!form.directory.trim() && !machine?.lockDirectory) return { field: 'directory', text: t('lmc.specialists.needDirectory') };
    if (form.scheduled && form.cron.trim().split(/\s+/).length !== 5) return { field: 'cron', text: t('lmc.specialists.needCron') };
    if (form.scheduled && !form.schedulePrompt.trim()) return { field: 'schedulePrompt', text: t('lmc.specialists.needSchedulePrompt') };
    return null;
}

/** What owners and administrators send alike. What was switched off keeps its settings if it had any. */
function sharedInput(form: SpecialistForm, before: DigitalSpecialist | null) {
    const cron = form.cron.trim().replace(/\s+/g, ' ');
    const prompt = form.schedulePrompt.trim();
    const model = form.model.trim();
    const keepSchedule = form.scheduled || (before?.triggers.schedule != null && prompt !== '' && cron.split(' ').length === 5);
    return {
        identity: {
            name: form.name.trim(),
            role: form.role.trim(),
            duty: form.duty.trim(),
            description: form.description.trim(),
            businessLine: form.businessLine,
            samplePrompt: form.samplePrompt.trim(),
            memoryScope: form.memoryScope,
            ...(form.boundContextSessionIds.length || before?.boundContextSessionIds?.length
                ? { boundContextSessionIds: form.boundContextSessionIds } : {}),
            icon: form.icon,
            ...(form.avatarFile !== undefined ? { avatarFile: form.avatarFile } : {}),
            ...(form.posterFile !== undefined ? { posterFile: form.posterFile } : {}),
            enabled: form.enabled,
            approverAccountIds: form.approverIds.filter((id) => id !== form.ownerId).slice(0, SPECIALIST_LIMITS.approvers),
        },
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
        schedule: keepSchedule ? { enabled: form.scheduled, cronExpression: cron, timezone: form.timezone, prompt } : null,
    };
}

/** The form as the server takes it from an administrator. */
export function inputFrom(form: SpecialistForm, before: DigitalSpecialist | null, me: string | null = null): SpecialistInput {
    const { identity, execution, schedule } = sharedInput(form, before);
    const template = form.template.trim();
    const engines = [...new Set([form.agent, ...form.fallbackEngines])];
    // An explicit restriction (even []) and an unset policy look identical in the editor.
    let allowedEngines = engines.length > 1 ? engines : null;
    if (!form.fallbackEnginesEdited && before?.execution.allowedEngines) {
        const previous = before.execution.allowedEngines;
        if (before.execution.agent !== form.agent) {
            // Switching the primary must not implicitly remove the child-engine restriction.
            allowedEngines = previous.length || form.fallbackEngines.length ? engines : [];
        } else {
            allowedEngines = previous;
        }
    }
    return {
        ...identity,
        // Said only when it matters, so a server that does not know the role is not asked about it.
        ...(form.isHrSpecialist || before?.isHrSpecialist ? { isHrSpecialist: form.isHrSpecialist } : {}),
        ...(form.ownerId ? { ownerAccountId: form.ownerId } : {}),
        accessScope: form.shareTier === 'public' ? 'public' : 'exclusive',
        audience: form.shareTier === 'public'
            ? { mode: 'all', deptIds: [], accountIds: [], excludeAccountIds: [] }
            : { mode: 'targeted', deptIds: form.shareTier === 'department' ? form.deptIds : [], accountIds: form.memberIds, excludeAccountIds: before?.audience.excludeAccountIds ?? [] },
        execution: {
            ...execution,
            allowedEngines,
            allowChildWorkers: form.allowChildWorkers && mayLeadWorkers(form, me, before),
        },
        triggers: {
            manualEnabled: form.manual,
            schedule,
            webhook: form.webhook || before?.triggers.webhook
                ? { enabled: form.webhook, provider: form.provider, ...(template ? { promptTemplate: template } : {}) }
                : null,
        },
        delivery: { showInReadingRoom: form.showInReadingRoom, notifyOwnerOnComplete: form.notifyOwner },
    };
}

/** The same from its owner: a shared host's folder is not theirs to choose, so it is not sent as a choice. */
export function memberInputFrom(form: SpecialistForm, before: DigitalSpecialist | null, machines: readonly SpecialistMachineOption[]): SpecialistMemberInput {
    const { identity, execution: { directory, ...execution }, schedule } = sharedInput(form, before);
    const machine = machines.find((item) => item.id === form.machineId);
    return {
        ...identity,
        shareTier: form.shareTier,
        execution: {
            ...execution,
            ...(machine?.lockDirectory ? {} : { directory }),
            ...(machine?.ownership === 'cluster' ? { useWorktree: false } : {}),
        },
        triggers: { manualEnabled: form.manual, schedule },
        delivery: { notifyOwnerOnComplete: form.notifyOwner },
    };
}

/** Only what the owner changed: anything about how a public specialist works sends it back to review. */
export function memberPatchFrom(form: SpecialistForm, before: DigitalSpecialist, machines: readonly SpecialistMachineOption[]): SpecialistMemberPatch {
    const next = memberInputFrom(form, before, machines);
    const was = memberInputFrom(formFor(before, before.ownerAccountId, '', true), before, machines);
    const changed = <T extends object>(now: T, then: T): Partial<T> => Object.fromEntries(Object.entries(now)
        .filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(then[key as keyof T]))) as Partial<T>;
    const { triggers, ...rest } = next;
    const { triggers: triggersWere, ...restWas } = was;
    const triggerChanges = changed(triggers, triggersWere);
    return { ...changed(rest, restWas), ...(Object.keys(triggerChanges).length > 0 ? { triggers: triggerChanges } : {}) };
}
