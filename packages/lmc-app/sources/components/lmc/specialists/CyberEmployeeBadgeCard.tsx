/** A cyber employee's badge, made like the one on a lanyard: a slot, a portrait, a number and a barcode. */
import * as React from 'react';
import { Image, ScrollView, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Circle, Defs, LinearGradient, Path, Rect, Stop } from 'react-native-svg';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcColors } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { accentColors } from '@/sync/personalization';
import { mixHex } from '@/sync/personalizationPalette';
import { t } from '@/text';
import { badgeCode, badgeLook, barcodePath, staffNumber } from '@/utils/lmc/cyberBadge';
import { isWeb, print, useBriefingImage } from '../briefings/loungeTheme';
import { MissionButton } from '../missionUi';
import { YulorLogo } from '../YulorLogo';
import { CyberBadgePoster, posterBadgeWidth, posterDockWidth } from './CyberBadgePoster';
import type { BadgeTone, CyberBadge } from './cyberBadgeModel';

const RADIUS = 22;
const BAR = 6;
const BARCODE_HEIGHT = 34;
/** Across the top, in Yulor's own accents. */
const BAND = [accentColors.purple.light, accentColors.blue.light, accentColors.green.light, accentColors.amber.light, accentColors.rose.light];
const PALE = '#F5F5F5';
/** The lights of a drawn portrait: a deep and a middle ground, and the glow, from each accent. */
const LOOKS = Object.values(accentColors).map(({ light, dark }) => [mixHex(light, print.ink, 0.74), mixHex(light, print.ink, 0.3), mixHex(dark, '#FFFFFF', 0.35)] as const);

const STAR = 'M12 0C12.8 7.5 16.5 11.2 24 12C16.5 12.8 12.8 16.5 12 24C11.2 16.5 7.5 12.8 0 12C7.5 11.2 11.2 7.5 12 0Z';

/** The badge is an object of its own: the same card on any background, one for each colour mode. */
export function useBadgePalette() {
    const { theme } = useUnistyles();
    const dark = Boolean(theme?.dark);
    const card = dark ? '#27272A' : '#FFFFFF';
    const ink = dark ? PALE : print.ink;
    const sub = dark ? print.line : '#575757';
    const accent = lmcColors(theme).brandInk;
    const amber = accentColors.amber[dark ? 'dark' : 'light'];
    return {
        dark, card, ink, sub, accent,
        edge: mixHex(card, ink, 0.14),
        slot: dark ? print.ink : mixHex(card, ink, 0.1),
        slotEdge: mixHex(card, ink, 0.18),
        inset: mixHex(card, accent, dark ? 0.08 : 0.05),
        insetEdge: mixHex(card, accent, 0.18),
        frame: dark ? mixHex(card, ink, 0.12) : card,
        star: dark ? amber : mixHex(amber, accentColors.amber.dark, 0.5),
        tones: {
            active: dark ? '#4ADE80' : '#15803D',
            scheduled: accent,
            attention: amber,
            idle: sub,
        } satisfies Record<BadgeTone, string>,
    };
}

function Star({ size, color, style }: { size: number; color: string; style: object }) {
    return <View pointerEvents="none" style={{ position: 'absolute', width: size, height: size, ...style }}><Svg width={size} height={size} viewBox="0 0 24 24"><Path d={STAR} fill={color} /></Svg></View>;
}

