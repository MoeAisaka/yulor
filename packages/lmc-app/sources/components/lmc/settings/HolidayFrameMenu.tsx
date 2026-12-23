import * as React from 'react';
import { Platform, ScrollView, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { uiSettingsFont, uiSpace, uiStableGutter } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import {
    resolveCalendarSeasonalSkin,
    SEASONAL_SKIN_CATALOG,
    type SeasonalSkinMeta,
    type SeasonalSkinPreference,
} from '@/utils/lmc/seasonalSkin';
import { TierAvatar } from '../YulorTierCard';
import { YulorLogo } from '../YulorLogo';
import { YulorLogoEasterEgg } from '../YulorLogoEasterEgg';
import { usePaneFill, usePaneInset } from './flatSettings';
import { calendarHint, holidayDates, holidayFrameCopy, holidayOverrideNote, holidayStatus, type HolidayFrameCopy } from './holidayFrameCopy';
import { detectHolidayOverride, useHolidayFrames, useOwnTierAvatar } from './holidayFrameState';
import { SettingsBadge, useSettingsTokens } from './settingsPrimitives';

/** Content width from which the gallery is three across; both layouts fill every row. */
const WIDE_AT = 560;
const GAP = 12;

type OwnAvatar = ReturnType<typeof useOwnTierAvatar>;

/**
 * Every holiday look for the avatar and the logo: what is on now, the two modes,
 * and the full year. `embedded` leaves scrolling and side margins to the host.
 */
export function HolidayFrameMenu({ embedded = false }: { embedded?: boolean }) {
    const paneInset = usePaneInset();
    const inPane = usePaneFill();
    const inset = embedded ? 0 : paneInset;
    const zh = isChineseLanguage(getCurrentLanguage());
    const copy = holidayFrameCopy(zh);
    const { preference, live, select } = useHolidayFrames();
    const avatar = useOwnTierAvatar();
    const now = new Date();
    const inSeason = resolveCalendarSeasonalSkin(now);

    // A guess for the first frame, close enough that measuring rarely changes it.
    const { width: windowWidth } = useWindowDimensions();
    const [measured, setMeasured] = React.useState<number | null>(null);
    const guess = inPane && windowWidth >= 680 ? Math.min(1100, windowWidth - 24) - 260 : Math.min(640, windowWidth - 28) - 32;
    const wide = (measured ?? guess) >= WIDE_AT;
    const columns = wide ? 3 : 2;
    const rows = Array.from({ length: SEASONAL_SKIN_CATALOG.length / columns }, (_, row) =>
        SEASONAL_SKIN_CATALOG.slice(row * columns, (row + 1) * columns));

    const body = (
        <View
            testID="holiday-frame-menu"
            onLayout={(event) => {
                const next = Math.round(event.nativeEvent.layout.width);
                if (next > 0) setMeasured(next);
            }}
            style={{ marginHorizontal: inset, gap: uiSpace.xl }}
        >
            <HolidayHero avatar={avatar} preference={preference} live={live} now={now} zh={zh} copy={copy} wide={wide} />

            <View style={{ gap: uiSpace.sm }}>
                <SectionTitle title={copy.modeSection} />
                <View accessibilityRole="radiogroup" style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? GAP : uiSpace.sm }}>
                    <ModeOption
                        testID="holiday-mode-auto"
                        icon="calendar-outline"
                        title={copy.autoTitle}
                        hint={calendarHint(now, zh)}
                        selected={preference === 'auto'}
                        grow={wide}
                        onPress={() => select('auto')}
                    />
                    <ModeOption
                        testID="holiday-mode-off"
                        icon="eye-off-outline"
                        title={copy.offTitle}
                        hint={copy.offHint}
                        selected={preference === 'off'}
                        grow={wide}
                        onPress={() => select('off')}
                    />
                </View>
            </View>

            <View style={{ gap: uiSpace.sm }}>
                <SectionTitle title={copy.gallerySection} hint={copy.galleryHint} />
                <View testID="holiday-gallery" accessibilityRole="radiogroup" style={{ gap: GAP }}>
                    {rows.map((row) => (
                        <View key={row[0].id} testID="holiday-gallery-row" style={{ flexDirection: 'row', gap: GAP }}>
                            {row.map((meta) => (
                                <HolidayCard
                                    key={meta.id}
                                    meta={meta}
                                    avatar={avatar}
                                    dates={holidayDates(meta, now.getFullYear(), zh)}
                                    zh={zh}
                                    copy={copy}
                                    pinned={preference === meta.id}
                                    inSeason={inSeason === meta.id}
                                    onPress={() => select(meta.id)}
                                />
                            ))}
                        </View>
                    ))}
                </View>
            </View>
        </View>
    );

    if (embedded) return body;
    return (
        <ScrollView
            style={[{ flex: 1 }, Platform.OS === 'web' ? uiStableGutter : null]}
            contentContainerStyle={{ paddingTop: uiSpace.lg, paddingBottom: uiSpace.xl }}
        >
            {body}
        </ScrollView>
    );
}

