import * as React from 'react';
import { View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { uiRadius, uiSpace } from '@/components/ui/tokens';
import { Modal } from '@/modal';
import { importFromNmem, MemoryApiError, type MemorySpace, type NmemImportResult, type NmemRecord } from '@/sync/apiMemory';
import { t } from '@/text';
import { conflictChoices, conflictReasonLabel, IMPORT_LIMIT, importSources, isConflictTaken, memoryErrorText, parseNmemExport, recordIndex, spaceLabel, type ConflictChoice } from './memoryModel';
import { Badge, Card, Chip, ErrorNotice, Field, Input, MemoryButton, MText, Notice, pickJsonFile, ToggleRow, useAction, useMemoryTheme } from './memoryUi';

const MAX_IMPORT_BYTES = 32 * 1024 * 1024;
const CONFLICTS_PER_PAGE = 100;
const NO_CONFLICTS: NmemImportResult['conflicts'] = [];
interface Form {
    spaceId: string;
    source: string;
    from: 'file' | 'remote';
    file: { name: string; records: NmemRecord[] } | null;
    baseUrl: string;
    /** Belongs to `baseUrl` alone and never outlives it. */
    apiKey: string;
    allowPrivateEndpoint: boolean;
}
/** Everything a preview was made from. `generation` counts every change, so even going there and back is a change. */
type Basis = Omit<Form, 'apiKey'> & { generation: number };
const BASIS_KEYS = ['spaceId', 'source', 'from', 'file', 'baseUrl', 'allowPrivateEndpoint', 'generation'] as const satisfies readonly (keyof Basis)[];
const sameBasis = (a: Basis, b: Basis) => BASIS_KEYS.every((key) => a[key] === b[key]);
interface Preview { basis: Basis; result: NmemImportResult }
interface Outcome { inserted: number; updated: number; kept: number }

const Tally = React.memo(function Tally({ items }: { items: readonly [string, number][] }) {
    const { colors } = useMemoryTheme();
    return (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.sm }}>
            {items.map(([label, value]) => (
                <View key={label} style={{ flexGrow: 1, flexBasis: 74, paddingVertical: uiSpace.sm, paddingHorizontal: 10, borderRadius: uiRadius.control, backgroundColor: colors.subtle }}>
                    <MText size="title" strong>{value}</MText>
                    <MText size="micro" tone="sub" lines={1}>{label}</MText>
                </View>
            ))}
        </View>
    );
});