/** Drawn when there is no picture: a small android at the shoulders, in one of five lights. */
function DrawnPortrait({ id, size }: { id: string; size: number }) {
    const look = badgeLook(id, LOOKS.length);
    const [deep, mid, light] = LOOKS[look];
    const ground = `cyber-badge-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    return (
        <Svg testID="cyber-badge-drawn" width={size} height={size} viewBox="0 0 100 100">
            <Defs><LinearGradient id={ground} x1="0" y1="0" x2="1" y2="1"><Stop offset="0" stopColor={deep} /><Stop offset="1" stopColor={mid} /></LinearGradient></Defs>
            <Rect width="100" height="100" fill={`url(#${ground})`} />
            <Circle cx="50" cy="46" r="36" fill="none" stroke={light} strokeOpacity="0.16" />
            <Circle cx="50" cy="46" r="45" fill="none" stroke={light} strokeOpacity="0.09" />
            <Path d="M14 100C15 82 28 75 41 73H59C72 75 85 82 86 100Z" fill={print.ink} />
            <Path d="M41 73L50 86L59 73L56 66H44Z" fill={PALE} />
            <Path d="M50 78L53.5 82L51.5 100H48.5L46.5 82Z" fill={mid} />
            <Path d="M50 21V13" stroke={light} strokeWidth="2" strokeLinecap="round" />
            <Circle cx="50" cy="11.5" r="3" fill={light} />
            <Rect x="21" y="39" width="7" height="15" rx="3.5" fill={light} />
            <Rect x="72" y="39" width="7" height="15" rx="3.5" fill={light} />
            <Rect x="26" y="21" width="48" height="48" rx="19" fill={PALE} />
            <Rect x="32" y="32" width="36" height="25" rx="12.5" fill={print.ink} />
            {look % 2 === 0
                ? <><Circle cx="42.5" cy="44" r="3.4" fill={light} /><Circle cx="57.5" cy="44" r="3.4" fill={light} /></>
                : <Path d="M39 45.5Q42.5 40.5 46 45.5M54 45.5Q57.5 40.5 61 45.5" stroke={light} strokeWidth="2.6" strokeLinecap="round" fill="none" />}
            <Path d="M46.5 51.5Q50 54 53.5 51.5" stroke={light} strokeWidth="1.6" strokeLinecap="round" fill="none" />
        </Svg>
    );
}

export interface CyberEmployeeBadgeCardProps {
    badge: CyberBadge;
    /** The room the card has; it is laid out for exactly this. */
    width: number;
    /** Makes the portrait and the name open something, the full badge as a rule. */
    onOpen?: () => void;
    /** Optional close control embedded in the lanyard slot row when presented standalone without an outer window. */
    onClose?: () => void;
    /** Tightens vertical rhythm so the standalone floating card fits cleanly in a single viewport without clipping. */
    compact?: boolean;
    /** Keeps long duties to a few lines, where badges hang side by side. */
    brief?: boolean;
    /** Below the badge's own print, for what can be done from here. */
    children?: React.ReactNode;
    testID?: string;
}