function SectionTitle({ title, hint }: { title: string; hint?: string }) {
    const { theme } = useSettingsTokens();
    return (
        <View style={{ gap: 2 }}>
            <Text accessibilityRole="header" style={{ ...uiSettingsFont.item, color: theme.colors.text, ...Typography.default('semiBold') }}>{title}</Text>
            {hint ? <Text style={{ ...uiSettingsFont.body, color: theme.colors.textSecondary, ...Typography.default() }}>{hint}</Text> : null}
        </View>
    );
}

/** The avatar and logo exactly as the sidebar shows them; the logo can be played with. */
function HolidayHero({ avatar, preference, live, now, zh, copy, wide }: {
    avatar: OwnAvatar;
    preference: SeasonalSkinPreference;
    live: ReturnType<typeof useHolidayFrames>['live'];
    now: Date;
    zh: boolean;
    copy: HolidayFrameCopy;
    wide: boolean;
}) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const status = holidayStatus(preference, now, zh);
    const override = detectHolidayOverride(live, now);
    return (
        <View
            testID="holiday-hero"
            style={{
                borderRadius: tokens.radius.card,
                borderWidth: 1,
                borderColor: tokens.border,
                backgroundColor: tokens.cardBg,
                overflow: 'visible',
                // The logo's burst and pill fly over the sections below.
                zIndex: 1,
            }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: wide ? 28 : 20, paddingHorizontal: wide ? 28 : 20, paddingVertical: 24, overflow: 'visible' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: wide ? 24 : 18, flexShrink: 0, overflow: 'visible' }}>
                    <TierAvatar size={52} {...avatar} seasonalSkin={live} testID="holiday-hero-avatar" />
                    <YulorLogoEasterEgg size={36} borderRadius={10} seasonalSkin={live} testID="holiday-hero-logo" />
                </View>
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <Text testID="holiday-hero-title" style={{ ...uiSettingsFont.page, color: colors.text, ...Typography.default('semiBold') }}>{status.title}</Text>
                    <Text testID="holiday-hero-status" style={{ ...uiSettingsFont.body, color: colors.textSecondary, ...Typography.default() }}>{status.detail}</Text>
                    <Text style={{ ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() }}>{copy.logoHint}</Text>
                </View>
            </View>
            {override ? (
                <View
                    testID="holiday-override-note"
                    style={{ flexDirection: 'row', gap: 8, paddingHorizontal: wide ? 28 : 20, paddingVertical: 12, borderTopWidth: 1, borderTopColor: tokens.divider }}
                >
                    <Ionicons name="link-outline" size={14} color={colors.textSecondary} style={{ marginTop: 1 }} />
                    <Text style={{ flex: 1, minWidth: 0, ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() }}>{holidayOverrideNote(override, zh)}</Text>
                </View>
            ) : null}
        </View>
    );
}