/** Brings another Nowledge Mem's memories over: always a preview first, and local edits stay unless someone gives them up one by one. */
export const MemoryImportCard = React.memo(function MemoryImportCard({ spaces, onBulkWrite }: { spaces: readonly MemorySpace[]; onBulkWrite: () => void }) {
    const { theme, tones } = useMemoryTheme();
    const targets = spaces.filter((space) => space.writable || space.kind === 'service');
    const [form, setForm] = React.useState<Form>(() => ({
        spaceId: targets[0]?.id ?? '', source: targets[0] ? importSources(targets[0]).suggested : '', from: 'file', file: null, baseUrl: '', apiKey: '', allowPrivateEndpoint: false,
    }));
    const [generation, setGeneration] = React.useState(0);
    const [fileProblem, setFileProblem] = React.useState<string | null>(null);
    const [held, setHeld] = React.useState<Preview | null>(null);
    /** Records whose version here may be overwritten, each one agreed to by name. */
    const [approved, setApproved] = React.useState<ReadonlySet<string>>(new Set());
    const [page, setPage] = React.useState(0);
    const [outcome, setOutcome] = React.useState<Outcome | null>(null);
    const { busy, error, run, cancel } = useAction();
    const committing = busy === 'commit';

    const space = targets.find(({ id }) => id === form.spaceId);
    const sources = space ? importSources(space) : { options: [], suggested: '' };
    const { apiKey: _key, ...open } = form;
    const basis: Basis = { ...open, spaceId: space?.id ?? '', source: form.source.trim(), baseUrl: form.baseUrl.trim(), generation };
    const latest = React.useRef(basis);
    latest.current = basis;
    // A preview counts for exactly what it was made from and is not even shown next to anything else.
    const preview = held && sameBasis(held.basis, basis) ? held : null;

    const drop = () => { setHeld(null); setApproved(new Set()); setPage(0); };
    /** Every change to the form goes through here. It breaks off a preview under way and voids the one on screen. */
    const change = (patch: Partial<Form>) => {
        // What is being written was agreed to as it stands.
        if (committing) return;
        cancel();
        drop();
        setOutcome(null);
        setGeneration((count) => count + 1);
        setForm((current) => {
            const next = { ...current, ...patch };
            return next.baseUrl !== current.baseUrl || next.from !== current.from ? { ...next, apiKey: '' } : next;
        });
    };
    const pick = async () => {
        const asked = latest.current.generation;
        const picked = await pickJsonFile(MAX_IMPORT_BYTES);
        if (!picked || asked !== latest.current.generation) return;
        const problem = (text: string) => { change({ file: null }); setFileProblem(text); };
        if (picked === 'too_large') { problem(t('lmc.memory.error_memory_payload_too_large')); return; }
        const records = parseNmemExport(picked.text);
        if (!records) { problem(t('lmc.memory.importFileInvalid')); return; }
        if (records.length > IMPORT_LIMIT) { problem(t('lmc.memory.importTooMany', { max: IMPORT_LIMIT })); return; }
        setFileProblem(null);
        change({ file: { name: picked.name, records } });
    };
    const remoteValid = /^https?:\/\/[^\s/]+/.test(basis.baseUrl);
    const ready = Boolean(space && basis.source && (form.from === 'file' ? form.file : remoteValid));
    const dryRun = () => {
        drop();
        setOutcome(null);
        const place = { spaceId: basis.spaceId, sourceSpaceId: basis.source, dryRun: true } as const;
        const input = form.from === 'file' ? { ...place, memories: form.file!.records }
            : { ...place, remote: { baseUrl: basis.baseUrl, ...(form.apiKey ? { apiKey: form.apiKey } : {}), allowPrivateEndpoint: form.allowPrivateEndpoint } };
        void run('preview', async (signal) => {
            const result = await importFromNmem(input, signal);
            // Without a token there would be nothing to write later on.
            if (form.from === 'remote' && !result.previewToken) throw new MemoryApiError(502, 'unknown');
            return result;
        }, (result) => { if (sameBasis(basis, latest.current)) setHeld({ basis, result }); });
    };

    const conflicts = preview?.result.conflicts ?? NO_CONFLICTS;
    const records = preview?.basis.from === 'file' ? preview.basis.file?.records ?? null : null;
    const choices = React.useMemo(() => conflictChoices(conflicts, records), [conflicts, records]);
    const titles = React.useMemo(() => new Map(records?.map((record) => [record.id, record.title])), [records]);
    const titleOf = (recordId: string) => { const index = records && !titles.has(recordId) ? recordIndex(records, recordId) : -1; return index >= 0 ? records![index].title : titles.get(recordId) ?? recordId; };
    const taken = conflicts.filter(({ recordId }) => isConflictTaken(choices.get(recordId), approved)).length;
    const writes = preview ? preview.result.wouldInsert + preview.result.wouldUpdate + taken : 0;
    // A remote answer does not say whose version these follow, so once anything is ticked their number is open.
    const followers = approved.size ? conflicts.filter(({ recordId }) => choices.get(recordId)?.kind === 'follows_unknown').length : 0;
    const shown = conflicts.slice(page * CONFLICTS_PER_PAGE, (page + 1) * CONFLICTS_PER_PAGE);
    const ownShown = shown.flatMap(({ recordId }) => { const choice = choices.get(recordId); return choice?.kind === 'own' ? [choice.overwriteId] : []; });
    const pageChosen = ownShown.length > 0 && ownShown.every((id) => approved.has(id));
    const approve = (ids: readonly string[], on: boolean) => {
        if (committing) return;
        setApproved((current) => { const next = new Set(current); for (const id of ids) { if (on) next.add(id); else next.delete(id); } return next; });
    };
    const toggle = async (recordId: string) => {
        const choice = choices.get(recordId);
        if (choice?.kind === 'own') approve([choice.overwriteId], !approved.has(choice.overwriteId));
        if (choice?.kind !== 'follows') return;
        if (approved.has(choice.root)) { approve([choice.root], false); return; }
        // The earlier version was changed here, and that is a loss of its own to agree to.
        if (!await Modal.confirm(t('lmc.memory.cascadeTitle'), t('lmc.memory.cascadeBody', { name: titleOf(choice.root) }), { cancelText: t('common.cancel'), confirmText: t('lmc.memory.overwrite'), destructive: true })) return;
        if (sameBasis(basis, latest.current)) approve([choice.root], true);
    };
    const commit = async () => {
        if (!preview || committing) return;
        const overwriteRecordIds = [...approved];
        if (overwriteRecordIds.length && !await Modal.confirm(t('lmc.memory.overwriteTitle'), [t('lmc.memory.overwriteBody', { count: overwriteRecordIds.length }), ...(followers ? [t('lmc.memory.importCommitAtLeast', { count: writes }), t('lmc.memory.importFollowers', { count: followers })] : [])].join('\n\n'), { cancelText: t('common.cancel'), confirmText: t('lmc.memory.overwrite'), destructive: true })) return;
        // The form may have moved on while the question was open.
        if (!sameBasis(preview.basis, latest.current)) return;
        const { basis: from, result } = preview;
        const place = { spaceId: from.spaceId, sourceSpaceId: from.source, dryRun: false, ...(overwriteRecordIds.length ? { overwriteRecordIds } : {}) } as const;
        void run('commit', async () => {
            try {
                return await importFromNmem(from.from === 'file' ? { ...place, memories: from.file!.records }
                    : { ...place, remote: { baseUrl: from.baseUrl }, previewToken: result.previewToken!, ...(result.previewDigest ? { previewDigest: result.previewDigest } : {}) });
            } catch (failure) {
                // The server takes a preview once, and what it showed may no longer hold: the next try starts with a new one.
                drop();
                throw failure;
            } finally {
                // Also when the answer was lost on the way, or nobody is here any more to see it.
                onBulkWrite();
            }
        }, (done) => {
            drop();
            setForm((current) => ({ ...current, apiKey: '' }));
            setOutcome({ inserted: done.inserted, updated: done.updated, kept: done.conflicts.length });
        });
    };
    const stale = error instanceof MemoryApiError && error.code === 'memory_import_stale_preview';
    const hintOf = (choice: ConflictChoice | undefined) => (choice?.kind === 'follows_unknown' ? t('lmc.memory.conflictFollows')
        : choice?.kind === 'parent_missing' ? t('lmc.memory.conflictParentMissing') : choice?.kind === 'withheld' ? t('lmc.memory.conflictWithheld') : null);

    return (
        <Card testID="memory-import" icon="cloud-download-outline" title={t('lmc.memory.importTitle')} hint={t('lmc.memory.importHint')}>
            <View testID="memory-import-form" pointerEvents={committing ? 'none' : 'auto'} style={{ gap: uiSpace.lg, opacity: committing ? 0.6 : 1 }}>
                <Field label={t('lmc.memory.importTarget')}>
                    <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {targets.map((option) => <Chip key={option.id} testID={`memory-import-target-${option.id}`} label={spaceLabel(option, spaces)} selected={option.id === space?.id} onPress={() => change({ spaceId: option.id, source: importSources(option).suggested })} />)}
                    </View>
                </Field>
                <Field label={t('lmc.memory.importSource')} hint={t('lmc.memory.importSourceHint')}>
                    {sources.options.length ? (
                        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {sources.options.map((option) => <Chip key={option} label={option} selected={option === form.source} onPress={() => change({ source: option })} />)}
                        </View>
                    ) : <Input testID="memory-import-source" label={t('lmc.memory.importSource')} mono maxLength={128} value={form.source} onChangeText={(source) => change({ source })} />}
                </Field>
                <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    <Chip testID="memory-import-from-file" icon="document-outline" label={t('lmc.memory.importFile')} selected={form.from === 'file'} onPress={() => change({ from: 'file' })} />
                    <Chip testID="memory-import-from-remote" icon="link-outline" label={t('lmc.memory.importRemote')} selected={form.from === 'remote'} onPress={() => change({ from: 'remote' })} />
                </View>
                {form.from === 'file' ? (
                    <View style={{ gap: uiSpace.sm }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: uiSpace.sm }}>
                            <MemoryButton testID="memory-import-pick" icon="folder-open-outline" label={t('lmc.memory.chooseFile')} onPress={() => void pick()} disabled={committing} />
                            {form.file ? <MText size="caption" tone="sub" lines={1} style={{ flexShrink: 1 }}>{form.file.name} · {t('lmc.memory.recordCount', { count: form.file.records.length })}</MText> : null}
                        </View>
                        {fileProblem ? <Notice tone="danger" icon="alert-circle-outline" body={fileProblem} /> : null}
                    </View>
                ) : (
                    <View style={{ gap: uiSpace.md }}>
                        <Field label={t('lmc.memory.remoteUrl')}>
                            <Input testID="memory-import-url" label={t('lmc.memory.remoteUrl')} mono inputMode="url" placeholder="https://memory.example.com" value={form.baseUrl} onChangeText={(baseUrl) => change({ baseUrl })} />
                        </Field>
                        <Field label="API Key" hint={t('lmc.memory.remoteKeyHint')}>
                            <Input testID="memory-import-key" label="API Key" secureTextEntry autoComplete="off" value={form.apiKey} onChangeText={(apiKey) => change({ apiKey })} />
                        </Field>
                        <ToggleRow testID="memory-import-private" label={t('lmc.memory.allowPrivate')} value={form.allowPrivateEndpoint} onChange={(allowPrivateEndpoint) => change({ allowPrivateEndpoint })} />
                    </View>
                )}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.sm }}>
                <MemoryButton testID="memory-import-preview" kind={preview ? 'plain' : 'primary'} icon="eye-outline" label={t('lmc.memory.preview')} onPress={dryRun} disabled={!ready || busy !== null} busy={busy === 'preview'} />
                {preview ? <MemoryButton testID="memory-import-commit" kind="primary" icon="checkmark" label={t(followers ? 'lmc.memory.importCommitAtLeast' : 'lmc.memory.importCommit', { count: writes })} onPress={() => void commit()} disabled={!writes || busy !== null} busy={committing} /> : null}
            </View>
            {followers ? <MText testID="memory-import-followers" size="caption" tone="sub">{t('lmc.memory.importFollowers', { count: followers })}</MText> : null}
            {stale ? <Notice testID="memory-import-stale" tone="warning" icon="refresh-outline" title={t('lmc.memory.importStaleTitle')} body={memoryErrorText(error)} /> : <ErrorNotice error={error} testID="memory-import-error" />}
            {preview ? (
                <View testID="memory-import-result" style={{ gap: uiSpace.md }}>
                    <Notice icon="eye-outline" title={t('lmc.memory.previewOnly')} body={t('lmc.memory.importPreviewBody')} />
                    <Tally items={[
                        [t('lmc.memory.tallyNew'), preview.result.wouldInsert],
                        [t('lmc.memory.tallyUpdated'), preview.result.wouldUpdate],
                        [t('lmc.memory.tallyUnchanged'), Math.max(0, preview.result.skipped - conflicts.length)],
                        [t('lmc.memory.tallyConflicts'), conflicts.length],
                    ]} />
                    {conflicts.length ? (
                        <View testID="memory-import-conflicts" style={{ gap: uiSpace.sm }}>
                            <MText strong>{t('lmc.memory.conflictsTitle')}</MText>
                            <MText size="caption" tone="sub">{t(records ? 'lmc.memory.conflictsHint' : 'lmc.memory.conflictsHintRemote')}</MText>
                            {ownShown.length > 1 ? <View style={{ flexDirection: 'row' }}><Chip role="checkbox" testID="memory-conflicts-page" label={t('lmc.memory.selectPage')} selected={pageChosen} onPress={() => approve(ownShown, !pageChosen)} /></View> : null}
                            <View style={{ borderRadius: uiRadius.control, borderWidth: 1, borderColor: theme.colors.divider, overflow: 'hidden' }}>
                                {shown.map(({ recordId, reason }, index) => {
                                    const choice = choices.get(recordId);
                                    const open = choice?.kind === 'own' || choice?.kind === 'follows';
                                    const on = isConflictTaken(choice, approved);
                                    const hint = hintOf(choice);
                                    const waits = choice?.kind === 'follows_unknown';
                                    return (
                                        <Pressable
                                            key={recordId}
                                            testID={`memory-conflict-${recordId}`}
                                            disabled={!open || committing}
                                            accessibilityRole="checkbox"
                                            accessibilityLabel={[titleOf(recordId), conflictReasonLabel(reason), hint].filter(Boolean).join(', ')}
                                            accessibilityState={{ checked: on, disabled: !open }}
                                            aria-checked={on}
                                            dataSet={{ yulorHover: 'inset' }}
                                            onPress={() => void toggle(recordId)}
                                            style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, minHeight: 44, paddingVertical: 6, paddingHorizontal: 10, borderTopWidth: index ? 1 : 0, borderTopColor: theme.colors.divider, backgroundColor: on ? tones.warning.bg : 'transparent' }}
                                        >
                                            <Ionicons name={on ? 'checkbox' : open ? 'square-outline' : waits ? 'git-branch-outline' : 'remove-outline'} size={17} color={on ? tones.warning.fg : theme.colors.textSecondary} />
                                            <View style={{ flex: 1, minWidth: 0 }}>
                                                <MText size="caption" strong lines={1}>{titleOf(recordId)}</MText>
                                                <MText size="micro" tone="sub">{conflictReasonLabel(reason)}</MText>
                                                {hint ? <MText size="micro" tone="sub">{hint}</MText> : null}
                                            </View>
                                            <Badge tone={on ? 'warning' : 'neutral'} label={t(on ? 'lmc.memory.overwrite' : waits ? 'lmc.memory.conflictFollowsShort' : 'lmc.memory.keepLocal')} />
                                        </Pressable>
                                    );
                                })}
                            </View>
                            {conflicts.length > CONFLICTS_PER_PAGE ? (
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm }}>
                                    <MemoryButton compact testID="memory-conflicts-previous" icon="chevron-back" label={t('lmc.memory.previousPage')} onPress={() => setPage(page - 1)} disabled={page === 0} />
                                    <MText testID="memory-conflicts-range" size="caption" tone="sub">{t('lmc.memory.conflictsRange', { from: page * CONFLICTS_PER_PAGE + 1, to: page * CONFLICTS_PER_PAGE + shown.length, total: conflicts.length })}</MText>
                                    <MemoryButton compact testID="memory-conflicts-next" icon="chevron-forward" label={t('lmc.memory.nextPage')} onPress={() => setPage(page + 1)} disabled={(page + 1) * CONFLICTS_PER_PAGE >= conflicts.length} />
                                </View>
                            ) : null}
                        </View>
                    ) : null}
                </View>
            ) : null}
            {outcome ? <Notice testID="memory-import-done" tone="success" icon="checkmark-circle-outline" body={t('lmc.memory.importDone', { inserted: outcome.inserted, updated: outcome.updated, kept: outcome.kept })} /> : null}
        </Card>
    );
});
