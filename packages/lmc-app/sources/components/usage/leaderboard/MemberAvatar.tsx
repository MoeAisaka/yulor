import * as React from 'react';
import { Image, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { crestForLevel, leaderboardV3Palette } from '@/utils/lmc/leaderboardV3Tokens';
import { AvatarFrameOverlay, hasAvatarFrame } from '@/components/lmc/honors/AvatarFrameOverlay';
import { isCustomAvatarFrameId } from '@/sync/apiHonors';

/** Only http(s), same-origin root-relative paths, and raster data:image URIs are loaded; anything else falls back to the monogram. */
export function safeAvatarUrl(url: string | null | undefined): string | null {
    if (typeof url !== 'string') return null;
    const trimmed = url.trim();
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (/^\/(?!\/)/.test(trimmed)) return trimmed;
    if (/^data:image\/(png|jpe?g|webp|gif|avif);base64,/i.test(trimmed)) return trimmed;
    return null;
}

export function monogramOf(name: string): string {
    return Array.from((name ?? '').trim())[0]?.toUpperCase() ?? '?';
}

/**
 * The member's photo inside concentric metallic tier rings (outer rim + inner hairline), or a
 * crisp monogram when there is no usable `avatarUrl` or the image fails to load.
 */
export const MemberAvatar = React.memo(function MemberAvatar({ name, avatarUrl, level, size = 38, testID, frameId, honorsEnabled, holidayFramesEnabled }: {
    name: string;
    avatarUrl?: string | null;
    level: number;
    size?: number;
    testID?: string;
    /** The member's equipped public frame; it overlays the avatar without changing its box. */
    frameId?: string | null;
    honorsEnabled?: boolean;
    holidayFramesEnabled?: boolean;
}) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const crest = crestForLevel(palette, level);
    const url = safeAvatarUrl(avatarUrl);
    const [failed, setFailed] = React.useState(false);
    React.useEffect(() => { setFailed(false); }, [url]);
    const ring = size >= 56 ? 3 : 2;
    const gap = size >= 56 ? 2 : 1;
    const inner = size - (ring + gap) * 2;
    const showImage = Boolean(url) && !failed;
    const customFramed = isCustomAvatarFrameId(frameId) && honorsEnabled !== false;
    const framed = hasAvatarFrame(frameId, { honorsEnabled, holidayFramesEnabled });
    const avatar = (
        <View
            testID={testID}
            accessibilityRole="image"
            accessibilityLabel={name}
            style={customFramed
                ? {
                    width: size,
                    height: size,
                    borderRadius: size / 2,
                    padding: ring + gap,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: 'transparent',
                    flexShrink: 0,
                }
                : {
                    width: size,
                    height: size,
                    borderRadius: size / 2,
                    borderWidth: ring,
                    borderColor: crest.rim,
                    padding: gap,
                    backgroundColor: theme.colors.surface,
                    flexShrink: 0,
                }}
        >
            <View
                style={{
                    width: inner,
                    height: inner,
                    borderRadius: inner / 2,
                    overflow: 'hidden',
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: palette.monogramBg,
                    ...(customFramed ? null : { borderWidth: 1, borderColor: crest.hi }),
                }}
            >
                {showImage ? (
                    <Image
                        testID={testID ? `${testID}-image` : undefined}
                        source={{ uri: url as string }}
                        onError={() => setFailed(true)}
                        style={{ width: inner, height: inner }}
                        accessibilityIgnoresInvertColors
                    />
                ) : (
                    <Text
                        testID={testID ? `${testID}-monogram` : undefined}
                        style={{
                            color: palette.monogramInk,
                            fontSize: Math.max(11, Math.round(inner * 0.42)),
                            lineHeight: Math.max(15, Math.round(inner * 0.52)),
                            ...Typography.default('semiBold'),
                        }}
                    >
                        {monogramOf(name)}
                    </Text>
                )}
            </View>
        </View>
    );
    if (!framed) return avatar;
    return (
        <View style={{ width: size, height: size, flexShrink: 0, position: 'relative', overflow: 'visible', zIndex: 1 }}>
            {avatar}
            <AvatarFrameOverlay
                frameId={frameId}
                outerSize={size}
                honorsEnabled={honorsEnabled}
                holidayFramesEnabled={holidayFramesEnabled}
                testID={testID ? `${testID}-frame` : undefined}
            />
        </View>
    );
});
