import { UI_FONT_CHOICES, CODE_FONT_CHOICES, FONT_HINT_KEYS, codeAssetFont, type AssetFont } from '@/sync/personalizationFonts';
import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { Switch } from '@/components/Switch';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { clearUIFontRetryCooldown, loadUIFont } from '@/utils/personalizationFontAssets';
import { SettingsSelect, type SelectOption } from '../SettingsSelect';
import { YulorLogo } from '../YulorLogo';
import { useSetting, useSettingMutable } from '@/sync/storage';
import {
    BASE_CODE_FONT_SIZE,
    MAX_CHAT_FONT_SIZE,
    MAX_CODE_FONT_SIZE,
    MIN_CHAT_FONT_SIZE,
    MIN_CODE_FONT_SIZE,
    PERSONALIZATION_PRESETS,
    SURFACE_BACKGROUND_PRESETS,
    TEXT_SIZE_PRESET_PX,
    accentColors,
    clampChatFontSize,
    clampCodeFontSize,
    defaultSurfaceSwatch,
    matchingPersonalizationPreset,
    normalizeSurfaceBackgroundHex,
    personalizationMetrics,
    type Personalization,
    type PersonalizationPreset,
} from '@/sync/personalization';
import { resolveModeSafeBackground } from '@/sync/personalizationPalette';
import { lmcColors } from '../lmcColors';
import { saveMyHonorCosmetics, useHonorDirectory, useOwnHonorBubble } from '@/sync/useMemberHonors';
import { requestCommunityTab } from '../honors/communityTabRequest';
import { honorCopy } from '../honors/honorCopy';
import { UserMessageBubbleShell } from '../honors/UserMessageBubbleShell';
import { runSidebarTransition } from '@/utils/sidebarMotion';
import { getCurrentLanguage, t } from '@/text';
import { SmoothChevron, SmoothCollapsible } from '../SmoothCollapsible';

function PxFontSizeStepper({
    testID,
    value,
    min,
    max,
    label,
    onChange,
}: {
    testID: string;
    value: number;
    min: number;
    max: number;
    label: string;
    onChange: (next: number) => void;
}) {
    const { theme } = useUnistyles();
    const rounded = Math.round(value);
    const [draft, setDraft] = React.useState(String(rounded));
    React.useEffect(() => {
        setDraft(String(Math.round(value)));
    }, [value]);

    const commit = React.useCallback((raw: string) => {
        const parsed = Number.parseInt(raw.trim(), 10);
        if (!Number.isFinite(parsed)) {
            setDraft(String(Math.round(value)));
            return;
        }
        const clamped = Math.max(min, Math.min(max, parsed));
        setDraft(String(clamped));
        if (clamped !== Math.round(value)) {
            onChange(clamped);
        }
    }, [value, min, max, onChange]);

    const canDec = rounded > min;
    const canInc = rounded < max;

    return (
        <View
            testID={testID}
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.divider,
                backgroundColor: theme.colors.surfaceHigh,
                paddingHorizontal: 4,
                height: 34,
                gap: 2,
            }}
        >
            <Pressable
                testID={`${testID}-dec`}
                accessibilityRole="button"
                accessibilityLabel={`${label} -1px`}
                disabled={!canDec}
                onPress={() => onChange(Math.max(min, rounded - 1))}
                style={({ pressed }) => ({
                    width: 26,
                    height: 26,
                    borderRadius: 7,
                    alignItems: 'center',
                    justifyContent: 'center',
                    opacity: !canDec ? 0.35 : pressed ? 0.65 : 1,
                })}
            >
                <Text style={{ fontSize: 14, lineHeight: 20, fontWeight: '600', color: theme.colors.text }}>−</Text>
            </Pressable>
            <input
                data-testid={`${testID}-input`}
                type="text"
                inputMode="numeric"
                aria-label={`${label} (px)`}
                value={draft}
                onChange={(e) => setDraft(e.target.value.replace(/[^\d]/g, '').slice(0, 2))}
                onBlur={() => commit(draft)}
                onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                        commit(draft);
                        (e.currentTarget as HTMLInputElement).blur();
                    } else if (e.key === 'Escape') {
                        setDraft(String(Math.round(value)));
                        (e.currentTarget as HTMLInputElement).blur();
                    } else if (e.key === 'ArrowUp') {
                        e.preventDefault();
                        onChange(Math.min(max, rounded + 1));
                    } else if (e.key === 'ArrowDown') {
                        e.preventDefault();
                        onChange(Math.max(min, rounded - 1));
                    }
                }}
                style={{
                    width: 30,
                    height: 24,
                    border: 0,
                    outline: 'none',
                    background: 'transparent',
                    color: theme.colors.text,
                    textAlign: 'center',
                    fontSize: 13,
                    fontWeight: 600,
                    fontFamily: 'inherit',
                }}
            />
            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, marginRight: 2 }}>px</Text>
            <Pressable
                testID={`${testID}-inc`}
                accessibilityRole="button"
                accessibilityLabel={`${label} +1px`}
                disabled={!canInc}
                onPress={() => onChange(Math.min(max, rounded + 1))}
                style={({ pressed }) => ({
                    width: 26,
                    height: 26,
                    borderRadius: 7,
                    alignItems: 'center',
                    justifyContent: 'center',
                    opacity: !canInc ? 0.35 : pressed ? 0.65 : 1,
                })}
            >
                <Text style={{ fontSize: 14, lineHeight: 20, fontWeight: '600', color: theme.colors.text }}>+</Text>
            </Pressable>
        </View>
    );
}

