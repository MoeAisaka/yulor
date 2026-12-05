import * as React from 'react';
import { ActivityIndicator, ScrollView, TextInput, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { useSession } from '@/sync/storage';
import { submitPlanReview, type PlanAnnotationInput } from '@/sync/workspaceFeatures';
import { t } from '@/text';
import { lmcColors } from './lmcColors';
import { UtilityDialog } from './UtilityDialog';
import { showToast } from './Toast';

const styles = StyleSheet.create((theme) => ({
    container: { flex: 1, minHeight: 0, backgroundColor: theme.colors.surface },
    scroll: { padding: 14, gap: 12 },
    headerCard: {
        padding: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.colors.surfaceHigh,
        gap: 6,
    },
    titleRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
    planTitle: { flex: 1, fontSize: 15, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') },
    badge: {
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 999,
        borderWidth: 1,
    },
    badgeText: { fontSize: 11, lineHeight: 15, ...Typography.default('semiBold') },
    summary: { fontSize: 13, lineHeight: 19, color: theme.colors.textSecondary, ...Typography.default() },
    sectionCard: {
        padding: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.colors.surfaceHigh,
        gap: 8,
    },
    stepHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 8 },
    stepIndex: {
        width: 22,
        height: 22,
        borderRadius: 11,
        alignItems: 'center',
        justifyContent: 'center',
        marginTop: 1,
    },
    stepIndexText: { fontSize: 11.5, ...Typography.default('semiBold') },
    stepTitle: { flex: 1, fontSize: 13.5, lineHeight: 19, color: theme.colors.text, ...Typography.default('semiBold') },
    stepDetail: { fontSize: 12.5, lineHeight: 18, color: theme.colors.textSecondary, ...Typography.default() },
    filesRow: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    fileChip: {
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 6,
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.05)',
    },
    fileText: { fontSize: 11, color: theme.colors.textSecondary, ...Typography.mono() },
    annotateBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 8,
        borderWidth: 1,
    },
    annotateBtnText: { fontSize: 11.5, ...Typography.default('semiBold') },
    annotationItem: {
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 8,
        borderWidth: 1,
    },
    annotationText: { flex: 1, fontSize: 12.5, lineHeight: 18, color: theme.colors.text, ...Typography.default() },
    inputRow: { flexDirection: 'row', alignItems: 'center', gap: 6 },
    input: {
        flex: 1,
        minWidth: 0,
        minHeight: 34,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 8,
        borderWidth: 1,
        fontSize: 12.5,
        ...Typography.default(),
    },
    smallAction: {
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 8,
        borderWidth: 1,
    },
    verifyCard: {
        padding: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.colors.surfaceHigh,
        gap: 6,
    },
    verifyRow: { flexDirection: 'row', alignItems: 'flex-start', gap: 6 },
    footer: {
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderTopWidth: 1,
        borderTopColor: theme.colors.divider,
        backgroundColor: theme.colors.surfaceHigh,
        gap: 8,
    },
    footerButtons: { flexDirection: 'row', gap: 8 },
    footerBtn: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        paddingVertical: 9,
        paddingHorizontal: 12,
        borderRadius: 10,
        borderWidth: 1,
    },
    footerBtnText: { fontSize: 13, ...Typography.default('semiBold') },
}));

