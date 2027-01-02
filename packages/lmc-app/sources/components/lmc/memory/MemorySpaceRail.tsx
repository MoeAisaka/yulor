import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { uiRadius, uiSpace } from '@/components/ui/tokens';
import type { MemorySnapshot, MemorySpace } from '@/sync/apiMemory';
import { t } from '@/text';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { groupSpaces, SPACE_ICONS, snapshotFreshness, spaceKindLabel, spaceLabel } from './memoryModel';
import { Badge, Chip, MemoryButton, MText, useMemoryTheme } from './memoryUi';

interface Props {
    spaces: readonly MemorySpace[];
    snapshots: ReadonlyMap<string, MemorySnapshot>;
    /** Null stands for every space a plain search reads. */
    selected: string | null;
    onSelect: (spaceId: string | null) => void;
    onCreateSubspace: () => void;
}

/** Green within a day, amber when older, hollow when nothing has been compiled. */
const FreshnessDot = React.memo(function FreshnessDot({ snapshot }: { snapshot: MemorySnapshot | undefined }) {
    const { colors, tones } = useMemoryTheme();
    const state = snapshotFreshness(snapshot, Date.now());
    return (
        <View style={{
            width: 7, height: 7, borderRadius: 4, flexShrink: 0,
            ...(state === 'none' ? { borderWidth: 1, borderColor: colors.tertiary } : { backgroundColor: tones[state === 'fresh' ? 'success' : 'warning'].fg }),
        }} />
    );
});

const freshnessText = (snapshot: MemorySnapshot | undefined) => (snapshot
    ? t('lmc.memory.summaryUpdated', { time: formatRelativeShort(Date.parse(snapshot.compiledAt), Date.now()) })
    : t('lmc.memory.summaryNone'));

const RailRow = React.memo(function RailRow({ space, label, snapshot, active, onPress }: { space: MemorySpace | null; label: string; snapshot?: MemorySnapshot; active: boolean; onPress: () => void }) {
    const { theme, colors, tones } = useMemoryTheme();
    const fg = active ? tones.accent.fg : theme.colors.text;
    const service = space?.kind === 'service';
    return (
        <Pressable
            testID={`memory-space-${space?.id ?? 'all'}`}
            accessibilityRole="button"
            accessibilityLabel={space && !service ? `${label}, ${freshnessText(snapshot)}` : label}
            accessibilityState={{ selected: active }}
            aria-current={active ? 'true' : undefined}
            tooltip={space && !service ? freshnessText(snapshot) : undefined}
            tooltipPlacement="right"
            onPress={onPress}
            style={({ pressed }) => ({
                flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, minHeight: 34, paddingHorizontal: 10, borderRadius: uiRadius.control,
                backgroundColor: active ? tones.accent.bg : pressed ? colors.subtle : 'transparent',
            })}
        >
            <Ionicons name={space ? SPACE_ICONS[space.kind] : 'layers-outline'} size={15} color={active ? tones.accent.fg : theme.colors.textSecondary} />
            <MText lines={1} strong={active} style={{ flex: 1, minWidth: 0, color: fg }}>{label}</MText>
            {space && !space.writable && !service ? <Ionicons name="eye-outline" size={13} color={theme.colors.textSecondary} accessibilityLabel={t('lmc.memory.readOnly')} /> : null}
            {snapshot ? <MText size="micro" tone="sub">{snapshot.sourceMemoryCount}</MText> : null}
            {space && !service ? <FreshnessDot snapshot={snapshot} /> : null}
        </Pressable>
    );
});

/** The spaces this account may open, by what they are for. */
export const MemorySpaceRail = React.memo(function MemorySpaceRail({ spaces, snapshots, selected, onSelect, onCreateSubspace }: Props) {
    const { theme } = useMemoryTheme();
    return (
        <ScrollView testID="memory-space-rail" style={{ width: 228, flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ gap: uiSpace.md, paddingBottom: uiSpace.xl }}>
            <RailRow space={null} label={t('lmc.memory.allSpaces')} active={selected === null} onPress={() => onSelect(null)} />
            {groupSpaces(spaces).map((group) => (
                <View key={group.kind} testID={`memory-space-group-${group.kind}`} style={{ gap: 2 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingLeft: 10, minHeight: 24 }}>
                        <MText size="micro" tone="sub" strong lines={1} style={{ flex: 1 }}>{spaceKindLabel(group.kind)}</MText>
                        {group.kind === 'confidential' ? <Badge icon="lock-closed" tone="warning" label={t('lmc.memory.executivesOnly')} /> : null}
                        {group.kind !== 'personal' && group.kind !== 'service' && !group.spaces.some((space) => space.writable) ? <Badge label={t('lmc.memory.readOnly')} /> : null}
                    </View>
                    {group.spaces.map((space) => (
                        <RailRow key={space.id} space={space} label={spaceLabel(space, spaces)} snapshot={snapshots.get(space.id)} active={selected === space.id} onPress={() => onSelect(space.id)} />
                    ))}
                    {group.kind === 'personal' ? (
                        <Pressable
                            testID="memory-new-subspace"
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.memory.newSubspace')}
                            onPress={onCreateSubspace}
                            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, minHeight: 30, paddingHorizontal: 10, borderRadius: uiRadius.control, opacity: pressed ? 0.6 : 1 })}
                        >
                            <Ionicons name="add" size={15} color={theme.colors.textSecondary} />
                            <MText size="caption" tone="sub">{t('lmc.memory.newSubspace')}</MText>
                        </Pressable>
                    ) : null}
                </View>
            ))}
        </ScrollView>
    );
});

/** The same spaces on a phone, in one row that scrolls sideways. */
export const MemorySpaceChips = React.memo(function MemorySpaceChips({ spaces, snapshots, selected, onSelect, onCreateSubspace }: Props) {
    return (
        <ScrollView testID="memory-space-chips" horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ gap: uiSpace.sm, alignItems: 'center', paddingVertical: 6, paddingHorizontal: uiSpace.md }}>
            <Chip testID="memory-space-all" icon="layers-outline" label={t('lmc.memory.allSpaces')} selected={selected === null} onPress={() => onSelect(null)} />
            {groupSpaces(spaces).flatMap((group) => group.spaces).map((space) => (
                <Chip
                    key={space.id}
                    testID={`memory-space-${space.id}`}
                    icon={SPACE_ICONS[space.kind]}
                    label={spaceLabel(space, spaces)}
                    selected={selected === space.id}
                    onPress={() => onSelect(space.id)}
                    trailing={space.kind === 'service' ? null : <>
                        {snapshots.get(space.id) ? <MText size="micro" tone="sub">{snapshots.get(space.id)!.sourceMemoryCount}</MText> : null}
                        <FreshnessDot snapshot={snapshots.get(space.id)} />
                    </>}
                />
            ))}
            <MemoryButton compact testID="memory-new-subspace" icon="add" label={t('lmc.memory.newSubspace')} onPress={onCreateSubspace} />
        </ScrollView>
    );
});
