import { Text } from '@/components/StyledText';
import React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Typography } from '@/constants/Typography';
import { highlightTextSegments } from '@/utils/lmc/searchHighlight';
import { useChatSearchHighlight } from './ChatSearchHighlightContext';
import { SearchHighlightParts } from './ChatSearchHighlightText';

import { tokenizeCode } from '@/utils/lmc/chatCode';
import { ensureMinContrast } from '@/sync/personalizationPalette';

interface SimpleSyntaxHighlighterProps {
  code: string;
  language: string | null;
  selectable: boolean;
}

export const SimpleSyntaxHighlighter: React.FC<SimpleSyntaxHighlighterProps> = ({
  code,
  language,
  selectable
}) => {
  const { theme } = useUnistyles();
  const colors = React.useMemo(() => {
    const c = theme.colors;
    const palette: Record<string, string> = {
      keyword: c.syntaxKeyword, string: c.syntaxString, number: c.syntaxNumber, comment: c.syntaxComment,
      function: c.syntaxFunction, tag: c.syntaxKeyword, attr: c.syntaxFunction, type: c.syntaxKeyword,
      variable: c.syntaxDefault, plain: c.syntaxDefault,
    };
    for (const key of Object.keys(palette)) palette[key] = ensureMinContrast(palette[key], [c.surface, c.surfaceHigh], theme.dark, 4.5);
    return palette;
  }, [theme]);
  const tokens = React.useMemo(() => tokenizeCode(code, language), [code, language]);
  const { query, activeRow } = useChatSearchHighlight();
  // Matched over the whole code, so `foo.bar` is found across its three tokens.
  const highlighted = React.useMemo(() => (query ? highlightTextSegments(tokens, query) : null), [tokens, query]);

  const codeScale = theme.personalization?.codeScale ?? theme.personalization?.textScale ?? 1;
  const lineScale = theme.personalization?.lineScale ?? 1;

  return (
    <View>
      <Text 
        selectable={selectable}
        style={{ 
          fontFamily: Typography.mono().fontFamily,
          fontSize: 14 * codeScale,
          lineHeight: 21 * codeScale * lineScale,
        }}
      >
        {tokens.map((token, index) => (
          <Text
            key={index}
            selectable={selectable}
            style={{
              color: colors[token.type] ?? colors.plain,
              fontFamily: Typography.mono().fontFamily,
              fontWeight: '400',
            }}
          >
            {highlighted?.[index].some((part) => part.match)
              ? <SearchHighlightParts parts={highlighted[index]} activeRow={activeRow} selectable={selectable} />
              : token.text}
          </Text>
        ))}
      </Text>
    </View>
  );
}; 