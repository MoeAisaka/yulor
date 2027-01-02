/** The badge of a specialist with a poster: a full 3:4 picture on the front, the whole record on the back, turned over in place above a dock that stays put. */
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
import { specialistBackFacts, type CyberBadge } from './cyberBadgeModel';

const RADIUS = 22;
const TURN_MS = 560;
/** Under the card, never on it: the picture keeps its whole height and the buttons do not turn with it. */
export const POSTER_DOCK = { gap: 12, height: 54 };
/** Over a photograph the glass is always dark, so its print is always light: 4.5:1 even where the picture is white. */
const GLASS = { backgroundColor: 'rgba(14,16,22,.74)', borderWidth: 1, borderColor: 'rgba(255,255,255,.2)' };

/** As wide as the classic badge, unless a 3:4 card of that width and the dock under it would not fit the window. */
export function posterBadgeWidth(width: number, height: number): number {
    return Math.max(0, Math.min(width, Math.floor((height - POSTER_DOCK.gap - POSTER_DOCK.height) * 3 / 4)));
}

/** As wide as the card, but where a low window makes that narrow the dock keeps the width its buttons need, as far as the window has it. */
export function posterDockWidth(card: number, window: number): number {
    return Math.max(0, Math.min(window - 24, Math.max(card, 340)));
}

/** About how wide a word is printed at 13px: a full-width character takes the whole size, a letter little more than half of it. */
const printed = (word: string) => [...word].reduce((sum, letter) => sum + (letter > '\u2E7F' ? 13 : 6.9), 0);

/** Whether the flip button can carry its words beside the action and still leave the status some room; cut words say less than the sign alone. */
export function flipHasWords(width: number, words: string[], action?: string | null): boolean {
    return width >= 340 && width >= 104 + 43 + Math.max(...words.map(printed)) + (action ? 51 + printed(action) : 0);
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
    /** Of the dock under the card; as wide as the card when left out. */
    dockWidth?: number;
    palette: ReturnType<typeof useBadgePalette>;
    action?: CyberBadgeAction | null;
    onClose?: () => void;
}

