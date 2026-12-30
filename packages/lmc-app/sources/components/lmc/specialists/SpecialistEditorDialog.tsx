/** Full administrators only: who a specialist is, who answers for it, what it may touch and what sets it off. */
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
    fetchSpecialistAdminOptions, removeSpecialist, saveSpecialist,
    type DigitalSpecialist, type SpecialistAdminOptions, type SpecialistEffort, type SpecialistPermissionMode, type SpecialistWebhookProvider,
} from '@/sync/apiSpecialists';
import { t } from '@/text';
import { MissionButton, MissionField, MissionNotice, MissionSegmented } from '../missionUi';
import { showToast } from '../Toast';
import { UtilityDialog } from '../UtilityDialog';
import { specialistIcon } from './specialistIcons';
import { SpecialistPicker } from './SpecialistPicker';
import { AGENT_NAMES, CRON_PRESETS, formFor, formProblem, inputFrom, localTimezone, pickMachine, specialistErrorText, type SpecialistForm } from './specialistsModel';
import { smoothScroll } from '@/hooks/usePaneMotion';

const TIMEZONES = ['Asia/Shanghai', 'Asia/Tokyo', 'Asia/Singapore', 'UTC', 'Europe/London', 'Europe/Berlin', 'America/New_York', 'America/Los_Angeles'];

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

