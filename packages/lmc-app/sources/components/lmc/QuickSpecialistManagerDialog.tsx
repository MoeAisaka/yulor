/** One's own choices about the bar above the composer: who stands on it, in what order, and whether it is there. */
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { lmcColors, uiFont, uiRadius } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import type { SpecialistBusinessLine } from '@/sync/apiSpecialists';
import { t } from '@/text';
import { useMentionSpecialists } from './ComposerSpecialistQuickBar';
import { MissionButton } from './missionUi';
import {
    DEFAULT_QUICK_SPECIALIST_PREFS, arrangeQuickSpecialists, moveQuickSpecialist, setQuickSpecialistVisible, useQuickSpecialistBarHidden, useQuickSpecialistPrefs, useQuickSpecialistUsage,
    writeQuickSpecialistBarHidden, writeQuickSpecialistPrefs, type QuickSpecialistPrefs, type QuickSpecialistRow,
} from './quickSpecialists';
import { CyberEmployeeAvatarWithBadge, openCyberEmployeeBadge } from './specialists/CyberEmployeeBadgeCard';
import { badgeOfMentionable } from './specialists/cyberBadgeModel';
import { businessLineLabel } from './specialists/specialistLabels';
import { BusinessLinePill, ShareTierPill } from './specialists/specialistPills';
import { showToast } from './Toast';
import { UtilityDialog } from './UtilityDialog';

function IconAction({ icon, label, disabled, onPress, testID }: { icon: keyof typeof Ionicons.glyphMap; label: string; disabled?: boolean; onPress: () => void; testID: string }) {
    const { theme } = useUnistyles();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled} onPress={onPress} hitSlop={{ top: 4, bottom: 4 }}
            style={({ pressed }) => ({ width: 30, height: 32, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center', opacity: disabled ? 0.28 : pressed ? 0.6 : 1 })}>
            <Ionicons name={icon} size={16} color={theme.colors.textSecondary} />
        </Pressable>
    );
}

function Setting({ title, hint, value, onChange, testID }: { title: string; hint: string; value: boolean; onChange: (value: boolean) => void; testID: string }) {
    const { theme } = useUnistyles();
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text>
            </View>
            <Switch testID={testID} accessibilityLabel={title} value={value} onValueChange={onChange} />
        </View>
    );
}