export const CyberBadgePoster = React.memo(function CyberBadgePoster({ badge, src, fallback, width, dockWidth = width, palette: p, action, onClose }: CyberBadgePosterProps) {
    const [turned, setTurned] = React.useState(false);
    const [ms, setMs] = React.useState(0);
    // Rosters that carry only a few lines still open the whole record when it is at hand.
    const full = useSpecialistsStore().specialists.find((item) => item.id === badge.id);
    const facts = badge.backFacts ?? (full ? specialistBackFacts(full) : badge.facts);
    const narrow = width < 340;
    const pad = narrow ? 14 : 20;

    const flip = () => {
        setMs(isWeb && motionIsOff() ? 0 : TURN_MS);
        setTurned(!turned);
    };
    const act = action ? () => { onClose?.(); action.onPress(); } : null;
    const number = `NO.${staffNumber(badge.id, badge.badgeNumber)}`;

    const edge = narrow ? 10 : 12;

    // In the same corner of either side.
    const close = (onPicture: boolean) => (onClose ? (
        <Pressable testID={onPicture ? 'cyber-badge-close' : 'cyber-badge-close-back'} accessibilityRole="button" accessibilityLabel={t('lmc.dialogs.closeDialog', { title: t('lmc.staffBadge.title') })} onPress={onClose} hitSlop={8}
            style={[{ position: 'absolute', top: edge, right: edge, width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center' }, onPicture ? GLASS : null, onPicture ? webStyle({ backdropFilter: 'blur(14px)' }) : null]}>
            <Ionicons name="close" size={18} color={onPicture ? '#FFFFFF' : p.sub} />
        </Pressable>
    ) : null);

    const turnIcon = <Ionicons name="sync-outline" size={16} color={p.ink} />;
    // Both words keep their width, so the button is as wide before the turn as after it.
    const word = (shown: boolean, label: string) => (
        <View aria-hidden={!shown} style={{ height: shown ? 18 : 0, opacity: shown ? 1 : 0, overflow: 'hidden', flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5 }}>
            {turnIcon}
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, lineHeight: 18, color: p.ink, ...Typography.default('semiBold') }}>{label}</Text>
        </View>
    );
    const words = flipHasWords(dockWidth, [t('lmc.staffBadge.flip'), t('lmc.staffBadge.flipBack')], action?.label);
    // Where the action leaves room for no more than a letter or two of the status, the lamp speaks for it.
    const lampOnly = Boolean(action) && dockWidth - 76 - 51 - printed(action!.label) < 60;

    return (
        <View testID="cyber-badge-poster" style={{ width: Math.max(width, dockWidth), alignItems: 'center', gap: POSTER_DOCK.gap }}>
            <View testID="cyber-badge-poster-card" style={{ width, height: Math.round(width * 4 / 3) }}>
                <Face back={false} turned={turned} ms={ms} palette={p}>
                    {src
                        ? <Image testID="cyber-badge-poster-picture" source={{ uri: src }} accessibilityLabel={`${badge.name} · ${badge.role}`} resizeMode="cover" style={{ position: 'absolute', left: 0, top: 0, width: '100%', height: '100%' }} />
                        : <View style={{ position: 'absolute', left: 0, right: 0, top: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}>{fallback ?? <ActivityIndicator color={p.sub} />}</View>}
                    {close(true)}
                </Face>
                <Face back turned={turned} ms={ms} palette={p}>
                    <View style={{ flex: 1, padding: edge, gap: narrow ? 8 : 12 }}>
                        <View style={{ paddingLeft: pad - 10 }}>
                            <View style={{ minHeight: 32, justifyContent: 'center', paddingRight: onClose ? 40 : pad - 10 }}>
                                <Text numberOfLines={1} style={{ fontSize: narrow ? 18 : 22, lineHeight: narrow ? 25 : 30, color: p.ink, ...Typography.default('semiBold') }}>{badge.name}</Text>
                            </View>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingRight: pad - 10 }}>
                                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 19, color: p.sub, ...Typography.default() }}>{badge.role}</Text>
                                <Text testID="cyber-badge-number" style={{ flexShrink: 0, fontSize: narrow ? 14 : 16, lineHeight: 22, color: p.accent, ...Typography.mono('semiBold') }}>{number}</Text>
                            </View>
                        </View>
                        <ScrollView testID="cyber-badge-record" style={{ flex: 1, borderRadius: 14, borderWidth: 1, borderColor: p.insetEdge, backgroundColor: p.inset }} contentContainerStyle={{ gap: 6, paddingVertical: 10, paddingHorizontal: 12 }}>
                            {facts.map((fact) => (
                                <View key={fact.label} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                                    <Text numberOfLines={2} style={{ width: narrow ? 68 : 96, flexShrink: 0, fontSize: 13, lineHeight: 19, color: p.sub, ...Typography.default() }}>{fact.label}</Text>
                                    <Text style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 19, color: p.ink, ...Typography.default('semiBold') }}>{fact.value}</Text>
                                </View>
                            ))}
                        </ScrollView>
                    </View>
                    {close(false)}
                </Face>
            </View>
            <View testID="cyber-badge-dock" style={{
                width: dockWidth, height: POSTER_DOCK.height, flexDirection: 'row', alignItems: 'center', gap: 8, borderRadius: 18, paddingLeft: dockWidth < 340 ? 12 : 14, paddingRight: 8,
                borderWidth: 1, borderColor: p.edge, backgroundColor: p.card, boxShadow: p.dark ? '0 10px 28px -10px rgba(0,0,0,.6)' : '0 10px 28px -12px rgba(20,23,31,.24)',
            }}>
                <View style={{ flex: 1, minWidth: lampOnly ? 8 : 48, flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                    <View testID="cyber-badge-lamp" {...(lampOnly ? { accessible: true, accessibilityRole: 'image' as const, accessibilityLabel: badge.status.label } : {})} style={{ width: 8, height: 8, borderRadius: 4, flexShrink: 0, backgroundColor: p.tones[badge.status.tone] }} />
                    {lampOnly ? null : <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, lineHeight: 18, color: p.ink, ...Typography.default('semiBold') }}>{badge.status.label}</Text>}
                </View>
                {act ? <MissionButton testID="cyber-badge-action" kind="primary" shrink icon={action?.icon} label={action!.label} onPress={act} /> : null}
                <Pressable testID="cyber-badge-flip" accessibilityRole="button" accessibilityLabel={t(turned ? 'lmc.staffBadge.flipBack' : 'lmc.staffBadge.flip')} onPress={flip}
                    style={{ flexShrink: words ? 1 : 0, height: 36, minWidth: 36, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: words ? 10 : 0, borderRadius: 12, borderWidth: 1, borderColor: p.insetEdge, backgroundColor: p.inset }}>
                    {words ? <View style={{ flexShrink: 1, minWidth: 0 }}>{word(!turned, t('lmc.staffBadge.flip'))}{word(turned, t('lmc.staffBadge.flipBack'))}</View> : turnIcon}
                </Pressable>
            </View>
        </View>
    );
});