function ModeOption({ testID, icon, title, hint, selected, grow, onPress }: {
    testID: string;
    icon: keyof typeof Ionicons.glyphMap;
    title: string;
    hint: string;
    selected: boolean;
    grow: boolean;
    onPress: () => void;
}) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const accent = tokens.tones.accent;
    return (
        <Pressable
            testID={testID}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            accessibilityLabel={`${title}, ${hint}`}
            onPress={onPress}
            style={({ pressed }) => ({
                ...(grow ? { flex: 1, minWidth: 0 } : {}),
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                minHeight: 60,
                paddingHorizontal: 14,
                paddingVertical: 10,
                borderRadius: tokens.radius.card,
                borderWidth: 1,
                borderColor: selected ? tokens.accent : tokens.border,
                backgroundColor: selected ? accent.bg : tokens.cardElevatedBg,
                opacity: pressed ? 0.8 : 1,
            })}
        >
            <Ionicons name={icon} size={18} color={selected ? accent.fg : colors.textSecondary} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text style={{ ...uiSettingsFont.item, color: colors.text, ...Typography.default('semiBold') }}>{title}</Text>
                <Text style={{ ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() }}>{hint}</Text>
            </View>
            <Ionicons name={selected ? 'checkmark-circle' : 'ellipse-outline'} size={18} color={selected ? tokens.accentInk : tokens.borderStrong} />
        </Pressable>
    );
}

function HolidayCard({ meta, avatar, dates, zh, copy, pinned, inSeason, onPress }: {
    meta: SeasonalSkinMeta;
    avatar: OwnAvatar;
    dates: string;
    zh: boolean;
    copy: HolidayFrameCopy;
    pinned: boolean;
    inSeason: boolean;
    onPress: () => void;
}) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const name = zh ? meta.nameZh : meta.nameEn;
    const frame = zh ? meta.frameTitleZh : meta.frameTitleEn;
    return (
        <Pressable
            testID={`holiday-card-${meta.id}`}
            accessibilityRole="radio"
            accessibilityState={{ checked: pinned }}
            accessibilityLabel={[name, frame, dates, inSeason ? copy.inSeasonBadge : null].filter(Boolean).join(', ')}
            onPress={onPress}
            style={({ pressed }) => ({
                flex: 1,
                minWidth: 0,
                borderRadius: tokens.radius.card,
                borderWidth: 1,
                borderColor: pinned ? tokens.accent : tokens.border,
                backgroundColor: pinned ? tokens.tones.accent.bg : tokens.cardElevatedBg,
                overflow: 'visible',
                opacity: pressed ? 0.8 : 1,
            })}
        >
            {/* Ornaments reach a quarter past the avatar, so the stage leaves that much air and never clips. */}
            <View
                pointerEvents="none"
                style={{ height: 100, paddingTop: 16, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 22, overflow: 'visible' }}
            >
                <TierAvatar size={36} {...avatar} seasonalSkin={meta.id} testID={`holiday-card-avatar-${meta.id}`} />
                <YulorLogo size={22} borderRadius={6} seasonalSkin={meta.id} />
            </View>
            {pinned || inSeason ? (
                <View pointerEvents="none" style={{ position: 'absolute', top: 8, right: 8, flexDirection: 'row', gap: 4 }}>
                    {inSeason ? <SettingsBadge tone="success" label={copy.inSeasonBadge} testID={`holiday-in-season-${meta.id}`} /> : null}
                    {pinned ? <SettingsBadge tone="accent" label={copy.pinnedBadge} testID={`holiday-pinned-${meta.id}`} /> : null}
                </View>
            ) : null}
            <View style={{ paddingHorizontal: 12, paddingBottom: 12, gap: 2 }}>
                <Text style={{ ...uiSettingsFont.item, color: colors.text, textAlign: 'center', ...Typography.default('semiBold') }}>{name}</Text>
                <Text style={{ ...uiSettingsFont.meta, color: colors.textSecondary, textAlign: 'center', ...Typography.default() }}>{frame}</Text>
                <Text style={{ ...uiSettingsFont.meta, color: colors.textSecondary, textAlign: 'center', fontVariant: ['tabular-nums'], ...Typography.default() }}>{dates}</Text>
            </View>
        </Pressable>
    );
}
