import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { Switch } from '@/components/Switch';
import { Text } from '@/components/StyledText';
import { uiSettingsFont } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { subscribeTicker } from '@/hooks/useTicker';
import {
    SettingsBadge,
    SettingsBanner,
    SettingsButton,
    SettingsCard,
    SettingsRowIcon,
    SettingsSegmentedControl,
    useSettingsTokens,
    type SettingsTone,
} from '@/components/lmc/settings/settingsPrimitives';
import {
    dingtalkBotReconnect,
    dingtalkBotStatus,
    dingtalkConfigGet,
    dingtalkConfigPut,
    type DingtalkBlockedGroupEntry,
    type DingtalkBotEffort,
    type DingtalkBotEngine,
    type DingtalkBotStatus,
    type DingtalkConfig,
    type DingtalkConfigPatch,
} from '@/sync/apiDingtalk';
import { getCurrentLanguage, getDateLocale, isChineseLanguage, t } from '@/text';
import {
    BOT_GROUP_LIMIT,
    BOT_NUMBER_LIMITS,
    botFormFromConfig,
    buildBotPatch,
    DEFAULT_CARD_CONTENT_KEY,
    isGroupId,
    type BotForm,
    type BotFormField,
    type BotNumberField,
} from './dingtalkBotForm';
import { Field, useFieldInputStyle } from './DingtalkField';
import { DingtalkBotModelPicker, isOtherEngineModel, useBotModelGroups } from './DingtalkBotModelPicker';
import { effortDisplayName } from '@/components/modelModeOptions';
import { SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { botCardSummary, botRouteSummary, BotSummaryRow } from './BotSummaryRow';
import { GROUP_NAME_MAX, GroupChips, groupNameCopy } from './GroupChips';

const CONNECTING_POLL_MS = 5_000;

type StatusView = { kind: 'loading' } | { kind: 'ready'; status: DingtalkBotStatus } | { kind: 'unavailable' };
/** Where the last result belongs, so it shows beside the control that caused it. */
type Feedback = { scope: 'robot' | 'groups' | 'form'; tone: 'danger' | 'success'; text: string };

function stateBadge(state: DingtalkBotStatus['state']): { label: string; tone: SettingsTone } {
    switch (state) {
        case 'connected': return { label: t('dingtalk.bot.stateConnected'), tone: 'success' };
        case 'connecting': return { label: t('dingtalk.bot.stateConnecting'), tone: 'accent' };
        case 'reconnecting': return { label: t('dingtalk.bot.stateReconnecting'), tone: 'warning' };
        case 'error': return { label: t('dingtalk.bot.stateError'), tone: 'danger' };
        default: return { label: t('dingtalk.bot.stateStopped'), tone: 'neutral' };
    }
}

function blockedSummary(entry: DingtalkBlockedGroupEntry): string {
    const seen = new Date(entry.lastSeenAt);
    return [
        entry.title ? entry.conversationId : '',
        entry.lastSenderName ? t('dingtalk.bot.blockedFrom', { name: entry.lastSenderName }) : '',
        t('dingtalk.bot.blockedHits', { count: entry.hitCount }),
        Number.isNaN(seen.getTime()) ? '' : seen.toLocaleString(getDateLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
    ].filter(Boolean).join(' · ');
}

/** Connection state of the robot, read only while it should be running. */
function useBotStatus(live: boolean, revision: number | null) {
    const [view, setView] = React.useState<StatusView>({ kind: 'loading' });
    // The newest request wins, so a slow refresh cannot overwrite a reconnect.
    const latest = React.useRef(0);

    const run = React.useCallback(async (request: () => Promise<{ status: DingtalkBotStatus }>, keepOnError: boolean) => {
        const id = ++latest.current;
        try {
            const { status } = await request();
            if (id === latest.current) setView(status ? { kind: 'ready', status } : { kind: 'unavailable' });
        } catch (error) {
            // Servers without the robot answer 404 here; the settings stay usable either way.
            if (id === latest.current && !keepOnError) setView({ kind: 'unavailable' });
            throw error;
        }
    }, []);
    const refresh = React.useCallback(() => run(dingtalkBotStatus, false).catch(() => {}), [run]);
    const reconnect = React.useCallback(() => run(dingtalkBotReconnect, true), [run]);

    React.useEffect(() => {
        if (!live) {
            setView({ kind: 'loading' });
            return;
        }
        void refresh();
        return () => { latest.current++; };
    }, [live, revision, refresh]);

    const settling = live && view.kind === 'ready' && (view.status.state === 'connecting' || view.status.state === 'reconnecting');
    React.useEffect(() => settling ? subscribeTicker(CONNECTING_POLL_MS, () => void refresh()) : undefined, [settling, refresh]);

    return { view, refresh, reconnect };
}

/**
 * DingTalk robot (Stream mode): master switch with live connection state, which
 * groups may mention it, and how it replies. Everything below the switch appears
 * once the robot is on. Switches and the group list save at once; the reply form
 * has its own button.
 */
export function DingtalkBotSection({ config, busy, onSave }: {
    config: DingtalkConfig;
    busy: boolean;
    onSave: (patch: DingtalkConfigPatch) => Promise<DingtalkConfig>;
}) {
    const tokens = useSettingsTokens();
    const input = useFieldInputStyle();
    const modelGroups = useBotModelGroups();
    const supported = config.botEnabled !== undefined;
    const enabled = config.botEnabled === true;
    const credentialsReady = !!config.appKey && !!config.corpId && config.appSecret.configured;
    const ready = config.multiAccountEnabled && config.enabled && credentialsReady;
    const allowGroup = config.botAllowGroup === true;
    const groups = config.botAllowedGroups ?? [];
    // Older servers neither return nor accept names, so nothing about them is shown or sent.
    const groupNames = config.botAllowedGroupNames;
    const [repliesOpen, setRepliesOpen] = React.useState(false);

    const { view, refresh, reconnect } = useBotStatus(enabled && ready, config.updatedAt);
    const [checking, setChecking] = React.useState<'refresh' | 'reconnect' | null>(null);
    const [form, setForm] = React.useState<BotForm>(() => botFormFromConfig(config));
    const [invalid, setInvalid] = React.useState<BotFormField[]>([]);
    const [savingForm, setSavingForm] = React.useState(false);
    const [groupId, setGroupId] = React.useState('');
    const [groupName, setGroupName] = React.useState('');
    const [groupError, setGroupError] = React.useState('');
    const [feedback, setFeedback] = React.useState<Feedback | null>(null);

    const save = async (scope: Feedback['scope'], patch: DingtalkConfigPatch): Promise<DingtalkConfig | null> => {
        setFeedback(null);
        try {
            return await onSave(patch);
        } catch (e) {
            setFeedback({ scope, tone: 'danger', text: (e as Error).message });
            return null;
        }
    };

    const runCheck = async (kind: 'refresh' | 'reconnect') => {
        setChecking(kind);
        setFeedback(null);
        try {
            await (kind === 'refresh' ? refresh() : reconnect());
        } catch (e) {
            setFeedback({ scope: 'robot', tone: 'danger', text: (e as Error).message });
        } finally {
            setChecking(null);
        }
    };

    const addGroup = async () => {
        const id = groupId.trim();
        if (busy || !id) return;
        const problem = !isGroupId(id) ? t('dingtalk.bot.groupInvalid')
            : groups.includes(id) ? t('dingtalk.bot.groupDuplicate')
                : groups.length >= BOT_GROUP_LIMIT ? t('dingtalk.bot.groupLimit', { max: BOT_GROUP_LIMIT })
                    : '';
        setGroupError(problem);
        if (problem) return;
        const name = groupName.trim();
        const patch: DingtalkConfigPatch = { botAllowedGroups: [...groups, id], ...(groupNames && name ? { botAllowedGroupNames: { [id]: name } } : {}) };
        if (await save('groups', patch)) {
            setGroupId('');
            setGroupName('');
        }
    };

    const approveGroup = (id: string, title: string | null) => {
        if (!groups.includes(id) && groups.length >= BOT_GROUP_LIMIT) {
            setFeedback({ scope: 'groups', tone: 'danger', text: t('dingtalk.bot.groupLimit', { max: BOT_GROUP_LIMIT }) });
            return;
        }
        const name = title?.trim().slice(0, GROUP_NAME_MAX);
        void save('groups', {
            botAllowGroup: true,
            botAllowedGroups: groups.includes(id) ? groups : [...groups, id],
            ...(groupNames && name ? { botAllowedGroupNames: { [id]: name } } : {}),
        });
    };

    const saveForm = async () => {
        const result = buildBotPatch(form);
        if ('invalid' in result) {
            setInvalid(result.invalid);
            setFeedback({ scope: 'form', tone: 'danger', text: t('dingtalk.bot.fixFields') });
            return;
        }
        setInvalid([]);
        setSavingForm(true);
        const next = await save('form', result.patch);
        setSavingForm(false);
        if (!next) return;
        setForm(botFormFromConfig(next));
        setFeedback({ scope: 'form', tone: 'success', text: t('dingtalk.admin.saved') });
    };

    const set = <K extends BotFormField>(field: K) => (value: BotForm[K]) => {
        setForm((prev) => ({ ...prev, [field]: value }));
        setInvalid((prev) => prev.filter((name) => name !== field));
        setFeedback((prev) => prev?.scope === 'form' ? null : prev);
    };

    const footer = (scope: Feedback['scope']) => feedback?.scope === scope ? feedback.text : undefined;
    const enableHint = !supported ? t('dingtalk.bot.unsupported')
        : !credentialsReady ? t('dingtalk.bot.requiresCredentials')
            : !ready ? t('dingtalk.bot.requiresSignIn')
                : t('dingtalk.bot.enableHint');

    const limits = botFormFromConfig(config);
    const limitSummary = isChineseLanguage(getCurrentLanguage())
        ? `限流: ${limits.maxConcurrent} 并发 · 冷却 ${limits.userCooldownSec} 秒 · ${limits.groupRateLimitPerMin} 条/分钟`
        : `Limits: ${limits.maxConcurrent} at once · ${limits.userCooldownSec}s cooldown · ${limits.groupRateLimitPerMin}/min`;
    const status = view.kind === 'ready' ? view.status : null;
    const badge = status ? stateBadge(status.state) : null;
    const blocked = (status?.recentBlockedGroups ?? []).filter((entry) => !allowGroup || !groups.includes(entry.conversationId));
    const note = { ...uiSettingsFont.meta, color: tokens.theme.colors.textSecondary };
    const heading = { ...uiSettingsFont.body, color: tokens.theme.colors.text, ...Typography.default('semiBold') };

    const textField = (field: 'cardTemplateId' | 'cardContentKey' | 'controlCardTemplateId', label: string, maxLength: number, placeholder?: string) => (
        <TextInput
            testID={`dingtalk-bot-${field}`}
            accessibilityLabel={label}
            value={form[field]}
            onChangeText={set(field)}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={maxLength}
            placeholder={placeholder}
            placeholderTextColor={tokens.theme.colors.textSecondary}
            style={input}
        />
    );
    const numberField = (field: BotNumberField, label: string) => {
        const { min, max, fallback } = BOT_NUMBER_LIMITS[field];
        return (
            <Field
                label={label}
                hint={t('dingtalk.bot.range', { min, max, value: fallback })}
                error={invalid.includes(field) ? t('dingtalk.bot.invalidRange', { min, max }) : undefined}
                style={{ flexGrow: 1, flexShrink: 1, flexBasis: 170, minWidth: 0 }}
            >
                <TextInput
                    testID={`dingtalk-bot-${field}`}
                    accessibilityLabel={label}
                    value={form[field]}
                    onChangeText={(value) => set(field)(value.replace(/[^0-9]/g, '').slice(0, 3))}
                    keyboardType="number-pad"
                    placeholder={String(fallback)}
                    placeholderTextColor={tokens.theme.colors.textSecondary}
                    style={input}
                />
            </Field>
        );
    };

    return (
        <>
            <ItemGroup title={t('dingtalk.bot.title')} footer={footer('robot')}>
                <Item
                    title={t('dingtalk.bot.enable')}
                    subtitle={enableHint}
                    subtitleLines={0}
                    icon={<SettingsRowIcon name="hardware-chip-outline" tone={config.botActive ? 'success' : 'neutral'} />}
                    rightElement={<Switch
                        testID="dingtalk-bot-enable"
                        value={enabled}
                        disabled={busy || !supported || !ready}
                        accessibilityLabel={t('dingtalk.bot.enable')}
                        onValueChange={(value: boolean) => void save('robot', { botEnabled: value })}
                    />}
                    showChevron={false}
                    showDivider={enabled && ready}
                />
                {enabled && ready && (
                    <View testID="dingtalk-bot-status" style={{ paddingHorizontal: 12, paddingVertical: 10, gap: 10 }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                            {badge && <SettingsBadge testID="dingtalk-bot-state" label={badge.label} tone={badge.tone} />}
                            <Text style={{ ...note, flexGrow: 1, flexShrink: 1, flexBasis: 120, minWidth: 0 }}>
                                {status
                                    ? t('dingtalk.bot.activeTurns', { n: status.activeTurns, max: status.maxConcurrent })
                                    : view.kind === 'loading' ? t('common.loading') : t('dingtalk.bot.statusUnavailable')}
                            </Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                <SettingsButton
                                    testID="dingtalk-bot-refresh"
                                    size="sm"
                                    variant="ghost"
                                    icon="refresh-outline"
                                    label={t('dingtalk.bot.refresh')}
                                    loading={checking === 'refresh'}
                                    disabled={checking !== null}
                                    onPress={() => void runCheck('refresh')}
                                />
                                {status && (
                                    <SettingsButton
                                        testID="dingtalk-bot-reconnect"
                                        size="sm"
                                        icon="git-network-outline"
                                        label={t('dingtalk.bot.reconnect')}
                                        loading={checking === 'reconnect'}
                                        disabled={busy || checking !== null}
                                        onPress={() => void runCheck('reconnect')}
                                    />
                                )}
                            </View>
                        </View>
                        {status?.state === 'error' && status.lastError ? (
                            <SettingsBanner testID="dingtalk-bot-last-error" tone="danger" icon="alert-circle-outline" message={status.lastError} />
                        ) : null}
                    </View>
                )}
            </ItemGroup>

            {enabled && (
                <ItemGroup title={t('dingtalk.bot.groups')} footer={footer('groups')}>
                    <Item
                        title={t('dingtalk.bot.allowGroup')}
                        subtitle={t('dingtalk.bot.allowGroupHint')}
                        subtitleLines={0}
                        icon={<SettingsRowIcon name="people-outline" tone={allowGroup ? 'warning' : 'neutral'} />}
                        rightElement={<Switch
                            testID="dingtalk-bot-allow-group"
                            value={allowGroup}
                            disabled={busy}
                            accessibilityLabel={t('dingtalk.bot.allowGroup')}
                            onValueChange={(value: boolean) => void save('groups', { botAllowGroup: value })}
                        />}
                        showChevron={false}
                    />
                    <View style={{ paddingHorizontal: 12, paddingVertical: 12, gap: 8 }}>
                        <Field label={t('dingtalk.bot.allowedGroups')} hint={t('dingtalk.bot.allowedGroupsHint')} error={groupError}>
                            <GroupChips
                                ids={groups}
                                names={groupNames}
                                departments={config.botGroupDepartments}
                                onDepartment={config.botGroupDepartments ? (id, department) => {
                                    const bindings = { ...config.botGroupDepartments };
                                    if (department) bindings[id] = department;
                                    else delete bindings[id];
                                    void save('groups', { botGroupDepartments: bindings });
                                } : undefined}
                                testIDPrefix="dingtalk-bot"
                                disabled={busy}
                                onRemove={(id) => void save('groups', { botAllowedGroups: groups.filter((entry) => entry !== id) })}
                                onRename={groupNames ? (id, name) => void save('groups', { botAllowedGroupNames: { [id]: name } }) : undefined}
                            />
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                <TextInput
                                    testID="dingtalk-bot-group-input"
                                    accessibilityLabel={t('dingtalk.bot.groupIdPlaceholder')}
                                    value={groupId}
                                    onChangeText={(value) => { setGroupId(value); setGroupError(''); }}
                                    onSubmitEditing={() => void addGroup()}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    maxLength={160}
                                    placeholder={t('dingtalk.bot.groupIdPlaceholder')}
                                    placeholderTextColor={tokens.theme.colors.textSecondary}
                                    style={[input, { flex: 1, width: undefined }]}
                                />
                                <SettingsButton
                                    testID="dingtalk-bot-group-add"
                                    label={t('dingtalk.bot.addGroup')}
                                    icon="add"
                                    disabled={busy || !groupId.trim()}
                                    onPress={() => void addGroup()}
                                />
                            </View>
                            {groupNames && groupId.trim() ? (
                                <TextInput
                                    testID="dingtalk-bot-group-name"
                                    accessibilityLabel={groupNameCopy().name}
                                    value={groupName}
                                    onChangeText={setGroupName}
                                    onSubmitEditing={() => void addGroup()}
                                    maxLength={GROUP_NAME_MAX}
                                    placeholder={groupNameCopy().namePlaceholder}
                                    placeholderTextColor={tokens.theme.colors.textSecondary}
                                    style={input}
                                />
                            ) : null}
                        </Field>
                    </View>
                    {blocked.length > 0 && (
                        <View testID="dingtalk-bot-blocked" style={{ paddingHorizontal: 12, paddingTop: 4, paddingBottom: 12, gap: 10 }}>
                            <View style={{ gap: 2 }}>
                                <Text style={heading}>{t('dingtalk.bot.blocked')}</Text>
                                {!allowGroup && <Text style={note}>{t('dingtalk.bot.blockedEnablesGroups')}</Text>}
                            </View>
                            {blocked.map((entry) => (
                                <View key={entry.conversationId} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                        <Text style={{ ...uiSettingsFont.body, color: tokens.theme.colors.text }}>{entry.title || entry.conversationId}</Text>
                                        <Text style={note}>{blockedSummary(entry)}</Text>
                                    </View>
                                    <SettingsButton
                                        testID={`dingtalk-bot-approve-${entry.conversationId}`}
                                        size="sm"
                                        icon="checkmark"
                                        label={t('dingtalk.bot.approve')}
                                        disabled={busy}
                                        onPress={() => approveGroup(entry.conversationId, entry.title)}
                                    />
                                </View>
                            ))}
                        </View>
                    )}
                </ItemGroup>
            )}

            {enabled && (
                <ItemGroup title={t('dingtalk.bot.replies')}>
                    <BotSummaryRow
                        testID="dingtalk-bot-replies-toggle"
                        title={t('dingtalk.bot.replies')}
                        summary={[
                            botRouteSummary({ engine: config.botDefaultEngine, model: config.botDefaultModel, effort: config.botDefaultEffort }, modelGroups),
                            botCardSummary(config.botCardTemplateId),
                            limitSummary,
                        ].join(' · ')}
                        expanded={repliesOpen}
                        onToggle={() => setRepliesOpen((open) => !open)}
                        showDivider={repliesOpen}
                    />
                    <SmoothCollapsible expanded={repliesOpen} unmountWhenCollapsed>
                    <View style={{ padding: 16 }}>
                        <SettingsCard style={{ gap: 14 }}>
                            <Text style={note}>{t('dingtalk.bot.repliesHint')}</Text>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
                                <Field
                                    label={t('dingtalk.bot.cardTemplate')}
                                    hint={t('dingtalk.bot.cardTemplateHint')}
                                    error={invalid.includes('cardTemplateId') ? t('dingtalk.bot.cardTemplateInvalid') : undefined}
                                    style={{ flexGrow: 2, flexShrink: 1, flexBasis: 260, minWidth: 0 }}
                                >
                                    {textField('cardTemplateId', t('dingtalk.bot.cardTemplate'), 128)}
                                </Field>
                                <Field
                                    label={t('dingtalk.bot.cardKey')}
                                    error={invalid.includes('cardContentKey') ? t('dingtalk.bot.cardKeyInvalid') : undefined}
                                    style={{ flexGrow: 1, flexShrink: 1, flexBasis: 170, minWidth: 0 }}
                                >
                                    {textField('cardContentKey', t('dingtalk.bot.cardKey'), 64, DEFAULT_CARD_CONTENT_KEY)}
                                </Field>
                            </View>
                            <Field
                                label={t('dingtalk.bot.controlCardTemplate')}
                                hint={t('dingtalk.bot.controlCardTemplateHint')}
                                error={invalid.includes('controlCardTemplateId') ? t('dingtalk.bot.cardTemplateInvalid') : undefined}
                            >
                                {textField('controlCardTemplateId', t('dingtalk.bot.controlCardTemplate'), 128)}
                            </Field>
                            <Field label={t('dingtalk.bot.engine')}>
                                <SettingsSegmentedControl<DingtalkBotEngine | 'auto'>
                                    testIDPrefix="dingtalk-bot-engine"
                                    size="sm"
                                    scrollable
                                    value={form.engine}
                                    disabled={busy}
                                    onChange={(value) => {
                                        set('engine')(value);
                                        if (isOtherEngineModel(modelGroups, value, form.model)) set('model')('');
                                    }}
                                    options={[
                                        { value: 'auto', label: t('dingtalk.bot.auto') },
                                        { value: 'agy', label: 'Antigravity' },
                                        { value: 'claude', label: 'Claude' },
                                        { value: 'codex', label: 'Codex' },
                                    ]}
                                />
                            </Field>
                            <Field label={t('dingtalk.bot.model')}>
                                <DingtalkBotModelPicker
                                    testIDPrefix="dingtalk-bot"
                                    engine={form.engine}
                                    model={form.model}
                                    groups={modelGroups}
                                    disabled={busy}
                                    onChange={set('model')}
                                />
                            </Field>
                            <Field label={t('dingtalk.bot.effort')} hint={t('dingtalk.bot.effortHint')}>
                                <SettingsSegmentedControl<DingtalkBotEffort | 'auto'>
                                    testIDPrefix="dingtalk-bot-effort"
                                    size="sm"
                                    scrollable
                                    value={form.effort}
                                    disabled={busy}
                                    onChange={set('effort')}
                                    options={[
                                        { value: 'auto', label: t('dingtalk.bot.auto') },
                                        { value: 'low', label: t('dingtalk.bot.effortLow') },
                                        { value: 'medium', label: t('dingtalk.bot.effortMedium') },
                                        { value: 'high', label: t('dingtalk.bot.effortHigh') },
                                        { value: 'xhigh', label: effortDisplayName('xhigh') },
                                    ]}
                                />
                            </Field>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
                                {numberField('maxConcurrent', t('dingtalk.bot.maxConcurrent'))}
                                {numberField('userCooldownSec', t('dingtalk.bot.userCooldown'))}
                                {numberField('groupRateLimitPerMin', t('dingtalk.bot.groupRate'))}
                            </View>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 12 }}>
                                {feedback?.scope === 'form' && (
                                    <Text
                                        testID="dingtalk-bot-form-feedback"
                                        accessibilityLiveRegion="polite"
                                        style={{ ...uiSettingsFont.meta, flexShrink: 1, minWidth: 0, color: tokens.tones[feedback.tone].fg }}
                                    >
                                        {feedback.text}
                                    </Text>
                                )}
                                <SettingsButton
                                    testID="dingtalk-bot-save"
                                    label={t('dingtalk.bot.save')}
                                    icon="save-outline"
                                    variant="primary"
                                    loading={savingForm}
                                    disabled={busy}
                                    onPress={() => void saveForm()}
                                />
                            </View>
                        </SettingsCard>
                    </View>
                    </SmoothCollapsible>
                </ItemGroup>
            )}
        </>
    );
}

/**
 * The company robot on its own: reads the DingTalk settings it depends on and
 * saves only robot fields. Administrators only.
 */
export function DingtalkCompanyBotPanel() {
    const [config, setConfig] = React.useState<DingtalkConfig | null>(null);
    const [error, setError] = React.useState('');
    const [busy, setBusy] = React.useState(false);

    React.useEffect(() => {
        let active = true;
        void dingtalkConfigGet()
            .then((res) => { if (active) setConfig(res.config); })
            .catch((e) => { if (active) setError((e as Error).message); });
        return () => { active = false; };
    }, []);

    const save = async (patch: DingtalkConfigPatch): Promise<DingtalkConfig> => {
        setBusy(true);
        try {
            const next = await dingtalkConfigPut(patch);
            setConfig(next.config);
            return next.config;
        } finally {
            setBusy(false);
        }
    };

    if (!config) {
        return (
            <ItemGroup title={t('dingtalk.bot.title')} footer={error || undefined}>
                <Item title={t('dingtalk.bot.title')} loading={!error} showChevron={false} showDivider={false} />
            </ItemGroup>
        );
    }
    return <DingtalkBotSection config={config} busy={busy} onSave={save} />;
}
