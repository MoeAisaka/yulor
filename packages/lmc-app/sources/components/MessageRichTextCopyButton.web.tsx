import { iconActionFrame } from '@/components/interactionGeometry';
import * as React from 'react';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { markdownToPlainText, markdownToRichHtml } from '@/components/markdown/markdownToRichHtml';
import { writeRichTextToClipboard } from '@/utils/lmc/richClipboard';
import { Modal } from '@/modal';
import { t } from '@/text';
import { showToast } from './lmc/Toast';

export function MessageRichTextCopyButton(props: { text: string }) {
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
            const html = markdownToRichHtml(props.text, { followups: false });
            const plain = markdownToPlainText(props.text, { followups: false });
            const ok = await writeRichTextToClipboard(html, plain);
            if (!ok) throw new Error('Rich clipboard write failed');
            setCopied(true);
            showToast(t('lmc.workspace.richTextCopied'), 'info');
            if (resetTimerRef.current) clearTimeout(resetTimerRef.current);
            resetTimerRef.current = setTimeout(() => setCopied(false), 1500);
        } catch (error) {
            console.error('Failed to copy rich text:', error);
            Modal.alert(t('markdown.copyFailed'), t('textSelection.failedToCopy'));
        }
    }, [props.text]);

    const label = copied ? t('lmc.workspace.richTextCopied') : t('lmc.workspace.copyAsRichText');

    return (
        <div title={label} style={{ display: 'inline-flex' }}>
            <Pressable
                testID="message-copy-richtext-button"
                interaction="control"
                accessibilityRole="button"
                accessibilityLabel={label}
                disabled={!props.text}
                hitSlop={10}
                onPress={handleCopy}
                style={({ pressed }) => ({
                    ...iconActionFrame,
                    opacity: pressed || !props.text ? 0.5 : 1,
                })}
            >
                <Ionicons
                    name={copied ? 'checkmark' : 'document-text-outline'}
                    size={16}
                    color={copied ? theme.colors.success : theme.colors.textSecondary}
                />
            </Pressable>
        </div>
    );
}
