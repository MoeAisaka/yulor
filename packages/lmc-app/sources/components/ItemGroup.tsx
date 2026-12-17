import { Text } from '@/components/StyledText';
import * as React from 'react';
import { View, StyleProp, ViewStyle, TextStyle, Platform } from 'react-native';
import { Typography } from '@/constants/Typography';
import { layout } from './layout';
import { StyleSheet } from 'react-native-unistyles';
import { uiSettingsCardRadius, uiSettingsFont } from './ui/tokens';
import { useFlatSettings, usePaneFill, usePaneInset } from './lmc/settings/flatSettings';
import { lmcElevation } from './lmc/elevation';

interface ItemChildProps {
    showDivider?: boolean;
    [key: string]: any;
}

export interface ItemGroupProps {
    title?: string | React.ReactNode;
    footer?: string;
    children: React.ReactNode;
    style?: StyleProp<ViewStyle>;
    headerStyle?: StyleProp<ViewStyle>;
    footerStyle?: StyleProp<ViewStyle>;
    titleStyle?: StyleProp<TextStyle>;
    footerTextStyle?: StyleProp<TextStyle>;
    containerStyle?: StyleProp<ViewStyle>;
}

const stylesheet = StyleSheet.create((theme, runtime) => ({
    wrapper: {
        alignItems: 'center',
    },
    container: {
        width: '100%',
        maxWidth: layout.maxWidth,
        paddingHorizontal: Platform.select({ ios: 0, default: 4 }),
    },
    header: {
        paddingTop: Platform.select({ ios: 35, default: 16 }),
        paddingBottom: Platform.select({ ios: 6, default: 8 }),
        paddingHorizontal: Platform.select({ ios: 32, default: 24 }),
    },
    headerNoTitle: {
        paddingTop: Platform.select({ ios: 20, default: 16 }),
    },
    headerText: {
        ...Typography.default('regular'),
        color: theme.colors.groupped.sectionTitle,
        fontSize: Platform.select({ ios: 13, default: 14 }),
        lineHeight: Platform.select({ ios: 18, default: 20 }),
        letterSpacing: Platform.select({ ios: -0.08, default: 0.1 }),
        textTransform: 'uppercase',
        fontWeight: Platform.select({ ios: 'normal', default: '500' }),
    },
    contentContainer: {
        backgroundColor: theme.colors.surface,
        marginHorizontal: Platform.select({ ios: 16, default: 12 }),
        paddingVertical: Platform.select({ web: 3, default: 0 }),
        borderRadius: Platform.select({ web: 16, default: 14 }),
        borderWidth: Platform.select({ web: 0, default: StyleSheet.hairlineWidth }),
        borderColor: theme.colors.divider,
        overflow: 'hidden',
        ...(Platform.OS === 'web' ? lmcElevation(theme, 1) : {}),
    },
    footer: {
        paddingTop: Platform.select({ ios: 6, default: 8 }),
        paddingBottom: Platform.select({ ios: 8, default: 16 }),
        paddingHorizontal: Platform.select({ ios: 32, default: 24 }),
    },
    flatHeader: { paddingTop: 16, paddingBottom: 8 },
    flatHeaderText: { ...Typography.default('semiBold'), ...uiSettingsFont.section, letterSpacing: 0.15, color: theme.colors.textSecondary, textTransform: 'none', fontWeight: '600' },
    // Soft grouped rounded card inside the Settings sheet (unified 14px radius & calm surface).
    // Uniform 4px concentric inset on all four sides (2px vertical padding + 2px item margin = 4px; 4px horizontal padding),
    // matching the 10px inner row radius cleanly (14 - 4 = 10) with zero edge bleed.
    flatContent: {
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.036)' : 'rgba(15, 23, 42, 0.025)',
        paddingVertical: 2,
        paddingHorizontal: 4,
        borderRadius: uiSettingsCardRadius,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.08)' : 'rgba(15, 23, 42, 0.075)',
        overflow: 'hidden',
        shadowOpacity: 0,
        elevation: 0,
        ...(Platform.OS === 'web' ? { boxShadow: 'none' } : {}),
    },
    flatTopDivider: { height: 0 },
    flatFooter: { paddingTop: 8, paddingBottom: 8 },
    flatFooterText: { ...Typography.default('regular'), ...uiSettingsFont.meta, color: theme.colors.textSecondary },
    footerText: {
        ...Typography.default('regular'),
        color: theme.colors.groupped.sectionTitle,
        fontSize: Platform.select({ ios: 13, default: 14 }),
        lineHeight: Platform.select({ ios: 18, default: 20 }),
        letterSpacing: Platform.select({ ios: -0.08, default: 0 }),
    },
}));

export const ItemGroup = React.memo<ItemGroupProps>((props) => {
    const styles = stylesheet;
    const flat = useFlatSettings();
    const inset = usePaneInset();
    const fill = usePaneFill();

    const {
        title,
        footer,
        children,
        style,
        headerStyle,
        footerStyle,
        titleStyle,
        footerTextStyle,
        containerStyle
    } = props;

    return (
        <View style={[styles.wrapper, style]}>
            {/* '100%', not undefined: undefined would leave the stylesheet's cap in force. */}
            <View style={[styles.container, flat && { paddingHorizontal: 0 }, fill && { maxWidth: '100%' }]}>
                {/* Header */}
                {title ? (
                    <View style={[styles.header, flat && styles.flatHeader, flat && { paddingHorizontal: inset + 8 }, headerStyle]}>
                        {typeof title === 'string' ? (
                            <Text style={[styles.headerText, flat && styles.flatHeaderText, titleStyle]}>
                                {title}
                            </Text>
                        ) : (
                            title
                        )}
                    </View>
                ) : (
                    // Add top margin when there's no title
                    <View style={[styles.headerNoTitle, flat && { paddingTop: 16 }, headerStyle]} />
                )}

                {/* Content Container */}
                <View {...(Platform.OS === 'web' && !flat ? {dataSet: {lmcSurface: 'panel'}} : {})} style={[styles.contentContainer, flat && styles.flatContent, flat && { marginHorizontal: inset }, containerStyle]}>
                    {React.Children.map(children, (child, index) => {
                        if (React.isValidElement<ItemChildProps>(child)) {
                            // Don't add props to React.Fragment
                            if (child.type === React.Fragment) {
                                return child;
                            }
                            const isLast = index === React.Children.count(children) - 1;
                            const childProps = child.props as ItemChildProps;
                            return React.cloneElement(child, {
                                ...childProps,
                                showDivider: !isLast && childProps.showDivider !== false
                            });
                        }
                        return child;
                    })}
                </View>

                {/* Footer */}
                {footer && (
                    <View style={[styles.footer, flat && styles.flatFooter, flat && { paddingHorizontal: inset + 8 }, footerStyle]}>
                        <Text style={[styles.footerText, flat && styles.flatFooterText, footerTextStyle]}>
                            {footer}
                        </Text>
                    </View>
                )}
            </View>
        </View>
    );
});
