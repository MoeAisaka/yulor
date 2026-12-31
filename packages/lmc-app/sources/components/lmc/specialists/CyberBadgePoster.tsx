/** The badge of a specialist with a poster: a full 3:4 picture on the front, the whole record on the back, turned over in place. */
import * as React from 'react';
import { ActivityIndicator, Image, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useSpecialistsStore } from '@/sync/apiSpecialists';
import { t } from '@/text';
import { staffNumber } from '@/utils/lmc/cyberBadge';
import { motionIsOff } from '@/utils/lmc/sessionListMotion';
import { isWeb, webStyle } from '../briefings/loungeTheme';
import { MissionButton } from '../missionUi';
import type { CyberBadgeAction, useBadgePalette } from './CyberEmployeeBadgeCard';
import { specialistBackFacts, type BadgeTone, type CyberBadge } from './cyberBadgeModel';

const RADIUS = 22;
const TURN_MS = 560;
/** Over a photograph the glass is always dark, so its print is always light: 4.5:1 even where the picture is white. */
const GLASS = { backgroundColor: 'rgba(14,16,22,.74)', borderWidth: 1, borderColor: 'rgba(255,255,255,.2)' };
const LAMPS: Record<BadgeTone, string> = { active: '#4ADE80', scheduled: '#93C5FD', attention: '#FBBF24', idle: '#D4D4D8' };

/** As wide as the classic badge, unless a 3:4 card of that width would not fit the window. */
export function posterBadgeWidth(width: number, height: number): number {
    return Math.min(width, Math.floor(height * 3 / 4));
}

interface FaceProps { back: boolean; turned: boolean; ms: number; palette: ReturnType<typeof useBadgePalette>; children: React.ReactNode }

/** One side of the card. The side turned away is out of reach of the pointer, the keyboard and a screen reader. */
function Face({ back, turned, ms, palette: p, children }: FaceProps) {
    const away = back !== turned;
    const turn = back ? (turned ? 0 : -180) : (turned ? 180 : 0);
    return (
        <View
            testID={back ? 'cyber-badge-back' : 'cyber-badge-front'}
            aria-hidden={away}
            accessibilityElementsHidden={away}
            importantForAccessibility={away ? 'no-hide-descendants' : 'auto'}
            pointerEvents={away ? 'none' : 'auto'}
            style={[{
                position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, borderRadius: RADIUS, borderWidth: 1, borderColor: p.edge, backgroundColor: p.card, overflow: 'hidden',
                backfaceVisibility: 'hidden', transform: [{ perspective: 1400 }, { rotateY: `${turn}deg` }],
                boxShadow: p.dark ? '0 20px 48px -12px rgba(0,0,0,.72)' : '0 20px 48px -14px rgba(20,23,31,.28)',
            }, webStyle({ visibility: away ? 'hidden' : 'visible', transitionProperty: 'transform, visibility', transitionDuration: `${ms}ms`, transitionTimingFunction: 'cubic-bezier(.4, .1, .2, 1)' })]}
        >
            {children}
        </View>
    );
}

export interface CyberBadgePosterProps {
    badge: CyberBadge;
    /** Null while the picture is on its way. */
    src: string | null;
    fallback?: React.ReactNode;
    width: number;
    palette: ReturnType<typeof useBadgePalette>;
    action?: CyberBadgeAction | null;
    onClose?: () => void;
}

