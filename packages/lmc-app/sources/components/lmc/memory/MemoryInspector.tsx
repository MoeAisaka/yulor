import * as React from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { uiRadius, uiSpace } from '@/components/ui/tokens';
import { Modal } from '@/modal';
import { archiveMemory, getMemoryById, isMemoryAborted, isMemoryAccessLost, MemoryApiError, restoreArchivedMemory, type MemoryItem, type MemorySpace } from '@/sync/apiMemory';
import { getDateLocale, t } from '@/text';
import { canEditMemory, spaceLabel, unitTypeLabel } from './memoryModel';
import { Badge, copyText, ErrorNotice, MemoryAccessContext, MemoryButton, MText, Notice, useAction, useMemoryTheme } from './memoryUi';

/** Nobody reads further back, and a damaged chain must end somewhere. */
const MAX_ANCESTORS = 20;
const when = (iso: string) => new Date(iso).toLocaleString(getDateLocale(), { dateStyle: 'medium', timeStyle: 'short' });
const day = (iso: string) => new Date(iso).toLocaleDateString(getDateLocale(), { dateStyle: 'medium' });

/** What a memory came from, oldest last. `broken` when an older one cannot be read any more. */
function useAncestors(item: MemoryItem | null) {
    const [state, setState] = React.useState<{ id: string; list: MemoryItem[]; done: boolean; broken: boolean } | null>(null);
    React.useEffect(() => {
        if (!item) return;
        const controller = new AbortController();
        const { id, spaceId } = item;
        setState({ id, list: [], done: !item.evolvesFromId, broken: false });
        void (async () => {
            const list: MemoryItem[] = [];
            const seen = new Set([id]);
            let next = item.evolvesFromId;
            try {
                while (next && !seen.has(next) && list.length < MAX_ANCESTORS) {
                    seen.add(next);
                    const parent: MemoryItem = await getMemoryById({ id: next, spaceId }, controller.signal);
                    list.push(parent);
                    setState({ id, list: [...list], done: false, broken: false });
                    next = parent.evolvesFromId;
                }
                setState({ id, list, done: true, broken: false });
            } catch (error) {
                if (!isMemoryAborted(error)) setState({ id, list, done: true, broken: true });
            }
        })();
        return () => controller.abort();
    }, [item]);
    return state && state.id === item?.id ? state : null;
}

const TimelineRow = React.memo(function TimelineRow({ item, current, last, onOpen }: { item: MemoryItem; current: boolean; last: boolean; onOpen: () => void }) {
    const { colors, tones } = useMemoryTheme();
    return (
        <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ width: 12, alignItems: 'center' }}>
                <View style={{ width: 10, height: 10, borderRadius: 5, marginTop: 9, borderWidth: 2, borderColor: current ? tones.accent.fg : colors.tertiary, backgroundColor: current ? tones.accent.fg : 'transparent' }} />
                {last ? null : <View style={{ flex: 1, width: 1, marginTop: 3, backgroundColor: colors.border }} />}
            </View>
            <View style={{ flex: 1, minWidth: 0, paddingBottom: last ? 0 : uiSpace.md }}>
                <Pressable
                    testID={`memory-evolution-${item.id}`}
                    accessibilityRole="button"
                    accessibilityLabel={item.title}
                    accessibilityState={{ selected: current, disabled: current }}
                    disabled={current}
                    onPress={onOpen}
                    style={{ minHeight: 28, justifyContent: 'center', gap: 2, borderRadius: uiRadius.control }}
                >
                    <MText strong={current} tone={current ? 'text' : 'accent'} lines={2}>{item.title}</MText>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        <MText size="micro" tone="sub">{day(item.createdAt)}</MText>
                        {item.lifecycleState === 'active' ? null : <Badge tone="warning" label={t(`lmc.memory.state_${item.lifecycleState}` as const)} />}
                    </View>
                </Pressable>
                {item.evolvesFromId && item.evolvesRelation ? (
                    <View style={{ flexDirection: 'row', paddingTop: 6 }}><Badge icon="arrow-down" tone="accent" label={t(`lmc.memory.timeline_${item.evolvesRelation}` as const)} /></View>
                ) : null}
            </View>
        </View>
    );
});

const Meta = ({ label, value }: { label: string; value: string }) => (
    <View style={{ minWidth: 120, flexGrow: 1, flexBasis: '45%', gap: 1 }}>
        <MText size="micro" tone="sub">{label}</MText>
        <MText size="caption">{value}</MText>
    </View>
);

