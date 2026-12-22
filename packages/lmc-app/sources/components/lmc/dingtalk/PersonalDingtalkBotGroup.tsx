import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { Switch } from '@/components/Switch';
import { Text } from '@/components/StyledText';
import { uiSettingsFont } from '@/components/ui/tokens';
import {
    SettingsBadge,
    SettingsBanner,
    SettingsButton,
    SettingsCard,
    SettingsRowIcon,
    SettingsSegmentedControl,
    useSettingsTokens,
} from '@/components/lmc/settings/settingsPrimitives';
import {
    personalBotConfigGet,
    personalBotConfigPut,
    personalBotReconnect,
    personalBotStatus,
    type DingtalkBotEffort,
    type DingtalkBotEngine,
    type DingtalkBotStatus,
    type PersonalDingtalkBotView,
} from '@/sync/apiDingtalk';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { DEFAULT_CARD_CONTENT_KEY } from './dingtalkBotForm';
import { Field, useFieldInputStyle } from './DingtalkField';
import {
    buildPersonalBotPatch,
    canUsePersonalBot,
    PERSONAL_BOT_NUMBER_LIMITS,
    personalBotFormFromConfig,
    summarizePersonalBotGroups,
    type PersonalBotForm,
    type PersonalBotFormField,
    type PersonalBotNumberField,
} from './personalBotForm';
import { personalBotStateBadge } from './personalBotStatus';
import { useDingtalkMe } from './useDingtalkMe';
import { DingtalkBotModelPicker, isOtherEngineModel, useBotModelGroups } from './DingtalkBotModelPicker';
import { effortDisplayName } from '@/components/modelModeOptions';
import { SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { botCardSummary, botRouteSummary, BotSummaryRow } from './BotSummaryRow';
import { GroupChips } from './GroupChips';

type Feedback = { tone: 'danger' | 'success'; text: string };

/**
 * A member's own DingTalk robot, in personal settings. Shown only to accounts an
 * administrator allowed (and to administrators). The member owns the app credentials
 * and reply settings; which groups the robot may answer in is shown read-only,
 * because only an administrator decides that.
 */
export function PersonalDingtalkBotGroup({ enabled, role }: { enabled: boolean; role: string | null | undefined }) {
    const tokens = useSettingsTokens();
    const input = useFieldInputStyle();
    const modelGroups = useBotModelGroups();
    const me = useDingtalkMe(enabled);
    const allowed = enabled && canUsePersonalBot(me, role);
    const [config, setConfig] = React.useState<PersonalDingtalkBotView | null>(null);
    const [status, setStatus] = React.useState<DingtalkBotStatus | null>(null);
    const [form, setForm] = React.useState<PersonalBotForm | null>(null);
    const [invalid, setInvalid] = React.useState<PersonalBotFormField[]>([]);
    const [busy, setBusy] = React.useState(false);
    const [checking, setChecking] = React.useState<'refresh' | 'reconnect' | null>(null);
    const [robotError, setRobotError] = React.useState('');
    const [feedback, setFeedback] = React.useState<Feedback | null>(null);
    const [hidden, setHidden] = React.useState(false);
    // Open while there are no credentials to fill in; decided once, so saving them does not close it.
    const [formOpen, setFormOpen] = React.useState(false);

    const readStatus = React.useCallback(async (request: () => Promise<{ status: DingtalkBotStatus }>) => {
        setStatus((await request()).status ?? null);
    }, []);

    React.useEffect(() => {
        if (!allowed) return;
        let alive = true;
        void personalBotConfigGet()
            .then((res) => {
                if (!alive) return;
                setConfig(res.config);
                setForm(personalBotFormFromConfig(res.config));
                setFormOpen(!(res.config.appKey && res.config.appSecret.configured));
                if (res.config.active) void personalBotStatus().then((s) => { if (alive) setStatus(s.status ?? null); }).catch(() => {});
            })
            // Servers without personal robots (404) and accounts without the permission (403) show nothing.
            .catch(() => { if (alive) setHidden(true); });
        return () => { alive = false; };
    }, [allowed]);

    if (!allowed || hidden || !config || !form) return null;

    const apply = (next: PersonalDingtalkBotView) => {
        setConfig(next);
        setForm(personalBotFormFromConfig(next));
        if (next.active) void readStatus(personalBotStatus).catch(() => {});
        else setStatus(null);
    };

    const toggle = async (value: boolean) => {
        setBusy(true);
        setRobotError('');
        try {
            apply((await personalBotConfigPut({ enabled: value })).config);
        } catch (e) {
            setRobotError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const runCheck = async (kind: 'refresh' | 'reconnect') => {
        setChecking(kind);
        setRobotError('');
        try {
            await readStatus(kind === 'refresh' ? personalBotStatus : personalBotReconnect);
        } catch (e) {
            setRobotError((e as Error).message);
        } finally {
            setChecking(null);
        }
    };

    const saveForm = async () => {
        const result = buildPersonalBotPatch(form);
        if ('invalid' in result) {
            setInvalid(result.invalid);
            setFeedback({ tone: 'danger', text: t('dingtalk.bot.fixFields') });
            return;
        }
        setInvalid([]);
        setBusy(true);
        setFeedback(null);
        try {
            apply((await personalBotConfigPut(result.patch)).config);
            setFeedback({ tone: 'success', text: t('dingtalk.admin.saved') });
        } catch (e) {
            setFeedback({ tone: 'danger', text: (e as Error).message });
        } finally {
            setBusy(false);
        }
    };

    const set = <K extends PersonalBotFormField>(field: K) => (value: PersonalBotForm[K]) => {
        setForm((prev) => (prev ? { ...prev, [field]: value } : prev));
        setInvalid((prev) => prev.filter((name) => name !== field));
        setFeedback(null);
    };

    const note = { ...uiSettingsFont.meta, color: tokens.theme.colors.textSecondary };
    const credentialsReady = Boolean(config.appKey && config.appSecret.configured);
    const badge = status ? personalBotStateBadge(status.state) : null;
    const groupState = summarizePersonalBotGroups(config);
    const groupText = groupState.kind === 'off' ? t('orgAccess.personalBot.groupsOff')
        : groupState.kind === 'empty' ? t('orgAccess.personalBot.groupsOnEmpty')
            : t('orgAccess.personalBot.groupsOn', { count: groupState.count });

    const textField = (field: 'appKey' | 'corpId' | 'cardTemplateId' | 'cardContentKey' | 'controlCardTemplateId', label: string, maxLength: number, placeholder?: string) => (
        <TextInput
            testID={`personal-bot-${field}`}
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
    const numberField = (field: PersonalBotNumberField, label: string) => {
        const { min, max, fallback } = PERSONAL_BOT_NUMBER_LIMITS[field];
        return (
            <Field
                label={label}
                hint={t('dingtalk.bot.range', { min, max, value: fallback })}
                error={invalid.includes(field) ? t('dingtalk.bot.invalidRange', { min, max }) : undefined}
                style={{ flexGrow: 1, flexShrink: 1, flexBasis: 170, minWidth: 0 }}
            >
                <TextInput
                    testID={`personal-bot-${field}`}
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
        <ItemGroup title={t('orgAccess.personalBot.title')} footer={robotError || undefined}>
            <Item
                title={t('orgAccess.personalBot.enable')}
                subtitle={credentialsReady ? t('orgAccess.personalBot.enableHint') : t('orgAccess.personalBot.needsCredentials')}
                subtitleLines={0}
                icon={<SettingsRowIcon name="hardware-chip-outline" tone={config.active ? 'success' : 'neutral'} />}
                rightElement={<Switch
                    testID="personal-bot-enable"
                    value={config.enabled}
                    disabled={busy || (!credentialsReady && !config.enabled)}
                    accessibilityLabel={t('orgAccess.personalBot.enable')}
                    onValueChange={(value: boolean) => void toggle(value)}
                />}
                showChevron={false}
            />
            {config.active && (
                <View testID="personal-bot-status" style={{ paddingHorizontal: 12, paddingVertical: 10, gap: 10 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        {badge && <SettingsBadge testID="personal-bot-state" label={badge.label} tone={badge.tone} />}
                        <Text style={{ ...note, flexGrow: 1, flexShrink: 1, flexBasis: 120, minWidth: 0 }}>
                            {status ? t('dingtalk.bot.activeTurns', { n: status.activeTurns, max: status.maxConcurrent }) : t('dingtalk.bot.statusUnavailable')}
                        </Text>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            <SettingsButton
                                testID="personal-bot-refresh"
                                size="sm"
                                variant="ghost"
                                icon="refresh-outline"
                                label={t('dingtalk.bot.refresh')}
                                loading={checking === 'refresh'}
                                disabled={checking !== null}
                                onPress={() => void runCheck('refresh')}
                            />
                            <SettingsButton
                                testID="personal-bot-reconnect"
                                size="sm"
                                icon="git-network-outline"
                                label={t('dingtalk.bot.reconnect')}
                                loading={checking === 'reconnect'}
                                disabled={busy || checking !== null}
                                onPress={() => void runCheck('reconnect')}
                            />
                        </View>
                    </View>
                    {status?.state === 'error' && status.lastError ? (
                        <SettingsBanner testID="personal-bot-last-error" tone="danger" icon="alert-circle-outline" message={status.lastError} />
                    ) : null}
                </View>
            )}
            <Item
                title={t('orgAccess.personalBot.groupsTitle')}
                subtitle={groupText}
                subtitleLines={0}
                icon={<SettingsRowIcon name="people-outline" tone={groupState.kind === 'on' ? 'warning' : 'neutral'} />}
                rightElement={<SettingsBadge testID="personal-bot-groups-readonly" label={t('orgAccess.personalBot.groupsManagedByAdmin')} tone="neutral" icon="lock-closed" />}
                showChevron={false}
            />
            {config.allowGroup && (config.allowedGroupIds?.length ?? 0) > 0 && (
                <View testID="personal-bot-groups" style={{ paddingHorizontal: 16, paddingVertical: 10 }}>
                    <GroupChips ids={config.allowedGroupIds} names={config.allowedGroupNames} testIDPrefix="personal-bot" />
                </View>
            )}
            <BotSummaryRow
                testID="personal-bot-settings-toggle"
                title={isChineseLanguage(getCurrentLanguage()) ? '凭据、回复与限制' : 'Credentials, replies and limits'}
                summary={[
                    botRouteSummary({ engine: config.defaultEngine, model: config.defaultModel, effort: config.defaultEffort }, modelGroups),
                    botCardSummary(config.cardTemplateId),
                ].join(' · ')}
                expanded={formOpen}
                onToggle={() => setFormOpen((open) => !open)}
                showDivider={formOpen}
            />
            <SmoothCollapsible expanded={formOpen} unmountWhenCollapsed>
            <View style={{ padding: 16 }}>
                <SettingsCard style={{ gap: 14 }}>
                    <Text style={{ ...uiSettingsFont.section, color: tokens.theme.colors.textSecondary }}>{t('orgAccess.personalBot.credentials')}</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
                        <Field label={t('dingtalk.admin.clientId')} style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0 }}>
                            {textField('appKey', t('dingtalk.admin.clientId'), 128, 'dingxxxxxxxx')}
                        </Field>
                        <Field label={t('dingtalk.admin.corpId')} style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0 }}>
                            {textField('corpId', t('dingtalk.admin.corpId'), 64, 'dingxxxxxxxx')}
                        </Field>
                    </View>
                    <Field label={t('dingtalk.admin.appSecret')} hint={t('orgAccess.personalBot.secretWriteOnly')}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <TextInput
                                testID="personal-bot-appSecret"
                                accessibilityLabel={t('dingtalk.admin.appSecret')}
                                value={form.appSecret}
                                onChangeText={set('appSecret')}
                                secureTextEntry
                                autoComplete="off"
                                autoCapitalize="none"
                                autoCorrect={false}
                                maxLength={256}
                                placeholder={config.appSecret.configured ? t('dingtalk.admin.secretKeep') : t('dingtalk.admin.secretMissing')}
                                placeholderTextColor={tokens.theme.colors.textSecondary}
                                style={[input, { flex: 1, minWidth: 180, width: undefined }]}
                            />
                            <SettingsBadge
                                label={config.appSecret.configured ? t('dingtalk.account.statusBound') : t('dingtalk.admin.secretMissing')}
                                tone={config.appSecret.configured ? 'success' : 'warning'}
                                icon={config.appSecret.configured ? 'lock-closed' : 'alert-circle-outline'}
                            />
                        </View>
                    </Field>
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
                            testIDPrefix="personal-bot-engine"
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
                            testIDPrefix="personal-bot"
                            engine={form.engine}
                            model={form.model}
                            groups={modelGroups}
                            disabled={busy}
                            onChange={set('model')}
                        />
                    </Field>
                    <Field label={t('dingtalk.bot.effort')}>
                        <SettingsSegmentedControl<DingtalkBotEffort | 'auto'>
                            testIDPrefix="personal-bot-effort"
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
                        {numberField('sessionTtlHours', t('orgAccess.personalBot.sessionTtl'))}
                    </View>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'flex-end', gap: 12 }}>
                        {feedback && (
                            <Text
                                testID="personal-bot-form-feedback"
                                accessibilityLiveRegion="polite"
                                style={{ ...uiSettingsFont.meta, flexShrink: 1, minWidth: 0, color: tokens.tones[feedback.tone].fg }}
                            >
                                {feedback.text}
                            </Text>
                        )}
                        <SettingsButton
                            testID="personal-bot-save"
                            label={t('orgAccess.personalBot.saveSettings')}
                            icon="save-outline"
                            variant="primary"
                            loading={busy}
                            disabled={busy}
                            onPress={() => void saveForm()}
                        />
                    </View>
                </SettingsCard>
            </View>
            </SmoothCollapsible>
        </ItemGroup>
    );
}