export const CyberEmployeeBadgeCard = React.memo(function CyberEmployeeBadgeCard({ badge, width, onOpen, onClose, compact = false, brief = false, children, testID }: CyberEmployeeBadgeCardProps) {
    const p = useBadgePalette();
    const picture = useBriefingImage(badge.avatarUrl);
    const narrow = width < 320;
    const pad = narrow ? 16 : compact ? 20 : 24;
    const inner = width - pad * 2 - 2;
    const portrait = Math.round(Math.min(narrow ? 124 : compact ? 136 : 168, inner * (compact ? 0.52 : 0.6)));
    const barcodeHeight = compact ? 28 : BARCODE_HEIGHT;
    const number = staffNumber(badge.id, badge.badgeNumber);
    const code = badgeCode(badge.id, badge.badgeNumber);
    const bars = React.useMemo(() => barcodePath(code, barcodeHeight), [code, barcodeHeight]);
    const tone = p.tones[badge.status.tone];
    const small = { fontSize: 12, lineHeight: 18, color: p.sub, ...Typography.default() };

    const face = (
        <View style={{ alignItems: 'center', gap: compact ? 8 : 12 }}>
            <View style={{ width: inner, alignItems: 'center' }}>
                <Star size={16} color={p.star} style={{ left: narrow ? 6 : 14, top: Math.round(portrait * 0.3) }} />
                <Star size={20} color={p.star} style={{ right: narrow ? 10 : 24, top: Math.round(portrait * 0.16) }} />
                <Star size={10} color={p.star} style={{ right: narrow ? 2 : 12, top: Math.round(portrait * 0.36) }} />
                <View style={{ padding: 4, borderRadius: 20, backgroundColor: p.frame, borderWidth: 1, borderColor: p.edge, boxShadow: p.dark ? '0 6px 18px rgba(0,0,0,.35)' : '0 6px 18px rgba(20,23,31,.12)' }}>
                    <View style={{ width: portrait, height: portrait, borderRadius: 15, overflow: 'hidden', backgroundColor: print.paper }}>
                        {picture.src
                            ? <Image testID="cyber-badge-picture" source={{ uri: picture.src }} accessibilityLabel={badge.name} style={{ width: portrait, height: portrait }} />
                            : <DrawnPortrait id={badge.id} size={portrait} />}
                        <View style={{ position: 'absolute', right: 6, bottom: 6, paddingHorizontal: 7, paddingVertical: 2, borderRadius: 7, backgroundColor: 'rgba(14,16,22,.86)' }}>
                            <Text style={{ fontSize: 10, lineHeight: 14, letterSpacing: 0.3, color: '#FFFFFF', ...Typography.default('semiBold') }}>OFFICIAL AI</Text>
                        </View>
                    </View>
                </View>
            </View>
            <View style={{ alignItems: 'center', gap: 2, maxWidth: inner }}>
                <Text numberOfLines={2} style={{ fontSize: narrow ? 21 : compact ? 24 : 28, lineHeight: narrow ? 28 : compact ? 31 : 36, letterSpacing: 0.5, textAlign: 'center', color: p.ink, ...Typography.default('semiBold'), fontWeight: '700' }}>{badge.name}</Text>
                <Text numberOfLines={1} style={{ fontSize: narrow ? 10 : 11, lineHeight: 16, letterSpacing: narrow ? 1 : 1.5, color: p.sub, ...Typography.default('semiBold') }}>{badge.subtitle}</Text>
            </View>
        </View>
    );

    return (
        <View testID={testID} style={{ width, flexGrow: 1, borderRadius: RADIUS, borderWidth: 1, borderColor: p.edge, backgroundColor: p.card, overflow: 'hidden', boxShadow: p.dark ? '0 20px 48px -12px rgba(0,0,0,.72)' : '0 20px 48px -14px rgba(20,23,31,.28)' }}>
            <View style={{ flexDirection: 'row', height: BAR }}>
                {BAND.map((color) => <View key={color} style={{ flex: 1, backgroundColor: color }} />)}
            </View>
            <View style={{ flexGrow: 1, paddingHorizontal: pad, paddingTop: compact ? 10 : 12, paddingBottom: compact ? 14 : 16, gap: compact ? 10 : 13 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: onClose ? 28 : 13 }}>
                    <View style={{ width: onClose ? 28 : 0 }} />
                    <View style={{ width: narrow ? 64 : 80, height: 13, borderRadius: 7, backgroundColor: p.slot, borderWidth: 1, borderColor: p.slotEdge, boxShadow: p.dark ? 'inset 0 1px 2px rgba(0,0,0,.6)' : 'inset 0 1px 2px rgba(20,23,31,.16)' }} />
                    {onClose ? (
                        <Pressable
                            testID="cyber-badge-close"
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.dialogs.closeDialog', { title: t('lmc.staffBadge.title') })}
                            onPress={onClose}
                            hitSlop={8}
                            style={({ pressed }) => ({
                                width: 28,
                                height: 28,
                                borderRadius: 14,
                                alignItems: 'center',
                                justifyContent: 'center',
                                backgroundColor: pressed ? p.slot : 'transparent',
                            })}
                        >
                            <Ionicons name="close" size={18} color={p.sub} />
                        </Pressable>
                    ) : <View style={{ width: 0 }} />}
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                    <View style={{ flexShrink: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                        <YulorLogo size={20} />
                        <Text style={{ flexShrink: 0, fontSize: 15, lineHeight: 22, color: p.ink, ...Typography.default('semiBold'), fontWeight: '700' }}>Yulor</Text>
                        {narrow ? null : <Text numberOfLines={1} style={{ flexShrink: 1, ...small }}>{t('lmc.staffBadge.center')}</Text>}
                    </View>
                    <View style={{ flexShrink: 0, maxWidth: '58%', flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 9, paddingVertical: 2, borderRadius: 12, borderWidth: 1, borderColor: tone }}>
                        <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: tone }} />
                        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 18, color: tone, ...Typography.default('semiBold') }}>{badge.status.label}</Text>
                    </View>
                </View>
                {onOpen
                    ? <Pressable interaction="none" testID={testID ? `${testID}-open` : undefined} accessibilityRole="button" accessibilityLabel={t('lmc.staffBadge.open', { name: badge.name })} onPress={onOpen} style={({ pressed }) => ({ borderRadius: 16, opacity: pressed ? 0.85 : 1 })}>{face}</Pressable>
                    : face}
                <View style={{ flexDirection: 'row', alignItems: 'stretch', borderRadius: 12, borderWidth: 1, borderColor: p.insetEdge, backgroundColor: p.inset, paddingVertical: compact ? 8 : 10, paddingHorizontal: narrow ? 10 : 14 }}>
                    <View style={{ flex: 1, minWidth: 0, paddingRight: 10 }}>
                        <Text numberOfLines={1} style={small}>{t('lmc.staffBadge.role')}</Text>
                        <Text numberOfLines={2} style={{ fontSize: narrow ? 14 : 16, lineHeight: narrow ? 20 : 23, color: p.ink, ...Typography.default('semiBold') }}>{badge.role}</Text>
                    </View>
                    <View style={{ width: 1, backgroundColor: p.insetEdge }} />
                    <View style={{ flexShrink: 0, paddingLeft: narrow ? 10 : 14 }}>
                        <Text numberOfLines={1} style={small}>{t('lmc.staffBadge.staffId')}</Text>
                        <Text testID="cyber-badge-number" style={{ fontSize: narrow ? 16 : 20, lineHeight: 24, color: p.accent, ...Typography.mono('semiBold') }}>{`NO.${number}`}</Text>
                    </View>
                </View>
                <View style={{ flexGrow: 1, gap: compact ? 4 : 6 }}>
                    {badge.facts.map((fact) => (
                        <View key={fact.label} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                            <Text numberOfLines={2} style={{ width: narrow ? 58 : 76, flexShrink: 0, fontSize: 13, lineHeight: 19, color: p.sub, ...Typography.default() }}>{fact.label}</Text>
                            <Text numberOfLines={brief ? 3 : undefined} style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 19, color: p.ink, ...Typography.default('semiBold') }}>{fact.value}</Text>
                        </View>
                    ))}
                </View>
                <View style={{ alignItems: 'center', gap: compact ? 4 : 5, paddingTop: compact ? 10 : 14, borderTopWidth: 1, borderTopColor: p.edge }}>
                    {/* Always dark bars on a light ground, or a scanner reads nothing. */}
                    <View style={{ paddingHorizontal: p.dark ? 10 : 0, paddingVertical: p.dark ? 5 : 0, borderRadius: 6, backgroundColor: p.dark ? PALE : p.card }}>
                        <Svg testID="cyber-badge-barcode" width={Math.min(inner - (p.dark ? 20 : 0), narrow ? 200 : 250)} height={barcodeHeight} viewBox={`0 0 ${bars.width} ${barcodeHeight}`} preserveAspectRatio="none"><Path d={bars.d} fill={print.ink} /></Svg>
                    </View>
                    <Text numberOfLines={1} style={{ fontSize: narrow ? 9 : 11, lineHeight: 15, color: p.ink, ...Typography.mono() }}>{`ID: ${code} · ACTIVE 24/7`}</Text>
                    <Text numberOfLines={2} style={{ textAlign: 'center', fontSize: 11, lineHeight: 15, color: p.sub, ...Typography.default() }}>{t('lmc.staffBadge.tagline')}</Text>
                </View>
                {children}
            </View>
        </View>
    );
});

