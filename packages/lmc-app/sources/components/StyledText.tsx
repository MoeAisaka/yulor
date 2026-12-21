import React from 'react';
import { Text as RNText, TextProps as RNTextProps, StyleProp, TextStyle, StyleSheet, Platform } from 'react-native';
import { Typography } from '@/constants/Typography';
import { CompactControlTextContext, InteractiveControlTextContext, ModalSelectableTextContext } from './textLayoutContext';

interface StyledTextProps extends RNTextProps {
  /**
   * Whether to use the default typography. Set to false to skip default font.
   * Useful when you want to use a different typography style.
   */
  useDefaultTypography?: boolean;
  /**
   * Whether the text should be selectable. Left out, it is false, except for informational
   * text in a popup modal, which is selectable; button labels there are not.
   */
  selectable?: boolean;
}

/** Set by an enclosing Text: whether that text is selectable. Null outside any Text. */
const ParentTextContext = React.createContext<'selectable' | 'fixed' | null>(null);

export const BODY_LINE_HEIGHT_RATIO = 1.75;

function flattenStyle(style: unknown): TextStyle | undefined {
  if (StyleSheet?.flatten) return StyleSheet.flatten(style as StyleProp<TextStyle>);
  if (!style) return undefined;
  if (Array.isArray(style)) return Object.assign({}, ...style.map(flattenStyle).filter(Boolean));
  return style as TextStyle;
}

export const Text = React.forwardRef<RNText, StyledTextProps>(function StyledText({
  style,
  useDefaultTypography = true,
  selectable,
  ...props
}, ref) {
  const parentText = React.useContext(ParentTextContext);
  const nested = parentText !== null;
  const inCompactControl = React.useContext(CompactControlTextContext);
  const inInteractiveControl = React.useContext(InteractiveControlTextContext);
  const inModalSelectable = React.useContext(ModalSelectableTextContext);
  // A span follows the text around it; standalone text with its own onPress is a button.
  const effectiveSelectable = selectable ?? (inModalSelectable && !inCompactControl && !inInteractiveControl
    && (nested ? parentText === 'selectable' : !props.onPress));
  const flat = flattenStyle(style);
  const weight = flat?.fontWeight;
  const numericWeight = typeof weight === 'number' ? weight : typeof weight === 'string' && /^\d+$/.test(weight) ? Number(weight) : NaN;
  const face = weight === 'bold' || numericWeight >= 600 ? 'semiBold' : flat?.fontStyle === 'italic' ? 'italic' : 'regular';
  const fontSize = typeof flat?.fontSize === 'number' ? flat.fontSize : undefined;
  const applyBodyLineHeight = useDefaultTypography
    && !nested
    && !inCompactControl
    && flat?.lineHeight == null
    && props.numberOfLines !== 1
    && face !== 'semiBold'
    && (fontSize === undefined || fontSize <= 18);
  const bodyLineHeightStyle = applyBodyLineHeight
    ? { lineHeight: Platform.OS === 'web' ? (String(BODY_LINE_HEIGHT_RATIO) as unknown as number) : Math.round((fontSize ?? 14) * BODY_LINE_HEIGHT_RATIO) }
    : undefined;
  // Nested Web text inherits the parent's code/body face unless explicitly styled.
  const defaultStyle = useDefaultTypography && (!nested || Platform.OS !== 'web') ? Typography.default(face) : {};

  return (
    <ParentTextContext.Provider value={effectiveSelectable ? 'selectable' : 'fixed'}>
    <RNText
      ref={ref}
      style={[defaultStyle, bodyLineHeightStyle, style]}
      selectable={effectiveSelectable}
      {...props}
    />
    </ParentTextContext.Provider>
  );
});

// Export the original RNText as well, in case it's needed
export { Text as RNText } from 'react-native';
