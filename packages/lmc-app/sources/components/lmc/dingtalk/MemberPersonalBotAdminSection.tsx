import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Switch } from '@/components/Switch';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { SettingsBadge, SettingsBanner, SettingsButton, SettingsCard, useSettingsTokens } from '@/components/lmc/settings/settingsPrimitives';
import {
    adminPersonalBotGet,
    adminPersonalBotGroupsPut,
    adminPersonalBotReconnect,
    type DingtalkBotStatus,
    type PersonalDingtalkBotGroupsPatch,
    type PersonalDingtalkBotView,
} from '@/sync/apiDingtalk';
import { t } from '@/text';
import { addPersonalBotGroup, PERSONAL_BOT_GROUP_LIMIT } from './personalBotForm';
import { blockedGroupSummary, personalBotStateBadge } from './personalBotStatus';

/**
 * Admin-only, inside a member's page: which groups that member's personal robot may
 * answer in. The member cannot change any of this; blocked groups are one press away
 * from being allowed.
 */
export function MemberPersonalBotAdminSection({ accountId, disabled }: { accountId: string; disabled?: boolean }) {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const [config, setConfig] = React.useState<PersonalDingtalkBotView | null>(null);
    const [status, setStatus] = React.useState<DingtalkBotStatus | null>(null);
    const [loaded, setLoaded] = React.useState(false);
    const [busy, setBusy] = React.useState(false);
    const [reconnecting, setReconnecting] = React.useState(false);
    const [groupId, setGroupId] = React.useState('');
    const [error, setError] = React.useState('');

    const load = React.useCallback(async () => {
        try {
            const res = await adminPersonalBotGet(accountId);
            setConfig(res.config);
            setStatus(res.status ?? null);
            setError('');
        } catch (e) {
            setConfig(null);
            setError(e instanceof Error ? e.message : t('orgAccess.personalBot.loadFailed'));
        } finally {
            setLoaded(true);
        }
    }, [accountId]);
    React.useEffect(() => {
        setLoaded(false);
        setConfig(null);
        setStatus(null);
        void load();
    }, [load]);

    const saveGroups = async (patch: PersonalDingtalkBotGroupsPatch): Promise<boolean> => {
        setBusy(true);
        setError('');
        try {
            setConfig((await adminPersonalBotGroupsPut(accountId, patch)).config);
            void import('../Toast').then((m) => m.showToast(t('orgAccess.personalBot.groupsSaved'), 'info')).catch(() => {});
            return true;
        } catch (e) {
            setError(e instanceof Error ? e.message : t('lmc.sharing.actionFailed'));
            return false;
        } finally {
            setBusy(false);
        }
    };

    const reconnect = async () => {
        setReconnecting(true);
        setError('');
        try {
            setStatus((await adminPersonalBotReconnect(accountId)).status);
        } catch (e) {
            setError(e instanceof Error ? e.message : t('lmc.sharing.actionFailed'));
        } finally {
            setReconnecting(false);
        }
    };

    const groups = config?.allowedGroupIds ?? [];
    const addGroup = async () => {
        if (!groupId.trim()) return;
        const result = addPersonalBotGroup(groups, groupId);
        if ('problem' in result) {
            setError(result.problem === 'invalid' ? t('dingtalk.bot.groupInvalid')
                : result.problem === 'duplicate' ? t('dingtalk.bot.groupDuplicate')
                    : t('dingtalk.bot.groupLimit', { max: PERSONAL_BOT_GROUP_LIMIT }));
            return;
        }
        if (await saveGroups({ allowedGroupIds: result.groups })) setGroupId('');
    };
    /** One press: turns group chats on and adds the blocked group. */
    const approve = (id: string) => {
        if (!groups.includes(id) && groups.length >= PERSONAL_BOT_GROUP_LIMIT) {
            setError(t('dingtalk.bot.groupLimit', { max: PERSONAL_BOT_GROUP_LIMIT }));
            return;
        }
        void saveGroups({ allowGroup: true, allowedGroupIds: groups.includes(id) ? groups : [...groups, id] });
    };

    const locked = disabled || busy;
    const heading = { fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') };
    const note = { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary };
    const badge = status ? personalBotStateBadge(status.state) : null;
    const blocked = (status?.recentBlockedGroups ?? []).filter((entry) => !config?.allowGroup || !groups.includes(entry.conversationId));
    const configured = Boolean(config?.appKey && config.appSecret?.configured);

    return (
        <SettingsCard testID={`member-personal-bot-${accountId}`} style={{ gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <Ionicons name="shield-checkmark-outline" size={15} color={tokens.accentInk} />
                <Text style={{ ...heading, flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 }}>{t('orgAccess.personalBot.adminTitle')}</Text>
                {badge && configured ? <SettingsBadge testID={`member-personal-bot-state-${accountId}`} label={badge.label} tone={badge.tone} /> : null}
                {config?.active ? (
                    <SettingsButton
                        testID={`member-personal-bot-reconnect-${accountId}`}
                        size="sm"
                        icon="git-network-outline"
                        label={t('dingtalk.bot.reconnect')}
                        loading={reconnecting}
                        disabled={locked || reconnecting}
                        onPress={() => void reconnect()}
                    />
                ) : null}
            </View>
            <Text style={note}>{t('orgAccess.personalBot.adminHint')}</Text>

            {error ? <SettingsBanner testID={`member-personal-bot-error-${accountId}`} tone="danger" icon="alert-circle-outline" message={error} /> : null}

            {!loaded ? (
                <Text style={note}>{t('common.loading')}</Text>
            ) : !config ? (
                <SettingsButton size="sm" icon="refresh-outline" label={t('common.retry')} onPress={() => void load()} />
            ) : (
                <>
                    {!configured ? <Text style={note}>{t('orgAccess.personalBot.adminNotConfigured')}</Text> : null}
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <Text style={heading}>{t('orgAccess.personalBot.allowGroup')}</Text>
                            <Text style={note}>{t('orgAccess.personalBot.allowGroupHint')}</Text>
                        </View>
                        <Switch
                            testID={`member-personal-bot-allow-group-${accountId}`}
                            value={config.allowGroup === true}
                            disabled={locked}
                            accessibilityLabel={t('orgAccess.personalBot.allowGroup')}
                            onValueChange={(value: boolean) => void saveGroups({ allowGroup: value })}
                        />
                    </View>

                    <View style={{ gap: 8 }}>
                        <Text style={heading}>{t('dingtalk.bot.allowedGroups')}</Text>
                        {groups.length > 0 ? (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {groups.map((id) => (
                                    <View
                                        key={id}
                                        testID={`member-personal-bot-group-${id}`}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 6,
                                            maxWidth: '100%',
                                            paddingLeft: 10,
                                            paddingRight: 4,
                                            paddingVertical: 4,
                                            borderRadius: tokens.radius.control,
                                            borderWidth: 1,
                                            borderColor: tokens.border,
                                            backgroundColor: tokens.cardElevatedBg,
                                        }}
                                    >
                                        <Text selectable style={{ ...note, flexShrink: 1, minWidth: 0, color: theme.colors.text }}>{id}</Text>
                                        <Pressable
                                            testID={`member-personal-bot-group-remove-${id}`}
                                            accessibilityRole="button"
                                            accessibilityLabel={t('dingtalk.bot.removeGroup', { id })}
                                            disabled={locked}
                                            hitSlop={10}
                                            onPress={() => void saveGroups({ allowedGroupIds: groups.filter((entry) => entry !== id) })}
                                            style={({ pressed }) => ({ width: 24, height: 24, alignItems: 'center', justifyContent: 'center', borderRadius: 6, flexShrink: 0, opacity: locked ? 0.4 : pressed ? 0.6 : 1 })}
                                        >
                                            <Ionicons name="close" size={14} color={theme.colors.textSecondary} />
                                        </Pressable>
                                    </View>
                                ))}
                            </View>
                        ) : null}
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <TextInput
                                testID={`member-personal-bot-group-input-${accountId}`}
                                accessibilityLabel={t('dingtalk.bot.groupIdPlaceholder')}
                                value={groupId}
                                onChangeText={(value) => { setGroupId(value); setError(''); }}
                                onSubmitEditing={() => void addGroup()}
                                editable={!locked}
                                autoCapitalize="none"
                                autoCorrect={false}
                                maxLength={160}
                                placeholder={t('dingtalk.bot.groupIdPlaceholder')}
                                placeholderTextColor={theme.colors.textSecondary}
                                style={{
                                    flex: 1,
                                    minWidth: 0,
                                    height: 34,
                                    paddingHorizontal: 10,
                                    borderRadius: tokens.radius.control,
                                    borderWidth: 1,
                                    borderColor: tokens.borderStrong,
                                    backgroundColor: tokens.inputBg,
                                    color: theme.colors.text,
                                    fontSize: 13,
                                }}
                            />
                            <SettingsButton
                                testID={`member-personal-bot-group-add-${accountId}`}
                                size="sm"
                                icon="add"
                                label={t('dingtalk.bot.addGroup')}
                                disabled={locked || !groupId.trim()}
                                onPress={() => void addGroup()}
                            />
                        </View>
                    </View>

                    {blocked.length > 0 ? (
                        <View testID={`member-personal-bot-blocked-${accountId}`} style={{ gap: 8 }}>
                            <View style={{ gap: 2 }}>
                                <Text style={heading}>{t('dingtalk.bot.blocked')}</Text>
                                {!config.allowGroup ? <Text style={note}>{t('dingtalk.bot.blockedEnablesGroups')}</Text> : null}
                            </View>
                            {blocked.map((entry) => (
                                <View key={entry.conversationId} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                                        <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.text }}>{entry.title || entry.conversationId}</Text>
                                        <Text style={note}>{blockedGroupSummary(entry)}</Text>
                                    </View>
                                    <SettingsButton
                                        testID={`member-personal-bot-approve-${entry.conversationId}`}
                                        size="sm"
                                        icon="checkmark"
                                        label={t('dingtalk.bot.approve')}
                                        disabled={locked}
                                        onPress={() => approve(entry.conversationId)}
                                    />
                                </View>
                            ))}
                        </View>
                    ) : null}
                </>
            )}
        </SettingsCard>
    );
}