export function PlanReviewPane({ sessionId, onDone }: { sessionId: string; onDone?: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const session = useSession(sessionId);
    const plan = session?.metadata?.activePlan;

    const [draftAnnotations, setDraftAnnotations] = React.useState<PlanAnnotationInput[]>([]);
    const [activeTargetId, setActiveTargetId] = React.useState<string | null>(null);
    const [draftText, setDraftText] = React.useState('');
    const [overallNote, setOverallNote] = React.useState('');
    const [submitting, setSubmitting] = React.useState<'approved' | 'changes_requested' | null>(null);

    // Reset local draft when a newer plan version arrives
    React.useEffect(() => {
        setDraftAnnotations([]);
        setActiveTargetId(null);
        setDraftText('');
        setOverallNote('');
    }, [plan?.id, plan?.version]);

    if (!plan) {
        return (
            <View style={[styles.container, { alignItems: 'center', justifyContent: 'center', padding: 24 }]}>
                <Ionicons name="document-text-outline" size={26} color={theme.colors.textSecondary} />
                <Text style={[styles.summary, { marginTop: 8 }]}>{t('lmc.workspace.planEmpty')}</Text>
            </View>
        );
    }

    const addAnnotation = (targetId: string, targetTitle?: string) => {
        const clean = draftText.trim();
        if (!clean) return;
        setDraftAnnotations((prev) => [
            ...prev,
            {
                id: `ann-${Date.now().toString(36)}-${prev.length + 1}`,
                targetId,
                ...(targetTitle ? { targetTitle } : {}),
                comment: clean,
                createdAt: Date.now(),
            },
        ]);
        setDraftText('');
        setActiveTargetId(null);
    };

    const removeAnnotation = (id: string) => {
        setDraftAnnotations((prev) => prev.filter((a) => a.id !== id));
    };

    const handleSubmitDecision = async (decision: 'approved' | 'changes_requested') => {
        if (submitting) return;
        const pendingComment = draftText.trim();
        const combined = [...draftAnnotations];
        if (pendingComment && activeTargetId) {
            const sec = plan.sections.find((s) => s.id === activeTargetId);
            combined.push({
                id: `ann-${Date.now().toString(36)}-inline`,
                targetId: activeTargetId,
                ...(sec?.title ? { targetTitle: sec.title } : {}),
                comment: pendingComment,
                createdAt: Date.now(),
            });
        }
        if (decision === 'changes_requested' && combined.length === 0 && !overallNote.trim()) {
            showToast(t('lmc.workspace.planNeedAnnotationHint'), 'info');
            return;
        }
        setSubmitting(decision);
        try {
            await submitPlanReview(sessionId, {
                planId: plan.id,
                version: plan.version,
                decision,
                ...(overallNote.trim() ? { note: overallNote.trim() } : {}),
                annotations: combined,
            });
            setDraftAnnotations([]);
            setDraftText('');
            setActiveTargetId(null);
            setOverallNote('');
            showToast(
                decision === 'approved' ? t('lmc.workspace.planApprovedToast') : t('lmc.workspace.planChangesToast'),
                'info',
            );
            onDone?.();
        } catch (error) {
            showToast(error instanceof Error ? error.message : t('common.error'), 'error');
        } finally {
            setSubmitting(null);
        }
    };

    const statusColor = plan.status === 'approved'
        ? theme.colors.status.connected
        : plan.status === 'changes_requested'
            ? colors.attention
            : colors.brandInk;
    const statusLabel = plan.status === 'approved'
        ? t('lmc.workspace.planStatusApproved')
        : plan.status === 'changes_requested'
            ? t('lmc.workspace.planStatusChanges')
            : t('lmc.workspace.planStatusPending');

    const riskColor = (risk?: 'low' | 'medium' | 'high') =>
        risk === 'high' ? theme.colors.status.error : risk === 'medium' ? colors.attention : theme.colors.status.connected;

    return (
        <View style={styles.container} testID="plan-review-pane">
            <ScrollView style={{ flex: 1 }} contentContainerStyle={styles.scroll}>
                <View style={styles.headerCard}>
                    <View style={styles.titleRow}>
                        <Text style={styles.planTitle}>{plan.title}</Text>
                        <View style={[styles.badge, { borderColor: colors.border, backgroundColor: theme.colors.surface }]}>
                            <Text style={[styles.badgeText, { color: theme.colors.textSecondary }]}>v{plan.version}</Text>
                        </View>
                        <View style={[styles.badge, { borderColor: statusColor, backgroundColor: theme.colors.surface }]}>
                            <Text style={[styles.badgeText, { color: statusColor }]}>{statusLabel}</Text>
                        </View>
                    </View>
                    <Text style={styles.summary}>{plan.summary}</Text>
                </View>

                {plan.sections.map((section, idx) => {
                    const secAnnotations = draftAnnotations.filter((a) => a.targetId === section.id);
                    const prevAnnotations = (plan.annotations ?? []).filter((a) => a.targetId === section.id);
                    const isEditing = activeTargetId === section.id;
                    return (
                        <View key={section.id} style={styles.sectionCard} testID={`plan-section-${section.id}`}>
                            <View style={styles.stepHeader}>
                                <View style={[styles.stepIndex, { backgroundColor: theme.dark ? 'rgba(112,167,255,0.16)' : 'rgba(0,96,240,0.10)' }]}>
                                    <Text style={[styles.stepIndexText, { color: colors.brandInk }]}>{idx + 1}</Text>
                                </View>
                                <Text style={styles.stepTitle}>{section.title}</Text>
                                {section.risk && (
                                    <View style={[styles.badge, { borderColor: riskColor(section.risk), backgroundColor: theme.colors.surface }]}>
                                        <Text style={[styles.badgeText, { color: riskColor(section.risk) }]}>{section.risk}</Text>
                                    </View>
                                )}
                                <Pressable
                                    accessibilityRole="button"
                                    onPress={() => {
                                        if (isEditing) {
                                            setActiveTargetId(null);
                                            setDraftText('');
                                        } else {
                                            setActiveTargetId(section.id);
                                            setDraftText('');
                                        }
                                    }}
                                    style={[styles.annotateBtn, { borderColor: colors.border, backgroundColor: theme.colors.surface }]}
                                >
                                    <Ionicons name="add-outline" size={14} color={colors.brandInk} />
                                    <Text style={[styles.annotateBtnText, { color: colors.brandInk }]}>{t('lmc.workspace.planAnnotate')}</Text>
                                </Pressable>
                            </View>

                            {section.detail ? <Text style={styles.stepDetail}>{section.detail}</Text> : null}

                            {section.files && section.files.length > 0 && (
                                <View style={styles.filesRow}>
                                    {section.files.map((fp) => (
                                        <View key={fp} style={styles.fileChip}>
                                            <Text style={styles.fileText}>{fp}</Text>
                                        </View>
                                    ))}
                                </View>
                            )}

                            {prevAnnotations.map((a) => (
                                <View key={a.id} style={[styles.annotationItem, { borderColor: theme.colors.divider, backgroundColor: theme.colors.surface, opacity: 0.75 }]}>
                                    <Ionicons name="chatbubble-outline" size={13} color={theme.colors.textSecondary} style={{ marginTop: 2 }} />
                                    <Text style={styles.annotationText}>{a.comment}</Text>
                                </View>
                            ))}

                            {secAnnotations.map((a) => (
                                <View key={a.id} style={[styles.annotationItem, { borderColor: colors.brandInk, backgroundColor: theme.dark ? 'rgba(112,167,255,0.10)' : 'rgba(0,96,240,0.06)' }]}>
                                    <Ionicons name="chatbubble-ellipses-outline" size={13} color={colors.brandInk} style={{ marginTop: 2 }} />
                                    <Text style={styles.annotationText}>{a.comment}</Text>
                                    <Pressable accessibilityRole="button" onPress={() => removeAnnotation(a.id)}>
                                        <Ionicons name="close" size={15} color={theme.colors.textSecondary} />
                                    </Pressable>
                                </View>
                            ))}

                            {isEditing && (
                                <View style={styles.inputRow}>
                                    <TextInput
                                        value={draftText}
                                        onChangeText={setDraftText}
                                        placeholder={t('lmc.workspace.planAnnotatePlaceholder')}
                                        placeholderTextColor={theme.colors.textSecondary}
                                        onSubmitEditing={() => addAnnotation(section.id, section.title)}
                                        style={[styles.input, { borderColor: colors.brandInk, color: theme.colors.text, backgroundColor: theme.colors.surface }]}
                                        autoFocus
                                    />
                                    <Pressable
                                        accessibilityRole="button"
                                        onPress={() => addAnnotation(section.id, section.title)}
                                        style={[styles.smallAction, { borderColor: colors.brand, backgroundColor: colors.brand }]}
                                    >
                                        <Text style={[styles.annotateBtnText, { color: '#FFFFFF' }]}>{t('common.save')}</Text>
                                    </Pressable>
                                </View>
                            )}
                        </View>
                    );
                })}

                {plan.verification && plan.verification.length > 0 && (
                    <View style={styles.verifyCard}>
                        <Text style={styles.stepTitle}>{t('lmc.workspace.planVerification')}</Text>
                        {plan.verification.map((item, i) => (
                            <View key={`${i}-${item}`} style={styles.verifyRow}>
                                <Ionicons name="checkmark-circle-outline" size={15} color={theme.colors.status.connected} style={{ marginTop: 1 }} />
                                <Text style={[styles.stepDetail, { flex: 1 }]}>{item}</Text>
                            </View>
                        ))}
                    </View>
                )}
            </ScrollView>

            <View style={styles.footer}>
                <TextInput
                    value={overallNote}
                    onChangeText={setOverallNote}
                    placeholder={t('lmc.workspace.planOverallNotePlaceholder')}
                    placeholderTextColor={theme.colors.textSecondary}
                    style={[styles.input, { borderColor: theme.colors.divider, color: theme.colors.text, backgroundColor: theme.colors.surface }]}
                />
                <View style={styles.footerButtons}>
                    <Pressable
                        accessibilityRole="button"
                        disabled={Boolean(submitting)}
                        onPress={() => { void handleSubmitDecision('changes_requested'); }}
                        style={[styles.footerBtn, { borderColor: colors.border, backgroundColor: theme.colors.surface }]}
                        testID="plan-request-changes-button"
                    >
                        {submitting === 'changes_requested'
                            ? <ActivityIndicator size="small" color={theme.colors.text} />
                            : <Ionicons name="create-outline" size={15} color={theme.colors.text} />}
                        <Text style={[styles.footerBtnText, { color: theme.colors.text }]}>
                            {t('lmc.workspace.planRequestChanges', { count: draftAnnotations.length })}
                        </Text>
                    </Pressable>
                    <Pressable
                        accessibilityRole="button"
                        disabled={Boolean(submitting)}
                        onPress={() => { void handleSubmitDecision('approved'); }}
                        style={[styles.footerBtn, { borderColor: colors.brand, backgroundColor: colors.brand }]}
                        testID="plan-approve-button"
                    >
                        {submitting === 'approved'
                            ? <ActivityIndicator size="small" color="#FFFFFF" />
                            : <Ionicons name="checkmark-done-outline" size={15} color="#FFFFFF" />}
                        <Text style={[styles.footerBtnText, { color: '#FFFFFF' }]}>{t('lmc.workspace.planApprove')}</Text>
                    </Pressable>
                </View>
            </View>
        </View>
    );
}

function PlanReviewDialog({ sessionId, onClose }: { sessionId: string; onClose?: () => void }) {
    return (
        <UtilityDialog title={t('lmc.workspace.planPaneTitle')} onClose={onClose} maxWidth={760} testID="plan-review-dialog">
            <View style={{ flex: 1, minHeight: 0 }}>
                <PlanReviewPane sessionId={sessionId} onDone={onClose} />
            </View>
        </UtilityDialog>
    );
}

export function openPlanReviewDialog(sessionId: string) {
    Modal.show({
        component: PlanReviewDialog,
        props: { sessionId },
        blurBackdrop: true,
    });
}
