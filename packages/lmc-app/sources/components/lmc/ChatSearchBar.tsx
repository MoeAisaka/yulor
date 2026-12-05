import * as React from 'react';
import { Platform, TextInput, useWindowDimensions, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { lmcColors } from './lmcColors';
import { lmcElevation, lmcSurfaceBorder } from './elevation';

export const ChatSearchBar = React.memo(function ChatSearchBar(props: {
    query: string;
    onQueryChange: (value: string) => void;
    matchCount: number;
    activeIndex: number;
    onPrev: () => void;
    onNext: () => void;
    onClose: () => void;
    topOffset?: number;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { width: windowWidth } = useWindowDimensions();
    const isNarrowMobile = windowWidth < 500;
    const inputRef = React.useRef<TextInput>(null);

    React.useEffect(() => {
        const timer = setTimeout(() => inputRef.current?.focus(), 40);
        return () => clearTimeout(timer);
    }, []);

    const hasQuery = props.query.trim().length > 0;
    const countLabel = !hasQuery
        ? ''
        : props.matchCount === 0
            ? t('lmc.workspace.searchNoMatch')
            : `${props.activeIndex + 1} / ${props.matchCount}`;

    return (
        <View
            testID="in-chat-search-bar"
            style={{
                position: 'absolute',
                top: props.topOffset ?? 12,
                right: isNarrowMobile ? 12 : 16,
                left: isNarrowMobile ? 12 : (Platform.OS === 'web' ? undefined : 16),
                width: isNarrowMobile ? undefined : (Platform.OS === 'web' ? 320 : undefined),
                maxWidth: isNarrowMobile ? undefined : '92%',
                zIndex: 1100,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 6,
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 12,
                backgroundColor: theme.colors.surface,
                ...lmcSurfaceBorder(theme),
                ...lmcElevation(theme, 3),
            }}
        >
            <Ionicons name="search-outline" size={16} color={colors.tertiary} />
            <TextInput
                ref={inputRef}
                testID="in-chat-search-input"
                value={props.query}
                onChangeText={props.onQueryChange}
                placeholder={t('lmc.workspace.searchInChatPlaceholder')}
                placeholderTextColor={colors.tertiary}
                returnKeyType="search"
                onSubmitEditing={props.onNext}
                onKeyPress={(e: any) => {
                    const key = e?.nativeEvent?.key;
                    if (key === 'Escape') {
                        props.onClose();
                    } else if (key === 'Enter' && e?.nativeEvent?.shiftKey) {
                        props.onPrev();
                    }
                }}
                style={{
                    flex: 1,
                    minWidth: 0,
                    height: 28,
                    fontSize: 13.5,
                    color: theme.colors.text,
                    ...Typography.default(),
                    ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
                }}
            />
            {!!countLabel && (
                <Text testID="in-chat-search-count" style={{ ...Typography.mono(), fontSize: 11.5, color: colors.tertiary }}>
                    {countLabel}
                </Text>
            )}
            <Pressable
                testID="in-chat-search-prev"
                accessibilityRole="button"
                disabled={props.matchCount === 0}
                onPress={props.onPrev}
                hitSlop={4}
                style={{ width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center', opacity: props.matchCount === 0 ? 0.35 : 1 }}
            >
                <Ionicons name="chevron-up" size={16} color={theme.colors.text} />
            </Pressable>
            <Pressable
                testID="in-chat-search-next"
                accessibilityRole="button"
                disabled={props.matchCount === 0}
                onPress={props.onNext}
                hitSlop={4}
                style={{ width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center', opacity: props.matchCount === 0 ? 0.35 : 1 }}
            >
                <Ionicons name="chevron-down" size={16} color={theme.colors.text} />
            </Pressable>
            <Pressable
                testID="in-chat-search-close"
                accessibilityRole="button"
                accessibilityLabel={t('lmc.common.close')}
                onPress={props.onClose}
                hitSlop={4}
                style={{ width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center' }}
            >
                <Ionicons name="close" size={16} color={colors.tertiary} />
            </Pressable>
        </View>
    );
});
