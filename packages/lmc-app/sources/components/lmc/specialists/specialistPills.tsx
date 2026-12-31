/** Small marks that say the same about a specialist everywhere: its business line, who may use it, and what waits. */
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcColors, uiFont, uiRadius, uiTones, type UiTone } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import type { DigitalSpecialist, SpecialistBusinessLine, SpecialistShareTier } from '@/sync/apiSpecialists';
import { t } from '@/text';
import type { BadgeTone } from './cyberBadgeModel';
import { MissionBadge } from '../missionUi';
import { businessLineLabel, shareTierLabel } from './specialistLabels';

export const LINE_TONES: Record<SpecialistBusinessLine, UiTone> = { general: 'neutral', domestic: 'accent', overseas: 'success' };
export const TIER_TONES: Record<SpecialistShareTier, UiTone> = { public: 'accent', department: 'neutral', exclusive: 'warning' };

export const BusinessLinePill = ({ line, testID }: { line: SpecialistBusinessLine; testID?: string }) => <MissionBadge testID={testID} label={businessLineLabel(line)} tone={LINE_TONES[line]} />;
export const ShareTierPill = ({ tier, testID }: { tier: SpecialistShareTier; testID?: string }) => <MissionBadge testID={testID} label={shareTierLabel(tier)} tone={TIER_TONES[tier]} />;

/** Marks the one that takes requests for new specialists. */
export const HrPill = ({ specialist }: { specialist: DigitalSpecialist }) => (specialist.isHrSpecialist === true ? <MissionBadge testID={`specialist-hr-${specialist.id}`} label={t('lmc.specialists.hrBadge')} tone="accent" /> : null);

/** Shown while its opening to everyone waits, and to its owner when that was turned down. */
export function ReviewPill({ specialist }: { specialist: DigitalSpecialist }) {
    if (specialist.publishReviewStatus === 'pending') return <MissionBadge testID={`specialist-review-pending-${specialist.id}`} label={t('lmc.specialists.reviewPending')} tone="warning" />;
    if (specialist.publishReviewStatus === 'rejected' && specialist.canEdit) return <MissionBadge testID={`specialist-review-rejected-${specialist.id}`} label={t('lmc.specialists.reviewRejected')} tone="danger" />;
    return null;
}

/** Whether it is free, busy, waiting or off, in words and in the colour of its dot. */
export function useDutyState(specialist: Pick<DigitalSpecialist, 'enabled' | 'stats'>): { label: string; color: string; tone: BadgeTone } {
    const { theme } = useUnistyles();
    const { stats, enabled } = specialist;
    if (!enabled) return { tone: 'idle', label: t('lmc.specialists.paused'), color: theme.colors.status.disconnected };
    if (stats.pendingApprovals > 0) return { tone: 'attention', label: t('lmc.specialists.waitingCount', { count: stats.pendingApprovals }), color: uiTones(theme).warning.fg };
    if (stats.activeRuns > stats.pendingApprovals) return { tone: 'active', label: t('lmc.specialists.workingCount', { count: stats.activeRuns }), color: lmcColors(theme).brandInk };
    return { tone: 'scheduled', label: t('lmc.specialists.standby'), color: theme.colors.status.connected };
}

/** One of a row of choices. */
export function FilterChip({ label, count, active, onPress, testID }: { label: string; count?: number; active: boolean; onPress: () => void; testID?: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <Pressable testID={testID} accessibilityRole="radio" accessibilityLabel={label} accessibilityState={{ checked: active }} aria-checked={active} onPress={onPress}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 32, paddingHorizontal: 12, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: active ? colors.brandInk : colors.border, backgroundColor: active ? colors.brandSoft : 'transparent' }}>
            <Text style={{ ...uiFont.caption, color: active ? colors.brandInk : theme.colors.text, ...Typography.default('semiBold') }}>{label}</Text>
            {count !== undefined ? <Text style={{ ...uiFont.caption, color: active ? colors.brandInk : theme.colors.textSecondary, ...Typography.default() }}>{count}</Text> : null}
        </Pressable>
    );
}

/** A sentence to try with it, set apart from what it is. */
export function SamplePrompt({ text, testID }: { text?: string; testID?: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    if (!text) return null;
    return (
        <View testID={testID} style={{ paddingHorizontal: 10, paddingVertical: 7, borderRadius: uiRadius.control, backgroundColor: colors.subtle }}>
            <Text numberOfLines={2} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{`“${text}”`}</Text>
        </View>
    );
}
