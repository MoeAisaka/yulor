import * as React from 'react';
import { ActivityIndicator, Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { uiEasing, uiRadius, uiSpace } from '@/components/ui/tokens';
import { usePersonalizationMotion } from '@/hooks/usePersonalizationMotion';
import { Modal } from '@/modal';
import {
    browseMemories,
    createMemorySubspace,
    isMemoryAborted,
    isMemoryAccessLost,
    listMemorySpaces,
    searchMemories,
    type MemoryBrowseItem,
    type MemoryItem,
    type MemorySearchMode,
    type MemorySnapshot,
    type MemorySpace,
} from '@/sync/apiMemory';
import { motionDuration } from '@/sync/personalization';
import { t } from '@/text';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { lmcElevation, lmcSurfaceBorder } from '../elevation';
import { showToast } from '../Toast';
import { MemoryEditor, type EditorTarget } from './MemoryEditor';
import { MemoryInspector } from './MemoryInspector';
import { defaultSpace, isDirectoryOnly, memoryErrorText, memoryPreview, mergeMemories, RESOURCE_UNIT_TYPE, spaceLabel, UNIT_TYPES, unitTypeLabel } from './memoryModel';
import { Badge, Chip, ErrorNotice, Input, MemoryAccessContext, MemoryButton, mayLeaveDraft, MText, Notice, useMemoryTheme, type DraftState } from './memoryUi';
import { MemorySpaceChips, MemorySpaceRail } from './MemorySpaceRail';
import { WorkingMemoryBanner } from './WorkingMemoryBanner';

/** The most the server ranks at once. */
const SEARCH_LIMIT = 100;
const SEARCH_DELAY_MS = 260;
const MAX_LABEL_CHIPS = 8;
const PANE_WIDTH = 420;
const NO_ITEMS: MemoryItem[] = [];

interface Filters { query: string; type: string | null; labels: readonly string[]; history: boolean }
const NO_FILTERS: Filters = { query: '', type: null, labels: [], history: false };
interface Results { key: string; items: MemoryItem[]; mode: MemorySearchMode; ms: number }

/** One answer at a time: the newest question wins, whatever order the answers come in. */
function useMemorySearch(spaceId: string | null, filters: Filters, enabled: boolean, revision: string) {
    const onAccess = React.useContext(MemoryAccessContext);
    const key = JSON.stringify([spaceId, filters]);
    const [results, setResults] = React.useState<Results | null>(null);
    const [error, setError] = React.useState<{ key: string; error: unknown } | null>(null);
    const [pending, setPending] = React.useState(false);
    const typed = React.useRef(filters.query);
    React.useEffect(() => {
        if (!enabled) { setPending(false); return; }
        const controller = new AbortController();
        // Only typing waits for the next letter; a tap on a filter answers at once.
        const delay = typed.current === filters.query ? 0 : SEARCH_DELAY_MS;
        typed.current = filters.query;
        setPending(true);
        const timer = setTimeout(() => {
            const started = Date.now();
            const base = {
                ...(spaceId ? { spaceId } : {}), query: filters.query.trim(), limit: SEARCH_LIMIT,
                ...(filters.type ? { unitType: filters.type } : {}), ...(filters.labels.length ? { labels: [...filters.labels] } : {}),
            };
            Promise.all([
                searchMemories({ ...base, ...(filters.history ? { includeSuperseded: true } : {}) }, controller.signal),
                // `includeSuperseded` leaves archived ones out, so those are asked for on their own.
                filters.history ? searchMemories({ ...base, lifecycleState: 'archived' }, controller.signal) : null,
            ]).then(([main, archived]) => {
                if (controller.signal.aborted) return;
                setResults({ key, items: mergeMemories(main.items, archived?.items ?? []), mode: main.searchMode, ms: Date.now() - started });
                setError(null);
                setPending(false);
            }, (failure) => {
                if (controller.signal.aborted || isMemoryAborted(failure)) return;
                // What was found before may be closed by now.
                if (isMemoryAccessLost(failure)) { setResults(null); onAccess(failure); }
                setError({ key, error: failure });
                setPending(false);
            });
        }, delay);
        return () => { clearTimeout(timer); controller.abort(); };
        // `key` stands for the space and the filters.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [key, enabled, revision]);
    // While typing the last answer stays; another space never shows this one's.
    const sameSpace = results && JSON.parse(results.key)[0] === spaceId;
    const forget = React.useCallback((id: string) => setResults((current) => current && { ...current, items: current.items.filter((item) => item.id !== id) }), []);
    return { forget, results: sameSpace ? results : null, error: error?.key === key ? error.error : null, pending };
}

const MemoryCard = React.memo(function MemoryCard({ item, spaceName, active, onPress }: { item: MemoryItem; spaceName: string | null; active: boolean; onPress: () => void }) {
    const { theme, colors, tones } = useMemoryTheme();
    const shown = item.labels.slice(0, 3);
    return (
        <Pressable
            testID={`memory-card-${item.id}`}
            accessibilityRole="button"
            accessibilityLabel={item.title}
            accessibilityState={{ selected: active }}
            onPress={onPress}
            style={({ pressed }) => [
                { padding: uiSpace.md, gap: 6, borderRadius: 14, minWidth: 0, backgroundColor: active ? tones.accent.bg : theme.colors.surface, opacity: pressed ? 0.8 : 1 },
                lmcSurfaceBorder(theme),
                active ? { borderColor: tones.accent.border } : null,
            ]}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }}>
                {/* The more it matters, the more of the dot is left. */}
                <View accessibilityLabel={`${t('lmc.memory.importance')} ${item.importance.toFixed(1)}`} style={{ width: 8, height: 8, borderRadius: 4, flexShrink: 0, backgroundColor: colors.brandInk, opacity: 0.2 + item.importance * 0.8 }} />
                <MText size="body" strong lines={1} style={{ flex: 1, minWidth: 0 }}>{item.title}</MText>
                <MText size="micro" tone="sub" style={{ flexShrink: 0 }}>{formatRelativeShort(Date.parse(item.updatedAt), Date.now())}</MText>
            </View>
            <MText size="caption" tone="sub" lines={2}>{memoryPreview(item.content)}</MText>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                <Badge tone="accent" label={unitTypeLabel(item.unitType)} />
                {item.lifecycleState === 'active' ? null : <Badge tone="warning" label={t(`lmc.memory.state_${item.lifecycleState}` as const)} />}
                {item.evolvesRelation ? <Badge icon="git-branch-outline" tone="success" label={t(`lmc.memory.timeline_${item.evolvesRelation}` as const)} /> : null}
                {spaceName ? <Badge label={spaceName} /> : null}
                {shown.map((label) => <Badge key={label} icon="pricetag-outline" label={label} />)}
                {item.labels.length > shown.length ? <MText size="micro" tone="sub">+{item.labels.length - shown.length}</MText> : null}
            </View>
        </Pressable>
    );
});

/** Every active entry of a space a page at a time, for spaces larger than one ranked answer. */
const BrowseAll = React.memo(function BrowseAll({ spaceId, activeId, onOpen, onBack }: { spaceId: string; activeId: string | null; onOpen: (id: string) => void; onBack: () => void }) {
    const { theme, tones } = useMemoryTheme();
    const [state, setState] = React.useState<{ items: MemoryBrowseItem[]; cursor: string | null; error: unknown; loading: boolean }>({ items: [], cursor: null, error: null, loading: true });
    const controller = React.useRef<AbortController | null>(null);
    const onAccess = React.useContext(MemoryAccessContext);
    const load = React.useCallback((cursor: string | null) => {
        controller.current?.abort();
        const own = new AbortController();
        controller.current = own;
        setState((current) => ({ ...current, error: null, loading: true }));
        browseMemories({ spaceId, limit: 100, ...(cursor ? { cursor } : {}) }, own.signal).then(
            (page) => setState((current) => ({ items: cursor ? [...current.items, ...page.items] : page.items, cursor: page.nextCursor, error: null, loading: false })),
            (error) => {
                if (isMemoryAborted(error)) return;
                const lost = isMemoryAccessLost(error);
                setState((current) => ({ items: lost ? [] : current.items, cursor: lost ? null : current.cursor, error, loading: false }));
                if (lost) onAccess(error);
            },
        );
    }, [spaceId, onAccess]);
    React.useEffect(() => { load(null); return () => controller.current?.abort(); }, [load]);
    return (
        <View testID="memory-browse" style={{ gap: uiSpace.sm }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }}>
                <MemoryButton icon="chevron-back" label={t('lmc.memory.browseBack')} onPress={onBack} />
                <MText size="caption" tone="sub">{t('lmc.memory.browseCount', { count: state.items.length })}</MText>
            </View>
            <View style={[{ borderRadius: 14, backgroundColor: theme.colors.surface, overflow: 'hidden' }, lmcSurfaceBorder(theme)]}>
                {state.items.map((item, index) => (
                    <Pressable key={item.id} accessibilityRole="button" accessibilityLabel={item.title} onPress={() => onOpen(item.id)} dataSet={{ yulorHover: 'inset' }} style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, minHeight: 40, paddingHorizontal: uiSpace.md, borderTopWidth: index ? 1 : 0, borderTopColor: theme.colors.divider, backgroundColor: item.id === activeId ? tones.accent.bg : 'transparent' }}>
                        <MText lines={1} style={{ flex: 1, minWidth: 0 }}>{item.title}</MText>
                        <Badge label={unitTypeLabel(item.unitType)} />
                        <MText size="micro" tone="sub">{formatRelativeShort(Date.parse(item.updatedAt), Date.now())}</MText>
                    </Pressable>
                ))}
            </View>
            <ErrorNotice error={state.error} onRetry={() => load(state.cursor)} />
            {state.loading ? <ActivityIndicator color={theme.colors.textSecondary} /> : state.cursor ? <View style={{ alignItems: 'center' }}><MemoryButton testID="memory-browse-more" label={t('lmc.memory.loadMore')} onPress={() => load(state.cursor)} /></View> : null}
        </View>
    );
});

