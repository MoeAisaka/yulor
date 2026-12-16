import * as React from 'react';
import { ActivityIndicator, Platform, TextInput, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { Switch } from '@/components/Switch';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { storage } from '@/sync/storage';
import { SettingsSelect, type SelectOption } from '@/components/lmc/SettingsSelect';
import {
    SettingsBadge,
    SettingsBanner,
    SettingsButton,
    SettingsRowIcon,
    useSettingsTokens,
} from './settingsPrimitives';
import {
    DEFAULT_AI_PERSONALIZATION,
    refreshMarketplaceStore,
    updateAiPersonalization,
    useAiPersonalizationStore,
    type AiPersonalizationBaseStyle,
    type AiPersonalizationLevel,
    type AiPersonalizationPatch,
} from '@/sync/apiMarketplace';

const MAX_NICKNAME_LEN = 64;
const MAX_OCCUPATION_LEN = 120;
const MAX_CUSTOM_INSTRUCTIONS_LEN = 2000;

export const AiPersonalizationPane = React.memo(function AiPersonalizationPane({
    onCloseSettings,
}: {
    onCloseSettings?: () => void;
}) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const zh = isChineseLanguage(getCurrentLanguage());
    const { loaded, loading, error, data, refresh, setData } = useAiPersonalizationStore(true);

    const [savingKey, setSavingKey] = React.useState<string | null>(null);
    const [savingProfile, setSavingProfile] = React.useState(false);
    const [savedFeedback, setSavedFeedback] = React.useState(false);
    const [hasLocalChange, setHasLocalChange] = React.useState(false);
    const [refreshingSession, setRefreshingSession] = React.useState(false);

    const personalization = data?.personalization ?? DEFAULT_AI_PERSONALIZATION;
    const memory = data?.memory ?? {
        enabled: true,
        locked: false,
        lockReason: null,
        policy: 'default_on' as const,
    };

    const [nicknameDraft, setNicknameDraft] = React.useState(personalization.nickname);
    const [occupationDraft, setOccupationDraft] = React.useState(personalization.occupation);
    const [instructionsDraft, setInstructionsDraft] = React.useState(personalization.customInstructions);

    React.useEffect(() => {
        if (!data) return;
        setNicknameDraft(data.personalization.nickname);
        setOccupationDraft(data.personalization.occupation);
        setInstructionsDraft(data.personalization.customInstructions);
    }, [data?.personalization.nickname, data?.personalization.occupation, data?.personalization.customInstructions, data?.revision]);

    const profileDirty =
        nicknameDraft.trim() !== personalization.nickname ||
        occupationDraft.trim() !== personalization.occupation ||
        instructionsDraft.trim() !== personalization.customInstructions;

    const hasCustomStyleOrProfile =
        personalization.baseStyle !== 'default' ||
        personalization.warmth !== 'default' ||
        personalization.enthusiasm !== 'default' ||
        personalization.headersAndLists !== 'default' ||
        personalization.emoji !== 'default' ||
        personalization.nickname.length > 0 ||
        personalization.occupation.length > 0 ||
        personalization.customInstructions.length > 0 ||
        profileDirty;

    const baseStyleOptions: SelectOption<AiPersonalizationBaseStyle>[] = React.useMemo(
        () => [
            {
                value: 'default',
                label: zh ? '默认' : 'Default',
                description: zh ? '预设风格和语气' : 'Preset style and tone',
            },
            {
                value: 'professional',
                label: zh ? '专业' : 'Professional',
                description: zh ? '严谨、克制、偏正式工作表达' : 'Polished, objective, and precise',
            },
            {
                value: 'friendly',
                label: zh ? '友好' : 'Friendly',
                description: zh ? '温和自然、易于沟通' : 'Warm, conversational, and approachable',
            },
            {
                value: 'candid',
                label: zh ? '坦率' : 'Candid',
                description: zh ? '直接、坦诚，直奔重点' : 'Direct, honest, and encouraging',
            },
            {
                value: 'concise',
                label: zh ? '精炼' : 'Concise',
                description: zh ? '简明扼要、少铺垫，直接给结论' : 'Brief, focused, and to the point',
            },
            {
                value: 'playful',
                label: zh ? '活泼' : 'Playful',
                description: zh ? '轻松有趣、更有表达张力' : 'Lighthearted, imaginative, and expressive',
            },
            {
                value: 'academic',
                label: zh ? '严谨学术' : 'Academic',
                description: zh ? '结构清晰、注重论证与准确性' : 'Structured, analytical, and rigorous',
            },
        ],
        [zh],
    );

    const levelOptions: SelectOption<AiPersonalizationLevel>[] = React.useMemo(
        () => [
            { value: 'default', label: zh ? '默认' : 'Default' },
            { value: 'more', label: zh ? '更多' : 'More' },
            { value: 'less', label: zh ? '更少' : 'Less' },
        ],
        [zh],
    );

    const applyPatch = React.useCallback(
        async (key: string, patch: AiPersonalizationPatch) => {
            const prev = data;
            setSavingKey(key);
            setSavedFeedback(false);
            if (prev) {
                setData({
                    ...prev,
                    memory:
                        patch.memoryEnabled !== undefined
                            ? { ...prev.memory, enabled: patch.memoryEnabled }
                            : prev.memory,
                    personalization: {
                        ...prev.personalization,
                        ...(patch.baseStyle !== undefined ? { baseStyle: patch.baseStyle } : {}),
                        ...(patch.warmth !== undefined ? { warmth: patch.warmth } : {}),
                        ...(patch.enthusiasm !== undefined ? { enthusiasm: patch.enthusiasm } : {}),
                        ...(patch.headersAndLists !== undefined ? { headersAndLists: patch.headersAndLists } : {}),
                        ...(patch.emoji !== undefined ? { emoji: patch.emoji } : {}),
                        ...(patch.nickname !== undefined ? { nickname: patch.nickname } : {}),
                        ...(patch.occupation !== undefined ? { occupation: patch.occupation } : {}),
                        ...(patch.customInstructions !== undefined
                            ? { customInstructions: patch.customInstructions }
                            : {}),
                    },
                });
            }
            try {
                const updated = await updateAiPersonalization(patch);
                setData(updated);
                setHasLocalChange(true);
                void refreshMarketplaceStore(true);
            } catch (err) {
                if (prev) setData(prev);
                Modal.alert(
                    zh ? '保存失败' : 'Save failed',
                    err instanceof Error ? err.message : String(err),
                );
            } finally {
                setSavingKey(null);
            }
        },
        [data, setData, zh],
    );

    const handleSaveProfile = React.useCallback(async () => {
        if (savingProfile || !profileDirty) return;
        setSavingProfile(true);
        setSavedFeedback(false);
        try {
            const updated = await updateAiPersonalization({
                nickname: nicknameDraft.trim(),
                occupation: occupationDraft.trim(),
                customInstructions: instructionsDraft.trim(),
            });
            setData(updated);
            setHasLocalChange(true);
            setSavedFeedback(true);
            void refreshMarketplaceStore(true);
        } catch (err) {
            Modal.alert(
                zh ? '保存失败' : 'Save failed',
                err instanceof Error ? err.message : String(err),
            );
        } finally {
            setSavingProfile(false);
        }
    }, [instructionsDraft, nicknameDraft, occupationDraft, profileDirty, savingProfile, setData, zh]);

    const handleResetDefaults = React.useCallback(async () => {
        const confirmed = await Modal.confirm(
            zh ? '恢复默认风格与指令' : 'Reset style & instructions',
            zh
                ? '将基础风格、特征偏好、称呼、角色和自定义指令重置为默认值（不会更改记忆开关）。'
                : 'Reset base style, characteristics, nickname, occupation, and custom instructions to defaults (your Memory setting will not change).',
            {
                cancelText: zh ? '取消' : 'Cancel',
                confirmText: zh ? '恢复默认' : 'Reset',
            },
        );
        if (!confirmed) return;
        await applyPatch('reset', {
            baseStyle: 'default',
            warmth: 'default',
            enthusiasm: 'default',
            headersAndLists: 'default',
            emoji: 'default',
            nickname: '',
            occupation: '',
            customInstructions: '',
        });
        setNicknameDraft('');
        setOccupationDraft('');
        setInstructionsDraft('');
    }, [applyPatch, zh]);

    const storeSnapshot = storage.getState?.();
    const activeSessionId = storeSnapshot?.currentViewingSessionId ?? null;
    const activeSession = activeSessionId ? (storeSnapshot?.sessions?.[activeSessionId] ?? null) : null;
    const activeSessionRev = activeSession?.metadata?.marketplaceSummary?.revision;
    const canRefreshCurrentSession = Boolean(
        activeSessionId && activeSession?.metadata && activeSession.active !== false,
    );
    const showRefreshCurrentBanner =
        canRefreshCurrentSession &&
        (hasLocalChange ||
            (typeof activeSessionRev === 'number' &&
                typeof data?.revision === 'number' &&
                data.revision > activeSessionRev));

    const handleRefreshCurrentSession = React.useCallback(async () => {
        if (!activeSessionId || refreshingSession) return;
        setRefreshingSession(true);
        try {
            const { formatSessionRefreshNotice, refreshSessionCli, sessionRefreshNoticeTone } = await import('@/sync/sessionConfiguration');
            const res = await refreshSessionCli(activeSessionId);
            setHasLocalChange(false);
            const [{ storage }, { showToast }] = await Promise.all([import('@/sync/storage'), import('@/components/lmc/Toast')]);
            onCloseSettings?.();
            showToast(formatSessionRefreshNotice(res?.status, { isBusy: Boolean(storage?.getState?.()?.sessions?.[activeSessionId]?.thinking) }), sessionRefreshNoticeTone(res?.status));
        } catch (err) {
            Modal.alert(
                zh ? '刷新失败' : 'Refresh Failed',
                err instanceof Error ? err.message : t('localFeatures.configFailed'),
            );
        } finally {
            setRefreshingSession(false);
        }
    }, [activeSessionId, onCloseSettings, refreshingSession, zh]);

    const memorySubtitle = memory.locked
        ? zh
            ? '当前由团队管理员策略锁定，无法自行更改。'
            : 'Locked by your team administrator policy.'
        : zh
            ? '默认开启。AI 会跨会话记住你的偏好与工作背景（每位成员拥有独立记忆空间）；关闭后将停止读取与写入记忆。'
            : 'On by default. Lets AI remember your preferences and context across sessions in an isolated personal space; turning it off stops memory lookup and capture.';

    const inputStyle = {
        borderRadius: 10,
        borderWidth: 1,
        borderColor: tokens.borderStrong,
        backgroundColor: tokens.inputBg,
        color: theme.colors.text,
        paddingHorizontal: 12,
        paddingVertical: 8,
        fontSize: 14,
        lineHeight: 20,
        ...Typography.default(),
        ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
    };

    if (!loaded && loading) {
        return (
            <View testID="ai-personalization-loading" style={{ paddingVertical: 40, alignItems: 'center', gap: 10 }}>
                <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary }}>
                    {zh ? '正在加载个性化配置…' : 'Loading personalization…'}
                </Text>
            </View>
        );
    }

    if (!loaded && error) {
        return (
            <View testID="ai-personalization-error" style={{ paddingHorizontal: 16, paddingTop: 8 }}>
                <SettingsBanner
                    tone="danger"
                    icon="alert-circle-outline"
                    title={zh ? '无法加载个性化设置' : 'Unable to load personalization'}
                    message={error}
                    action={
                        <SettingsButton
                            size="sm"
                            label={zh ? '重试' : 'Retry'}
                            onPress={() => void refresh(true)}
                        />
                    }
                />
            </View>
        );
    }

    return (
        <>
            {showRefreshCurrentBanner ? (
                <View testID="ai-personalization-refresh-banner" style={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 4 }}>
                    <SettingsBanner
                        tone="warning"
                        icon="refresh-outline"
                        title={zh ? '个性化设置已更新' : 'Personalization updated'}
                        message={
                            zh
                                ? '点击右侧按钮刷新当前会话配置，或新开会话自动生效。'
                                : 'Refresh the active session to apply now, or start a new session.'
                        }
                        action={
                            <SettingsButton
                                testID="ai-personalization-refresh-session-button"
                                size="sm"
                                variant="primary"
                                loading={refreshingSession}
                                label={zh ? '刷新会话配置' : 'Refresh Config'}
                                onPress={() => void handleRefreshCurrentSession()}
                            />
                        }
                    />
                </View>
            ) : null}

            <ItemGroup
                title={zh ? '记忆' : 'Memory'}
                footer={
                    zh
                        ? '记忆与风格对 Claude Code、Codex 与 Antigravity 三个引擎同步生效。修改后可在正在进行的会话中点击「刷新会话配置」立即应用。'
                        : 'Memory and style preferences sync across Claude Code, Codex, and Antigravity. Refresh active sessions to apply immediately.'
                }
            >
                <Item
                    title={zh ? '启用记忆' : 'Enable Memory'}
                    subtitle={memorySubtitle}
                    subtitleLines={0}
                    icon={<SettingsRowIcon name="sparkles-outline" tone={memory.enabled ? 'accent' : 'neutral'} />}
                    rightElement={
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            {memory.locked ? (
                                <SettingsBadge
                                    label={zh ? '已锁定' : 'Locked'}
                                    tone="neutral"
                                    icon="lock-closed-outline"
                                />
                            ) : null}
                            <Switch
                                testID="ai-personalization-memory-switch"
                                value={memory.enabled}
                                disabled={memory.locked || savingKey === 'memoryEnabled'}
                                onValueChange={(next) => void applyPatch('memoryEnabled', { memoryEnabled: next })}
                            />
                        </View>
                    }
                    showChevron={false}
                    showDivider={false}
                />
            </ItemGroup>

            <ItemGroup
                title={zh ? '风格和语气' : 'Style & Tone'}
                footer={
                    zh
                        ? '保持「默认」时不会向提示词注入额外风格约束，零额外上下文开销。'
                        : 'Keeping options on Default adds zero extra prompt instructions.'
                }
            >
                <Item
                    title={zh ? '基础风格和语气' : 'Base style and tone'}
                    subtitle={zh ? '设置回复的主要语气与表达方式' : 'Set the primary tone and style of replies'}
                    subtitleLines={2}
                    icon={<SettingsRowIcon name="chatbubble-ellipses-outline" tone="accent" />}
                    rightElement={
                        <SettingsSelect<AiPersonalizationBaseStyle>
                            title={zh ? '基础风格和语气' : 'Base style and tone'}
                            value={personalization.baseStyle}
                            options={baseStyleOptions}
                            onChange={(next) => void applyPatch('baseStyle', { baseStyle: next })}
                        />
                    }
                    showChevron={false}
                />
                <Item
                    title={zh ? '亲切' : 'Warm'}
                    subtitle={zh ? '调整回复的温度与亲和感' : 'Adjust how warm and approachable replies feel'}
                    icon={<SettingsRowIcon name="heart-outline" tone="neutral" />}
                    rightElement={
                        <SettingsSelect<AiPersonalizationLevel>
                            title={zh ? '亲切' : 'Warm'}
                            value={personalization.warmth}
                            options={levelOptions}
                            onChange={(next) => void applyPatch('warmth', { warmth: next })}
                        />
                    }
                    showChevron={false}
                />
                <Item
                    title={zh ? '热情' : 'Enthusiastic'}
                    subtitle={zh ? '调整回复的积极感与表达活力' : 'Adjust how upbeat and energetic replies feel'}
                    icon={<SettingsRowIcon name="sunny-outline" tone="neutral" />}
                    rightElement={
                        <SettingsSelect<AiPersonalizationLevel>
                            title={zh ? '热情' : 'Enthusiastic'}
                            value={personalization.enthusiasm}
                            options={levelOptions}
                            onChange={(next) => void applyPatch('enthusiasm', { enthusiasm: next })}
                        />
                    }
                    showChevron={false}
                />
                <Item
                    title={zh ? '标题和列表' : 'Headers & Lists'}
                    subtitle={zh ? '控制使用分级标题与要点列表的频率' : 'Control how often replies use headings and bullet lists'}
                    icon={<SettingsRowIcon name="list-outline" tone="neutral" />}
                    rightElement={
                        <SettingsSelect<AiPersonalizationLevel>
                            title={zh ? '标题和列表' : 'Headers & Lists'}
                            value={personalization.headersAndLists}
                            options={levelOptions}
                            onChange={(next) => void applyPatch('headersAndLists', { headersAndLists: next })}
                        />
                    }
                    showChevron={false}
                />
                <Item
                    title={zh ? '表情符号' : 'Emoji'}
                    subtitle={zh ? '控制回复中使用 Emoji 的频率' : 'Control how often emoji appear in replies'}
                    icon={<SettingsRowIcon name="happy-outline" tone="neutral" />}
                    rightElement={
                        <SettingsSelect<AiPersonalizationLevel>
                            title={zh ? '表情符号' : 'Emoji'}
                            value={personalization.emoji}
                            options={levelOptions}
                            onChange={(next) => void applyPatch('emoji', { emoji: next })}
                        />
                    }
                    showChevron={false}
                    showDivider={false}
                />
            </ItemGroup>

            <ItemGroup title={zh ? '自定义指令与关于你' : 'Custom Instructions & About You'}>
                <View style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 12 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                        <View style={{ flexGrow: 1, flexBasis: 200, gap: 6 }}>
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {zh ? '怎么称呼你' : 'Nickname'}
                            </Text>
                            <TextInput
                                testID="ai-personalization-nickname-input"
                                value={nicknameDraft}
                                onChangeText={(v) => {
                                    setNicknameDraft(v.slice(0, MAX_NICKNAME_LEN));
                                    setSavedFeedback(false);
                                }}
                                placeholder={zh ? '例如：小宇 / Alex' : 'e.g. Alex'}
                                placeholderTextColor={theme.colors.textSecondary}
                                maxLength={MAX_NICKNAME_LEN}
                                style={inputStyle}
                            />
                        </View>
                        <View style={{ flexGrow: 1, flexBasis: 220, gap: 6 }}>
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {zh ? '你的角色或工作领域' : 'Occupation / Role'}
                            </Text>
                            <TextInput
                                testID="ai-personalization-occupation-input"
                                value={occupationDraft}
                                onChangeText={(v) => {
                                    setOccupationDraft(v.slice(0, MAX_OCCUPATION_LEN));
                                    setSavedFeedback(false);
                                }}
                                placeholder={zh ? '例如：产品经理 / 前端工程师' : 'e.g. Product Manager, Frontend Engineer'}
                                placeholderTextColor={theme.colors.textSecondary}
                                maxLength={MAX_OCCUPATION_LEN}
                                style={inputStyle}
                            />
                        </View>
                    </View>

                    <View style={{ gap: 6 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
                            <Text style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                {zh ? '自定义指令' : 'Custom instructions'}
                            </Text>
                            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.mono() }}>
                                {instructionsDraft.length} / {MAX_CUSTOM_INSTRUCTIONS_LEN}
                            </Text>
                        </View>
                        <TextInput
                            testID="ai-personalization-instructions-input"
                            value={instructionsDraft}
                            onChangeText={(v) => {
                                setInstructionsDraft(v.slice(0, MAX_CUSTOM_INSTRUCTIONS_LEN));
                                setSavedFeedback(false);
                            }}
                            placeholder={
                                zh
                                    ? '补充你偏好的行为、输出格式或习惯，例如：优先给结论、代码变更说明影响范围、减少客套话…'
                                    : 'Add preferred behaviors, output formats, or habits, e.g. lead with conclusions, note impact scope for code edits…'
                            }
                            placeholderTextColor={theme.colors.textSecondary}
                            multiline
                            textAlignVertical="top"
                            maxLength={MAX_CUSTOM_INSTRUCTIONS_LEN}
                            style={[inputStyle, { minHeight: 108, paddingTop: 10 }]}
                        />
                    </View>

                    <View
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            flexWrap: 'wrap',
                            gap: 10,
                            paddingTop: 2,
                        }}
                    >
                        <Text style={{ fontSize: 12, lineHeight: 16, color: savedFeedback ? tokens.tones.success.fg : theme.colors.textSecondary }}>
                            {savedFeedback
                                ? zh
                                    ? '已保存'
                                    : 'Saved'
                                : profileDirty
                                    ? zh
                                        ? '有未保存的修改'
                                        : 'Unsaved changes'
                                    : zh
                                        ? '仅对你自己的会话生效'
                                        : 'Applies only to your sessions'}
                        </Text>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <SettingsButton
                                testID="ai-personalization-reset-button"
                                size="sm"
                                variant="ghost"
                                disabled={!hasCustomStyleOrProfile || savingKey === 'reset' || savingProfile}
                                label={zh ? '恢复默认' : 'Reset defaults'}
                                onPress={() => void handleResetDefaults()}
                            />
                            <SettingsButton
                                testID="ai-personalization-save-button"
                                size="sm"
                                variant="primary"
                                loading={savingProfile}
                                disabled={!profileDirty || savingProfile}
                                label={zh ? '保存' : 'Save'}
                                onPress={() => void handleSaveProfile()}
                            />
                        </View>
                    </View>
                </View>
            </ItemGroup>
        </>
    );
});