export interface CyberBadgeAction { label: string; icon?: React.ComponentProps<typeof MissionButton>['icon']; onPress: () => void }

/** Frameless floating lanyard badge modal: renders the physical badge directly over the backdrop with no outer window chrome. */
export const CyberEmployeeBadgeDialog = React.memo(function CyberEmployeeBadgeDialog({ badge, action, onClose }: { badge: CyberBadge; action?: CyberBadgeAction | null; onClose?: () => void }) {
    const { width, height } = useWindowDimensions();
    const availWidth = Math.max(0, width - 28);
    const cardWidth = Math.min(392, availWidth > 0 ? availWidth : width);
    const compact = height < 860;
    const availHeight = Math.max(0, height - 28);
    const maxModalHeight = availHeight > 0 ? availHeight : height;
    const palette = useBadgePalette();
    const poster = useBriefingImage(badge.posterUrl || (badge.flipPortrait ? badge.avatarUrl : null));
    // A poster that cannot be shown leaves the classic print, never an empty card.
    if (badge.flipPortrait || poster.state === 'loading' || poster.state === 'ready') {
        const posterWidth = posterBadgeWidth(cardWidth, maxModalHeight);
        const dockWidth = posterDockWidth(posterWidth, width);
        return (
            <View
                testID="cyber-badge-dialog"
                {...(isWeb ? { role: 'dialog', 'aria-label': t('lmc.staffBadge.title'), dataSet: { lmcDialog: 'true' } } : {})}
                style={{ width: Math.max(posterWidth, dockWidth), alignItems: 'center' }}
            >
                <CyberBadgePoster badge={badge} src={poster.src} fallback={badge.flipPortrait && poster.state !== 'loading' ? <DrawnPortrait id={badge.id} size={posterWidth} /> : undefined} width={posterWidth} dockWidth={dockWidth} palette={palette} action={action} onClose={onClose} />
            </View>
        );
    }
    return (
        <View
            testID="cyber-badge-dialog"
            {...(isWeb ? { role: 'dialog', 'aria-label': t('lmc.staffBadge.title'), dataSet: { lmcDialog: 'true' } } : {})}
            style={{ width: cardWidth, maxHeight: maxModalHeight, alignItems: 'center' }}
        >
            <ScrollView
                style={{ width: cardWidth, flexShrink: 1 }}
                contentContainerStyle={{ alignItems: 'center' }}
                showsVerticalScrollIndicator={false}
            >
                <CyberEmployeeBadgeCard badge={badge} width={cardWidth} onClose={onClose} compact={compact} testID="cyber-badge">
                    {action ? (
                        <View style={{ alignItems: 'center', paddingTop: compact ? 4 : 6 }}>
                            <MissionButton
                                testID="cyber-badge-action"
                                kind="primary"
                                icon={action.icon}
                                label={action.label}
                                onPress={() => { onClose?.(); action.onPress(); }}
                            />
                        </View>
                    ) : null}
                </CyberEmployeeBadgeCard>
            </ScrollView>
        </View>
    );
});

