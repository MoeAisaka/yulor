/** Whether Quick Ask chats in the Reading Room may call a team's remote MCP. Offered to full administrators only. */
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { uiFont, uiRadius, uiSpace } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { lmcColors } from '../lmcColors';
import { FieldInput } from './MarketplaceFieldInput';
import { QUICK_ASK_WAIT_LABEL_MAX, type McpQuickAskDraft } from './mcpQuickAsk';

export function McpQuickAskFields({ testID, value, name, onChange }: {
    testID: string;
    value: McpQuickAskDraft;
    /** Stands in while there is no label. */
    name: string;
    onChange: (patch: Partial<McpQuickAskDraft>) => void;
}) {
    const { theme } = useUnistyles();
    return (
        <View testID={testID} style={{ gap: uiSpace.md, padding: uiSpace.md, borderRadius: uiRadius.card, borderWidth: 1, borderColor: lmcColors(theme).border }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.md }}>
                <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{t('lmc.quickAsk.mcpAllow')}</Text>
                    <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{t('lmc.quickAsk.mcpAllowHint')}</Text>
                </View>
                <Switch testID={`${testID}-allow`} accessibilityLabel={t('lmc.quickAsk.mcpAllow')} value={value.quickAskAllowed} onValueChange={(quickAskAllowed) => onChange({ quickAskAllowed })} />
            </View>
            {value.quickAskAllowed ? (
                <FieldInput testID={`${testID}-label`} label={t('lmc.quickAsk.mcpWaitLabel')} maxLength={QUICK_ASK_WAIT_LABEL_MAX} value={value.quickAskWaitLabel} onChangeText={(quickAskWaitLabel) => onChange({ quickAskWaitLabel })} placeholder={name.trim()} />
            ) : null}
        </View>
    );
}
