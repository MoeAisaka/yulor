import * as React from 'react';
import { ActivityIndicator, Platform, ScrollView, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from './StyledText';
import { openClaudeNative } from './ClaudeNativeDialog';
import { lmcSurfaceBorder } from './lmc/elevation';
import { lmcColors } from './lmc/lmcColors';
import { SmoothCollapsible } from './lmc/SmoothCollapsible';
import { t } from '@/text';
import type { NativeApprovalState } from '@/sync/nativeAppApproval';

/**
 * One-tap answer to Claude's native app-authorization menu. Neutral surface and
 * hairline borders throughout; the user's accent only marks the header chip,
 * the pending pill and the Allow button.
 */
export function NativeAppApprovalCard({ sessionId, state, respond, maxWidth }: {
    sessionId: string; state: NativeApprovalState; respond: (choice: 'allow' | 'deny') => unknown; maxWidth?: number | string;
}) {
    const { theme } = useUnistyles();
    const { height } = useWindowDimensions();
    const [expanded, setExpanded] = React.useState(false);
    React.useEffect(() => setExpanded(false), [state.prompt?.raw]);
    const prompt = state.prompt;
    if (!prompt) return null;
    const accent = lmcColors(theme);
    const hairline = theme.colors.divider;
    const text = { color: theme.colors.text, fontSize: 14, lineHeight: 21,
        ...(Platform.OS === 'web' ? { overflowWrap: 'anywhere' as const } : {}) };
    const secondary = [text, { color: theme.colors.textSecondary, fontSize: 13, lineHeight: 19 }];
    const disabled = state.busy || state.unavailable || state.submitted;
    const status = state.unavailable ? 'nativeApprovalOffline' : state.issue === 'unconfirmed' ? 'nativeApprovalUnconfirmed'
        : state.issue === 'changed' ? 'nativeApprovalChanged' : state.issue === 'unavailable' ? 'nativeApprovalUnavailable'
            : state.submitted ? 'nativeApprovalSubmitted' : state.busy ? 'nativeApprovalChecking' : null;
    const pending = !!prompt.choices && !state.busy && !state.submitted && !state.unavailable;
    const choiceButton = (label: string, onPress: () => void, primary: boolean, testID: string) => <Pressable
        testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ disabled }}
        disabled={disabled} onPress={onPress}
        style={{ flex: 1, flexBasis: 0, minWidth: 0, minHeight: 44, paddingHorizontal: 12, paddingVertical: 8,
            alignItems: 'center', justifyContent: 'center', borderRadius: 12, borderWidth: 1,
            borderColor: primary ? accent.brand : hairline,
            backgroundColor: primary ? accent.brand : theme.colors.surface,
            opacity: disabled ? 0.45 : 1 }}>
        <Text numberOfLines={2} style={[text, { textAlign: 'center', fontWeight: '600', color: primary ? accent.onBrand : theme.colors.text }]}>{label}</Text>
    </Pressable>;
    const utility = (label: string, onPress: () => void, isDisabled: boolean, extra: object = {}) => <Pressable
        accessibilityRole="button" accessibilityLabel={label} disabled={isDisabled} onPress={onPress} hitSlop={4}
        style={{ borderRadius: 8, minHeight: 36, justifyContent: 'center', paddingHorizontal: 6, opacity: isDisabled ? 0.45 : 1 }} {...extra}>
        <Text style={secondary}>{label}</Text>
    </Pressable>;
    return <View testID="native-app-approval" accessibilityLiveRegion="polite" style={{ width: '100%', maxWidth: maxWidth as any,
        maxHeight: Math.max(240, Math.min(440, height - 150)), padding: 12, gap: 10, borderRadius: 16,
        backgroundColor: theme.colors.surface, ...lmcSurfaceBorder(theme) }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <View testID="native-approval-icon" style={{ width: 28, height: 28, borderRadius: 8, alignItems: 'center', justifyContent: 'center',
                backgroundColor: accent.brandSoft, borderWidth: 1, borderColor: accent.brandBorder, flexShrink: 0 }}>
                <Ionicons name="apps-outline" size={15} color={accent.brandInk} />
            </View>
            <Text accessibilityRole="header" numberOfLines={2} style={[text, { fontWeight: '600', fontSize: 15, flex: 1, minWidth: 0 }]}>
                {t('localFeatures.nativeApprovalTitle')}
            </Text>
            {state.busy ? <ActivityIndicator size="small" color={theme.colors.textSecondary} /> : pending && <View testID="native-approval-pending"
                style={{ flexShrink: 0, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 999, backgroundColor: accent.brandSoft, borderWidth: 1, borderColor: accent.brandBorder }}>
                <Text style={{ fontSize: 11, lineHeight: 15, fontWeight: '600', color: accent.brandInk }}>{t('claude.native.pending')}</Text>
            </View>}
        </View>
        <ScrollView testID="native-approval-details" style={{ flexShrink: 1 }} contentContainerStyle={{ gap: 8, paddingRight: 4 }}>
            {!!prompt.apps.length && <View testID="native-approval-apps" accessibilityLabel={prompt.apps.join(', ')}
                style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {prompt.apps.map((app, index) => <View key={`${app}-${index}`} style={{ maxWidth: '100%', paddingHorizontal: 10, paddingVertical: 4, borderRadius: 999,
                    backgroundColor: theme.colors.surfaceHigh, borderWidth: 1, borderColor: hairline }}>
                    <Text numberOfLines={1} style={{ color: theme.colors.text, fontSize: 13, lineHeight: 18, fontWeight: '500' }}>{app}</Text>
                </View>)}
            </View>}
            {!!prompt.reason && <Text style={text} numberOfLines={expanded ? undefined : 2}>{prompt.reason}</Text>}
            {!!prompt.notes?.length && <Text testID="native-approval-notes" style={secondary}>{prompt.notes.join(' ')}</Text>}
            {prompt.choices ? <>
                <Text style={secondary}>{t('localFeatures.nativeApprovalScope')}</Text>
                {prompt.hiddenApps !== null && prompt.hiddenApps > 0 && <Text style={secondary}>{t('localFeatures.nativeApprovalHidden', { count: prompt.hiddenApps })}</Text>}
            </> : <Text style={text}>{t('localFeatures.nativeApprovalUnknown')}</Text>}
            <SmoothCollapsible expanded={expanded || !prompt.choices} unmountWhenCollapsed>
                <Text testID="native-approval-raw" selectable style={[secondary, { fontFamily: Platform.select({ ios: 'Menlo', default: 'monospace' }), fontSize: 12, lineHeight: 17 }]}>{prompt.raw}</Text>
            </SmoothCollapsible>
        </ScrollView>
        {!!status && <Text testID="native-approval-status" style={secondary}>{t(`localFeatures.${status}`)}</Text>}
        {prompt.choices && <View testID="native-approval-choices" style={{ flexDirection: 'row', gap: 8 }}>
            {choiceButton(t('localFeatures.nativeApprovalAllow'), () => void respond('allow'), true, 'native-approval-allow')}
            {choiceButton(t('localFeatures.nativeApprovalDeny'), () => void respond('deny'), false, 'native-approval-deny')}
        </View>}
        <View testID="native-approval-utility" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
            gap: 4, paddingTop: 6, borderTopWidth: 1, borderTopColor: hairline }}>
            {prompt.choices ? utility(t(expanded ? 'localFeatures.nativeApprovalLess' : 'localFeatures.nativeApprovalDetails'),
                () => setExpanded(value => !value), false, { accessibilityState: { expanded } }) : <View />}
            {utility(t('localFeatures.nativeApprovalOpen'), () => openClaudeNative(sessionId), state.busy || state.unavailable)}
        </View>
    </View>;
}