export function openCyberEmployeeBadge(badge: CyberBadge, action?: CyberBadgeAction | null): void {
    Modal.show({ component: CyberEmployeeBadgeDialog, props: { badge, action }, blurBackdrop: isWeb });
}

/** Miniature lanyard ID card hanging off the edge of a digital employee's avatar to invite one-tap inspection. */
const MiniBadgePendant = React.memo(function MiniBadgePendant({ id, tone }: { id: string; tone?: BadgeTone }) {
    const p = useBadgePalette();
    const look = badgeLook(id, LOOKS.length);
    const accentDot = tone ? p.tones[tone] : LOOKS[look][2];
    return (
        <View
            testID="cyber-avatar-mini-badge"
            pointerEvents="none"
            style={{
                position: 'absolute',
                right: -7,
                bottom: -5,
                width: 21,
                height: 26,
                borderRadius: 4,
                backgroundColor: p.card,
                borderWidth: 1,
                borderColor: p.edge,
                overflow: 'hidden',
                transform: [{ rotate: '-8deg' }],
                boxShadow: p.dark ? '0 3px 8px rgba(0,0,0,.55)' : '0 3px 8px rgba(20,23,31,.22)',
            }}
        >
            <View style={{ flexDirection: 'row', height: 2.5 }}>
                {BAND.map((color) => <View key={color} style={{ flex: 1, backgroundColor: color }} />)}
            </View>
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'space-between', paddingVertical: 2.5, paddingHorizontal: 3 }}>
                <View style={{ width: 7, height: 1.5, borderRadius: 1, backgroundColor: p.slotEdge }} />
                <View style={{ width: 11, height: 7, borderRadius: 2, backgroundColor: p.inset, borderWidth: 0.75, borderColor: p.insetEdge, alignItems: 'center', justifyContent: 'center' }}>
                    <View style={{ width: 4, height: 4, borderRadius: 2, backgroundColor: accentDot }} />
                </View>
                <View style={{ width: 11, gap: 1.5, alignItems: 'center' }}>
                    <View style={{ width: 11, height: 1.5, borderRadius: 1, backgroundColor: p.ink, opacity: 0.65 }} />
                    <View style={{ width: 8, height: 1.5, borderRadius: 1, backgroundColor: p.sub, opacity: 0.55 }} />
                </View>
            </View>
        </View>
    );
});