function BubbleLink({ testID, label, onPress }: { testID: string; label: string; onPress: () => void }) {
    const { theme } = useUnistyles();
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} onPress={onPress} style={{ minHeight: 28, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: theme.colors.divider, justifyContent: 'center' }}>
            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.text, fontWeight: '600' }}>{label}</Text>
        </Pressable>
    );
}

function SurfaceBackgroundSetting({
    value,
    onChange,
}: {
    value: Personalization;
    onChange: (key: 'lightBackground' | 'darkBackground', next: string | null) => void;
}) {
    const { theme } = useUnistyles();
    const dark = Boolean(theme.dark);
    const mode = dark ? 'dark' : 'light';
    const field: 'lightBackground' | 'darkBackground' = dark ? 'darkBackground' : 'lightBackground';
    const otherField: 'lightBackground' | 'darkBackground' = dark ? 'lightBackground' : 'darkBackground';
    const activeHex = value[field];
    const otherHex = value[otherField];
    const resolved = resolveModeSafeBackground(activeHex, dark);
    const otherResolved = resolveModeSafeBackground(otherHex, !dark);
    const presets = SURFACE_BACKGROUND_PRESETS[mode];
    const defaultSwatch = defaultSurfaceSwatch(dark);
    const activeSwatch = resolved?.hex ?? defaultSwatch;
    const brand = lmcColors(theme);

    const [open, setOpen] = React.useState(false);
    const [draft, setDraft] = React.useState(activeHex ?? '');
    const skipBlurCommitRef = React.useRef(false);
    const focusStartHexRef = React.useRef<string | null>(activeHex);
    const colorDebounceRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingColorRef = React.useRef<string | null>(null);
    React.useEffect(() => {
        setDraft(activeHex ?? '');
    }, [activeHex, mode]);
    React.useEffect(() => () => {
        if (colorDebounceRef.current) clearTimeout(colorDebounceRef.current);
    }, []);

    const commitColorPicker = React.useCallback((next: string, immediate = false) => {
        if (colorDebounceRef.current) {
            clearTimeout(colorDebounceRef.current);
            colorDebounceRef.current = null;
        }
        if (immediate) {
            pendingColorRef.current = null;
            if (next !== activeHex) onChange(field, next);
            return;
        }
        pendingColorRef.current = next;
        colorDebounceRef.current = setTimeout(() => {
            colorDebounceRef.current = null;
            const pending = pendingColorRef.current;
            pendingColorRef.current = null;
            if (pending && pending !== activeHex) onChange(field, pending);
        }, 70);
    }, [activeHex, field, onChange]);

    const commitDraft = React.useCallback((raw: string) => {
        const trimmed = raw.trim();
        if (!trimmed) {
            if (activeHex !== null) onChange(field, null);
            setDraft('');
            return;
        }
        const normalized = normalizeSurfaceBackgroundHex(trimmed);
        if (normalized) {
            if (normalized !== activeHex) onChange(field, normalized);
            setDraft(normalized);
        } else {
            setDraft(activeHex ?? '');
        }
    }, [activeHex, field, onChange]);

    const triggerLabel = resolved ? resolved.hex : t('personalization.backgroundDefault');
    const currentModeLabel = dark ? t('personalization.backgroundModeDark') : t('personalization.backgroundModeLight');
    const otherModeLabel = dark ? t('personalization.backgroundModeLight') : t('personalization.backgroundModeDark');

    return (
        <>
            <Item
                title={t('personalization.background')}
                subtitle={t('personalization.backgroundHint')}
                subtitleLines={2}
                showChevron={false}
                showDivider={!open}
                rightElement={
                    <Pressable
                        testID="personalization-background-trigger"
                        accessibilityRole="button"
                        accessibilityLabel={t('personalization.background')}
                        accessibilityState={{ expanded: open }}
                        onPress={() => setOpen((prev) => !prev)}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 8,
                            minHeight: 34,
                            paddingHorizontal: 12,
                            paddingVertical: 6,
                            borderRadius: 10,
                            borderWidth: 1,
                            borderColor: open ? brand.brandBorder : theme.colors.divider,
                            backgroundColor: open ? brand.brandSoft : theme.colors.surfaceHigh,
                            opacity: pressed ? 0.78 : 1,
                        })}
                    >
                        <View
                            style={{
                                width: 16,
                                height: 16,
                                borderRadius: 8,
                                backgroundColor: activeSwatch,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                            }}
                        />
                        <Text
                            style={{
                                fontSize: 13,
                                lineHeight: 18,
                                fontWeight: '500',
                                color: theme.colors.text,
                                fontVariant: ['tabular-nums'],
                            }}
                        >
                            {triggerLabel}
                        </Text>
                        <SmoothChevron expanded={open} mode="down-up" size={14} color={theme.colors.textSecondary} />
                    </Pressable>
                }
            />
            <SmoothCollapsible expanded={open} unmountWhenCollapsed>
                <View
                    testID="personalization-background-tray"
                    style={{
                        paddingHorizontal: 16,
                        paddingTop: 4,
                        paddingBottom: 14,
                        gap: 10,
                        borderBottomWidth: 1,
                        borderBottomColor: theme.colors.divider,
                    }}
                >
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                            <View
                                style={{
                                    paddingHorizontal: 8,
                                    paddingVertical: 2,
                                    borderRadius: 6,
                                    backgroundColor: brand.brandSoft,
                                }}
                            >
                                <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: '600', color: brand.brandInk }}>
                                    {currentModeLabel}
                                </Text>
                            </View>
                            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                                {t('personalization.backgroundModeNote')}
                            </Text>
                        </View>
                        {otherResolved ? (
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5 }}>
                                <View
                                    style={{
                                        width: 10,
                                        height: 10,
                                        borderRadius: 5,
                                        backgroundColor: otherResolved.hex,
                                        borderWidth: 1,
                                        borderColor: theme.colors.divider,
                                    }}
                                />
                                <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                                    {`${otherModeLabel} · ${otherResolved.hex}`}
                                </Text>
                            </View>
                        ) : null}
                    </View>

                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        {presets.map((item) => {
                            const selected = (item.hex === null && activeHex === null)
                                || (item.hex !== null && activeHex === item.hex);
                            const presetLabel = item.id === 'default'
                                ? t('personalization.backgroundDefault')
                                : label(item.id);
                            return (
                                <Pressable
                                    key={item.id}
                                    testID={`personalization-bg-preset-${item.id}`}
                                    accessibilityRole="button"
                                    accessibilityLabel={presetLabel}
                                    accessibilityState={{ selected }}
                                    onPress={() => onChange(field, item.hex)}
                                    style={({ pressed }) => ({
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 7,
                                        minHeight: 34,
                                        paddingHorizontal: 10,
                                        paddingVertical: 6,
                                        borderRadius: 10,
                                        borderWidth: 1,
                                        borderColor: selected ? theme.colors.textLink : theme.colors.divider,
                                        backgroundColor: selected ? brand.brandSoft : theme.colors.surfaceHigh,
                                        opacity: pressed ? 0.78 : 1,
                                    })}
                                >
                                    <View
                                        style={{
                                            width: 15,
                                            height: 15,
                                            borderRadius: 8,
                                            backgroundColor: item.swatch,
                                            borderWidth: 1,
                                            borderColor: theme.colors.divider,
                                        }}
                                    />
                                    <Text
                                        style={{
                                            fontSize: 12,
                                            lineHeight: 16,
                                            fontWeight: selected ? '600' : '500',
                                            color: selected ? theme.colors.textLink : theme.colors.text,
                                        }}
                                    >
                                        {presetLabel}
                                    </Text>
                                </Pressable>
                            );
                        })}
                    </View>

                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                            {t('personalization.backgroundCustomHex')}
                        </Text>
                        <input
                            data-testid="personalization-bg-color-input"
                            type="color"
                            aria-label={t('personalization.backgroundCustomHex')}
                            value={activeSwatch}
                            onChange={(e) => {
                                const next = normalizeSurfaceBackgroundHex(e.target.value);
                                if (next) {
                                    setDraft(next);
                                    commitColorPicker(next, false);
                                }
                            }}
                            onBlur={(e) => {
                                const next = pendingColorRef.current ?? normalizeSurfaceBackgroundHex(e.target.value);
                                if (next) commitColorPicker(next, true);
                            }}
                            style={{
                                width: 32,
                                height: 32,
                                padding: 2,
                                borderRadius: 8,
                                border: `1px solid ${theme.colors.divider}`,
                                background: 'transparent',
                                cursor: 'pointer',
                            }}
                        />
                        <input
                            data-testid="personalization-bg-hex-input"
                            type="text"
                            maxLength={7}
                            spellCheck={false}
                            aria-label={t('personalization.backgroundCustomHex')}
                            placeholder={presets[1]?.swatch ?? defaultSwatch}
                            value={draft}
                            onFocus={() => {
                                skipBlurCommitRef.current = false;
                                focusStartHexRef.current = activeHex;
                            }}
                            onChange={(e) => {
                                const raw = e.target.value.replace(/[^#0-9a-fA-F]/g, '').slice(0, 7);
                                setDraft(raw);
                                if (/^#?[0-9a-fA-F]{6}$/.test(raw)) {
                                    const next = normalizeSurfaceBackgroundHex(raw);
                                    if (next && next !== activeHex) onChange(field, next);
                                }
                            }}
                            onBlur={() => {
                                if (skipBlurCommitRef.current) {
                                    skipBlurCommitRef.current = false;
                                    return;
                                }
                                commitDraft(draft);
                            }}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    commitDraft(draft);
                                    (e.currentTarget as HTMLInputElement).blur();
                                } else if (e.key === 'Escape') {
                                    skipBlurCommitRef.current = true;
                                    const revertTo = focusStartHexRef.current;
                                    setDraft(revertTo ?? '');
                                    if (revertTo !== activeHex) onChange(field, revertTo);
                                    (e.currentTarget as HTMLInputElement).blur();
                                }
                            }}
                            style={{
                                width: 96,
                                height: 32,
                                padding: '0 10px',
                                borderRadius: 8,
                                border: `1px solid ${theme.colors.divider}`,
                                background: theme.colors.surfaceHigh,
                                color: theme.colors.text,
                                fontSize: 13,
                                fontWeight: 500,
                                fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
                                outline: 'none',
                            }}
                        />
                        {activeHex !== null ? (
                            <Pressable
                                testID="personalization-bg-reset"
                                accessibilityRole="button"
                                accessibilityLabel={t('personalization.backgroundReset')}
                                onPress={() => onChange(field, null)}
                                style={({ pressed }) => ({
                                    minHeight: 32,
                                    paddingHorizontal: 10,
                                    borderRadius: 8,
                                    borderWidth: 1,
                                    borderColor: theme.colors.divider,
                                    justifyContent: 'center',
                                    opacity: pressed ? 0.72 : 1,
                                })}
                            >
                                <Text style={{ fontSize: 12, lineHeight: 16, fontWeight: '600', color: theme.colors.textSecondary }}>
                                    {t('personalization.backgroundReset')}
                                </Text>
                            </Pressable>
                        ) : null}
                    </View>

                    {resolved?.clamped ? (
                        <Text testID="personalization-bg-clamped-note" style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                            {t('personalization.backgroundClamped')}
                        </Text>
                    ) : null}
                </View>
            </SmoothCollapsible>
        </>
    );
}

