import { stripInlineComposerPrediction } from 'lmc-wire';
import * as React from 'react';
import { ActivityIndicator, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useRouter } from 'expo-router';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import { lmcColors } from '@/components/lmc/lmcColors';
import { showToast } from '@/components/lmc/Toast';
import { Modal } from '@/modal';
import { machineSpawnNewSession } from '@/sync/ops';
import { storage, useSessionMessages } from '@/sync/storage';
import { sync } from '@/sync/sync';
import type { Message } from '@/sync/typesMessage';
import { t } from '@/text';
import {
    buildIndependentReviewPrompt,
    formatCrossModelFindingsForFix,
    parseCrossModelReviewFindingsWithStatus,
    pickHeterogeneousReviewAgent,
    type CrossModelReviewFinding,
    type CrossModelReviewParseError,
    type ReviewEngineChoice,
} from './diffReview';

const SEVERITIES: readonly ('ALL' | CrossModelReviewFinding['severity'])[] = ['ALL', 'P0', 'P1', 'P2', 'P3'];
const ENGINE_CHOICES: readonly ReviewEngineChoice[] = ['codex', 'claude', 'agy'];

function extractLatestAssistantText(messages: readonly Message[]): string {
    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        if (msg?.kind === 'agent-text' && typeof msg.text === 'string' && msg.text.trim()) {
            const cleaned = stripInlineComposerPrediction(msg.text);
            if (cleaned.trim()) return cleaned;
        }
    }
    return '';
}

function severityColor(sev: CrossModelReviewFinding['severity']): string {
    if (sev === 'P0') return '#DC2626';
    if (sev === 'P1') return '#EA580C';
    if (sev === 'P2') return '#D97706';
    return '#2563EB';
}

function parseErrorText(error: CrossModelReviewParseError | null): string | null {
    if (!error) return null;
    if (error === 'too_large') return t('lmc.workspace.crossReviewParseErrorTooLarge');
    if (error === 'empty_findings') return t('lmc.workspace.crossReviewNoIssues');
    if (error === 'invalid_json') return t('lmc.workspace.crossReviewParseErrorInvalid');
    return t('lmc.workspace.crossReviewParseErrorNoJson');
}

interface CrossModelReviewBarProps {
    sessionId: string;
    branch?: string | null;
    findings: readonly CrossModelReviewFinding[];
    selectedIds: ReadonlySet<string>;
    onFindingsChange: (findings: CrossModelReviewFinding[]) => void;
    onToggleFinding: (id: string) => void;
    onSend: (text: string) => void;
}

/**
 * Independent read-only cross-model review bar:
 * - Spawns a separate side-chat review session in `plan` (read-only) mode on a heterogeneous engine
 *   distinct from the current coding session.
 * - Parses structured JSON findings (plain, fenced ```json```, or prose-embedded) with explicit
 *   error reporting, severity filtering, inline diff annotations, and safe `<code-review-findings>`
 *   reference-only injection back into the coding session.
 */