export interface CyberEmployeeAvatarWithBadgeProps {
    id: string;
    name: string;
    avatarUrl?: string | null;
    tone?: BadgeTone;
    size?: number;
    muted?: boolean;
    showMiniBadge?: boolean;
    onOpen?: () => void;
    testID?: string;
}

/** Unified badge-derived avatar with an exposed hanging mini ID card pendant; tapping opens the full lanyard badge. */
export const CyberEmployeeAvatarWithBadge = React.memo(function CyberEmployeeAvatarWithBadge({
    id,
    name,
    avatarUrl,
    tone,
    size = 48,
    muted = false,
    showMiniBadge = true,
    onOpen,
    testID,
}: CyberEmployeeAvatarWithBadgeProps) {
    const p = useBadgePalette();
    const picture = useBriefingImage(avatarUrl);
    const radius = Math.max(10, Math.round(size * 0.27));
    const inner = (
        <View style={{ width: size, height: size, position: 'relative', flexShrink: 0, opacity: muted ? 0.58 : 1 }}>
            <View
                style={{
                    width: size,
                    height: size,
                    borderRadius: radius,
                    overflow: 'hidden',
                    borderWidth: 1,
                    borderColor: p.edge,
                    backgroundColor: p.card,
                    boxShadow: p.dark ? '0 3px 10px rgba(0,0,0,.32)' : '0 3px 10px rgba(20,23,31,.1)',
                }}
            >
                <View style={{ flexDirection: 'row', height: 2.5, width: '100%' }}>
                    {BAND.map((color) => <View key={color} style={{ flex: 1, backgroundColor: color }} />)}
                </View>
                <View style={{ flex: 1, overflow: 'hidden', backgroundColor: print.paper }}>
                    {picture.src
                        ? <Image testID="cyber-avatar-picture" source={{ uri: picture.src }} accessibilityLabel={name} style={{ width: size - 2, height: size - 4.5 }} />
                        : <DrawnPortrait id={id} size={size - 2} />}
                </View>
            </View>
            {showMiniBadge ? <MiniBadgePendant id={id} tone={tone} /> : null}
        </View>
    );

    if (!onOpen) return <View testID={testID}>{inner}</View>;
    return (
        <Pressable
            interaction="none"
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={t('lmc.staffBadge.open', { name })}
            tooltip={t('lmc.staffBadge.title')}
            onPress={onOpen}
            hitSlop={{ top: 4, bottom: 6, left: 4, right: 8 }}
            style={({ pressed }) => ({
                flexShrink: 0,
                paddingRight: showMiniBadge ? 6 : 0,
                paddingBottom: showMiniBadge ? 4 : 0,
                opacity: pressed ? 0.84 : 1,
                transform: [{ scale: pressed ? 0.97 : 1 }],
            })}
        >
            {inner}
        </Pressable>
    );
});