function Toggle({ title, hint, value, onChange, testID }: { title: string; hint?: string; value: boolean; onChange: (value: boolean) => void; testID: string }) {
    const { theme } = useUnistyles();
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                {hint ? <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text> : null}
            </View>
            <Switch testID={testID} accessibilityLabel={title} value={value} onValueChange={onChange} />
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
    const { accountId } = useCurrentLmcAccount();
    /** What is stored now; a new specialist becomes one the moment it is created. */
    const [stored, setStored] = React.useState(initial);
    const [form, setForm] = React.useState<SpecialistForm>(() => formFor(initial, accountId, defaultTemplate));
    const [options, setOptions] = React.useState<SpecialistAdminOptions | null>(null);
    const [optionsError, setOptionsError] = React.useState<string | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const [busy, setBusy] = React.useState<'save' | 'rotate' | 'delete' | null>(null);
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
        fetchSpecialistAdminOptions().then(
            (result) => {
                if (!live) return;
                const list = <T,>(value: T[] | undefined): T[] => (Array.isArray(value) ? value : []);
                const next = { machines: list(result?.machines), members: list(result?.members), departments: list(result?.departments), marketplaceItems: list(result?.marketplaceItems) };
                setOptions(next);
                // The first machine that is online is a fair start for a new specialist.
                setForm((current) => (current.machineId ? current : pickMachine(current, (next.machines.find((machine) => machine.online) ?? next.machines[0])?.id ?? '', next.machines)));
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
    const storedWebhook = stored?.triggers.webhook ?? null;
    const reveal = () => scrollRef.current?.scrollTo({ y: 0, animated: smoothScroll() });

    const save = async () => {
        if (busy) return;
        const problem = formProblem(form);
        if (problem) { setError(problem.text); return; }
        setBusy('save');
        setError(null);
        try {
            const { specialist, webhookSecret } = await saveSpecialist(stored?.id ?? null, inputFrom(form, stored));
            showToast(stored ? t('lmc.specialists.saved') : t('lmc.specialists.created', { name: specialist.name }), 'success');
            if (!webhookSecret) { onClose?.(); return; }
            // The secret is shown this once, so the dialog stays until it has been copied.
            setStored(specialist);
            setForm(formFor(specialist, accountId, defaultTemplate));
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
            await removeSpecialist(stored.id);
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

                <Section first title={t('lmc.specialists.sectionIdentity')}>
                    {pair(
                        <MissionField testID="specialist-name" label={t('lmc.specialists.name')} placeholder={t('lmc.specialists.namePlaceholder')} value={form.name} onChangeText={(name) => set({ name })} maxLength={SPECIALIST_LIMITS.name} />,
                        <MissionField testID="specialist-role" label={t('lmc.specialists.role')} placeholder={t('lmc.specialists.rolePlaceholder')} value={form.role} onChangeText={(role) => set({ role })} maxLength={SPECIALIST_LIMITS.role} />,
                    )}
                    <MissionField testID="specialist-duty" label={t('lmc.specialists.duty')} placeholder={t('lmc.specialists.dutyPlaceholder')} value={form.duty} onChangeText={(duty) => set({ duty })} maxLength={SPECIALIST_LIMITS.duty} />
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
                            {pair(
                                <SpecialistPicker testID="specialist-owner" label={t('lmc.specialists.owner')} placeholder={t('lmc.specialists.choose')} hint={t('lmc.specialists.ownerHint')} options={members} value={form.ownerId ? [form.ownerId] : []} onChange={([ownerId]) => set({ ownerId, approverIds: form.approverIds.filter((id) => id !== ownerId) })} />,
                                <SpecialistPicker testID="specialist-approvers" multiple max={SPECIALIST_LIMITS.approvers} label={t('lmc.specialists.approvers')} placeholder={t('lmc.specialists.approversNone')} options={members.filter((member) => member.id !== form.ownerId)} value={form.approverIds} onChange={(approverIds) => set({ approverIds })} />,
                            )}
                            <Labelled label={t('lmc.specialists.accessScope')} hint={form.targeted ? t('lmc.specialists.scopeExclusiveHint') : t('lmc.specialists.scopePublicHint')}>
                                <MissionSegmented testID="specialist-audience" value={form.targeted ? 'targeted' : 'all'} onChange={(mode) => set({ targeted: mode === 'targeted' })} options={[{ value: 'all', label: t('lmc.specialists.scopePublic') }, { value: 'targeted', label: t('lmc.specialists.scopeExclusive') }]} />
                            </Labelled>
                            {form.targeted ? pair(
                                <SpecialistPicker testID="specialist-depts" multiple max={64} label={t('lmc.specialists.departments')} placeholder={t('lmc.specialists.chooseOptional')} options={options.departments.map((dept) => ({ id: dept.id, label: dept.name }))} value={form.deptIds} onChange={(deptIds) => set({ deptIds })} />,
                                <SpecialistPicker testID="specialist-members" multiple max={200} label={t('lmc.specialists.members')} placeholder={t('lmc.specialists.chooseOptional')} options={members} value={form.memberIds} onChange={(memberIds) => set({ memberIds })} />,
                            ) : null}
                        </Section>

                        <Section title={t('lmc.specialists.sectionExecution')} hint={t('lmc.specialists.sectionExecutionHint')}>
                            {pair(
                                <SpecialistPicker testID="specialist-machine" label={t('lmc.specialists.machine')} placeholder={t('lmc.specialists.choose')} options={machines.map((item) => ({ id: item.id, label: item.name, online: item.online, detail: item.online ? t('lmc.liaison.online') : t('lmc.liaison.offline') }))} value={form.machineId ? [form.machineId] : []} onChange={([machineId]) => { setForm((current) => pickMachine(current, machineId, machines)); setError(null); }} />,
                                <MissionField testID="specialist-directory" label={t('lmc.specialists.directory')} value={form.directory} onChangeText={(directory) => set({ directory })} maxLength={SPECIALIST_LIMITS.directory} autoCapitalize="none" autoCorrect={false} />,
                            )}
                            <Labelled label={t('lmc.specialists.agent')}>
                                <MissionSegmented testID="specialist-agent" value={form.agent} onChange={(agent) => set({ agent, ...(agent === form.agent ? {} : { model: '' }) })} options={SPECIALIST_AGENTS.map((agent) => ({ value: agent, label: AGENT_NAMES[agent], disabled: machine !== undefined && machine.agents.length > 0 && !machine.agents.includes(agent) }))} />
                            </Labelled>
                            {pair(
                                <MissionField testID="specialist-model" label={t('lmc.specialists.model')} placeholder={t('lmc.specialists.byDefault')} value={form.model} onChangeText={(model) => set({ model })} maxLength={SPECIALIST_LIMITS.model} autoCapitalize="none" autoCorrect={false} />,
                                <Labelled label={t('lmc.specialists.effort')}>
                                    <MissionSegmented<SpecialistEffort | ''> testID="specialist-effort" fit value={form.effort} onChange={(effort) => set({ effort })} options={[{ value: '' as const, label: t('lmc.specialists.byDefault') }, ...SPECIALIST_EFFORTS.map((effort) => ({ value: effort, label: effort }))]} />
                                </Labelled>,
                            )}
                            <Labelled label={t('lmc.specialists.permission')}>
                                <MissionSegmented<SpecialistPermissionMode> testID="specialist-permission" value={form.permissionMode} onChange={(permissionMode) => set({ permissionMode })} options={[{ value: 'read-only', label: t('lmc.specialists.permissionReadOnly') }, { value: 'default', label: t('lmc.specialists.permissionDefault') }]} />
                                <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{form.permissionMode === 'read-only' ? t('lmc.specialists.permissionReadOnlyHint') : t('lmc.specialists.permissionDefaultHint')}</Text>
                            </Labelled>
                            <Toggle testID="specialist-worktree" title={t('lmc.specialists.worktree')} hint={t('lmc.specialists.worktreeHint')} value={form.useWorktree} onChange={(useWorktree) => set({ useWorktree })} />
                            <SpecialistPicker testID="specialist-items" multiple max={SPECIALIST_LIMITS.items} label={t('lmc.specialists.items')} placeholder={t('lmc.specialists.itemsAll')} hint={form.itemIds.length > 0 ? t('lmc.specialists.itemsLimited') : t('lmc.specialists.itemsAllHint')} options={options.marketplaceItems.map((item) => ({ id: item.id, label: item.name, detail: item.kind }))} value={form.itemIds} onChange={(itemIds) => set({ itemIds })} />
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
                            <Toggle testID="specialist-webhook" title={t('lmc.specialists.triggerWebhook')} hint={t('lmc.specialists.webhookHint')} value={form.webhook} onChange={(webhook) => set({ webhook })} />
                            {form.webhook ? (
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
                            <Toggle testID="specialist-reading-room" title={t('lmc.specialists.showInReadingRoom')} hint={t('lmc.specialists.showInReadingRoomHint')} value={form.showInReadingRoom} onChange={(showInReadingRoom) => set({ showInReadingRoom })} />
                            <Toggle testID="specialist-notify" title={t('lmc.specialists.notifyOwner')} hint={t('lmc.specialists.notifyOwnerHint')} value={form.notifyOwner} onChange={(notifyOwner) => set({ notifyOwner })} />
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
                        {stored ? <MissionButton testID="specialist-delete" kind="danger" icon="trash-outline" label={t('common.delete')} disabled={busy !== null} onPress={() => { setAsking('delete'); setError(null); }} /> : null}
                        <View style={{ flex: 1 }} />
                        <MissionButton label={t('common.cancel')} disabled={busy !== null} onPress={() => onClose?.()} />
                        <MissionButton testID="specialist-save" kind="primary" label={stored ? t('common.save') : t('lmc.specialists.createConfirm')} busy={busy === 'save'} disabled={busy !== null || options === null} onPress={() => void save()} />
                    </View>
                )}
            </View>
        </UtilityDialog>
    );
});

export function openSpecialistEditor(specialist: DigitalSpecialist | null, defaultTemplate = ''): void {
    Modal.show({ component: SpecialistEditorDialog, props: { specialist, defaultTemplate }, blurBackdrop: true });
}
