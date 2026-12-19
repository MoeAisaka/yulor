import * as React from 'react';
import { ActivityIndicator, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Switch } from '@/components/Switch';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcColors } from '@/components/lmc/lmcColors';
import { showToast } from '@/components/lmc/Toast';
import { Modal } from '@/modal';
import { openExternalUrl } from '@/utils/openExternalUrl';
import { t } from '@/text';
import {
    commitSessionGitChanges,
    createSessionGitPr,
    draftSessionGitCommit,
    previewSessionGitPr,
    pushSessionGitBranch,
} from '@/sync/workspaceFeatures';

interface GitCommitBarProps {
    sessionId: string;
    branch?: string | null;
    stagedCount: number;
    shared: boolean;
    onRefresh: () => void;
}

export function GitCommitBar({ sessionId, branch, stagedCount, shared, onRefresh }: GitCommitBarProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [expanded, setExpanded] = React.useState(false);
    const [message, setMessage] = React.useState('');
    const [skipHooks, setSkipHooks] = React.useState(false);
    const [busy, setBusy] = React.useState(false);
    const [prDraft, setPrDraft] = React.useState<{ title: string; baseBranch: string; body: string; provider?: string } | null>(null);
    const [lastPrUrl, setLastPrUrl] = React.useState<{ url: string; fallbackOnly?: boolean } | null>(null);

    const handleDraft = React.useCallback(async () => {
        if (busy) return;
        setExpanded(true);
        setBusy(true);
        try {
            const res = await draftSessionGitCommit(sessionId);
            if (!res.ok) {
                await Modal.alert('Git', res.error || t('lmc.workspace.gitActionFailed'));
                return;
            }
            const suggested = typeof res.suggestedMessage === 'string' ? res.suggestedMessage.trim() : '';
            if (!suggested) {
                showToast(t('lmc.workspace.gitDraftEmpty'), 'info');
                return;
            }
            setMessage(suggested);
        } finally {
            setBusy(false);
        }
    }, [busy, sessionId]);

    const handleCommit = React.useCallback(async () => {
        if (busy || !message.trim()) return;
        setBusy(true);
        try {
            const res = await commitSessionGitChanges(sessionId, message.trim(), skipHooks);
            if (!res.ok) {
                await Modal.alert('Git', res.error || t('lmc.workspace.gitActionFailed'));
                return;
            }
            setMessage('');
            showToast(t('lmc.workspace.gitCommitSuccess', { id: res.commitSha || 'HEAD' }), 'info');
            onRefresh();
        } finally {
            setBusy(false);
        }
    }, [busy, message, onRefresh, sessionId, skipHooks]);

    const handlePush = React.useCallback(async () => {
        if (busy || shared) return;
        const activeBranch = branch || 'HEAD';
        const confirmed = await Modal.confirm(
            t('lmc.workspace.gitPushConfirmTitle'),
            t('lmc.workspace.gitPushConfirmBody', { branch: activeBranch }),
            { confirmText: t('lmc.workspace.gitPushButton'), cancelText: t('common.cancel') },
        );
        if (!confirmed) return;

        setBusy(true);
        try {
            let res = await pushSessionGitBranch(sessionId);
            if (!res.ok && res.requiresProtectedConfirm) {
                setBusy(false);
                const confirmedProtected = await Modal.confirm(
                    t('lmc.workspace.gitPushProtectedTitle'),
                    t('lmc.workspace.gitPushProtectedBody', { branch: activeBranch }),
                    { confirmText: t('lmc.workspace.gitPushButton'), cancelText: t('common.cancel') },
                );
                if (!confirmedProtected) return;
                setBusy(true);
                res = await pushSessionGitBranch(sessionId, { confirmProtectedBranch: true });
            }
            if (!res.ok) {
                const detail = res.nonFastForward
                    ? `${t('lmc.workspace.gitPushNonFastForward')}\n\n${res.error || ''}`.trim()
                    : (res.error || t('lmc.workspace.gitActionFailed'));
                await Modal.alert('Git', detail);
                return;
            }
            showToast(t('lmc.workspace.gitPushSuccess', { branch: res.branch || activeBranch }), 'info');
            onRefresh();
        } finally {
            setBusy(false);
        }
    }, [branch, busy, onRefresh, sessionId, shared]);

    const handleOpenPrPreview = React.useCallback(async () => {
        if (busy || shared) return;
        setExpanded(true);
        setBusy(true);
        try {
            const preview = await previewSessionGitPr(sessionId);
            if (!preview.ok) {
                await Modal.alert('Git', preview.error || t('lmc.workspace.gitActionFailed'));
                return;
            }
            setPrDraft({
                title: (preview.suggestedTitle || message.split('\n')[0] || preview.branch || '').trim(),
                baseBranch: (preview.baseBranch || 'main').trim(),
                body: preview.suggestedBody || '',
                provider: preview.provider,
            });
        } finally {
            setBusy(false);
        }
    }, [busy, message, sessionId, shared]);

    const handleCreatePr = React.useCallback(async () => {
        if (busy || shared || !prDraft) return;
        const title = prDraft.title.trim();
        if (!title) {
            await Modal.alert('Git', t('lmc.workspace.gitActionFailed'));
            return;
        }
        setBusy(true);
        try {
            const res = await createSessionGitPr(sessionId, {
                title,
                baseBranch: prDraft.baseBranch.trim() || 'main',
                body: prDraft.body,
            });
            if (!res.ok) {
                await Modal.alert('Git', res.error || t('lmc.workspace.gitActionFailed'));
                return;
            }
            setPrDraft(null);
            if (res.url) {
                setLastPrUrl({ url: res.url, fallbackOnly: res.fallbackOnly });
                showToast(
                    res.fallbackOnly ? t('lmc.workspace.gitPrFallbackToast') : t('lmc.workspace.gitPrCreatedToast'),
                    'info',
                );
                void openExternalUrl(res.url);
            }
            onRefresh();
        } finally {
            setBusy(false);
        }
    }, [busy, onRefresh, prDraft, sessionId, shared]);

    return (
        <View
            testID="git-commit-bar"
            style={{
                borderBottomWidth: 1,
                borderBottomColor: theme.colors.divider,
                backgroundColor: theme.colors.surfaceHigh,
                paddingHorizontal: 12,
                paddingVertical: 8,
                gap: 8,
            }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <Pressable
                    testID="git-commit-bar-toggle"
                    accessibilityRole="button"
                    onPress={() => setExpanded(prev => !prev)}
                    style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 6,
                        paddingHorizontal: 8,
                        paddingVertical: 4,
                        borderRadius: 8,
                    }}
                >
                    <Ionicons name={expanded ? 'chevron-down' : 'chevron-forward'} size={14} color={theme.colors.textSecondary} />
                    <Ionicons name="git-commit-outline" size={14} color={colors.brand} />
                    <Text style={{ ...Typography.default('semiBold'), fontSize: 13, color: theme.colors.text }}>
                        {t('lmc.workspace.gitDeliveryTitle')}
                    </Text>
                    <Text style={{ ...Typography.mono(), fontSize: 12, color: theme.colors.textSecondary }}>
                        {branch || 'HEAD'} · {t('lmc.workspace.gitStagedCount', { count: stagedCount })}
                    </Text>
                </Pressable>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    {busy && <ActivityIndicator size="small" color={colors.brand} />}
                    <Pressable
                        testID="git-draft-button"
                        accessibilityRole="button"
                        disabled={busy}
                        onPress={() => { void handleDraft(); }}
                        style={{
                            paddingHorizontal: 9,
                            paddingVertical: 4,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: theme.colors.divider,
                            backgroundColor: theme.colors.surface,
                            opacity: busy ? 0.5 : 1,
                        }}
                    >
                        <Text style={{ ...Typography.default('semiBold'), fontSize: 12, color: theme.colors.text }}>
                            {t('lmc.workspace.gitDraftButton')}
                        </Text>
                    </Pressable>
                    {!shared && (
                        <>
                            <Pressable
                                testID="git-push-button"
                                accessibilityRole="button"
                                disabled={busy}
                                onPress={() => { void handlePush(); }}
                                style={{
                                    paddingHorizontal: 9,
                                    paddingVertical: 4,
                                    borderRadius: 8,
                                    borderWidth: 1,
                                    borderColor: theme.colors.divider,
                                    backgroundColor: theme.colors.surface,
                                    opacity: busy ? 0.5 : 1,
                                }}
                            >
                                <Text style={{ ...Typography.default('semiBold'), fontSize: 12, color: theme.colors.text }}>
                                    {t('lmc.workspace.gitPushButton')}
                                </Text>
                            </Pressable>
                            <Pressable
                                testID="git-pr-button"
                                accessibilityRole="button"
                                disabled={busy}
                                onPress={() => { void handleOpenPrPreview(); }}
                                style={{
                                    paddingHorizontal: 9,
                                    paddingVertical: 4,
                                    borderRadius: 8,
                                    borderWidth: 1,
                                    borderColor: colors.brand,
                                    backgroundColor: `${colors.brand}16`,
                                    opacity: busy ? 0.5 : 1,
                                }}
                            >
                                <Text style={{ ...Typography.default('semiBold'), fontSize: 12, color: colors.brand }}>
                                    {t('lmc.workspace.gitPrButton')}
                                </Text>
                            </Pressable>
                        </>
                    )}
                </View>
            </View>

            {expanded && (
                <View style={{ gap: 8 }}>
                    <TextInput
                        testID="git-commit-message-input"
                        value={message}
                        onChangeText={setMessage}
                        editable={!busy}
                        multiline
                        placeholder={t('lmc.workspace.gitCommitPlaceholder')}
                        placeholderTextColor={theme.colors.textSecondary}
                        accessibilityLabel={t('lmc.workspace.gitCommitPlaceholder')}
                        style={{
                            minHeight: 42,
                            maxHeight: 110,
                            borderWidth: 1,
                            borderColor: theme.colors.divider,
                            borderRadius: 8,
                            paddingHorizontal: 10,
                            paddingVertical: 7,
                            fontSize: 13,
                            color: theme.colors.text,
                            backgroundColor: theme.colors.surface,
                            ...Typography.default(),
                        }}
                    />
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                            <Switch
                                testID="git-skip-hooks-switch"
                                value={skipHooks}
                                onValueChange={setSkipHooks}
                                disabled={busy}
                                accessibilityLabel={t('lmc.workspace.gitSkipHooks')}
                            />
                            <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                {t('lmc.workspace.gitSkipHooks')}
                            </Text>
                        </View>
                        <Pressable
                            testID="git-commit-submit-button"
                            accessibilityRole="button"
                            disabled={busy || !message.trim()}
                            onPress={() => { void handleCommit(); }}
                            style={{
                                paddingHorizontal: 12,
                                paddingVertical: 6,
                                borderRadius: 8,
                                backgroundColor: !busy && message.trim() ? colors.brand : theme.colors.divider,
                            }}
                        >
                            <Text style={{ ...Typography.default('semiBold'), fontSize: 12, color: !busy && message.trim() ? colors.onBrand : theme.colors.textSecondary }}>
                                {t('lmc.workspace.gitCommitButton')}
                            </Text>
                        </Pressable>
                    </View>

                    {prDraft && !shared && (
                        <View
                            testID="git-pr-draft-card"
                            style={{
                                borderRadius: 10,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                backgroundColor: theme.colors.surface,
                                padding: 10,
                                gap: 7,
                            }}
                        >
                            <TextInput
                                testID="git-pr-title-input"
                                value={prDraft.title}
                                onChangeText={title => setPrDraft(prev => prev ? { ...prev, title } : prev)}
                                editable={!busy}
                                placeholder={t('lmc.workspace.gitPrTitlePlaceholder')}
                                placeholderTextColor={theme.colors.textSecondary}
                                style={{
                                    minHeight: 34,
                                    borderWidth: 1,
                                    borderColor: theme.colors.divider,
                                    borderRadius: 7,
                                    paddingHorizontal: 8,
                                    fontSize: 13,
                                    color: theme.colors.text,
                                }}
                            />
                            <TextInput
                                testID="git-pr-base-input"
                                value={prDraft.baseBranch}
                                onChangeText={baseBranch => setPrDraft(prev => prev ? { ...prev, baseBranch } : prev)}
                                editable={!busy}
                                placeholder={t('lmc.workspace.gitPrBasePlaceholder')}
                                placeholderTextColor={theme.colors.textSecondary}
                                style={{
                                    minHeight: 34,
                                    borderWidth: 1,
                                    borderColor: theme.colors.divider,
                                    borderRadius: 7,
                                    paddingHorizontal: 8,
                                    fontSize: 12,
                                    color: theme.colors.text,
                                }}
                            />
                            <TextInput
                                testID="git-pr-body-input"
                                value={prDraft.body}
                                onChangeText={body => setPrDraft(prev => prev ? { ...prev, body } : prev)}
                                editable={!busy}
                                multiline
                                placeholder={t('lmc.workspace.gitPrBodyPlaceholder')}
                                placeholderTextColor={theme.colors.textSecondary}
                                style={{
                                    minHeight: 54,
                                    maxHeight: 120,
                                    borderWidth: 1,
                                    borderColor: theme.colors.divider,
                                    borderRadius: 7,
                                    paddingHorizontal: 8,
                                    paddingVertical: 6,
                                    fontSize: 12,
                                    color: theme.colors.text,
                                }}
                            />
                            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                                <Pressable
                                    accessibilityRole="button"
                                    disabled={busy}
                                    onPress={() => setPrDraft(null)}
                                    style={{ paddingHorizontal: 10, paddingVertical: 5, borderRadius: 8 }}
                                >
                                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>{t('common.cancel')}</Text>
                                </Pressable>
                                <Pressable
                                    testID="git-pr-submit-button"
                                    accessibilityRole="button"
                                    disabled={busy || !prDraft.title.trim()}
                                    onPress={() => { void handleCreatePr(); }}
                                    style={{
                                        paddingHorizontal: 12,
                                        paddingVertical: 5,
                                        borderRadius: 8,
                                        backgroundColor: !busy && prDraft.title.trim() ? colors.brand : theme.colors.divider,
                                    }}
                                >
                                    <Text style={{ ...Typography.default('semiBold'), fontSize: 12, color: !busy && prDraft.title.trim() ? colors.onBrand : theme.colors.textSecondary }}>
                                        {t('lmc.workspace.gitPrSubmitButton')}
                                    </Text>
                                </Pressable>
                            </View>
                        </View>
                    )}

                    {lastPrUrl && (
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, color: theme.colors.textSecondary }}>
                                {lastPrUrl.url}
                            </Text>
                            <Pressable
                                testID="git-pr-open-link"
                                accessibilityRole="link"
                                onPress={() => { void openExternalUrl(lastPrUrl.url); }}
                                style={{
                                    paddingHorizontal: 9,
                                    paddingVertical: 4,
                                    borderRadius: 8,
                                    borderWidth: 1,
                                    borderColor: colors.brand,
                                }}
                            >
                                <Text style={{ ...Typography.default('semiBold'), fontSize: 12, color: colors.brand }}>
                                    {t('lmc.workspace.gitPrOpenLink')}
                                </Text>
                            </Pressable>
                        </View>
                    )}
                </View>
            )}
        </View>
    );
}