export function CrossModelReviewBar({
    sessionId,
    branch,
    findings,
    selectedIds,
    onFindingsChange,
    onToggleFinding,
    onSend,
}: CrossModelReviewBarProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const router = useRouter();
    const currentSession = storage.getState().sessions[sessionId];
    const currentFlavor = currentSession?.metadata?.flavor ?? null;

    const [expanded, setExpanded] = React.useState(false);
    const [reviewEngine, setReviewEngine] = React.useState<ReviewEngineChoice>(() => pickHeterogeneousReviewAgent(currentFlavor));
    const [launching, setLaunching] = React.useState(false);
    const [reviewSessionId, setReviewSessionId] = React.useState<string | null>(null);
    const [raw, setRaw] = React.useState('');
    const [parseError, setParseError] = React.useState<CrossModelReviewParseError | null>(null);
    const [severityFilter, setSeverityFilter] = React.useState<'ALL' | CrossModelReviewFinding['severity']>('ALL');

    const { messages: reviewMessages } = useSessionMessages(reviewSessionId ?? '');
    const latestReplyText = React.useMemo(
        () => (reviewSessionId ? extractLatestAssistantText(reviewMessages) : ''),
        [reviewMessages, reviewSessionId],
    );

    const applyParsedText = React.useCallback((inputText: string) => {
        const result = parseCrossModelReviewFindingsWithStatus(inputText);
        setParseError(result.error);
        onFindingsChange(result.findings);
    }, [onFindingsChange]);

    const handleLaunchIndependentReview = React.useCallback(async () => {
        if (launching) return;
        setExpanded(true);
        const session = storage.getState().sessions[sessionId];
        const machineId = session?.metadata?.machineId;
        const directory = session?.metadata?.path;
        if (!machineId || !directory) {
            showToast(t('lmc.workspace.crossReviewUnavailable'), 'info');
            return;
        }
        setLaunching(true);
        try {
            const spawned = await machineSpawnNewSession({
                machineId,
                directory,
                agent: reviewEngine,
                permissionMode: 'plan',
                isSideChat: true,
                parentSessionId: sessionId,
                title: `${t('lmc.workspace.crossReviewTitle')} (${reviewEngine})`,
            });
            if (spawned.type !== 'success') {
                await Modal.alert(
                    t('lmc.workspace.crossReviewTitle'),
                    spawned.type === 'error' ? spawned.errorMessage : t('lmc.workspace.crossReviewUnavailable'),
                );
                return;
            }
            setReviewSessionId(spawned.sessionId);
            await sync.sendMessage(spawned.sessionId, buildIndependentReviewPrompt(branch));
            showToast(t('lmc.workspace.crossReviewStartedToast', { engine: reviewEngine }), 'info');
        } catch (err) {
            await Modal.alert(
                t('lmc.workspace.crossReviewTitle'),
                err instanceof Error ? err.message : t('common.error'),
            );
        } finally {
            setLaunching(false);
        }
    }, [branch, launching, reviewEngine, sessionId]);

    const handleImportFromReviewSession = React.useCallback(() => {
        if (!latestReplyText) {
            setParseError('no_json');
            return;
        }
        setRaw(latestReplyText);
        applyParsedText(latestReplyText);
    }, [applyParsedText, latestReplyText]);

    const visibleFindings = React.useMemo(
        () => (severityFilter === 'ALL' ? findings : findings.filter(f => f.severity === severityFilter)),
        [findings, severityFilter],
    );
    const selectedFindings = React.useMemo(
        () => findings.filter(f => selectedIds.has(f.id)),
        [findings, selectedIds],
    );
    const errorMessage = parseErrorText(parseError);

    return (
        <View
            testID="cross-model-review-bar"
            style={{
                borderBottomWidth: 1,
                borderBottomColor: theme.colors.divider,
                backgroundColor: theme.colors.surface,
                paddingHorizontal: 12,
                paddingVertical: 7,
                gap: 8,
            }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <Pressable
                    testID="cross-review-toggle"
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
                    <Ionicons name="shield-checkmark-outline" size={14} color={colors.brand} />
                    <Text style={{ ...Typography.default('semiBold'), fontSize: 13, color: theme.colors.text }}>
                        {t('lmc.workspace.crossReviewTitle')}
                    </Text>
                    {findings.length > 0 && (
                        <Text style={{ ...Typography.mono('semiBold'), fontSize: 11, color: colors.brand }}>
                            · {t('lmc.workspace.crossReviewCountBadge', { count: findings.length })}
                        </Text>
                    )}
                </Pressable>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    {launching && <ActivityIndicator size="small" color={colors.brand} />}
                    <Pressable
                        testID="cross-review-launch-button"
                        accessibilityRole="button"
                        disabled={launching}
                        onPress={() => { void handleLaunchIndependentReview(); }}
                        style={{
                            paddingHorizontal: 9,
                            paddingVertical: 4,
                            borderRadius: 8,
                            borderWidth: 1,
                            borderColor: colors.brand,
                            backgroundColor: `${colors.brand}14`,
                            opacity: launching ? 0.55 : 1,
                        }}
                    >
                        <Text style={{ ...Typography.default('semiBold'), fontSize: 12, color: colors.brand }}>
                            {launching ? t('lmc.workspace.crossReviewRunning') : `${t('lmc.workspace.crossReviewLaunch')} (${reviewEngine})`}
                        </Text>
                    </Pressable>
                </View>
            </View>

            {expanded && (
                <View style={{ gap: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                        {ENGINE_CHOICES.map(engine => {
                            const active = reviewEngine === engine;
                            const isSameAsCoding = currentFlavor?.toLowerCase() === engine;
                            return (
                                <Pressable
                                    key={engine}
                                    testID={`cross-review-engine-${engine}`}
                                    accessibilityRole="radio"
                                    accessibilityState={{ checked: active }}
                                    onPress={() => setReviewEngine(engine)}
                                    style={{
                                        paddingHorizontal: 8,
                                        paddingVertical: 3,
                                        borderRadius: 999,
                                        borderWidth: 1,
                                        borderColor: active ? colors.brand : theme.colors.divider,
                                        backgroundColor: active ? `${colors.brand}16` : theme.colors.surfaceHigh,
                                        opacity: isSameAsCoding ? 0.65 : 1,
                                    }}
                                >
                                    <StableTabLabel
                                        label={engine}
                                        active={active}
                                        color={active ? colors.brand : theme.colors.text}
                                        style={{ fontSize: 12 }}
                                    />
                                </Pressable>
                            );
                        })}
                        {reviewSessionId && (
                            <>
                                <Pressable
                                    testID="cross-review-open-session"
                                    accessibilityRole="button"
                                    onPress={() => router.push(`/session/${reviewSessionId}`)}
                                    style={{
                                        paddingHorizontal: 9,
                                        paddingVertical: 4,
                                        borderRadius: 8,
                                        borderWidth: 1,
                                        borderColor: theme.colors.divider,
                                        backgroundColor: theme.colors.surfaceHigh,
                                    }}
                                >
                                    <Text style={{ fontSize: 12, color: theme.colors.text }}>
                                        {t('lmc.workspace.crossReviewOpenSession')}
                                    </Text>
                                </Pressable>
                                {latestReplyText.length > 0 && (
                                    <Pressable
                                        testID="cross-review-import-reply"
                                        accessibilityRole="button"
                                        onPress={handleImportFromReviewSession}
                                        style={{
                                            paddingHorizontal: 9,
                                            paddingVertical: 4,
                                            borderRadius: 8,
                                            backgroundColor: colors.brand,
                                        }}
                                    >
                                        <Text style={{ ...Typography.default('semiBold'), fontSize: 12, color: colors.onBrand }}>
                                            {t('lmc.workspace.crossReviewImportReply')}
                                        </Text>
                                    </Pressable>
                                )}
                            </>
                        )}
                    </View>

                    <TextInput
                        testID="cross-review-raw-input"
                        value={raw}
                        onChangeText={setRaw}
                        placeholder={t('lmc.workspace.crossReviewPastePlaceholder')}
                        placeholderTextColor={theme.colors.textSecondary}
                        accessibilityLabel={t('lmc.workspace.crossReviewPastePlaceholder')}
                        multiline
                        style={{
                            minHeight: 44,
                            maxHeight: 110,
                            borderWidth: 1,
                            borderColor: theme.colors.divider,
                            borderRadius: 8,
                            paddingHorizontal: 9,
                            paddingVertical: 7,
                            fontSize: 12,
                            color: theme.colors.text,
                            backgroundColor: theme.colors.surfaceHigh,
                        }}
                    />

                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            <Pressable
                                testID="cross-review-parse-button"
                                accessibilityRole="button"
                                onPress={() => applyParsedText(raw)}
                                style={{
                                    paddingHorizontal: 10,
                                    paddingVertical: 5,
                                    borderRadius: 8,
                                    borderWidth: 1,
                                    borderColor: theme.colors.divider,
                                    backgroundColor: theme.colors.surfaceHigh,
                                }}
                            >
                                <Text style={{ ...Typography.default('semiBold'), fontSize: 12, color: theme.colors.text }}>
                                    {t('lmc.workspace.crossReviewParseButton')}
                                </Text>
                            </Pressable>
                            {selectedFindings.length > 0 && (
                                <Pressable
                                    testID="cross-review-send-selected"
                                    accessibilityRole="button"
                                    onPress={() => onSend(formatCrossModelFindingsForFix(selectedFindings))}
                                    style={{
                                        paddingHorizontal: 10,
                                        paddingVertical: 5,
                                        borderRadius: 8,
                                        backgroundColor: colors.brand,
                                    }}
                                >
                                    <Text style={{ ...Typography.default('semiBold'), fontSize: 12, color: colors.onBrand }}>
                                        {t('lmc.workspace.crossReviewSendSelected', { count: selectedFindings.length })}
                                    </Text>
                                </Pressable>
                            )}
                        </View>

                        {findings.length > 0 && (
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                                {SEVERITIES.map(sev => {
                                    const active = severityFilter === sev;
                                    return (
                                        <Pressable
                                            key={sev}
                                            testID={`cross-review-filter-${sev}`}
                                            accessibilityRole="tab"
                                            accessibilityState={{ selected: active }}
                                            onPress={() => setSeverityFilter(sev)}
                                            style={{
                                                paddingHorizontal: 7,
                                                paddingVertical: 3,
                                                borderRadius: 999,
                                                borderWidth: 1,
                                                borderColor: active ? colors.brand : theme.colors.divider,
                                                backgroundColor: active ? `${colors.brand}16` : 'transparent',
                                            }}
                                        >
                                            <StableTabLabel
                                                label={sev === 'ALL' ? t('lmc.workspace.crossReviewFilterAll') : sev}
                                                active={active}
                                                color={active ? colors.brand : theme.colors.textSecondary}
                                                style={{ fontSize: 11 }}
                                            />
                                        </Pressable>
                                    );
                                })}
                            </View>
                        )}
                    </View>

                    {errorMessage && (
                        <Text
                            testID="cross-review-parse-error"
                            style={{ fontSize: 12, color: parseError === 'empty_findings' ? theme.colors.textSecondary : '#DC2626' }}
                        >
                            {errorMessage}
                        </Text>
                    )}

                    {visibleFindings.length > 0 && (
                        <View style={{ gap: 6 }}>
                            {visibleFindings.map(finding => {
                                const checked = selectedIds.has(finding.id);
                                const badgeColor = severityColor(finding.severity);
                                return (
                                    <Pressable
                                        key={finding.id}
                                        testID={`cross-review-finding-${finding.id}`}
                                        accessibilityRole="checkbox"
                                        accessibilityState={{ checked }}
                                        onPress={() => onToggleFinding(finding.id)}
                                        style={{
                                            borderRadius: 8,
                                            borderWidth: 1,
                                            borderColor: checked ? colors.brand : theme.colors.divider,
                                            backgroundColor: theme.colors.surfaceHigh,
                                            padding: 8,
                                            gap: 3,
                                        }}
                                    >
                                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                            <Ionicons
                                                name={checked ? 'checkbox' : 'square-outline'}
                                                size={15}
                                                color={checked ? colors.brand : theme.colors.textSecondary}
                                            />
                                            <Text style={{ ...Typography.mono('semiBold'), fontSize: 11, color: badgeColor }}>
                                                {finding.severity}
                                            </Text>
                                            <Text numberOfLines={1} style={{ ...Typography.mono(), fontSize: 12, color: theme.colors.textSecondary, flex: 1 }}>
                                                {finding.file}{finding.line ? `:${finding.line}` : ''}
                                            </Text>
                                        </View>
                                        <Text style={{ ...Typography.default('semiBold'), fontSize: 13, color: theme.colors.text }}>
                                            {finding.title}
                                        </Text>
                                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                                            {finding.detail}
                                        </Text>
                                    </Pressable>
                                );
                            })}
                        </View>
                    )}
                </View>
            )}
        </View>
    );
}
