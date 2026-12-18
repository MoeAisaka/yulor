import * as React from 'react';
import { Image, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { crestForLevel, leaderboardV3Palette } from '@/utils/lmc/leaderboardV3Tokens';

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
export const MemberAvatar = React.memo(function MemberAvatar({ name, avatarUrl, level, size = 38, testID }: {
    name: string;
    avatarUrl?: string | null;
    level: number;
    size?: number;
    testID?: string;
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
    return (
        <View
            testID={testID}
            accessibilityRole="image"
            accessibilityLabel={name}
            style={{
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
                    borderWidth: 1,
                    borderColor: crest.hi,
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
});
