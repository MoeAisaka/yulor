/** Who a specialist is, who answers for it, what it may touch and what sets it off. Administrators set all of it; everyone else their own, within what they already have. */
import * as React from 'react';
import { ActivityIndicator, Platform, ScrollView, View, useWindowDimensions } from 'react-native';
import * as Clipboard from 'expo-clipboard';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { lmcColors, uiFont, uiRadius, uiStableGutter } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import {
    SPECIALIST_EFFORTS, SPECIALIST_ICONS, SPECIALIST_LIMITS, SPECIALIST_WEBHOOK_PROVIDERS, SPECIALIST_AGENTS,
    SPECIALIST_BUSINESS_LINES, SPECIALIST_MEMORY_SCOPES, SPECIALIST_SHARE_TIERS, fetchSpecialistCreatorOptions, isSpecialistCreationGated, removeMemberSpecialist, removeSpecialist, saveMemberSpecialist, saveSpecialist,
    type DigitalSpecialist, type SpecialistBusinessLine, type SpecialistCreatorOptions, type SpecialistEffort, type SpecialistMemoryScope, type SpecialistPermissionMode, type SpecialistShareTier,
    type SpecialistWebhookProvider,
} from '@/sync/apiSpecialists';
import { t } from '@/text';
import { MissionButton, MissionField, MissionNotice, MissionSegmented } from '../missionUi';
import { showToast } from '../Toast';
import { UtilityDialog } from '../UtilityDialog';
import { specialistIcon } from './specialistIcons';
import { SpecialistAvatarField, SpecialistPosterField } from './SpecialistAvatarField';
import { SpecialistGovernanceCard } from './SpecialistGovernanceCard';
import { businessLineLabel, memoryScopeLabel, shareTierLabel } from './specialistLabels';
import { SpecialistKnowledgePanel } from './SpecialistKnowledgePanel';
import { SpecialistPicker } from './SpecialistPicker';
import {
    AGENT_NAMES, CRON_PRESETS, awaitsPublishReview, backupsForPrimary, formFor, formProblem, inputFrom, isMemoryScopeAllowedForTier, localTimezone, mayLeadWorkers, memberInputFrom, memberPatchFrom, pickMachine, pickTier, specialistErrorText,
    type FormRules, type SpecialistForm,
} from './specialistsModel';
import { smoothScroll } from '@/hooks/usePaneMotion';

import { useAllSessions, useSetting } from '@/sync/storage';
import { getSessionName } from '@/utils/sessionUtils';
import { mayBindSession, unavailableContextIds } from './contextSessions';

