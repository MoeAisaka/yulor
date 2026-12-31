/** The main chat shell in small: rail of chats, header, a short talk and the composer, all in a skin's own colours. */
import * as React from 'react';
import { Image, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useHonorAssetUrl } from '@/sync/useMemberHonors';
import { t } from '@/text';
import { DEFAULT_SHELL_SKIN_TOKENS, SHELL_SKIN_LIMITS, resolveShellSkin, safeShellSkinBackgroundOpacity, type ShellSkinConfig, type ShellSkinScheme } from '@/utils/lmc/shellSkin';

const FILL = { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 } as const;

/** Drawn at a third of the real size, the sticker included. */
const SCALE = 0.42;

export function MiniShellPreview({ config, scheme, pictureSrc, stickerSrc, height = 176, compact = false, testID }: {
    config: ShellSkinConfig | null | undefined;
    scheme: ShellSkinScheme;
    /** Pictures just chosen, not uploaded yet. */
    pictureSrc?: string | null;
    stickerSrc?: string | null;
    height?: number;
    /** Shapes instead of words, for a list thumbnail. */
    compact?: boolean;
    testID?: string;
}) {
    const skin = React.useMemo(() => resolveShellSkin(config, scheme), [config, scheme]);
    const tokens = skin?.tokens ?? DEFAULT_SHELL_SKIN_TOKENS[scheme];
    const storedPicture = useHonorAssetUrl(pictureSrc ? null : skin?.background?.assetUrl);
    const storedSticker = useHonorAssetUrl(stickerSrc ? null : skin?.sticker?.assetUrl);
    const picture = skin ? pictureSrc ?? storedPicture : null;
    const sticker = skin ? stickerSrc ?? storedSticker : null;
    const opacity = safeShellSkinBackgroundOpacity(tokens, config?.backgroundOpacity, config?.readabilityScrim);
    const scrim = Math.max(0, Math.min(SHELL_SKIN_LIMITS.readabilityScrim.max, config?.readabilityScrim ?? SHELL_SKIN_LIMITS.readabilityScrim.fallback));
    const stickerSize = Math.max(SHELL_SKIN_LIMITS.stickerSize.min, Math.min(SHELL_SKIN_LIMITS.stickerSize.max, config?.cornerStickerSize ?? SHELL_SKIN_LIMITS.stickerSize.fallback)) * (compact ? SCALE / 2 : SCALE);
    const top = config?.cornerStickerPosition === 'top-right';
    const words = (text: string, color: string, size = 11, weight?: 'semiBold') => (
        <Text numberOfLines={1} style={{ fontSize: size, lineHeight: size + 5, color, ...Typography.default(weight) }}>{text}</Text>
    );
    const bar = (width: `${number}%`, color: string, opacityOf = 1) => <View style={{ width, height: 4, borderRadius: 2, backgroundColor: color, opacity: opacityOf }} />;
    return (
        <View testID={testID} pointerEvents="none" accessible accessibilityRole="image" accessibilityLabel={`${t('lmc.shellSkin.preview')} · ${scheme === 'dark' ? t('lmc.shellSkin.dark') : t('lmc.shellSkin.light')}`}
            style={{ height, flexDirection: 'row', overflow: 'hidden', backgroundColor: tokens.canvasBg }}>
            <View style={{ width: compact ? '30%' : '32%', maxWidth: 124, padding: compact ? 5 : 8, gap: compact ? 4 : 5, backgroundColor: tokens.sidebarBg }}>
                {compact ? bar('60%', tokens.canvasText) : words(t('lmc.shellSkin.sampleSidebar'), tokens.canvasText, 11, 'semiBold')}
                <View style={{ padding: compact ? 4 : 5, borderRadius: 6, backgroundColor: tokens.sidebarActiveBg }}>
                    {compact ? bar('80%', tokens.sidebarActiveText) : words(t('lmc.shellSkin.sampleActive'), tokens.sidebarActiveText)}
                </View>
                <View style={{ paddingHorizontal: compact ? 4 : 5 }}>{compact ? bar('70%', tokens.canvasTextMuted) : words(t('lmc.shellSkin.sampleOther'), tokens.canvasTextMuted)}</View>
            </View>
            <View style={{ flex: 1, minWidth: 0 }}>
                {picture ? (
                    <>
                        <Image source={{ uri: picture }} resizeMode="cover" accessibilityIgnoresInvertColors style={{ ...FILL, opacity }} />
                        <View style={{ ...FILL, backgroundColor: tokens.canvasBg, opacity: scrim }} />
                    </>
                ) : null}
                <View style={{ height: compact ? 14 : 28, paddingHorizontal: compact ? 6 : 10, justifyContent: 'center', backgroundColor: tokens.headerBg }}>
                    {compact ? bar('40%', tokens.headerTint) : words(t('lmc.shellSkin.sampleActive'), tokens.headerTint, 11, 'semiBold')}
                </View>
                {sticker ? <Image source={{ uri: sticker }} resizeMode="contain" accessibilityIgnoresInvertColors style={{ position: 'absolute', right: 8, ...(top ? { top: compact ? 16 : 34 } : { bottom: compact ? 20 : 44 }), width: stickerSize, height: stickerSize }} /> : null}
                <View style={{ flex: 1, minHeight: 0, overflow: 'hidden', paddingHorizontal: compact ? 6 : 10, paddingTop: compact ? 5 : 6, gap: compact ? 4 : 2 }}>
                    {compact ? <>{bar('75%', tokens.canvasText)}{bar('55%', tokens.canvasTextMuted)}</> : <>{words(t('lmc.shellSkin.sampleText'), tokens.canvasText, 12)}{words(t('lmc.shellSkin.sampleMuted'), tokens.canvasTextMuted)}</>}
                </View>
                <View style={{ margin: compact ? 5 : 8, paddingLeft: compact ? 5 : 9, paddingRight: compact ? 3 : 4, height: compact ? 14 : 28, borderRadius: compact ? 6 : 10, borderWidth: 1, borderColor: tokens.composerBorder, backgroundColor: tokens.composerBg, flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                    <View style={{ flex: 1, minWidth: 0 }}>{compact ? bar('50%', tokens.canvasTextMuted) : words(t('lmc.shellSkin.sampleComposer'), tokens.canvasTextMuted)}</View>
                    <View style={{ width: compact ? 8 : 20, height: compact ? 8 : 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: tokens.accent }}>
                        {compact ? null : <Ionicons name="arrow-up" size={12} color={tokens.accentText} />}
                    </View>
                </View>
            </View>
        </View>
    );
}
