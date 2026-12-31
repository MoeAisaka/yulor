/** People and digital staff side by side: who used how much, and what the average per person really counts. */
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { lmcColors } from '@/components/lmc/lmcColors';
import { compactTokens } from '@/sync/usageAnalytics';
import { t } from '@/text';
import { staffLeverage, tokensPerPerson, type IdentityBreakdown, type IdentityUsage } from '@/utils/lmc/identityBreakdown';

const STAFF = { light: '#7C3AED', dark: '#A78BFA' };

export const IdentityBreakdownCard = React.memo(function IdentityBreakdownCard({ breakdown }: { breakdown: IdentityBreakdown }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const staffColor = theme.dark ? STAFF.dark : STAFF.light;
    const total = breakdown.human.tokens + breakdown.specialist.tokens;
    const staffShare = total > 0 ? Math.round((breakdown.specialist.tokens / total) * 100) : 0;
    const leverage = staffLeverage(breakdown);
    const perPerson = tokensPerPerson(breakdown);
    const sub = { fontSize: 12, lineHeight: 18, color: theme.colors.textSecondary };

    const side = (key: 'human' | 'specialist', label: string, share: number, color: string, usage: IdentityUsage) => (
        <View testID={`usage-identity-${key}`} style={{ flexGrow: 1, flexBasis: 200, minWidth: 0, gap: 3 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                <View style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: color }} />
                <Text style={{ fontSize: 13, lineHeight: 20, fontWeight: '600', color: theme.colors.text }}>{`${label} · ${total > 0 ? `${share}%` : '—'}`}</Text>
            </View>
            <Text style={{ fontSize: 20, lineHeight: 28, fontWeight: '600', color: theme.colors.text }}>{compactTokens(usage.tokens)}</Text>
            <Text style={sub}>{[t('lmc.identity.usageLine', { active: usage.active, requests: usage.requests }), usage.sessions !== null ? t('lmc.identity.usageSessions', { sessions: usage.sessions }) : null, usage.cost ? `$${usage.cost.toFixed(2)}` : null].filter(Boolean).join(' · ')}</Text>
        </View>
    );

    return (
        <View testID="usage-identity-card" style={{ borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface, padding: 14, gap: 12 }}>
            <Text style={{ fontSize: 14, lineHeight: 21, fontWeight: '600', color: theme.colors.text }}>{t('lmc.identity.breakdownTitle')}</Text>
            {total > 0 ? (
                <View accessibilityRole="image" accessibilityLabel={t('lmc.identity.shareLabel', { humans: 100 - staffShare, specialists: staffShare })} style={{ flexDirection: 'row', gap: 2, height: 8, borderRadius: 4, overflow: 'hidden' }}>
                    {breakdown.human.tokens > 0 ? <View style={{ flexGrow: breakdown.human.tokens, flexBasis: 0, minWidth: 3, backgroundColor: colors.brand }} /> : null}
                    {breakdown.specialist.tokens > 0 ? <View style={{ flexGrow: breakdown.specialist.tokens, flexBasis: 0, minWidth: 3, backgroundColor: staffColor }} /> : null}
                </View>
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 14 }}>
                {side('human', t('lmc.identity.humans'), 100 - staffShare, colors.brand, breakdown.human)}
                {side('specialist', t('lmc.identity.specialists'), staffShare, staffColor, breakdown.specialist)}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 4, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 }}>
                {leverage !== null ? <Text testID="usage-identity-leverage" style={sub}>{t('lmc.identity.leverage', { ratio: leverage >= 10 ? leverage.toFixed(0) : leverage.toFixed(2) })}</Text> : null}
                {perPerson !== null ? <Text testID="usage-identity-per-person" style={sub}>{t('lmc.identity.perPerson', { amount: compactTokens(perPerson) })}</Text> : null}
                <Text testID="usage-identity-note" style={sub}>{t('lmc.identity.humansOnly')}</Text>
            </View>
        </View>
    );
});