export const CyberBadgePoster = React.memo(function CyberBadgePoster({ badge, src, fallback, width, palette: p, action, onClose }: CyberBadgePosterProps) {
    const [turned, setTurned] = React.useState(false);
    const [ms, setMs] = React.useState(0);
    const frontTurn = React.useRef<View>(null);
    const backTurn = React.useRef<View>(null);
    const focusTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    React.useEffect(() => () => { if (focusTimer.current) clearTimeout(focusTimer.current); }, []);
    // Rosters that carry only a few lines still open the whole record when it is at hand.
    const full = useSpecialistsStore().specialists.find((item) => item.id === badge.id);
    const facts = badge.backFacts ?? (full ? specialistBackFacts(full) : badge.facts);
    const narrow = width < 340;
    const pad = narrow ? 14 : 20;

    const flip = () => {
        const next = !turned;
        const duration = isWeb && motionIsOff() ? 0 : TURN_MS;
        setMs(duration);
        setTurned(next);
        // The button just pressed is now face down; the keyboard goes on from its counterpart.
        if (focusTimer.current) clearTimeout(focusTimer.current);
        if (isWeb) focusTimer.current = setTimeout(() => (next ? backTurn : frontTurn).current?.focus?.(), duration);
    };
    const act = action ? () => { onClose?.(); action.onPress(); } : null;
    const number = `NO.${staffNumber(badge.id, badge.badgeNumber)}`;

    const top = (onPicture: boolean) => (
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 32 }}>
            <View style={{ width: 32 }} />
            <View style={{ width: narrow ? 64 : 80, height: 13, borderRadius: 7, borderWidth: 1, ...(onPicture ? { backgroundColor: 'rgba(14,16,22,.62)', borderColor: 'rgba(255,255,255,.34)' } : { backgroundColor: p.slot, borderColor: p.slotEdge }) }} />
            {onClose ? (
                <Pressable testID={onPicture ? 'cyber-badge-close' : 'cyber-badge-close-back'} accessibilityRole="button" accessibilityLabel={t('lmc.dialogs.closeDialog', { title: t('lmc.staffBadge.title') })} onPress={onClose} hitSlop={8}
                    style={[{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' }, onPicture ? GLASS : null, onPicture ? webStyle({ backdropFilter: 'blur(14px)' }) : null]}>
                    <Ionicons name="close" size={18} color={onPicture ? '#FFFFFF' : p.sub} />
                </Pressable>
            ) : <View style={{ width: 32 }} />}
        </View>
    );

    return (
        <View testID="cyber-badge-poster" style={{ width, height: Math.round(width * 4 / 3) }}>
            <Face back={false} turned={turned} ms={ms} palette={p}>
                {src
                    ? <Image testID="cyber-badge-poster-picture" source={{ uri: src }} accessibilityLabel={`${badge.name} · ${badge.role}`} resizeMode="cover" style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%' }} />
                    : <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>{fallback ?? <ActivityIndicator color={p.sub} />}</View>}
                <View pointerEvents="box-none" style={{ flex: 1, justifyContent: 'space-between', padding: narrow ? 10 : 12 }}>
                    {top(true)}
                    <View testID="cyber-badge-glass" style={[{ flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 16, paddingVertical: 8, paddingLeft: 12, paddingRight: 8 }, GLASS, webStyle({ backdropFilter: 'blur(16px) saturate(1.3)' })]}>
                        <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                            <View style={{ width: 8, height: 8, borderRadius: 4, flexShrink: 0, backgroundColor: LAMPS[badge.status.tone] }} />
                            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, lineHeight: 18, color: '#FFFFFF', ...Typography.default('semiBold') }}>{badge.status.label}</Text>
                        </View>
                        {act ? <MissionButton testID="cyber-badge-action" kind="primary" icon={action?.icon} label={action!.label} onPress={act} /> : null}
                        <Pressable ref={frontTurn} testID="cyber-badge-flip" accessibilityRole="button" accessibilityLabel={t('lmc.staffBadge.flip')} onPress={flip}
                            style={{ flexShrink: 0, minHeight: 36, minWidth: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, paddingHorizontal: narrow ? 0 : 10, borderRadius: 12, backgroundColor: 'rgba(255,255,255,.12)' }}>
                            <Ionicons name="sync-outline" size={16} color="#FFFFFF" />
                            {narrow ? null : <Text style={{ fontSize: 13, lineHeight: 18, color: '#FFFFFF', ...Typography.default('semiBold') }}>{t('lmc.staffBadge.flip')}</Text>}
                        </Pressable>
                    </View>
                </View>
            </Face>
            <Face back turned={turned} ms={ms} palette={p}>
                <View style={{ flex: 1, padding: narrow ? 10 : 12, gap: narrow ? 8 : 10 }}>
                    {top(false)}
                    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 10, paddingHorizontal: pad - 10 }}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text numberOfLines={1} style={{ fontSize: narrow ? 18 : 22, lineHeight: narrow ? 25 : 30, color: p.ink, ...Typography.default('semiBold') }}>{badge.name}</Text>
                            <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 19, color: p.sub, ...Typography.default() }}>{badge.role}</Text>
                        </View>
                        <Text testID="cyber-badge-number" style={{ flexShrink: 0, fontSize: narrow ? 16 : 20, lineHeight: 26, color: p.accent, ...Typography.mono('semiBold') }}>{number}</Text>
                    </View>
                    <ScrollView testID="cyber-badge-record" style={{ flex: 1, borderRadius: 14, borderWidth: 1, borderColor: p.insetEdge, backgroundColor: p.inset }} contentContainerStyle={{ gap: 6, paddingVertical: 10, paddingHorizontal: 12 }}>
                        {facts.map((fact) => (
                            <View key={fact.label} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                                <Text numberOfLines={2} style={{ width: narrow ? 68 : 96, flexShrink: 0, fontSize: 13, lineHeight: 19, color: p.sub, ...Typography.default() }}>{fact.label}</Text>
                                <Text style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 19, color: p.ink, ...Typography.default('semiBold') }}>{fact.value}</Text>
                            </View>
                        ))}
                    </ScrollView>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <Pressable ref={backTurn} testID="cyber-badge-flip-back" accessibilityRole="button" accessibilityLabel={t('lmc.staffBadge.flipBack')} onPress={flip}
                            style={{ flexShrink: 1, minHeight: 36, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 12, borderRadius: 12, borderWidth: 1, borderColor: p.edge }}>
                            <Ionicons name="sync-outline" size={16} color={p.ink} />
                            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, lineHeight: 18, color: p.ink, ...Typography.default('semiBold') }}>{t('lmc.staffBadge.flipBack')}</Text>
                        </Pressable>
                        {act ? <MissionButton testID="cyber-badge-action-back" kind="primary" icon={action?.icon} label={action!.label} onPress={act} /> : null}
                    </View>
                </View>
            </Face>
        </View>
    );
});