/** One memory in full, with where it came from and what may be done with it. */
export const MemoryInspector = React.memo(function MemoryInspector({ id, spaceId, initial, known, spaces, revision, dataVersion, active, onLost, onOpen, onEdit, onEvolve, onChanged, onPickLabel, onClose }: {
    id: string;
    spaceId: string;
    /** The list's copy, shown until the server's own arrives. */
    initial: MemoryItem | null;
    /** What the list holds; successors of this memory are found there. */
    known: readonly MemoryItem[];
    spaces: readonly MemorySpace[];
    /** Changes after an edit, so the memory is read again. */
    revision: number;
    /** Goes up after a bulk write, which may have changed this memory too. */
    dataVersion: number;
    /** Off while another tab is in front; read again on the way back. */
    active: boolean;
    /** The server has closed this memory, so the list's copy has to go too. */
    onLost: (id: string) => void;
    onOpen: (id: string, spaceId: string) => void;
    onEdit: (item: MemoryItem) => void;
    onEvolve: (item: MemoryItem) => void;
    onChanged: (item: MemoryItem) => void;
    onPickLabel: (label: string) => void;
    onClose: () => void;
}) {
    const { theme } = useMemoryTheme();
    const [loaded, setLoaded] = React.useState<MemoryItem | null>(null);
    const [failure, setFailure] = React.useState<{ id: string; error: unknown } | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const { busy, error, run, clearError } = useAction();
    const onAccess = React.useContext(MemoryAccessContext);
    // One reading of this memory. Its text is a base for changes only once the reading now due has arrived.
    const reading = React.useMemo(() => ({ id, spaceId, revision, dataVersion, attempt, active }), [id, spaceId, revision, dataVersion, attempt, active]);
    const [arrived, setArrived] = React.useState<typeof reading | null>(null);
    const liveReading = React.useRef<typeof reading | null>(null);
    React.useLayoutEffect(() => { liveReading.current = reading; return () => { liveReading.current = null; }; }, [reading]);
    const current = arrived === reading;
    /** Also turns away a press held from before the reading became due. */
    const startFrom = (then: (item: MemoryItem) => void) => { if (item && current && liveReading.current === reading) then(item); };
    React.useEffect(() => {
        if (!active) return;
        const controller = new AbortController();
        // A refusal stands until the server says otherwise, so asking again never brings the old text back.
        setFailure((current) => (current?.id === id && isMemoryAccessLost(current.error) ? current : null));
        getMemoryById({ id, spaceId }, controller.signal).then(
            (item) => { if (!controller.signal.aborted) { setLoaded(item); setArrived(reading); setFailure(null); } },
            (reason) => {
                if (controller.signal.aborted || isMemoryAborted(reason)) return;
                setFailure({ id, error: reason });
                if (isMemoryAccessLost(reason)) { setLoaded(null); onLost(id); onAccess(reason); }
            },
        );
        return () => controller.abort();
    }, [id, spaceId, active, reading, onLost, onAccess]);
    // A refused change may mean the memory itself is closed by now; reading it again tells.
    React.useEffect(() => { if (isMemoryAccessLost(error)) setAttempt((count) => count + 1); }, [error]);
    React.useEffect(clearError, [id, clearError]);

    const problem = failure?.id === id ? failure.error : null;
    const gone = (problem instanceof MemoryApiError && problem.status === 404) || isMemoryAccessLost(problem);
    const item = gone ? null : loaded?.id === id ? loaded : initial?.id === id ? initial : null;
    const ancestors = useAncestors(item);
    const successors = React.useMemo(() => known.filter((entry) => entry.evolvesFromId === id && entry.id !== id), [known, id]);
    const space = spaces.find((entry) => entry.id === spaceId);
    const editable = item ? canEditMemory(item, spaces) : false;

    const archive = async () => {
        if (!item || !await Modal.confirm(t('lmc.memory.archiveTitle'), t('lmc.memory.archiveBody'), { cancelText: t('common.cancel'), confirmText: t('lmc.memory.archive') })) return;
        void run('archive', () => archiveMemory(item.id, item.spaceId), onChanged);
    };
    const evolved = Boolean(item?.evolvesFromId) || successors.length > 0;

    return (
        <View testID="memory-inspector" style={{ flex: 1, minHeight: 0 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, paddingLeft: uiSpace.lg, paddingRight: uiSpace.sm, minHeight: 48 }}>
                <MText strong style={{ flex: 1 }} lines={1}>{t('lmc.memory.details')}</MText>
                {item ? <MemoryButton compact testID="memory-copy-id" icon="finger-print-outline" label={t('lmc.memory.copyId')} onPress={() => void copyText(item.id)} /> : null}
                <MemoryButton compact testID="memory-inspector-close" icon="close" label={t('lmc.memory.close')} onPress={onClose} />
            </View>
            {!item ? (
                <View style={{ padding: uiSpace.lg }}>
                    {problem ? <ErrorNotice testID="memory-inspector-error" error={problem} onRetry={gone ? undefined : () => setAttempt((count) => count + 1)} /> : <ActivityIndicator color={theme.colors.textSecondary} />}
                </View>
            ) : (
                <>
                    <ScrollView style={{ flex: 1 }} contentContainerStyle={{ padding: uiSpace.lg, paddingTop: 0, gap: uiSpace.lg }}>
                        {/* What is below may be out of date. */}
                        <ErrorNotice testID="memory-inspector-error" error={problem} onRetry={() => setAttempt((count) => count + 1)} />
                        <View style={{ gap: uiSpace.sm }}>
                            <MText size="title" strong header testID="memory-inspector-title">{item.title}</MText>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                <Badge tone="accent" label={unitTypeLabel(item.unitType)} />
                                {item.lifecycleState === 'active' ? null : <Badge tone="warning" label={t(`lmc.memory.state_${item.lifecycleState}` as const)} />}
                                {space ? <Badge label={spaceLabel(space, spaces)} /> : null}
                                {space && !space.writable ? <Badge icon="eye-outline" label={t('lmc.memory.readOnly')} /> : null}
                            </View>
                        </View>
                        {item.sourceKind === 'resource_hub' ? <Notice icon="library-outline" body={t('lmc.memory.resourceManaged')} /> : null}
                        <View style={{ minWidth: 0 }}><MarkdownView markdown={item.content} allowInteractive={false} allowHtmlImg={false} /></View>
                        {item.labels.length ? (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {item.labels.map((label) => (
                                    <Pressable key={label} accessibilityRole="button" accessibilityLabel={t('lmc.memory.filterByLabel', { name: label })} onPress={() => onPickLabel(label)} style={{ maxWidth: '100%', minHeight: 24, justifyContent: 'center', borderRadius: uiRadius.tag }}>
                                        <Badge icon="pricetag-outline" label={label} />
                                    </Pressable>
                                ))}
                            </View>
                        ) : null}
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.md }}>
                            <Meta label={t('lmc.memory.updatedAt')} value={when(item.updatedAt)} />
                            <Meta label={t('lmc.memory.createdAt')} value={when(item.createdAt)} />
                            <Meta label={t('lmc.memory.importance')} value={item.importance.toFixed(1)} />
                            {item.eventStart || item.eventEnd ? <Meta label={t('lmc.memory.eventTime')} value={[item.eventStart, item.eventEnd].filter(Boolean).join(' → ')} /> : null}
                        </View>
                        <View testID="memory-evolution" style={{ gap: uiSpace.sm }}>
                            <MText strong header>{t('lmc.memory.evolution')}</MText>
                            {evolved ? (
                                <View>
                                    {successors.map((entry) => <TimelineRow key={entry.id} item={entry} current={false} last={false} onOpen={() => onOpen(entry.id, entry.spaceId)} />)}
                                    <TimelineRow item={item} current last={!item.evolvesFromId || Boolean(ancestors?.done && !ancestors.list.length)} onOpen={() => {}} />
                                    {ancestors?.list.map((entry, index) => <TimelineRow key={entry.id} item={entry} current={false} last={index === ancestors.list.length - 1} onOpen={() => onOpen(entry.id, entry.spaceId)} />)}
                                    {ancestors?.broken ? <MText size="caption" tone="sub">{t('lmc.memory.evolutionBroken')}</MText> : null}
                                    {ancestors && !ancestors.done ? <ActivityIndicator size="small" color={theme.colors.textSecondary} /> : null}
                                </View>
                            ) : <MText size="caption" tone="sub">{t('lmc.memory.evolutionNone')}</MText>}
                        </View>
                    </ScrollView>
                    {error || editable ? (
                        <View style={{ padding: uiSpace.lg, paddingTop: uiSpace.sm, gap: uiSpace.sm }}>
                            <ErrorNotice error={error} />
                            {editable ? (
                                <View testID="memory-actions" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.sm }}>
                                    <MemoryButton testID="memory-edit" icon="create-outline" label={t('lmc.memory.edit')} onPress={() => startFrom(onEdit)} disabled={busy !== null || !current} />
                                    {/* Only a memory in effect can be followed; the server keeps replaced ones as they are. */}
                                    {item.lifecycleState === 'active' ? <MemoryButton testID="memory-evolve" icon="git-branch-outline" label={t('lmc.memory.evolve')} onPress={() => startFrom(onEvolve)} disabled={busy !== null || !current} /> : null}
                                    {item.lifecycleState === 'active' ? <MemoryButton testID="memory-archive" icon="archive-outline" label={t('lmc.memory.archive')} onPress={() => void archive()} busy={busy === 'archive'} /> : null}
                                    {item.lifecycleState === 'archived' ? <MemoryButton testID="memory-restore" icon="arrow-undo-outline" label={t('lmc.memory.restore')} onPress={() => void run('restore', () => restoreArchivedMemory(item.id, item.spaceId), onChanged)} busy={busy === 'restore'} /> : null}
                                </View>
                            ) : null}
                        </View>
                    ) : null}
                </>
            )}
        </View>
    );
});
