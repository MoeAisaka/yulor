/** Who a capsule above the composer stands for, floating over it while the pointer rests there. Web only. */
import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { MentionableSpecialist } from '@/sync/collaborationMentionStore';
import { t } from '@/text';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { lmcColors } from './lmcColors';
import { specialistSummonExample } from './quickSpecialists';
import { BusinessLinePill, ShareTierPill } from './specialists/specialistPills';

export interface HoverAnchor { left: number; top: number; bottom?: number; width: number }

const WIDTH = 300;
const EDGE = 12;
const GAP = 8;
const MIN_ABOVE_SPACE = 220;

export function QuickSpecialistHoverCard({ specialist, anchor, avatar }: { specialist: MentionableSpecialist; anchor: HoverAnchor; avatar: React.ReactNode }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    if (Platform.OS !== 'web' || typeof document === 'undefined') return null;
    const { createPortal } = require('react-dom') as typeof import('react-dom');
    const width = Math.min(WIDTH, window.innerWidth - EDGE * 2);
    const left = Math.max(EDGE, Math.min(anchor.left + anchor.width / 2 - width / 2, window.innerWidth - width - EDGE));
    const availableAbove = anchor.top - EDGE - GAP;
    const anchorBottom = anchor.bottom ?? anchor.top + 28;
    const availableBelow = window.innerHeight - anchorBottom - EDGE - GAP;
    const placeBelow = availableAbove < MIN_ABOVE_SPACE && availableBelow > availableAbove;
    const verticalPosition = placeBelow
        ? { top: Math.max(EDGE, Math.min(anchorBottom + GAP, window.innerHeight - EDGE - 120)), maxHeight: Math.max(120, availableBelow) }
        : { bottom: Math.max(EDGE, Math.min(window.innerHeight - anchor.top + GAP, window.innerHeight - EDGE - 120)), maxHeight: Math.max(120, availableAbove) };
    const working = specialist.activeRuns > 0;
    const quiet = { fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary, ...Typography.default() };
    return createPortal(
        <View
            testID="composer-specialist-hover-card"
            pointerEvents="none"
            aria-hidden
            style={{
                position: 'fixed' as 'absolute', left, ...verticalPosition, overflow: 'hidden', width, zIndex: 9500,
                gap: 9, padding: 13, borderRadius: 14, backgroundColor: theme.colors.surface, ...lmcSurfaceBorder(theme), ...lmcElevation(theme, 3),
            }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                {avatar}
                <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') }}>{specialist.name}</Text>
                    <Text numberOfLines={1} style={quiet}>{specialist.role}</Text>
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, flexShrink: 0, alignSelf: 'flex-start', paddingTop: 2 }}>
                    <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: working ? colors.brandInk : theme.colors.status.connected }} />
                    <Text style={quiet}>{working ? t('lmc.specialists.workingCount', { count: specialist.activeRuns }) : t('lmc.specialists.standby')}</Text>
                </View>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <BusinessLinePill line={specialist.businessLine ?? 'general'} />
                <ShareTierPill tier={specialist.shareTier ?? (specialist.accessScope === 'exclusive' ? 'exclusive' : 'public')} />
            </View>
            {specialist.duty ? <Text numberOfLines={2} style={{ fontSize: 12.5, lineHeight: 18, color: theme.colors.text, ...Typography.default() }}>{specialist.duty}</Text> : null}
            <View style={{ gap: 2, paddingHorizontal: 9, paddingVertical: 7, borderRadius: 9, backgroundColor: colors.subtle }}>
                <Text style={{ fontSize: 11, lineHeight: 15, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{t('lmc.composer.quickSummonExample')}</Text>
                <Text testID="composer-specialist-hover-example" numberOfLines={3} style={{ fontSize: 12, lineHeight: 17, color: theme.colors.text, ...Typography.default() }}>
                    {specialistSummonExample(specialist, (duty) => t('lmc.composer.quickSummonFromDuty', { duty }))}
                </Text>
            </View>
        </View>,
        document.body,
    );
}