type LabelKey = keyof typeof import('@/text/_default').en.personalization;
const label = (key: LabelKey) => t(`personalization.${key}`);

export function PersonalizationSettings({ onReset, colors }: { onReset: () => void; colors: React.ReactNode }) {
    const { theme } = useUnistyles();
    const [value, setValue] = useSettingMutable('personalization');
    const [wide, setWide] = useSettingMutable('chatWideMode');
    const [zen, setZen] = useSettingMutable('zenMode');
    const bubbleColor = useSetting('userMessageBubbleColor');
    const { communityConfig } = useHonorDirectory();
    const communityBubble = useOwnHonorBubble();
    const equippedBubble = communityConfig.honorsEnabled ? communityBubble : null;
    const bubbleCopy = honorCopy();
    const openCommunity = (tab: 'wardrobe' | 'badges' | 'shop') => {
        requestCommunityTab(tab);
        void import('./LmcSettingsDialog').then((m) => m.openLmcSettings('community'));
    };
    const preset = wide ? 'custom' : matchingPersonalizationPreset(value);
    const [replay, setReplay] = React.useState(0);
    const [fontStatus, setFontStatus] = React.useState('loading');
    const [codeFontStatus, setCodeFontStatus] = React.useState('loading');
    React.useEffect(() => {
        const read = () => {
            setFontStatus(document.documentElement.dataset.lmcFontStatus ?? 'loading');
            setCodeFontStatus(document.documentElement.dataset.lmcCodeFontStatus ?? 'loading');
        };
        read(); window.addEventListener('lmc-font-status', read);
        return () => window.removeEventListener('lmc-font-status', read);
    }, []);
    const fontDescription = (font: string) => font in FONT_HINT_KEYS ? t(`personalization.${FONT_HINT_KEYS[font as keyof typeof FONT_HINT_KEYS]}`) : undefined;
    const fontHint = (font: AssetFont, fontStatus: string) => fontStatus === 'loading' ? t('personalization.fontLoading')
        : font === 'claude' ? t(fontStatus === 'original' ? 'personalization.claudeOriginal' : 'personalization.claudeFallback')
        : fontStatus === 'fallback' ? t('personalization.fontFallback')
        : fontDescription(font);
    const update = <K extends keyof Personalization>(key: K, next: Personalization[K]) => setValue({ ...value, [key]: next });
    const metrics = personalizationMetrics(value);
    const isZh = getCurrentLanguage().toLowerCase().startsWith('zh');
    const handleTextSizePreset = (next: Personalization['textSize']) => {
        setValue({ ...value, textSize: next, chatFontSize: null });
    };
    const handleChatFontSizePx = (raw: number) => {
        const next = clampChatFontSize(raw);
        const matchedPreset = (Object.keys(TEXT_SIZE_PRESET_PX) as Array<Personalization['textSize']>)
            .find((key) => TEXT_SIZE_PRESET_PX[key] === next);
        if (matchedPreset) {
            setValue({ ...value, textSize: matchedPreset, chatFontSize: null });
        } else {
            const nearest: Personalization['textSize'] = next <= 14 ? 'small' : next >= 18 ? 'large' : 'normal';
            setValue({ ...value, textSize: nearest, chatFontSize: next });
        }
    };
    const handleCodeFontSizePx = (raw: number) => {
        const next = clampCodeFontSize(raw);
        if (value.chatFontSize === null && value.textSize === 'normal' && next === BASE_CODE_FONT_SIZE) {
            setValue({ ...value, codeFontSize: null });
        } else {
            setValue({ ...value, codeFontSize: next });
        }
    };
    const assets = { uiFont: value.uiFont as AssetFont, codeFont: codeAssetFont(value.codeFont, value.uiFont) };
    const latestAssets = React.useRef(assets);
    latestAssets.current = assets;
    const chooseFont = (key: 'uiFont' | 'codeFont', next: Personalization['uiFont' | 'codeFont']) => {
        const chosen: Personalization = { ...value, [key]: next };
        const asset = key === 'uiFont' ? chosen.uiFont : codeAssetFont(chosen.codeFont, chosen.uiFont);
        clearUIFontRetryCooldown(asset);
        if (next !== value[key]) { setValue(chosen); return; }
        // Same choice again: nothing changes for PersonalizationRuntime to react
        // to, so a font that failed is asked for again here.
        const slot = key === 'uiFont' ? 'lmcFontStatus' : 'lmcCodeFontStatus';
        if (typeof document === 'undefined' || document.documentElement.dataset[slot] !== 'fallback') return;
        const publish = (status: string) => {
            if (latestAssets.current[key] !== asset) return;
            document.documentElement.dataset[slot] = status;
            window.dispatchEvent(new Event('lmc-font-status'));
        };
        publish('loading');
        void loadUIFont(asset).then(publish, () => publish('fallback'));
    };
    const option = <T extends keyof typeof import('@/text/_default').en.personalization>(key: T): SelectOption<T> => ({ value: key, label: label(key) });
    const row = <K extends Exclude<keyof Personalization, 'chatFontSize' | 'codeFontSize' | 'lightBackground' | 'darkBackground'>>(key: K, options: SelectOption<Personalization[K]>[], subtitle?: string) => (
        <Item key={key} title={label(key)} subtitle={subtitle} subtitleLines={key === 'uiFont' || key === 'codeFont' ? 0 : 2} showChevron={false}
            rightElement={<SettingsSelect title={label(key)} value={value[key]} options={options} onChange={next => { if (key === 'uiFont' || key === 'codeFont') chooseFont(key, next as Personalization['uiFont' | 'codeFont']); else update(key, next); }} />} />
    );
    const presetCard = { minHeight: 44, justifyContent: 'center' as const, paddingHorizontal: 16, paddingVertical: 12, borderRadius: 12, backgroundColor: theme.colors.surfaceHigh };
    const replayButton = { minHeight: 32, justifyContent: 'center' as const, paddingHorizontal: 16, paddingVertical: 6, borderRadius: 9, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surfaceHigh };
    return <>
        <ItemGroup title={t('personalization.title')} footer={t('personalization.local')}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, padding: 12 }}>
                {(Object.keys(PERSONALIZATION_PRESETS) as PersonalizationPreset[]).map(key => <Pressable key={key}
                    accessibilityRole="button" accessibilityLabel={label(key)} accessibilityState={{ selected: preset === key }}
                    onPress={() => { setValue({ ...PERSONALIZATION_PRESETS[key] }); setWide(false); }}
                    style={[presetCard, { flexGrow: 1, flexBasis: 140, borderWidth: 1, borderColor: preset === key ? theme.colors.textLink : theme.colors.divider }]}>
                    <Text style={{ fontSize: 14, lineHeight: 20, fontWeight: '600', color: preset === key ? theme.colors.textLink : theme.colors.text }}>{label(key)}{preset === key ? ' ✓' : ''}</Text>
                    <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, marginTop: 4 }}>{t(`personalization.${key}Hint`)}</Text>
                </Pressable>)}
            </View>
            {preset === 'custom' && <Text style={{ color: theme.colors.textSecondary, paddingHorizontal: 12, paddingBottom: 8 }}>{t('personalization.custom')}</Text>}
            {row('chrome', [{value: 'standard', label: t('personalization.chromeStandard')}, {value: 'terminal', label: t('personalization.terminal')}], t('personalization.chromeHint'))}
            {row('readingStyle', (['standard', 'editorial', 'academic'] as const).map(key => ({ value: key, label: t(`personalization.reading${key === 'standard' ? 'Standard' : key === 'editorial' ? 'Editorial' : 'Academic'}`), description: t(`personalization.reading${key === 'standard' ? 'Standard' : key === 'editorial' ? 'Editorial' : 'Academic'}Hint`) })), t('personalization.readingStyleHint'))}
            <View style={{ marginHorizontal: 12, paddingVertical: 16, gap: 8, borderTopWidth: 1, borderTopColor: theme.colors.divider }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <YulorLogo size={20} borderRadius={6} />
                        <Text style={{ color: theme.colors.textSecondary, fontSize: 13, lineHeight: 18 }}>{t('personalization.preview')}</Text>
                    </View>
                    <Pressable hitSlop={6} accessibilityRole="button" onPress={() => setReplay(n => n + 1)} style={({ pressed }) => [replayButton, pressed && { opacity: 0.72 }]}>
                        <Text style={{ color: theme.colors.textLink, fontSize: 13, lineHeight: 18 }}>{t('personalization.replay')}</Text>
                    </Pressable>
                </View>
                <View key={replay} {...{ dataSet: { lmcMessage: 'true', lmcPersonalizationPreview: 'true' } }} style={{ gap: theme.personalization.messageGap }}>
                    <UserMessageBubbleShell testID="personalization-preview-bubble" bubble={equippedBubble} baseTheme={bubbleColor} accent={value.accent} dataSet={{ lmcSurface: 'panel' }} style={{ alignSelf: 'flex-end', maxWidth: '88%', borderWidth: 1, borderRadius: 12, paddingHorizontal: 12, overflow: 'hidden' }}>
                        <MarkdownView presentation="plain" markdown={t('personalization.previewUser')} />
                    </UserMessageBubbleShell>
                    <MarkdownView markdown={t('personalization.previewReply') + '\n\n```ts\n// LMC · 中文注释 / code\nconst workspace = "LMC";\n```'} />
                </View>
            </View>
        </ItemGroup>
        <ItemGroup title={t('personalization.motion')}>
            {row('motion', ['off', 'gentle', 'full'].map(key => option(key as Personalization['motion'])), t('personalization.motionHint'))}
        </ItemGroup>
        <ItemGroup title={t('personalization.typography')}>
            {row('uiFont', UI_FONT_CHOICES.map(key => ({ ...option(key), description: fontDescription(key) })), fontHint(value.uiFont, fontStatus))}
            {row('codeFont', CODE_FONT_CHOICES.map(key => ({ ...option(key), description: fontDescription(key) })), fontHint(codeAssetFont(value.codeFont, value.uiFont), codeFontStatus))}
            <Item
                key="textSize"
                title={label('textSize')}
                showChevron={false}
                rightElement={
                    <SettingsSelect
                        title={label('textSize')}
                        value={value.textSize}
                        options={['small', 'normal', 'large'].map(key => option(key as Personalization['textSize']))}
                        onChange={handleTextSizePreset}
                    />
                }
            />
            <Item
                key="chatFontSize"
                title={isZh ? '对话基础字号' : 'Chat font size'}
                subtitle={isZh ? '精确调整对话正文基础字号，范围 12–22 px' : 'Adjust base font size for chat prose (12–22 px)'}
                subtitleLines={2}
                showChevron={false}
                rightElement={
                    <PxFontSizeStepper
                        testID="personalization-chat-font-size"
                        value={metrics.chatFontSize}
                        min={MIN_CHAT_FONT_SIZE}
                        max={MAX_CHAT_FONT_SIZE}
                        label={isZh ? '对话基础字号' : 'Chat font size'}
                        onChange={handleChatFontSizePx}
                    />
                }
            />
            <Item
                key="codeFontSize"
                title={isZh ? '代码字体大小' : 'Code font size'}
                subtitle={isZh ? '独立调整代码块、编辑器与差异视图字号，范围 11–20 px' : 'Adjust font size for code blocks, editor, and diffs (11–20 px)'}
                subtitleLines={2}
                showChevron={false}
                rightElement={
                    <PxFontSizeStepper
                        testID="personalization-code-font-size"
                        value={metrics.codeFontSize}
                        min={MIN_CODE_FONT_SIZE}
                        max={MAX_CODE_FONT_SIZE}
                        label={isZh ? '代码字体大小' : 'Code font size'}
                        onChange={handleCodeFontSizePx}
                    />
                }
            />
            {row('lineHeight', ['compact', 'normal', 'relaxed'].map(key => option(key as Personalization['lineHeight'])))}
        </ItemGroup>
        <ItemGroup title={t('personalization.colors')}>
            {row('accent', (Object.keys(accentColors) as Personalization['accent'][]).map(key => ({ ...option(key), leading: <View style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: accentColors[key][theme.dark ? 'dark' : 'light'] }} /> })))}
            <SurfaceBackgroundSetting value={value} onChange={(field, next) => update(field, next)} />
            {colors}
            {communityConfig.honorsEnabled && (equippedBubble || communityConfig.pointsShopEnabled) ? (
                <View testID="personalization-bubble-status" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 10 }}>
                    {equippedBubble ? (
                        <>
                            <Text style={{ flexGrow: 1, flexShrink: 1, flexBasis: 180, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>{bubbleCopy.bubbleOverrides}</Text>
                            <BubbleLink testID="personalization-bubble-unequip" label={bubbleCopy.unequip} onPress={() => { void saveMyHonorCosmetics({ bubbleId: null }).catch(() => {}); }} />
                            <BubbleLink testID="personalization-bubble-wardrobe" label={bubbleCopy.bubbleWardrobe} onPress={() => openCommunity('badges')} />
                        </>
                    ) : (
                        <BubbleLink testID="personalization-bubble-shop" label={bubbleCopy.bubbleShopLink} onPress={() => openCommunity('shop')} />
                    )}
                </View>
            ) : null}
        </ItemGroup>
        <ItemGroup title={t('personalization.layout')}>
            {row('density', ['compact', 'comfortable'].map(key => option(key as Personalization['density'])))}
            {row('sidebarWidth', ['narrow', 'normal', 'wide'].map(key => option(key as Personalization['sidebarWidth'])))}
            <Item title={t('personalization.contentWidth')} showChevron={false} rightElement={<SettingsSelect<'reading' | 'standard' | 'wide'>
                title={t('personalization.contentWidth')} value={wide ? 'wide' : value.contentWidth}
                options={(['reading', 'standard', 'wide'] as const).map(key => key === 'standard' ? { value: key, label: t('personalization.normal') } : option(key))}
                onChange={next => { setWide(next === 'wide'); if (next !== 'wide') update('contentWidth', next); }} />} />
            <Item title={t('personalization.zen')} subtitle={t('personalization.zenHint')} showChevron={false} rightElement={<Switch value={zen} onValueChange={(next) => runSidebarTransition(() => setZen(next))} />} />
        </ItemGroup>
        <ItemGroup>
            <Item title={t('personalization.reset')} subtitle={t('personalization.resetHint')} subtitleLines={0} showChevron={false} titleStyle={{ color: theme.colors.textLink }} onPress={onReset} />
        </ItemGroup>
    </>;
}