/**
 * Beside the list where there is room, over it from the right where there is not. One element either way, so what is
 * typed in it, or being saved from it, lives on when the window changes size.
 */
const PaneFrame = React.memo(function PaneFrame({ split, fullWidth, children, onClose }: { split: boolean; fullWidth: boolean; children: React.ReactNode; onClose: () => void }) {
    const { theme } = useMemoryTheme();
    const duration = motionDuration(usePersonalizationMotion(), 220);
    const [shown, setShown] = React.useState(Platform.OS !== 'web' || duration === 0);
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        const frame = requestAnimationFrame(() => setShown(true));
        return () => cancelAnimationFrame(frame);
    }, []);
    const moving = (property: string) => (Platform.OS === 'web' ? { transitionProperty: property, transitionDuration: `${duration}ms`, transitionTimingFunction: uiEasing.emphasized } : {}) as object;
    return (
        <View testID={split ? 'memory-pane' : 'memory-sheet'} style={split ? { width: PANE_WIDTH, flexShrink: 0, minHeight: 0, marginBottom: uiSpace.lg } : { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 30, overflow: 'hidden' }}>
            {split ? null : <Pressable interaction="none" accessibilityRole="button" accessibilityLabel={t('lmc.memory.close')} onPress={onClose} style={[{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,0,0,0.28)', opacity: shown ? 1 : 0 }, moving('opacity')]} />}
            <View style={split
                ? [{ flex: 1, minHeight: 0, borderRadius: 14, overflow: 'hidden', backgroundColor: theme.colors.surface }, lmcSurfaceBorder(theme)]
                : [{ position: 'absolute', top: 0, right: 0, bottom: 0, width: fullWidth ? '100%' : 460, maxWidth: '100%', backgroundColor: theme.colors.surface, transform: [{ translateX: shown ? 0 : 48 }], opacity: shown ? 1 : 0, ...(fullWidth ? { borderTopWidth: 1, borderTopColor: theme.colors.divider } : lmcElevation(theme, 4)) }, moving('transform, opacity')]}>
                {children}
            </View>
        </View>
    );
});

export const MemoryExplorer = React.memo(function MemoryExplorer({ spaces, snapshots, width, desktop, readable, active, dataVersion, onSpaces, onSnapshot, onRefreshSnapshots, onOpenTokens }: {
    spaces: readonly MemorySpace[];
    snapshots: ReadonlyMap<string, MemorySnapshot>;
    width: number;
    desktop: boolean;
    /** Off while the server keeps memories closed: nothing read earlier stays on screen, only what is being typed. */
    readable: boolean;
    /** Off while another tab is in front. */
    active: boolean;
    /** Goes up whenever memories were written in bulk from elsewhere on the page, so everything read before is read again. */
    dataVersion: number;
    onSpaces: (spaces: MemorySpace[]) => void;
    onSnapshot: (snapshot: MemorySnapshot) => void;
    /** Reads the summary of one space again; changes make the old one void. */
    onRefreshSnapshots: (spaceId: string | null) => void;
    onOpenTokens: () => void;
}) {
    const { theme } = useMemoryTheme();
    const onAccess = React.useContext(MemoryAccessContext);
    const [selected, setSelected] = React.useState<string | null>(() => defaultSpace(spaces)?.id ?? null);
    const [filters, setFilters] = React.useState<Filters>(NO_FILTERS);
    const [revision, setRevision] = React.useState(0);
    const [open, setOpen] = React.useState<{ id: string; spaceId: string } | null>(null);
    const [editor, setEditor] = React.useState<EditorTarget | null>(null);
    const [browsing, setBrowsing] = React.useState(false);
    const [working, setWorking] = React.useState<DraftState>('clean');
    const drafts = React.useRef<{ editor: DraftState; working: DraftState }>({ editor: 'clean', working: 'clean' });

    const space = spaces.find((entry) => entry.id === selected) ?? null;
    // A space that was taken away meanwhile leaves the merged view, never a request that is refused.
    const spaceId = space?.id ?? null;
    // A space taken away under an unsaved summary keeps its card, closed, until the draft is given up or the space is back.
    const lastSpace = React.useRef(space);
    if (space) lastSpace.current = space;
    const summarySpace = space ?? (working !== 'clean' && lastSpace.current?.id === selected ? lastSpace.current : null);
    const current = React.useRef(spaceId);
    current.current = spaceId;
    const sealed = space ? isDirectoryOnly(space) : false;
    const { results, error, pending, forget } = useMemorySearch(spaceId, filters, active && readable && !sealed, `${revision}:${dataVersion}:${spaceId ? '' : spaces.map(({ id }) => id).join(' ')}`);
    const items = readable && results ? results.items : NO_ITEMS;
    const filtered = Boolean(filters.query.trim() || filters.type || filters.labels.length || filters.history);
    const rail = width >= 860;
    const split = width >= 1080;
    const target = (space?.writable ? space : defaultSpace(spaces.filter((entry) => entry.writable))) ?? null;

    React.useEffect(() => { if (spaceId && readable && !sealed) onRefreshSnapshots(spaceId); }, [spaceId, readable, sealed, dataVersion, onRefreshSnapshots]);

    /** Runs `then` unless the person wants to keep what they have typed. */
    const leaveEditor = React.useCallback(async (then: () => void) => {
        if (!await mayLeaveDraft(drafts.current.editor)) return;
        setEditor(null);
        then();
    }, []);
    const markEditor = React.useCallback((state: DraftState) => { drafts.current.editor = state; }, []);
    const markWorking = React.useCallback((state: DraftState) => { drafts.current.working = state; setWorking(state); }, []);
    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return;
        const onUnload = (event: BeforeUnloadEvent) => { if (Object.values(drafts.current).some((state) => state !== 'clean')) event.preventDefault(); };
        window.addEventListener('beforeunload', onUnload);
        return () => window.removeEventListener('beforeunload', onUnload);
    }, []);
    const openMemory = React.useCallback((id: string, from: string) => void leaveEditor(() => setOpen({ id, spaceId: from })), [leaveEditor]);
    const closePane = React.useCallback(() => void leaveEditor(() => setOpen(null)), [leaveEditor]);
    /** Another space has its own working memory too, so both drafts are asked about, once. */
    const selectSpace = React.useCallback(async (next: string | null) => {
        if (next === current.current) return;
        if (!await mayLeaveDraft(drafts.current.editor, drafts.current.working)) return;
        setEditor(null);
        setSelected(next);
        setOpen(null);
        setBrowsing(false);
        setFilters((current) => ({ ...current, labels: [] }));
    }, []);

    const paneOpen = open !== null || editor !== null;
    React.useEffect(() => {
        if (Platform.OS !== 'web' || !active || !paneOpen || typeof document === 'undefined') return;
        let armed = false;
        const onDown = (event: KeyboardEvent) => {
            // A dialog on top closes itself first, and an input method takes its own Escape.
            armed = event.key === 'Escape' && !event.isComposing && !document.querySelector('[role="dialog"], [role="alertdialog"]');
        };
        // Dialogs close when Escape is let go, so the question about unsaved text has to open after that.
        const onUp = (event: KeyboardEvent) => {
            if (event.key !== 'Escape' || !armed) return;
            armed = false;
            setTimeout(closePane, 0);
        };
        // Text fields keep their keys from bubbling, so this listens on the way down.
        document.addEventListener('keydown', onDown, true);
        document.addEventListener('keyup', onUp, true);
        return () => {
            document.removeEventListener('keydown', onDown, true);
            document.removeEventListener('keyup', onUp, true);
        };
    }, [active, paneOpen, closePane]);

    const changed = React.useCallback((item: MemoryItem) => {
        setEditor(null);
        setOpen({ id: item.id, spaceId: item.spaceId });
        setRevision((count) => count + 1);
        onRefreshSnapshots(item.spaceId);
    }, [onRefreshSnapshots]);
    const saved = React.useCallback((item: MemoryItem) => { changed(item); showToast(t('lmc.memory.saved'), 'success'); }, [changed]);

    const newSubspace = React.useCallback(async () => {
        const name = (await Modal.prompt(t('lmc.memory.newSubspace'), t('lmc.memory.newSubspaceHint'), { placeholder: 'project-notes', cancelText: t('common.cancel'), confirmText: t('common.create') }))?.trim();
        if (!name) return;
        if (!/^[\w-]{1,60}$/.test(name)) { Modal.alert(t('lmc.memory.newSubspace'), t('lmc.memory.newSubspaceInvalid')); return; }
        try {
            const own = await createMemorySubspace(name);
            const root = own.find((entry) => entry.kind === 'personal' && !entry.explicit);
            const made = own.find(({ id }) => id === `${root?.id}:${name}`);
            // That answer leaves out the service spaces an administrator sees, so the full list is read again.
            const next = await listMemorySpaces().catch((failure) => { if (isMemoryAccessLost(failure)) throw failure; return made ? [...spaces.filter(({ id }) => id !== made.id), made] : null; });
            if (next) onSpaces(next);
            if (made) await selectSpace(made.id);
        } catch (failure) {
            if (isMemoryAccessLost(failure)) onAccess(failure);
            if (!isMemoryAborted(failure)) Modal.alert(t('lmc.memory.newSubspace'), memoryErrorText(failure));
        }
    }, [spaces, onSpaces, selectSpace, onAccess]);

    const labelChips = React.useMemo(() => {
        const counts = new Map<string, number>();
        for (const item of items) for (const label of item.labels) counts.set(label, (counts.get(label) ?? 0) + 1);
        const common = [...counts].sort((a, b) => b[1] - a[1]).map(([label]) => label).filter((label) => !filters.labels.includes(label));
        return [...filters.labels, ...common.slice(0, MAX_LABEL_CHIPS)];
    }, [items, filters.labels]);
    const toggleLabel = (label: string) => setFilters((current) => ({ ...current, labels: current.labels.includes(label) ? current.labels.filter((entry) => entry !== label) : [...current.labels, label] }));
    const nameOf = (id: string) => { const entry = spaces.find((candidate) => candidate.id === id); return entry ? spaceLabel(entry, spaces) : id; };

    const pane = editor ? (
        <View style={{ flex: 1, minHeight: 0 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, paddingLeft: uiSpace.lg, paddingRight: uiSpace.sm, minHeight: 48 }}>
                <MText strong style={{ flex: 1 }} lines={1}>{t(`lmc.memory.editor_${editor.mode}` as const)}</MText>
                <MemoryButton compact icon="close" label={t('lmc.memory.close')} onPress={() => void leaveEditor(() => {})} />
            </View>
            <MemoryEditor
                key={editor.mode === 'create' ? `create:${editor.spaceId}` : `${editor.mode}:${editor.item.id}`}
                target={editor}
                spaces={spaces}
                readable={readable}
                onSaved={saved}
                onCancel={() => void leaveEditor(() => {})}
                onState={markEditor}
            />
        </View>
    ) : open && readable ? (
        <MemoryInspector
            active={active}
            id={open.id}
            spaceId={open.spaceId}
            initial={items.find((item) => item.id === open.id) ?? null}
            known={items}
            spaces={spaces}
            revision={revision}
            dataVersion={dataVersion}
            onLost={forget}
            onOpen={openMemory}
            onEdit={(item) => setEditor({ mode: 'edit', item })}
            onEvolve={(item) => setEditor({ mode: 'evolve', item })}
            onChanged={changed}
            onPickLabel={(label) => { setFilters((current) => ({ ...current, labels: [...new Set([...current.labels, label])] })); setBrowsing(false); if (!split) setOpen(null); }}
            onClose={closePane}
        />
    ) : null;

    const railProps = { spaces, snapshots, selected: spaceId, onSelect: (next: string | null) => void selectSpace(next), onCreateSubspace: () => void newSubspace() };
    return (
        <View testID="memory-explorer" style={readable || editor || working !== 'clean' ? { flex: 1, minHeight: 0 } : { display: 'none' }}>
            {rail || !readable ? null : <MemorySpaceChips {...railProps} />}
            {/* Out of the way of positioning while the pane covers everything here, the chips above included. */}
            <View style={{ flex: 1, minHeight: 0, flexDirection: 'row', gap: uiSpace.lg, paddingHorizontal: desktop ? uiSpace.xl : uiSpace.md, position: split ? 'relative' : 'static' }}>
                {rail && readable ? <MemorySpaceRail {...railProps} /> : null}
                <View style={{ flex: 1, minWidth: 0, minHeight: 0, gap: uiSpace.sm }}>
                    {space && sealed ? (
                        <Notice testID="memory-service-sealed" icon="lock-closed-outline" title={space.id} body={t('lmc.memory.serviceSealed')}>
                            <View style={{ flexDirection: 'row' }}><MemoryButton icon="key-outline" label={t('lmc.memory.tab_tokens')} onPress={onOpenTokens} /></View>
                        </Notice>
                    ) : (
                        <>
                            {!readable ? null : <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }}>
                                <View style={{ flex: 1, minWidth: 0, justifyContent: 'center' }}>
                                    <Input testID="memory-search" label={t('lmc.memory.search')} placeholder={t('lmc.memory.search')} inputMode="search" maxLength={1024} value={filters.query} onChangeText={(query) => { setBrowsing(false); setFilters((current) => ({ ...current, query })); }} style={{ paddingLeft: 32, paddingRight: filters.query ? 34 : 10 }} />
                                    <View pointerEvents="none" style={{ position: 'absolute', left: 10 }}>
                                        {pending ? <ActivityIndicator size={14} color={theme.colors.textSecondary} /> : <Ionicons name="search" size={15} color={theme.colors.textSecondary} />}
                                    </View>
                                    {filters.query ? (
                                        <Pressable accessibilityRole="button" accessibilityLabel={t('lmc.memory.clearSearch')} onPress={() => setFilters((current) => ({ ...current, query: '' }))} style={{ position: 'absolute', right: 4, width: 28, height: 28, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center' }}>
                                            <Ionicons name="close-circle" size={15} color={theme.colors.textSecondary} />
                                        </Pressable>
                                    ) : null}
                                </View>
                                {/* In a read-only space a new memory would land somewhere else, so none is offered. */}
                                {target && (space === null || space.writable) ? <MemoryButton testID="memory-new" kind="primary" icon="add" compact={!desktop} label={t('lmc.memory.newMemory')} onPress={() => void leaveEditor(() => setEditor({ mode: 'create', spaceId: target.id }))} /> : null}
                            </View>}
                            {!readable ? null : <ScrollView horizontal showsHorizontalScrollIndicator={false} testID="memory-filters" style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ gap: 6, alignItems: 'center', paddingVertical: 2 }}>
                                <Chip label={t('lmc.memory.typeAll')} selected={filters.type === null} onPress={() => setFilters((current) => ({ ...current, type: null }))} />
                                {[...UNIT_TYPES, RESOURCE_UNIT_TYPE].map((type) => <Chip key={type} testID={`memory-type-${type}`} label={unitTypeLabel(type)} selected={filters.type === type} onPress={() => { setBrowsing(false); setFilters((current) => ({ ...current, type: current.type === type ? null : type })); }} />)}
                                <View style={{ width: 1, height: 16, backgroundColor: theme.colors.divider, marginHorizontal: 4 }} />
                                <Chip testID="memory-history" role="checkbox" icon="time-outline" label={t('lmc.memory.includeHistory')} selected={filters.history} onPress={() => { setBrowsing(false); setFilters((current) => ({ ...current, history: !current.history })); }} />
                            </ScrollView>}
                            {labelChips.length ? (
                                <ScrollView horizontal showsHorizontalScrollIndicator={false} testID="memory-labels" style={{ flexGrow: 0, flexShrink: 0 }} contentContainerStyle={{ gap: 6, alignItems: 'center', paddingVertical: 2 }}>
                                    {labelChips.map((label) => <Chip key={label} role="checkbox" icon="pricetag-outline" label={label} selected={filters.labels.includes(label)} onPress={() => { setBrowsing(false); toggleLabel(label); }} />)}
                                </ScrollView>
                            ) : null}
                            <ScrollView testID="memory-list" style={{ flex: 1, minHeight: 0 }} keyboardShouldPersistTaps="handled" contentContainerStyle={{ gap: uiSpace.sm, paddingBottom: uiSpace.xl, paddingTop: 2 }}>
                                {summarySpace ? <WorkingMemoryBanner key={summarySpace.id} space={summarySpace} readable={readable && space !== null} snapshot={snapshots.get(summarySpace.id)} onChanged={onSnapshot} onOpenMemory={openMemory} onState={markWorking} /> : null}
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, minHeight: 22 }}>
                                    {results && readable ? (
                                        <>
                                            <MText testID="memory-count" size="caption" tone="sub">{t('lmc.memory.resultCount', { count: items.length })}</MText>
                                            <Badge testID="memory-search-mode" icon={results.mode === 'hybrid' ? 'git-merge-outline' : 'text-outline'} tone={results.mode === 'hybrid' ? 'success' : 'neutral'} label={t(results.mode === 'hybrid' ? 'lmc.memory.modeHybrid' : 'lmc.memory.modeLexical')} />
                                            <MText size="micro" tone="sub">{results.ms} ms</MText>
                                        </>
                                    ) : null}
                                </View>
                                <ErrorNotice testID="memory-list-error" error={readable ? error : null} onRetry={() => setRevision((count) => count + 1)} />
                                {!readable ? null : browsing && spaceId ? (
                                    <BrowseAll key={`${spaceId}:${revision}:${dataVersion}`} spaceId={spaceId} activeId={open?.id ?? null} onOpen={(id) => openMemory(id, spaceId)} onBack={() => setBrowsing(false)} />
                                ) : (
                                    <>
                                        {items.map((item) => (
                                            <MemoryCard key={item.id} item={item} spaceName={spaceId ? null : nameOf(item.spaceId)} active={open?.id === item.id} onPress={() => openMemory(item.id, item.spaceId)} />
                                        ))}
                                        {!results && !error ? <View style={{ padding: uiSpace.xl }}><ActivityIndicator color={theme.colors.textSecondary} /></View> : null}
                                        {results && !items.length ? (
                                            <View testID="memory-empty" style={{ alignItems: 'center', gap: 6, paddingVertical: 40, paddingHorizontal: uiSpace.lg }}>
                                                <Ionicons name={filtered ? 'search-outline' : 'file-tray-outline'} size={26} color={theme.colors.textSecondary} />
                                                <MText size="body" strong>{t(filtered ? 'lmc.memory.noMatch' : 'lmc.memory.empty')}</MText>
                                                <MText size="caption" tone="sub" style={{ textAlign: 'center' }}>{t(filtered ? 'lmc.memory.noMatchBody' : space && !space.writable ? 'lmc.memory.emptyReadOnly' : 'lmc.memory.emptyBody')}</MText>
                                                {filtered ? <MemoryButton label={t('lmc.memory.clearFilters')} onPress={() => setFilters(NO_FILTERS)} /> : null}
                                            </View>
                                        ) : null}
                                        {items.length >= SEARCH_LIMIT ? (
                                            <View style={{ alignItems: 'center', gap: uiSpace.sm, paddingTop: uiSpace.sm }}>
                                                <MText size="caption" tone="sub">{t('lmc.memory.resultsCapped', { count: SEARCH_LIMIT })}</MText>
                                                {spaceId && !filtered ? <MemoryButton testID="memory-browse-all" icon="list-outline" label={t('lmc.memory.browseAll')} onPress={() => setBrowsing(true)} /> : null}
                                            </View>
                                        ) : null}
                                    </>
                                )}
                            </ScrollView>
                        </>
                    )}
                </View>
                {pane ? <PaneFrame split={split} fullWidth={width < 620} onClose={closePane}>{pane}</PaneFrame> : null}
            </View>
        </View>
    );
});