const TIMEZONES = ['Asia/Shanghai', 'Asia/Tokyo', 'Asia/Singapore', 'UTC', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles'];

function ContextPicker({ ids, select }: { ids: string[]; select: (ids: string[]) => void }) {
    const sessions = useAllSessions();
    const locked = useSetting('lockedSessionIds') ?? [];
    const options = sessions.filter(s => mayBindSession(s, locked))
        .map(s => ({ id: s.id, label: getSessionName(s) }));
    return <SpecialistPicker testID="specialist-context" multiple max={5} label={t('lmc.specialists.bindSessions')}
        hint={t('lmc.specialists.bindHint')} placeholder={t('lmc.specialists.choose')}
        options={options} value={ids} onChange={select} />;
}

const providerName = (provider: SpecialistWebhookProvider) => {
    switch (provider) {
        case 'generic': return t('lmc.specialists.providerGeneric');
        case 'github': return 'GitHub';
        case 'dingtalk': return t('lmc.specialists.providerDingtalk');
        case 'yunxiao': return t('lmc.specialists.providerYunxiao');
    }
};

async function copy(text: string): Promise<void> {
    try {
        await Clipboard.setStringAsync(text);
        showToast(t('common.copied'), 'success');
    } catch {
        showToast(t('lmc.specialists.copyFailed'), 'error');
    }
}

function Section({ title, hint, children, first }: { title: string; hint?: string; children: React.ReactNode; first?: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View style={{ gap: 14, paddingTop: first ? 0 : 20, borderTopWidth: first ? 0 : 1, borderTopColor: colors.border }}>
            <View style={{ gap: 2 }}>
                <Text accessibilityRole="header" style={{ ...uiFont.body, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                {hint ? <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text> : null}
            </View>
            {children}
        </View>
    );
}

function Toggle({ title, hint, value, onChange, disabled, testID }: { title: string; hint?: string; value: boolean; onChange: (value: boolean) => void; disabled?: boolean; testID: string }) {
    const { theme } = useUnistyles();
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                {hint ? <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text> : null}
            </View>
            <Switch testID={testID} accessibilityLabel={title} value={value} onValueChange={onChange} disabled={disabled} />
        </View>
    );
}

function Labelled({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
    const { theme } = useUnistyles();
    return (
        <View style={{ gap: 4, minWidth: 0 }}>
            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label}</Text>
            {children}
            {hint ? <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text> : null}
        </View>
    );
}

/** A value to take elsewhere, whole and selectable, with its copy button beside it. */
function CopyRow({ label, value, testID }: { label: string; value: string; testID: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <Labelled label={label}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingLeft: 10, paddingRight: 4, minHeight: 40, borderRadius: uiRadius.control, backgroundColor: colors.subtle }}>
                <Text testID={testID} selectable style={{ flex: 1, minWidth: 0, paddingVertical: 8, ...uiFont.caption, color: theme.colors.text, ...Typography.mono(), ...(Platform.OS === 'web' ? ({ wordBreak: 'break-all' } as object) : {}) }}>{value}</Text>
                <Pressable testID={`${testID}-copy`} accessibilityRole="button" accessibilityLabel={`${t('common.copy')}: ${label}`} tooltip={t('common.copy')} onPress={() => void copy(value)} hitSlop={6} style={{ width: 32, height: 32, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name="copy-outline" size={16} color={colors.brandInk} />
                </Pressable>
            </View>
        </Labelled>
    );
}

type Props = { specialist: DigitalSpecialist | null; defaultTemplate: string; onClose?: () => void };

export const SpecialistEditorDialog = React.memo(function SpecialistEditorDialog({ specialist: initial, defaultTemplate, onClose }: Props) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const wide = useWindowDimensions().width >= 700;
    const { accountId, isAdmin } = useCurrentLmcAccount();
    /** What is stored now; a new specialist becomes one the moment it is created. */
    const [stored, setStored] = React.useState(initial);
    const [form, setForm] = React.useState<SpecialistForm>(() => formFor(initial, accountId, defaultTemplate, !isAdmin));
    const [options, setOptions] = React.useState<SpecialistCreatorOptions | null>(null);
    /** The server has the last word on who is an administrator. */
    const member = !(options?.isAdmin ?? isAdmin);
    const [optionsError, setOptionsError] = React.useState<string | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const [busy, setBusy] = React.useState<'save' | 'rotate' | 'delete' | null>(null);
    const [uploadingAvatar, setUploadingAvatar] = React.useState(false);
    const [uploadingPoster, setUploadingPoster] = React.useState(false);
    const uploading = uploadingAvatar || uploadingPoster;
    const [error, setError] = React.useState<string | null>(null);
    /** Both destructive steps ask once more in place. */
    const [asking, setAsking] = React.useState<'rotate' | 'delete' | null>(null);
    /** Lives only here, from the answer that made it until this dialog closes. */
    const [secret, setSecret] = React.useState<string | null>(null);
    const scrollRef = React.useRef<ScrollView>(null);
    React.useEffect(() => () => setSecret(null), []);

    React.useEffect(() => {
        let live = true;
        setOptionsError(null);
        fetchSpecialistCreatorOptions().then(
            (result) => {
                if (!live) return;
                const list = <T,>(value: T[] | undefined): T[] => (Array.isArray(value) ? value : []);
                const next: SpecialistCreatorOptions = { ...result, machines: list(result?.machines), members: list(result?.members), departments: list(result?.departments), marketplaceItems: list(result?.marketplaceItems) };
                const asMember = next.isAdmin === false;
                setOptions(next);
                // The first machine that is online is a fair start for a new specialist.
                setForm((current) => {
                    const filled = { ...current, template: current.template || next.defaultWebhookTemplate || '' };
                    if (initial && asMember === isAdmin) {
                        const scoped = formFor(initial, accountId, '', asMember);
                        filled.shareTier = scoped.shareTier;
                        filled.fallbackEngines = scoped.fallbackEngines;
                    }
                    return filled.machineId ? filled : pickMachine(filled, (next.machines.find((machine) => machine.online) ?? next.machines[0])?.id ?? '', next.machines, asMember);
                });
            },
            (failure) => { if (live) setOptionsError(specialistErrorText(failure)); },
        );
        return () => { live = false; };
    }, [attempt]);

    const set = (patch: Partial<SpecialistForm>) => { setForm((current) => ({ ...current, ...patch })); setError(null); };
    const machines = options?.machines ?? [];
    const machine = machines.find((item) => item.id === form.machineId);
    const members = React.useMemo(() => (options?.members ?? []).map((member) => ({ id: member.id, label: member.displayName, detail: member.department })), [options]);
    const timezones = React.useMemo(() => [...new Set([form.timezone, localTimezone(), ...TIMEZONES])].map((zone) => ({ id: zone, label: zone })), [form.timezone]);
    const rules: FormRules = { member, machines, ownDepartment: options?.ownDepartment ?? null };
    const personal = machine?.ownership === 'personal';
    const cluster = machine?.ownership === 'cluster';
    /** A member's own computer serves only them, and a shared host only reads for them. */
    const tierClosed = (tier: SpecialistShareTier) => member && ((tier !== 'exclusive' && personal) || (tier === 'department' && !options?.ownDepartment));
    const lead = !member && (form.shareTier === 'exclusive' || !personal) && mayLeadWorkers(form, accountId, stored);
    const tierHint = form.shareTier === 'exclusive' ? (member && personal ? t('lmc.specialists.needPersonalExclusive') : t('lmc.specialists.tierExclusiveHint'))
        : form.shareTier === 'department' ? t('lmc.specialists.tierDepartmentHint')
            : member ? t('lmc.specialists.tierPublicReviewHint') : t('lmc.specialists.tierPublicHint');
    const storedWebhook = stored?.triggers.webhook ?? null;
    const reveal = () => scrollRef.current?.scrollTo({ y: 0, animated: smoothScroll() });

    const save = async () => {
        if (busy || uploading) return;
        const problem = formProblem(form, rules);
        if (problem) { setError(problem.text); return; }
        if (unavailableContextIds(form, stored?.boundContextSessionIds ?? [], accountId).length > 0) { setError(t('lmc.specialists.contextUnavailable')); return; }
        setBusy('save');
        setError(null);
        try {
            const { specialist, webhookSecret } = member
                ? { ...(await saveMemberSpecialist(stored?.id ?? null, stored ? memberPatchFrom(form, stored, machines) : memberInputFrom(form, null, machines))), webhookSecret: undefined }
                : await saveSpecialist(stored?.id ?? null, inputFrom(lead ? form : { ...form, allowChildWorkers: false }, stored, accountId));
            const submitted = awaitsPublishReview(specialist) && !(stored && awaitsPublishReview(stored));
            showToast(submitted ? t('lmc.specialists.submittedForReview', { name: specialist.name }) : stored ? t('lmc.specialists.saved') : t('lmc.specialists.created', { name: specialist.name }), 'success');
            if (!webhookSecret) { onClose?.(); return; }
            // The secret is shown this once, so the dialog stays until it has been copied.
            setStored(specialist);
            setForm(formFor(specialist, accountId, defaultTemplate, member));
            setSecret(webhookSecret);
            reveal();
        } catch (failure) {
            setError(specialistErrorText(failure));
        }
        setBusy(null);
    };
    const rotate = async () => {
        if (busy || !stored) return;
        setBusy('rotate');
        setError(null);
        try {
            const { specialist, webhookSecret } = await saveSpecialist(stored.id, { rotateWebhookSecret: true });
            setStored(specialist);
            setAsking(null);
            if (webhookSecret) { setSecret(webhookSecret); reveal(); }
        } catch (failure) {
            setError(specialistErrorText(failure));
        }
        setBusy(null);
    };
    const remove = async () => {
        if (busy || !stored) return;
        setBusy('delete');
        setError(null);
        try {
            await (member ? removeMemberSpecialist : removeSpecialist)(stored.id);
            showToast(t('lmc.specialists.deleted', { name: stored.name }), 'success');
            onClose?.();
        } catch (failure) {
            setError(specialistErrorText(failure));
            setBusy(null);
        }
    };

    const pair = (left: React.ReactNode, right: React.ReactNode) => (
        <View style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 12 : 14 }}>
            <View style={wide ? { flex: 1, minWidth: 0 } : { minWidth: 0 }}>{left}</View>
            <View style={wide ? { flex: 1, minWidth: 0 } : { minWidth: 0 }}>{right}</View>
        </View>
    );
    const area = (minHeight: number) => ({ minHeight, lineHeight: 20, textAlignVertical: 'top' as const });

    return (
        <UtilityDialog title={stored ? t('lmc.specialists.editTitle') : t('lmc.specialists.create')} onClose={onClose} maxWidth={760} testID="specialist-editor">
            <ScrollView ref={scrollRef} style={[{ flex: 1 }, Platform.OS === 'web' && uiStableGutter]} keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 20 }}>
                {secret && storedWebhook ? (
                    <View testID="specialist-secret" style={{ gap: 12, padding: 14, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.brandInk }}>
                        <MissionNotice tone="warning" icon="key-outline">{t('lmc.specialists.secretOnce')}</MissionNotice>
                        <CopyRow testID="specialist-secret-value" label={t('lmc.specialists.secret')} value={secret} />
                        <CopyRow testID="specialist-secret-url" label={t('lmc.specialists.webhookUrl')} value={storedWebhook.webhookUrl} />
                        <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                            <MissionButton testID="specialist-secret-done" kind="primary" label={t('lmc.specialists.secretDone')} onPress={() => { setSecret(null); onClose?.(); }} />
                        </View>
                    </View>
                ) : null}

                <SpecialistGovernanceCard startOpen={!initial} />
                {stored?.publishReviewStatus === 'pending' ? <MissionNotice testID="specialist-editor-review" tone="warning" icon="hourglass-outline">{t('lmc.specialists.reviewPending')}</MissionNotice> : null}
                {stored?.publishReviewStatus === 'rejected' ? <MissionNotice testID="specialist-editor-review" tone="danger" icon="close-circle-outline">{[t('lmc.specialists.reviewRejected'), stored.publishReviewNote].filter(Boolean).join(' · ')}</MissionNotice> : null}

                <Section first title={t('lmc.specialists.sectionIdentity')} hint={member && !stored && options?.quota ? t('lmc.specialists.quotaUsed', { used: options.quota.used, max: options.quota.max }) : undefined}>
                    {pair(
                        <SpecialistAvatarField form={form} onChange={set} onBusy={setUploadingAvatar} />,
                        <SpecialistPosterField form={form} onChange={set} onBusy={setUploadingPoster} />,
                    )}
                    {pair(
                        <MissionField testID="specialist-name" label={t('lmc.specialists.name')} placeholder={t('lmc.specialists.namePlaceholder')} value={form.name} onChangeText={(name) => set({ name })} maxLength={SPECIALIST_LIMITS.name} />,
                        <MissionField testID="specialist-role" label={t('lmc.specialists.role')} placeholder={t('lmc.specialists.rolePlaceholder')} value={form.role} onChangeText={(role) => set({ role })} maxLength={SPECIALIST_LIMITS.role} />,
                    )}
                    <MissionField testID="specialist-duty" label={t('lmc.specialists.duty')} placeholder={t('lmc.specialists.dutyPlaceholder')} value={form.duty} onChangeText={(duty) => set({ duty })} maxLength={SPECIALIST_LIMITS.duty} />
                    <MissionField testID="specialist-sample-prompt" label={t('lmc.specialists.samplePrompt')} placeholder={t('lmc.specialists.samplePromptPlaceholder')} hint={t('lmc.specialists.samplePromptHint')} value={form.samplePrompt} onChangeText={(samplePrompt) => set({ samplePrompt })} maxLength={SPECIALIST_LIMITS.samplePrompt} />
                    <Labelled label={t('lmc.specialists.businessLine')} hint={t('lmc.specialists.businessLineHint')}>
                        <MissionSegmented<SpecialistBusinessLine> testID="specialist-line" value={form.businessLine} onChange={(businessLine) => set({ businessLine })} options={SPECIALIST_BUSINESS_LINES.map((line) => ({ value: line, label: businessLineLabel(line) }))} />
                    </Labelled>
                    <MissionField testID="specialist-description" label={t('lmc.specialists.description')} value={form.description} onChangeText={(description) => set({ description })} maxLength={SPECIALIST_LIMITS.description} multiline style={area(56)} />
                    <Labelled label={t('lmc.specialists.icon')}>
                        <View accessibilityRole="radiogroup" accessibilityLabel={t('lmc.specialists.icon')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            {SPECIALIST_ICONS.map((icon) => {
                                const active = icon === form.icon;
                                return (
                                    <Pressable key={icon} testID={`specialist-icon-${icon}`} accessibilityRole="radio" accessibilityLabel={icon} accessibilityState={{ checked: active }} aria-checked={active} onPress={() => set({ icon })}
                                        style={{ width: 40, height: 40, borderRadius: uiRadius.control, borderWidth: 1, borderColor: active ? colors.brandInk : colors.border, backgroundColor: active ? colors.brandSoft : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                                        <Ionicons name={specialistIcon(icon)} size={18} color={active ? colors.brandInk : theme.colors.textSecondary} />
                                    </Pressable>
                                );
                            })}
                        </View>
                    </Labelled>
                    <Toggle testID="specialist-enabled" title={t('lmc.specialists.enabled')} hint={t('lmc.specialists.enabledHint')} value={form.enabled} onChange={(enabled) => set({ enabled })} />
                    {member ? null : <Toggle testID="specialist-hr" title={t('lmc.specialists.hrRole')} hint={t('lmc.specialists.hrRoleHint')} value={form.isHrSpecialist} onChange={(isHrSpecialist) => set({ isHrSpecialist })} />}
                </Section>

                {optionsError ? (
                    <View style={{ gap: 8, alignItems: 'flex-start' }}>
                        <MissionNotice testID="specialist-options-error" tone="danger" icon="alert-circle-outline">{optionsError}</MissionNotice>
                        <MissionButton label={t('common.retry')} onPress={() => setAttempt(attempt + 1)} />
                    </View>
                ) : null}
                {!options ? (optionsError ? null : <ActivityIndicator style={{ paddingVertical: 24 }} color={theme.colors.textSecondary} />) : (
                    <>
                        <Section title={t('lmc.specialists.sectionPeople')}>
                            {member ? <SpecialistPicker testID="specialist-approvers" multiple max={SPECIALIST_LIMITS.approvers} label={t('lmc.specialists.approvers')} placeholder={t('lmc.specialists.approversNone')} options={members.filter((item) => item.id !== form.ownerId)} value={form.approverIds} onChange={(approverIds) => set({ approverIds })} /> : pair(
                                <SpecialistPicker testID="specialist-owner" label={t('lmc.specialists.owner')} placeholder={t('lmc.specialists.choose')} hint={t('lmc.specialists.ownerHint')} options={members} value={form.ownerId ? [form.ownerId] : []} onChange={([ownerId]) => { if (ownerId !== form.ownerId) set({ ownerId, boundContextSessionIds: [], approverIds: form.approverIds.filter((id) => id !== ownerId) }); }} />,
                                <SpecialistPicker testID="specialist-approvers" multiple max={SPECIALIST_LIMITS.approvers} label={t('lmc.specialists.approvers')} placeholder={t('lmc.specialists.approversNone')} options={members.filter((item) => item.id !== form.ownerId)} value={form.approverIds} onChange={(approverIds) => set({ approverIds })} />,
                            )}
                            <Labelled label={t('lmc.specialists.accessScope')} hint={tierHint}>
                                <MissionSegmented<SpecialistShareTier> testID="specialist-tier" value={form.shareTier} onChange={(tier) => { setForm((current) => pickTier(current, tier)); setError(null); }} options={SPECIALIST_SHARE_TIERS.map((tier) => ({ value: tier, label: shareTierLabel(tier), disabled: tierClosed(tier) }))} />
                            </Labelled>
                            {!member && form.shareTier !== 'public' ? (
                                <>
                                    {form.shareTier === 'department' ? <SpecialistPicker testID="specialist-depts" multiple max={64} label={t('lmc.specialists.departments')} placeholder={t('lmc.specialists.choose')} options={options.departments.map((dept) => ({ id: dept.id, label: dept.name }))} value={form.deptIds} onChange={(deptIds) => set({ deptIds })} /> : null}
                                    <SpecialistPicker testID="specialist-members" multiple max={200} label={t('lmc.specialists.members')} placeholder={t('lmc.specialists.chooseOptional')} options={members} value={form.memberIds} onChange={(memberIds) => set({ memberIds })} />
                                </>
                            ) : null}
                            {form.ownerId === accountId && (form.shareTier === 'exclusive' || form.boundContextSessionIds.length > 0) && <ContextPicker ids={form.boundContextSessionIds}
                                select={(boundContextSessionIds) => set({ boundContextSessionIds })} />}
                            <Labelled label={t('lmc.specialists.memoryScope')} hint={t('lmc.specialists.memoryHint')}>
                                <MissionSegmented<SpecialistMemoryScope> testID="specialist-memory" value={form.memoryScope} onChange={(memoryScope) => set({ memoryScope })} options={SPECIALIST_MEMORY_SCOPES.map((scope) => ({ value: scope, label: memoryScopeLabel(scope), disabled: !isMemoryScopeAllowedForTier(scope, form.shareTier) }))} />
                            </Labelled>
                        </Section>

                        {/* Saved by its own buttons, one chat at a time; the dialog's Save has nothing to do with it. */}
                        {stored ? <Section title={t('lmc.specialists.knowledgeTitle')} hint={t('lmc.specialists.knowledgeHint')}><SpecialistKnowledgePanel specialistId={stored.id} enabled={stored.enabled} /></Section> : null}

                        <Section title={t('lmc.specialists.sectionExecution')} hint={t('lmc.specialists.sectionExecutionHint')}>
                            {pair(
                                <SpecialistPicker testID="specialist-machine" label={t('lmc.specialists.machine')} placeholder={t('lmc.specialists.choose')} options={machines.map((item) => ({ id: item.id, label: item.name, online: item.online, detail: [item.ownership === 'personal' ? t('lmc.specialists.machinePersonal') : item.ownership === 'cluster' ? t('lmc.specialists.machineCluster') : null, item.online ? t('lmc.liaison.online') : t('lmc.liaison.offline')].filter(Boolean).join(' · ') }))}
                                    hint={member && machine ? (cluster ? t('lmc.specialists.machineClusterHint') : t('lmc.specialists.machinePersonalHint')) : undefined} value={form.machineId ? [form.machineId] : []} onChange={([machineId]) => { setForm((current) => pickMachine(current, machineId, machines, member)); setError(null); }} />,
                                <MissionField testID="specialist-directory" label={t('lmc.specialists.directory')} hint={member && machine?.lockDirectory ? t('lmc.specialists.directoryLocked') : undefined} editable={!(member && machine?.lockDirectory)} value={form.directory} onChangeText={(directory) => set({ directory })} maxLength={SPECIALIST_LIMITS.directory} autoCapitalize="none" autoCorrect={false} />,
                            )}
                            <Labelled label={t('lmc.specialists.agent')}>
                                <MissionSegmented testID="specialist-agent" value={form.agent} onChange={(agent) => set({ agent, ...(agent === form.agent ? {} : { model: '', fallbackEngines: backupsForPrimary(form, agent) }) })} options={SPECIALIST_AGENTS.map((agent) => ({ value: agent, label: AGENT_NAMES[agent], disabled: machine !== undefined && machine.agents.length > 0 && !machine.agents.includes(agent) }))} />
                            </Labelled>
                            {!member && (
                                <Labelled label={t('lmc.specialists.fallbackEngines')} hint={t('lmc.specialists.fallbackHint')}>
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                        {SPECIALIST_AGENTS.map(agent => {
                                            const primary = form.agent === agent;
                                            const checked = primary || form.fallbackEngines.includes(agent);
                                            return (
                                                <Pressable key={agent} testID={'specialist-fallback-' + agent} disabled={primary}
                                                    accessibilityRole="checkbox" accessibilityLabel={AGENT_NAMES[agent]}
                                                    accessibilityState={{ checked, disabled: primary }} aria-checked={checked}
                                                    onPress={() => set({ fallbackEnginesEdited: true, fallbackEngines: checked
                                                        ? form.fallbackEngines.filter(item => item !== agent && item !== form.agent)
                                                        : [...form.fallbackEngines.filter(item => item !== form.agent), agent] })}
                                                    style={{ minHeight: 44, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', gap: 6,
                                                        borderRadius: uiRadius.control, borderWidth: 1, borderColor: checked ? colors.brand : theme.colors.divider,
                                                        backgroundColor: checked ? colors.brandSoft : theme.colors.surface }}>
                                                    <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={18} color={checked ? colors.brandInk : theme.colors.textSecondary} />
                                                    <Text style={{ ...uiFont.bodySm, color: theme.colors.text }}>{AGENT_NAMES[agent]}</Text>
                                                    {primary && <Ionicons name="lock-closed" size={13} color={theme.colors.textSecondary} />}
                                                </Pressable>
                                            );
                                        })}
                                    </View>
                                </Labelled>
                            )}
                            {pair(
                                <MissionField testID="specialist-model" label={t('lmc.specialists.model')} placeholder={t('lmc.specialists.byDefault')} value={form.model} onChangeText={(model) => set({ model })} maxLength={SPECIALIST_LIMITS.model} autoCapitalize="none" autoCorrect={false} />,
                                <Labelled label={t('lmc.specialists.effort')}>
                                    <MissionSegmented<SpecialistEffort | ''> testID="specialist-effort" fit value={form.effort} onChange={(effort) => set({ effort })} options={[{ value: '' as const, label: t('lmc.specialists.byDefault') }, ...SPECIALIST_EFFORTS.map((effort) => ({ value: effort, label: effort }))]} />
                                </Labelled>,
                            )}
                            <Labelled label={t('lmc.specialists.permission')}>
                                <MissionSegmented<SpecialistPermissionMode> testID="specialist-permission" value={form.permissionMode} onChange={(permissionMode) => set({ permissionMode })} options={[
                                    { value: 'yolo', label: t('lmc.specialists.permissionYolo') },
                                    { value: 'read-only', label: t('lmc.specialists.permissionReadOnly') },
                                    { value: 'default', label: t('lmc.specialists.permissionDefault') },
                                ]} />
                                <Text testID="specialist-permission-hint" style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>
                                    {form.permissionMode === 'read-only' ? t('lmc.specialists.permissionReadOnlyHint') : form.permissionMode === 'yolo' ? t('lmc.specialists.permissionYoloHint') : t('lmc.specialists.permissionDefaultHint')}
                                </Text>
                            </Labelled>
                            {member && cluster ? null : <Toggle testID="specialist-worktree" title={t('lmc.specialists.worktree')} hint={t('lmc.specialists.worktreeHint')} value={form.useWorktree} onChange={(useWorktree) => set({ useWorktree })} />}
                            {member ? null : <Toggle testID="specialist-child-workers" title={t('lmc.specialists.childWorkers')} hint={lead ? t('lmc.specialists.childWorkersHint') : t('lmc.specialists.childWorkersUnavailable')} value={form.allowChildWorkers && lead} disabled={!lead} onChange={(allowChildWorkers) => set({ allowChildWorkers })} />}
                            <SpecialistPicker testID="specialist-items" multiple max={SPECIALIST_LIMITS.items} label={t('lmc.specialists.items')} placeholder={member ? t('lmc.specialists.chooseOptional') : t('lmc.specialists.itemsAll')} hint={member ? t('lmc.specialists.itemsMemberHint') : form.itemIds.length > 0 ? t('lmc.specialists.itemsLimited') : t('lmc.specialists.itemsAllHint')} options={options.marketplaceItems.map((item) => ({ id: item.id, label: item.name, detail: item.kind }))} value={form.itemIds} onChange={(itemIds) => set({ itemIds })} />
                            <MissionField testID="specialist-instructions" label={t('lmc.specialists.instructions')} placeholder={t('lmc.specialists.instructionsPlaceholder')} value={form.instructions} onChangeText={(instructions) => set({ instructions })} maxLength={SPECIALIST_LIMITS.instructions} multiline style={area(110)} />
                        </Section>

                        <Section title={t('lmc.specialists.sectionTriggers')}>
                            <Toggle testID="specialist-manual" title={t('lmc.specialists.triggerManual')} hint={t('lmc.specialists.manualHint')} value={form.manual} onChange={(manual) => set({ manual })} />
                            <Toggle testID="specialist-scheduled" title={t('lmc.specialists.triggerSchedule')} hint={t('lmc.specialists.scheduleHint')} value={form.scheduled} onChange={(scheduled) => set({ scheduled })} />
                            {form.scheduled ? (
                                <View style={{ gap: 14, paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: colors.border }}>
                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                        {([['daily', t('lmc.specialists.presetDaily')], ['weekdays', t('lmc.specialists.presetWeekdays')], ['weekly', t('lmc.specialists.presetWeekly')], ['hourly', t('lmc.specialists.presetHourly')]] as const).map(([key, label]) => {
                                            const active = form.cron.trim() === CRON_PRESETS[key];
                                            return (
                                                <Pressable key={key} testID={`specialist-cron-${key}`} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ selected: active }} onPress={() => set({ cron: CRON_PRESETS[key] })}
                                                    style={{ minHeight: 32, justifyContent: 'center', paddingHorizontal: 12, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: active ? colors.brandInk : colors.border, backgroundColor: active ? colors.brandSoft : 'transparent' }}>
                                                    <Text style={{ ...uiFont.caption, color: active ? colors.brandInk : theme.colors.text, ...Typography.default(active ? 'semiBold' : 'regular') }}>{label}</Text>
                                                </Pressable>
                                            );
                                        })}
                                    </View>
                                    {pair(
                                        <MissionField testID="specialist-cron" label={t('lmc.specialists.cron')} hint={t('lmc.specialists.cronHint')} value={form.cron} onChangeText={(cron) => set({ cron })} maxLength={SPECIALIST_LIMITS.cron} autoCapitalize="none" autoCorrect={false} />,
                                        <SpecialistPicker testID="specialist-timezone" label={t('lmc.specialists.timezone')} placeholder={t('lmc.specialists.choose')} options={timezones} value={[form.timezone]} onChange={([timezone]) => set({ timezone })} />,
                                    )}
                                    <MissionField testID="specialist-schedule-prompt" label={t('lmc.specialists.schedulePrompt')} placeholder={t('lmc.specialists.schedulePromptPlaceholder')} value={form.schedulePrompt} onChangeText={(schedulePrompt) => set({ schedulePrompt })} maxLength={SPECIALIST_LIMITS.prompt} multiline style={area(80)} />
                                </View>
                            ) : null}
                            {member ? null : <Toggle testID="specialist-webhook" title={t('lmc.specialists.triggerWebhook')} hint={t('lmc.specialists.webhookHint')} value={form.webhook} onChange={(webhook) => set({ webhook })} />}
                            {!member && form.webhook ? (
                                <View style={{ gap: 14, paddingLeft: 12, borderLeftWidth: 2, borderLeftColor: colors.border }}>
                                    <Labelled label={t('lmc.specialists.provider')}>
                                        <MissionSegmented testID="specialist-provider" fit value={form.provider} onChange={(provider) => set({ provider })} options={SPECIALIST_WEBHOOK_PROVIDERS.map((provider) => ({ value: provider, label: providerName(provider) }))} />
                                    </Labelled>
                                    {storedWebhook ? (
                                        <>
                                            <CopyRow testID="specialist-webhook-url" label={t('lmc.specialists.webhookUrl')} value={storedWebhook.webhookUrl} />
                                            {asking === 'rotate' ? (
                                                <View style={{ gap: 8 }}>
                                                    <MissionNotice tone="warning" icon="warning-outline">{t('lmc.specialists.rotateWarning')}</MissionNotice>
                                                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                                        <MissionButton testID="specialist-rotate-confirm" kind="danger" label={t('lmc.specialists.rotateConfirm')} busy={busy === 'rotate'} disabled={busy !== null} onPress={() => void rotate()} />
                                                        <MissionButton label={t('common.cancel')} disabled={busy !== null} onPress={() => setAsking(null)} />
                                                    </View>
                                                </View>
                                            ) : <View style={{ flexDirection: 'row' }}><MissionButton testID="specialist-rotate" icon="refresh-outline" label={t('lmc.specialists.rotate')} disabled={busy !== null} onPress={() => setAsking('rotate')} /></View>}
                                        </>
                                    ) : <MissionNotice icon="key-outline">{t('lmc.specialists.webhookAfterSave')}</MissionNotice>}
                                    <MissionField testID="specialist-template" label={t('lmc.specialists.template')} hint={t('lmc.specialists.templateHint')} value={form.template} onChangeText={(template) => set({ template })} maxLength={SPECIALIST_LIMITS.prompt} multiline style={area(130)} />
                                </View>
                            ) : null}
                        </Section>

                        <Section title={t('lmc.specialists.sectionDelivery')}>
                            {member ? null : <Toggle testID="specialist-reading-room" title={t('lmc.specialists.showInReadingRoom')} hint={t('lmc.specialists.showInReadingRoomHint')} value={form.showInReadingRoom} onChange={(showInReadingRoom) => set({ showInReadingRoom })} />}
                            <MissionNotice testID="specialist-delivery-hint" icon="notifications-outline">{t('lmc.specialists.notifyOwnerHint')}</MissionNotice>
                        </Section>
                    </>
                )}
            </ScrollView>
            <View style={{ gap: 10, paddingHorizontal: 20, paddingVertical: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
                {error ? <MissionNotice testID="specialist-editor-error" tone="danger" icon="alert-circle-outline">{error}</MissionNotice> : null}
                {asking === 'delete' ? (
                    <>
                        <MissionNotice testID="specialist-delete-ask" tone="danger" icon="warning-outline">{t('lmc.specialists.deleteWarning', { name: stored?.name ?? '' })}</MissionNotice>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 }}>
                            <MissionButton label={t('common.cancel')} disabled={busy !== null} onPress={() => setAsking(null)} />
                            <MissionButton testID="specialist-delete-confirm" kind="cancel" label={t('lmc.specialists.deleteConfirm')} busy={busy === 'delete'} disabled={busy !== null} onPress={() => void remove()} />
                        </View>
                    </>
                ) : (
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        {stored && stored.canDelete !== false ? <MissionButton testID="specialist-delete" kind="danger" icon="trash-outline" label={t('common.delete')} disabled={busy !== null} onPress={() => { setAsking('delete'); setError(null); }} /> : null}
                        <View style={{ flex: 1 }} />
                        <MissionButton label={t('common.cancel')} disabled={busy !== null} onPress={() => onClose?.()} />
                        <MissionButton testID="specialist-save" kind="primary" label={stored ? t('common.save') : t('lmc.specialists.createConfirm')} busy={busy === 'save'} disabled={busy !== null || uploading || options === null} onPress={() => void save()} />
                    </View>
                )}
            </View>
        </UtilityDialog>
    );
});

export function openSpecialistEditor(specialist: DigitalSpecialist | null, defaultTemplate = ''): void {
    // Whatever led here, a new one starts with Cyber HR for those who go through it.
    if (!specialist && isSpecialistCreationGated()) return;
    Modal.show({ component: SpecialistEditorDialog, props: { specialist, defaultTemplate }, blurBackdrop: true });
}
