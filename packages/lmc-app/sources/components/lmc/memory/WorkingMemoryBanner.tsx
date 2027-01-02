import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { uiRadius, uiSpace } from '@/components/ui/tokens';
import { updateWorkingMemory, type MemoryApiError, type MemorySnapshot, type MemorySpace } from '@/sync/apiMemory';
import { t } from '@/text';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { parseHighlights } from './memoryModel';
import { PrivacyNotice } from './PrivacyNotice';
import { Card, ErrorNotice, Field, Input, MemoryButton, MText, mayLeaveDraft, Notice, useAction, useMemoryTheme, type DraftState } from './memoryUi';

const SUMMARY_LIMIT = 8192;
const HIGHLIGHTS_LIMIT = 16;
const HIGHLIGHT_LIMIT = 512;

/** What an agent reads first about a space: the summary in effect and its points. */
export const WorkingMemoryBanner = React.memo(function WorkingMemoryBanner({ space, readable, snapshot, onChanged, onOpenMemory, onState }: {
    space: MemorySpace;
    /** Off while this space is closed: only the fact that there is a draft stays on screen. */
    readable: boolean;
    snapshot: MemorySnapshot | undefined;
    onChanged: (snapshot: MemorySnapshot) => void;
    onOpenMemory: (id: string, spaceId: string) => void;
    onState: (state: DraftState) => void;
}) {
    const { theme } = useMemoryTheme();
    const [open, setOpen] = React.useState(false);
    const [draft, setDraft] = React.useState<{ summary: string; highlights: string } | null>(null);
    const { busy, error, run, clearError } = useAction();
    const highlights = React.useMemo(() => parseHighlights(snapshot?.highlightsJson ?? '[]'), [snapshot]);
    const lines = draft ? draft.highlights.split('\n').map((line) => line.trim()).filter(Boolean) : [];
    const valid = Boolean(draft?.summary.trim()) && draft!.summary.trim().length <= SUMMARY_LIMIT && lines.length <= HIGHLIGHTS_LIMIT && lines.every((line) => line.length <= HIGHLIGHT_LIMIT);
    const started = React.useRef('');
    const mayWrite = readable && space.writable;
    // A press can still come from what was on screen a moment ago. It counts only for the very space it was shown for,
    // with access unbroken since and the form still here: losing access, another space and unmounting each end a permit for good.
    const permit = React.useMemo(() => (mayWrite ? { spaceId: space.id } : null), [mayWrite, space.id]);
    const livePermit = React.useRef<typeof permit>(null);
    React.useLayoutEffect(() => { livePermit.current = permit; return () => { livePermit.current = null; }; }, [permit]);
    const allowed = () => permit !== null && livePermit.current === permit;
    const state: DraftState = busy ? 'saving' : draft && JSON.stringify(draft) !== started.current ? 'dirty' : 'clean';
    React.useEffect(() => { onState(state); }, [state, onState]);
    React.useEffect(() => () => onState('clean'), [onState]);
    const edit = () => {
        if (!allowed()) return;
        clearError();
        setOpen(true);
        const next = { summary: snapshot?.summary ?? '', highlights: highlights.map(({ text }) => text).join('\n') };
        started.current = JSON.stringify(next);
        setDraft(next);
    };
    const change = (patch: Partial<NonNullable<typeof draft>>) => { if (!busy) setDraft((current) => (current ? { ...current, ...patch } : current)); };
    const cancel = async () => { if (await mayLeaveDraft(state)) setDraft(null); };
    const save = () => {
        if (!allowed() || !valid) return;
        void run('save', () => updateWorkingMemory(space.id, { summary: draft!.summary.trim(), highlights: lines }), (next) => { setDraft(null); onChanged(next); });
    };

    if (!readable) {
        return draft ? (
            <Card testID="memory-working-closed" style={{ padding: uiSpace.md, gap: uiSpace.sm }}>
                <MText strong>{t('lmc.memory.workingTitle')}</MText>
                <Notice icon="lock-closed-outline" body={t('lmc.memory.draftHeld')} />
                <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}><MemoryButton testID="memory-working-discard" label={t('common.cancel')} onPress={() => void cancel()} disabled={busy !== null} /></View>
            </Card>
        ) : null;
    }
    return (
        <Card testID="memory-working" style={{ padding: uiSpace.md, gap: uiSpace.sm }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }}>
                <Pressable
                    testID="memory-working-toggle"
                    accessibilityRole="button"
                    accessibilityLabel={t('lmc.memory.workingTitle')}
                    accessibilityState={{ expanded: open }}
                    aria-expanded={open}
                    onPress={() => setOpen((value) => !value)}
                    style={{ flex: 1, minWidth: 0, minHeight: 32, borderRadius: uiRadius.control, flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }}
                >
                    <Ionicons name={open ? 'chevron-down' : 'chevron-forward'} size={14} color={theme.colors.textSecondary} />
                    <View style={{ flex: 1, minWidth: 0 }}>
                        <MText strong lines={1}>{t('lmc.memory.workingTitle')}</MText>
                        <MText size="micro" tone="sub" lines={1}>
                            {snapshot
                                ? [t('lmc.memory.summaryUpdated', { time: formatRelativeShort(Date.parse(snapshot.compiledAt), Date.now()) }), t(snapshot.compiledBy === 'system' ? 'lmc.memory.compiledAuto' : 'lmc.memory.compiledManual')].join(' · ')
                                : t('lmc.memory.summaryNone')}
                        </MText>
                    </View>
                </Pressable>
                {space.writable && !draft ? <MemoryButton compact testID="memory-working-edit" icon="create-outline" label={t('lmc.memory.workingEdit')} onPress={edit} /> : null}
            </View>
            {!open ? null : draft ? (
                <View style={{ gap: uiSpace.md }}>
                    <Field label={t('lmc.memory.workingSummary')} hint={t('lmc.memory.workingHint')}>
                        <Input testID="memory-working-summary" label={t('lmc.memory.workingSummary')} rows={5} maxLength={SUMMARY_LIMIT} value={draft.summary} onChangeText={(summary) => change({ summary })} />
                    </Field>
                    <Field label={t('lmc.memory.workingHighlights')} hint={t('lmc.memory.workingHighlightsHint', { max: HIGHLIGHTS_LIMIT })}>
                        <Input testID="memory-working-highlights" label={t('lmc.memory.workingHighlights')} rows={4} value={draft.highlights} invalid={lines.length > HIGHLIGHTS_LIMIT || lines.some((line) => line.length > HIGHLIGHT_LIMIT)} onChangeText={(text) => change({ highlights: text })} />
                    </Field>
                    {(error as MemoryApiError | null)?.code === 'memory_privacy_blocked' ? <PrivacyNotice reasons={(error as MemoryApiError).reasons} /> : <ErrorNotice error={error} />}
                    {space.writable ? null : <Notice testID="memory-working-readonly" tone="warning" icon="lock-closed-outline" body={t('lmc.memory.draftReadOnly')} />}
                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: uiSpace.sm }}>
                        <MemoryButton testID="memory-working-cancel" label={t('common.cancel')} onPress={() => void cancel()} disabled={busy !== null} />
                        {space.writable || busy ? <MemoryButton testID="memory-working-save" kind="primary" label={t('common.save')} onPress={save} disabled={!valid} busy={busy !== null} /> : null}
                    </View>
                </View>
            ) : snapshot ? (
                <View style={{ gap: uiSpace.sm, paddingLeft: 22 }}>
                    <MText style={{ flexShrink: 1 }}>{snapshot.summary}</MText>
                    {highlights.length ? (
                        <View style={{ gap: 2 }}>
                            <MText size="micro" tone="sub" strong>{t('lmc.memory.workingHighlights')}</MText>
                            {highlights.map(({ text, id }, index) => (id ? (
                                <Pressable key={index} accessibilityRole="link" accessibilityLabel={text} onPress={() => onOpenMemory(id, space.id)} style={{ minHeight: 24, justifyContent: 'center', borderRadius: uiRadius.tag }}>
                                    <MText size="caption" tone="accent" lines={1}>{text}</MText>
                                </Pressable>
                            ) : <MText key={index} size="caption">• {text}</MText>))}
                        </View>
                    ) : null}
                </View>
            ) : <MText size="caption" tone="sub" style={{ paddingLeft: 22 }}>{t('lmc.memory.workingEmpty')}</MText>}
        </Card>
    );
});
