/**
 * One red-gate action waiting for a person. Approval is deliberately tap/click
 * and typed note only: this card must never offer voice input or confirmation.
 */
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import type { AutopilotMission, PendingApproval } from 'lmc-wire';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { uiFont, uiRadius, uiTones } from '@/components/ui/tokens';
import { t } from '@/text';
import { formatDisplayArgs } from './missionsViewModel';
import { MissionBadge, MissionButton, MissionField, MissionNotice } from './missionUi';

function CodeBlock({ children }: { children: string }) {
    const { theme } = useUnistyles();
    return (
        <ScrollView
            style={{ maxHeight: 180, borderRadius: uiRadius.control, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: theme.colors.divider }}
            contentContainerStyle={{ padding: 8 }}
            nestedScrollEnabled
        >
            <Text selectable style={{ ...uiFont.caption, color: theme.colors.text, ...Typography.mono() }}>{children}</Text>
        </ScrollView>
    );
}

export function RedGateApprovalCard({ mission, approval, canDecide, busy, onDecide, now }: {
    mission: Pick<AutopilotMission, 'id' | 'title' | 'modifiedTestFiles' | 'requireCrossModelReview'>;
    approval: PendingApproval;
    canDecide: boolean;
    busy?: boolean;
    onDecide: (decision: 'approve' | 'reject', note: string) => void;
    now: number;
}) {
    const { theme } = useUnistyles();
    const danger = uiTones(theme).danger;
    const [note, setNote] = React.useState('');
    const args = formatDisplayArgs(approval.displayArgs);
    const expired = now > approval.expiresAt;
    const testFiles = mission.modifiedTestFiles.length;

    return (
        <View testID={`mission-redgate-${mission.id}`} style={{ gap: 8, padding: 12, borderRadius: uiRadius.card, borderWidth: 1, borderColor: danger.border, backgroundColor: theme.colors.surfaceHigh }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                <Ionicons name="hand-left-outline" size={17} color={danger.fg} />
                <Text style={{ ...uiFont.body, color: theme.colors.text, ...Typography.default('semiBold') }}>{t('lmc.missions.approvalTitle')}</Text>
                <MissionBadge tone="danger" label={approval.toolName} />
                {testFiles > 0 ? (
                    <MissionBadge
                        testID="mission-test-files-badge"
                        tone="warning"
                        label={mission.requireCrossModelReview
                            ? t('lmc.missions.testFilesReview', { count: testFiles })
                            : t('lmc.missions.testFilesChanged', { count: testFiles })}
                    />
                ) : null}
            </View>
            <Text selectable style={{ ...uiFont.body, color: theme.colors.text, ...Typography.default() }}>{approval.displaySummary}</Text>
            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{approval.reason}</Text>
            {approval.targetRef ? (
                <Text selectable style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.mono() }}>
                    {t('lmc.missions.approvalTarget', { target: approval.targetRef })}
                </Text>
            ) : null}
            {approval.displayArgsTruncated ? (
                <MissionNotice testID="mission-args-truncated" tone="danger" icon="warning-outline">
                    {t('lmc.missions.argsTruncated')}
                </MissionNotice>
            ) : null}
            {args.map((arg) => (
                <View key={arg.key} style={{ gap: 3 }}>
                    <Text style={{ ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.mono() }}>{arg.key}</Text>
                    <CodeBlock>{arg.value}</CodeBlock>
                </View>
            ))}
            {approval.diffPreview ? (
                <View style={{ gap: 3 }}>
                    <Text style={{ ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{t('lmc.missions.diffPreview')}</Text>
                    <CodeBlock>{approval.diffPreview}</CodeBlock>
                </View>
            ) : null}
            <Text style={{ ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default() }}>
                {expired
                    ? t('lmc.missions.approvalExpiredHint')
                    : t('lmc.missions.approvalExpiresAt', { time: new Date(approval.expiresAt).toLocaleString() })}
            </Text>
            {canDecide ? (
                <>
                    <MissionField
                        testID="mission-approval-note"
                        label={t('lmc.missions.approvalNote')}
                        value={note}
                        onChangeText={setNote}
                        maxLength={500}
                        multiline
                    />
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', gap: 8 }}>
                        <MissionButton testID="mission-reject" kind="cancel" icon="close" label={t('lmc.missions.reject')} disabled={busy} onPress={() => onDecide('reject', note)} />
                        <MissionButton testID="mission-approve" kind="primary" icon="checkmark" label={t('lmc.missions.approve')} disabled={expired} busy={busy} onPress={() => onDecide('approve', note)} />
                    </View>
                </>
            ) : (
                <MissionNotice>{t('lmc.missions.webOnlyNotice')}</MissionNotice>
            )}
        </View>
    );
}
