/** The folder that holds everyone else's sessions, people and digital staff counted and filtered apart. */
import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcColors, uiFont } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { IdentityFilter } from '@/utils/lmc/accountIdentity';
import { filterAccountGroupsByIdentity, summarizeAccountSessionGroups, type LmcAccountSessionGroup } from '@/utils/lmc/accountSessionGroups';
import { IdentityFilterPills } from './IdentityControls';
import { SmoothChevron, SmoothCollapsible } from './SmoothCollapsible';

/** Both last while the page does, like the folders around it. */
let folderCollapsed = true;
let lastFilter: IdentityFilter = 'all';

export interface MemberSessionsFolderProps {
    groups: LmcAccountSessionGroup[];
    /** While searching, everything found stays in view. */
    forceExpanded?: boolean;
    renderGroup: (group: LmcAccountSessionGroup) => React.ReactNode;
}

export function MemberSessionsFolder({ groups, forceExpanded = false, renderGroup }: MemberSessionsFolderProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [collapsedState, setCollapsedState] = React.useState(folderCollapsed);
    const [filterState, setFilterState] = React.useState<IdentityFilter>(lastFilter);
    const collapsed = !forceExpanded && collapsedState;
    const summary = React.useMemo(() => summarizeAccountSessionGroups(groups), [groups]);
    const mixed = summary.specialistCount > 0;
    // Without digital staff there is nothing to choose, so no choice made earlier may hide people.
    const filter = mixed ? filterState : 'all';
    const shown = React.useMemo(() => filterAccountGroupsByIdentity(groups, filter), [groups, filter]);
    const meta = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };
    const title = <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 15, color: theme.colors.text, ...Typography.default('semiBold') }}>{t('lmc.sharing.memberSessionsGroupTitle')}</Text>;

    return (
        <View style={{ marginTop: 4 }} testID="member-sessions-folder">
            <Pressable
                testID="member-sessions-folder-toggle"
                accessibilityRole="button"
                accessibilityState={{ expanded: !collapsed }}
                onPress={() => { if (!forceExpanded) { folderCollapsed = !collapsedState; setCollapsedState(folderCollapsed); } }}
                style={({ pressed }) => [{ flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 8, paddingHorizontal: 8, paddingVertical: 6, borderRadius: 10 }, Platform.OS !== 'web' && pressed && { backgroundColor: theme.colors.surfacePressed }]}
            >
                <View style={{ width: 22, height: 22, borderRadius: 11, alignItems: 'center', justifyContent: 'center', flexShrink: 0, backgroundColor: colors.subtle }}>
                    <Ionicons name="people-outline" size={14} color={colors.brandInk} />
                </View>
                {mixed ? (
                    <View style={{ flex: 1, minWidth: 0 }}>
                        {title}
                        <Text testID="member-sessions-counts" numberOfLines={1} style={meta}>{t('lmc.identity.counts', { humans: summary.humanCount, specialists: summary.specialistCount })}</Text>
                    </View>
                ) : (
                    <>
                        {title}
                        <Text testID="member-sessions-counts" numberOfLines={1} style={{ flex: 1, minWidth: 0, ...meta }}>{t('lmc.sharing.memberSessionsGroupMeta', { members: summary.memberCount, sessions: summary.activeCount })}</Text>
                    </>
                )}
                {summary.attentionCount > 0 ? (
                    <View style={{ paddingHorizontal: 6, borderRadius: 999, minWidth: 18, alignItems: 'center', backgroundColor: colors.attention }}>
                        <Text style={{ ...uiFont.micro, color: '#fff', ...Typography.default('semiBold') }}>{summary.attentionCount}</Text>
                    </View>
                ) : null}
                <View style={{ width: 28, height: 28, alignItems: 'center', justifyContent: 'center' }}>
                    <SmoothChevron expanded={!collapsed} mode="forward-down" size={16} color={theme.colors.textSecondary} />
                </View>
            </Pressable>
            <SmoothCollapsible expanded={!collapsed} unmountWhenCollapsed>
                {mixed ? (
                    <View style={{ paddingLeft: 28, paddingRight: 8, paddingTop: 4, paddingBottom: 6 }}>
                        <IdentityFilterPills testID="member-sessions-identity" value={filter} onChange={(next) => { lastFilter = next; setFilterState(next); }} />
                    </View>
                ) : null}
                <View style={{ position: 'relative', paddingLeft: 20 }}>
                    {shown.map((group) => <React.Fragment key={`acct:${group.accountId}`}>{renderGroup(group)}</React.Fragment>)}
                    {shown.length === 0 ? <Text testID="member-sessions-none" style={{ ...meta, paddingHorizontal: 8, paddingVertical: 8 }}>{t('lmc.identity.none')}</Text> : null}
                    <View pointerEvents="none" style={{ position: 'absolute', left: 19, top: 2, bottom: 6, width: 1, zIndex: 2, backgroundColor: theme.colors.divider }} />
                </View>
            </SmoothCollapsible>
        </View>
    );
}
