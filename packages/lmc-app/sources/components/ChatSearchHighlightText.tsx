import * as React from 'react';
import { Text, type TextStyle } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { splitTextBySearchQuery, type SearchHighlightPart } from '@/utils/lmc/searchHighlight';
import { useChatSearchHighlight } from './ChatSearchHighlightContext';

// Colours only: padding or a different weight would move the words around the match.
const MATCH_LIGHT: TextStyle = { backgroundColor: 'rgba(250, 204, 21, 0.38)', borderRadius: 3 };
const MATCH_DARK: TextStyle = { backgroundColor: 'rgba(250, 204, 21, 0.28)', borderRadius: 3 };
const ACTIVE_LIGHT: TextStyle = { backgroundColor: '#FBBF24', color: '#111827', borderRadius: 3 };
const ACTIVE_DARK: TextStyle = { backgroundColor: '#F59E0B', color: '#111827', borderRadius: 3 };

/**
 * Draws parts inside an enclosing Text. The plain React Native Text is deliberate: it inherits the
 * surrounding font, size and colour, where the app's own Text would set its default face.
 */
export function SearchHighlightParts({ parts, activeRow, selectable }: {
    parts: ReadonlyArray<SearchHighlightPart>;
    activeRow: boolean;
    selectable?: boolean;
}) {
    const { theme } = useUnistyles();
    const hitStyle = activeRow
        ? (theme.dark ? ACTIVE_DARK : ACTIVE_LIGHT)
        : (theme.dark ? MATCH_DARK : MATCH_LIGHT);
    return (<>
        {parts.map((part, index) => part.match ? (
            <Text
                key={index}
                {...{ dataSet: { lmcSearchHit: activeRow ? 'active' : 'match' } }}
                selectable={selectable}
                style={hitStyle}
            >
                {part.text}
            </Text>
        ) : part.text)}
    </>);
}

/** A plain string with the search matches marked. Goes inside a Text. */
export function ChatSearchHighlightText({ text, selectable }: { text: string; selectable?: boolean }) {
    const { query, activeRow } = useChatSearchHighlight();
    if (!query) return <>{text}</>;
    const parts = splitTextBySearchQuery(text, query);
    if (!parts.some((part) => part.match)) return <>{text}</>;
    return <SearchHighlightParts parts={parts} activeRow={activeRow} selectable={selectable} />;
}
