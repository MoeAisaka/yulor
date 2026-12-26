import { iconActionFrame } from '@/components/interactionGeometry';
import * as React from 'react';
import { Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Modal } from '@/modal';
import { t } from '@/text';

// Keep the transcript glyph small while giving fingers a wider touch target.
const COPY_HIT_SLOP = { top: 14, bottom: 14, left: 14, right: 20 };

export function MessageCopyButton(props: {
    text?: string;
    compact?: boolean;
    style?: StyleProp<ViewStyle>;
}) {
    const { theme } = useUnistyles();
    const [copied, setCopied] = React.useState(false);
    const resetTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

    React.useEffect(() => {
        setCopied(false);
        return () => {
            if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
        };
    }, [props.text]);

    const handleCopy = React.useCallback(async () => {
        if (!props.text) return;
        try {
            if (!await Clipboard.setStringAsync(props.text)) throw new Error('Clipboard write failed');
            setCopied(true);
            if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
            resetTimerRef.current = setTimeout(() => setCopied(false), 1500);
        } catch (error) {
            console.error('Failed to copy message:', error);
            Modal.alert(t('markdown.copyFailed'), t('textSelection.failedToCopy'));
        }
    }, [props.text]);

    return (
        <Pressable
            interaction="control"
            accessibilityRole="button"
            accessibilityLabel={copied ? t('common.copied') : t('common.copy')}
            accessibilityHint={!props.text ? t('textSelection.noTextToCopy') : undefined}
            disabled={!props.text}
            hitSlop={props.compact ? 4 : COPY_HIT_SLOP}
            onPress={handleCopy}
            style={({ pressed }) => [
                styles.action,
                props.compact && styles.compact,
                props.style,
                (pressed || !props.text) && styles.dimmed,
            ]}
        >
            {/* Remounted on each change, so the tick plays its entrance every time. */}
            <View key={copied ? 'done' : 'copy'} {...(Platform.OS === 'web' && copied ? { dataSet: { yulorGlyphIn: 'check' } } : {})}>
                <Ionicons
                    name={copied ? 'checkmark' : 'copy-outline'}
                    size={props.compact ? 15 : 16}
                    color={copied ? theme.colors.success : theme.colors.textSecondary}
                />
            </View>
        </Pressable>
    );
}

const styles = StyleSheet.create({
    action: {
        ...iconActionFrame,
        alignSelf: 'flex-start',
    },
    compact: {
        alignSelf: 'center',
        alignItems: 'center',
        width: 26,
        height: 26,
        borderRadius: 8,
        flexShrink: 0,
    },
    dimmed: {
        opacity: 0.5,
    },
});
