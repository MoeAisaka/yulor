/** The two rows of choices over a list of specialists: who may use them, and which business line they serve. */
import * as React from 'react';
import { View } from 'react-native';
import { SPECIALIST_BUSINESS_LINES, SPECIALIST_SHARE_TIERS, type DigitalSpecialist } from '@/sync/apiSpecialists';
import { t } from '@/text';
import { businessLineLabel, shareTierLabel } from './specialistLabels';
import { FilterChip } from './specialistPills';
import { matchesRosterFilter, type RosterLineFilter, type RosterScopeFilter } from './specialistsModel';

const TIERS = [...SPECIALIST_SHARE_TIERS].reverse();

export function useRosterFilters(specialists: readonly DigitalSpecialist[]) {
    const [scope, setScope] = React.useState<RosterScopeFilter>('all');
    const [line, setLine] = React.useState<RosterLineFilter>('all');
    const waiting = specialists.some((item) => matchesRosterFilter(item, 'review', 'all'));
    // Deciding the last request must not leave an empty list behind a choice that is gone.
    const current = scope === 'review' && !waiting ? 'all' : scope;
    const shown = React.useMemo(() => specialists.filter((item) => matchesRosterFilter(item, current, line)), [specialists, current, line]);
    return { scope: current, line, setScope, setLine, shown, waiting };
}

export function RosterFilters({ specialists, filters, testIDPrefix }: { specialists: readonly DigitalSpecialist[]; filters: ReturnType<typeof useRosterFilters>; testIDPrefix: string }) {
    const { scope, line, setScope, setLine, waiting } = filters;
    const count = (key: RosterScopeFilter, of: RosterLineFilter) => specialists.filter((item) => matchesRosterFilter(item, key, of)).length;
    const scopes: [RosterScopeFilter, string][] = [
        ['all', t('lmc.specialists.filterAll')],
        ...TIERS.map((tier): [RosterScopeFilter, string] => [tier, shareTierLabel(tier)]),
        ...(waiting ? [['review', t('lmc.specialists.reviewFilter')] as [RosterScopeFilter, string]] : []),
    ];
    return (
        <View testID={`${testIDPrefix}-filters`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 20, rowGap: 8 }}>
            <View accessibilityRole="radiogroup" accessibilityLabel={t('lmc.specialists.accessScope')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {scopes.map(([key, label]) => <FilterChip key={key} testID={`${testIDPrefix}-filter-${key}`} label={label} count={count(key, line)} active={scope === key} onPress={() => setScope(key)} />)}
            </View>
            <View accessibilityRole="radiogroup" accessibilityLabel={t('lmc.specialists.businessLine')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {SPECIALIST_BUSINESS_LINES.map((key) => <FilterChip key={key} testID={`${testIDPrefix}-line-${key}`} label={businessLineLabel(key)} count={count(scope, key)} active={line === key} onPress={() => setLine(line === key ? 'all' : key)} />)}
            </View>
        </View>
    );
}