function Row({ row, first, last, onMove, onVisible }: { row: QuickSpecialistRow; first: boolean; last: boolean; onMove: (delta: -1 | 1) => void; onVisible: (visible: boolean) => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { specialist, visible } = row;
    const working = specialist.activeRuns > 0;
    const tone = working ? 'active' as const : 'scheduled' as const;
    const openBadge = () => openCyberEmployeeBadge(badgeOfMentionable(specialist, { tone, label: working ? t('lmc.specialists.workingCount', { count: specialist.activeRuns }) : t('lmc.specialists.standby') }));
    return (
        <View testID={`quick-specialist-row-${specialist.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: 8, borderTopWidth: first ? 0 : 1, borderTopColor: colors.border }}>
            <CyberEmployeeAvatarWithBadge testID={`quick-specialist-badge-${specialist.id}`} id={specialist.id} name={specialist.name} avatarUrl={specialist.avatarUrl} tone={tone} size={36} muted={!visible} onOpen={openBadge} />
            <View style={{ flex: 1, minWidth: 0, gap: 3, opacity: visible ? 1 : 0.6 }}>
                <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{specialist.name}</Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4 }}>
                    <BusinessLinePill line={specialist.businessLine ?? 'general'} />
                    <ShareTierPill tier={specialist.shareTier ?? (specialist.accessScope === 'exclusive' ? 'exclusive' : 'public')} />
                </View>
            </View>
            <View style={{ flexDirection: 'row', flexShrink: 0 }}>
                <IconAction testID={`quick-specialist-up-${specialist.id}`} icon="arrow-up" label={t('lmc.composer.quickSummonMoveUp', { name: specialist.name })} disabled={first} onPress={() => onMove(-1)} />
                <IconAction testID={`quick-specialist-down-${specialist.id}`} icon="arrow-down" label={t('lmc.composer.quickSummonMoveDown', { name: specialist.name })} disabled={last} onPress={() => onMove(1)} />
            </View>
            <Switch testID={`quick-specialist-visible-${specialist.id}`} accessibilityLabel={t('lmc.composer.quickSummonShowOne', { name: specialist.name })} value={visible} onValueChange={onVisible} />
        </View>
    );
}

type Props = { contextText?: string | null; line: Exclude<SpecialistBusinessLine, 'general'> | null; onClose?: () => void };

export const QuickSpecialistManagerDialog = React.memo(function QuickSpecialistManagerDialog({ contextText, line, onClose }: Props) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { accountId } = useCurrentLmcAccount();
    const specialists = useMentionSpecialists(accountId);
    const prefs = useQuickSpecialistPrefs(accountId);
    const usageCounts = useQuickSpecialistUsage(accountId);
    const barHidden = useQuickSpecialistBarHidden(accountId);
    const rows = arrangeQuickSpecialists(specialists, { prefs, line, usageCounts, contextText });
    const ids = rows.map((row) => row.specialist.id);
    const save = (next: QuickSpecialistPrefs) => writeQuickSpecialistPrefs(accountId, next);
    const showBar = (visible: boolean) => {
        writeQuickSpecialistBarHidden(accountId, !visible);
        if (!visible) showToast(t('lmc.composer.quickSummonHiddenToast'), 'info');
    };
    return (
        <UtilityDialog title={t('lmc.composer.quickSummonManage')} onClose={onClose} maxWidth={520} fitContent testID="quick-specialist-manager">
            <ScrollView contentContainerStyle={{ padding: 20, gap: 16 }}>
                <Setting testID="quick-specialist-bar-toggle" title={t('lmc.composer.quickSummonShowBar')} hint={t('lmc.composer.quickSummonShowBarHint')} value={!barHidden} onChange={showBar} />
                <View style={{ height: 1, backgroundColor: colors.border }} />
                <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.composer.quickSummonManageHint')}</Text>
                <View style={{ marginTop: -8 }}>
                    {rows.map((row, index) => (
                        <Row key={row.specialist.id} row={row} first={index === 0} last={index === rows.length - 1}
                            onMove={(delta) => save(moveQuickSpecialist(prefs, ids, row.specialist.id, delta))}
                            onVisible={(visible) => save(setQuickSpecialistVisible(prefs, row.specialist.id, visible))} />
                    ))}
                </View>
                <View style={{ height: 1, backgroundColor: colors.border }} />
                <Setting testID="quick-specialist-cross-line" title={t('lmc.composer.quickSummonCrossLine')}
                    hint={line ? t('lmc.composer.quickSummonCrossLineHint', { name: businessLineLabel(line) }) : t('lmc.composer.quickSummonCrossLineNone')}
                    value={prefs.showCrossLine} onChange={(showCrossLine) => save({ ...prefs, showCrossLine })} />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 8 }}>
                    <MissionButton testID="quick-specialist-restore" icon="refresh-outline" label={t('lmc.composer.quickSummonRestore')} disabled={prefs === DEFAULT_QUICK_SPECIALIST_PREFS && !barHidden}
                        onPress={() => { save(DEFAULT_QUICK_SPECIALIST_PREFS); writeQuickSpecialistBarHidden(accountId, false); }} />
                    <MissionButton testID="quick-specialist-done" kind="primary" label={t('common.ok')} onPress={() => onClose?.()} />
                </View>
            </ScrollView>
        </UtilityDialog>
    );
});

export function openQuickSpecialistManager(props: Omit<Props, 'onClose'>): void {
    Modal.show({ component: QuickSpecialistManagerDialog, props, blurBackdrop: true });
}
