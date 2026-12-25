import * as React from 'react';
import { View } from 'react-native';
import { MarkdownView } from '@/components/markdown/MarkdownView';

/**
 * Safe read-only Markdown renderer for Community posts (Product Feedback & Daily Chat) and comments.
 * Disables interactive `lmc-ui` HTML iframes, raw `<img>` tags, custom prose tones, option inference,
 * and assistant-only `yulor-recommend` blocks while keeping headings, emphasis, lists, code, quotes,
 * tables, and safe links crisp across light and dark themes.
 */
export const CommunityMarkdown = React.memo(function CommunityMarkdown({
    markdown,
    compact = false,
    testID,
}: {
    markdown: string;
    compact?: boolean;
    testID?: string;
}) {
    if (!markdown.trim()) return null;
    return (
        <View testID={testID} style={{ minWidth: 0 }}>
            <MarkdownView
                markdown={markdown}
                presentation={compact ? 'plain' : 'prose'}
                inferOptions={false}
                allowInteractive={false}
                allowRecommendations={false}
                allowHtmlImg={false}
                allowTones={false}
            />
        </View>
    );
});
