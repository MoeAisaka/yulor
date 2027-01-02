import * as React from 'react';
import { View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { uiRadius, uiSpace } from '@/components/ui/tokens';
import { Modal } from '@/modal';
import { importFromNmem, isMemoryAborted, type MemorySpace, type NmemImportInput, type NmemImportResult, type NmemRecord } from '@/sync/apiMemory';
import { t } from '@/text';
import { conflictReasonLabel, IMPORT_LIMIT, importSources, overwriteRecords, parseNmemExport, recordIndex, spaceLabel, toggleConflict } from './memoryModel';
import { Badge, Card, Chip, ErrorNotice, Field, Input, MemoryButton, MText, Notice, pickJsonFile, ToggleRow, useAction, useMemoryTheme } from './memoryUi';

const MAX_IMPORT_BYTES = 32 * 1024 * 1024;
const SHOWN_CONFLICTS = 100;
/** What was previewed is what gets written; any change to the form drops it. */
interface Preview { input: NmemImportInput; result: NmemImportResult }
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
export const MemoryImportCard = React.memo(function MemoryImportCard({ spaces, onImported }: { spaces: readonly MemorySpace[]; onImported: () => void }) {
    const { theme, tones } = useMemoryTheme();
    const targets = spaces.filter((space) => space.writable || space.kind === 'service');
    const [spaceId, setSpaceId] = React.useState(targets[0]?.id ?? '');
    const space = targets.find(({ id }) => id === spaceId) ?? targets[0];
    const sources = space ? importSources(space) : { options: [], suggested: '' };
    const [source, setSource] = React.useState(sources.suggested);
    const [from, setFrom] = React.useState<'file' | 'remote'>('file');
    const [file, setFile] = React.useState<{ name: string; records: NmemRecord[] } | null>(null);
    const [fileProblem, setFileProblem] = React.useState<string | null>(null);
    const [remote, setRemote] = React.useState({ baseUrl: '', apiKey: '', allowPrivateEndpoint: false });
    const [preview, setPreview] = React.useState<Preview | null>(null);
    const [chosen, setChosen] = React.useState<ReadonlySet<string>>(new Set());
    const [overwriteAll, setOverwriteAll] = React.useState(false);
    const [outcome, setOutcome] = React.useState<Outcome | null>(null);
    const { busy, error, run, clearError } = useAction();

    const reset = () => { clearError(); setPreview(null); setChosen(new Set()); setOverwriteAll(false); setOutcome(null); };
    const pick = async () => {
        const picked = await pickJsonFile(MAX_IMPORT_BYTES);
        if (!picked) return;
        reset();
        setFile(null);
        if (picked === 'too_large') { setFileProblem(t('lmc.memory.error_memory_payload_too_large')); return; }
        const records = parseNmemExport(picked.text);
        if (!records) { setFileProblem(t('lmc.memory.importFileInvalid')); return; }
        if (records.length > IMPORT_LIMIT) { setFileProblem(t('lmc.memory.importTooMany', { max: IMPORT_LIMIT })); return; }
        setFileProblem(null);
        setFile({ name: picked.name, records });
    };
    const remoteValid = /^https?:\/\/[^\s/]+/.test(remote.baseUrl.trim());
    const ready = Boolean(space && source.trim() && (from === 'file' ? file : remoteValid));
    const dryRun = () => {
        reset();
        const input: NmemImportInput = {
            spaceId: space!.id, sourceSpaceId: source.trim(),
            ...(from === 'file' ? { memories: file!.records } : { remote: { baseUrl: remote.baseUrl.trim(), ...(remote.apiKey ? { apiKey: remote.apiKey } : {}), allowPrivateEndpoint: remote.allowPrivateEndpoint } }),
        };
        void run('preview', () => importFromNmem({ ...input, dryRun: true }), (result) => setPreview({ input, result }));
    };
    const conflicts = preview?.result.conflicts ?? [];
    const records = preview?.input.memories ?? null;
    const taken = records ? chosen.size : overwriteAll ? conflicts.length : 0;
    const writes = preview ? preview.result.wouldInsert + preview.result.wouldUpdate + taken : 0;
    const commit = async () => {
        if (!preview) return;
        if (taken && !await Modal.confirm(t('lmc.memory.overwriteTitle'), t('lmc.memory.overwriteBody', { count: taken }), { cancelText: t('common.cancel'), confirmText: t('lmc.memory.overwrite'), destructive: true })) return;
        const { input } = preview;
        void run('commit', async () => {
            const first = await importFromNmem({ ...input, dryRun: false, overwriteLocal: !records && overwriteAll });
            const done: Outcome = { inserted: first.inserted, updated: first.updated, kept: first.conflicts.length };
            if (!records || !chosen.size) return done;
            try {
                const second = await importFromNmem({ ...input, memories: overwriteRecords(records, conflicts, chosen), dryRun: false, overwriteLocal: true });
                return { inserted: done.inserted + second.inserted, updated: done.updated + second.updated, kept: Math.max(0, done.kept - chosen.size) };
            } catch (failure) {
                // The first part is in; say so next to what went wrong.
                if (!isMemoryAborted(failure)) { setOutcome(done); setPreview(null); onImported(); }
                throw failure;
            }
        }, (done) => { setOutcome(done); setPreview(null); setChosen(new Set()); onImported(); });
    };
    const titleOf = (recordId: string) => { const index = records ? recordIndex(records, recordId) : -1; return index >= 0 ? records![index].title : recordId; };

    return (
        <Card testID="memory-import" icon="cloud-download-outline" title={t('lmc.memory.importTitle')} hint={t('lmc.memory.importHint')}>
            <Field label={t('lmc.memory.importTarget')}>
                <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {targets.map((option) => <Chip key={option.id} testID={`memory-import-target-${option.id}`} label={spaceLabel(option, spaces)} selected={option.id === space?.id} onPress={() => { reset(); setSpaceId(option.id); setSource(importSources(option).suggested); }} />)}
                </View>
            </Field>
            <Field label={t('lmc.memory.importSource')} hint={t('lmc.memory.importSourceHint')}>
                {sources.options.length ? (
                    <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {sources.options.map((option) => <Chip key={option} label={option} selected={option === source} onPress={() => { reset(); setSource(option); }} />)}
                    </View>
                ) : <Input testID="memory-import-source" label={t('lmc.memory.importSource')} mono maxLength={128} value={source} onChangeText={(next) => { reset(); setSource(next); }} />}
            </Field>
            <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <Chip testID="memory-import-from-file" icon="document-outline" label={t('lmc.memory.importFile')} selected={from === 'file'} onPress={() => { reset(); setFrom('file'); }} />
                <Chip testID="memory-import-from-remote" icon="link-outline" label={t('lmc.memory.importRemote')} selected={from === 'remote'} onPress={() => { reset(); setFrom('remote'); }} />
            </View>
            {from === 'file' ? (
                <View style={{ gap: uiSpace.sm }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: uiSpace.sm }}>
                        <MemoryButton testID="memory-import-pick" icon="folder-open-outline" label={t('lmc.memory.chooseFile')} onPress={() => void pick()} disabled={busy !== null} />
                        {file ? <MText size="caption" tone="sub" lines={1} style={{ flexShrink: 1 }}>{file.name} · {t('lmc.memory.recordCount', { count: file.records.length })}</MText> : null}
                    </View>
                    {fileProblem ? <Notice tone="danger" icon="alert-circle-outline" body={fileProblem} /> : null}
                </View>
            ) : (
                <View style={{ gap: uiSpace.md }}>
                    <Field label={t('lmc.memory.remoteUrl')}>
                        <Input testID="memory-import-url" label={t('lmc.memory.remoteUrl')} mono inputMode="url" placeholder="https://memory.example.com" value={remote.baseUrl} onChangeText={(baseUrl) => { reset(); setRemote({ ...remote, baseUrl }); }} />
                    </Field>
                    <Field label="API Key" hint={t('lmc.memory.remoteKeyHint')}>
                        <Input testID="memory-import-key" label="API Key" secureTextEntry autoComplete="off" value={remote.apiKey} onChangeText={(apiKey) => { reset(); setRemote({ ...remote, apiKey }); }} />
                    </Field>
                    <ToggleRow label={t('lmc.memory.allowPrivate')} value={remote.allowPrivateEndpoint} onChange={(allowPrivateEndpoint) => { reset(); setRemote({ ...remote, allowPrivateEndpoint }); }} />
                </View>
            )}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.sm }}>
                <MemoryButton testID="memory-import-preview" kind={preview ? 'plain' : 'primary'} icon="eye-outline" label={t('lmc.memory.preview')} onPress={dryRun} disabled={!ready || busy !== null} busy={busy === 'preview'} />
                {preview ? <MemoryButton testID="memory-import-commit" kind="primary" icon="checkmark" label={t('lmc.memory.importCommit', { count: writes })} onPress={() => void commit()} disabled={!writes || busy !== null} busy={busy === 'commit'} /> : null}
            </View>
            <ErrorNotice error={error} testID="memory-import-error" />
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
                            {records ? null : <ToggleRow testID="memory-import-overwrite-all" label={t('lmc.memory.overwriteAll', { count: conflicts.length })} value={overwriteAll} onChange={setOverwriteAll} />}
                            <View style={{ borderRadius: uiRadius.control, borderWidth: 1, borderColor: theme.colors.divider, overflow: 'hidden' }}>
                                {conflicts.slice(0, SHOWN_CONFLICTS).map(({ recordId, reason }, index) => {
                                    const on = chosen.has(recordId);
                                    return (
                                        <Pressable
                                            key={recordId}
                                            testID={`memory-conflict-${recordId}`}
                                            disabled={!records}
                                            accessibilityRole={records ? 'checkbox' : undefined}
                                            accessibilityLabel={`${titleOf(recordId)}, ${conflictReasonLabel(reason)}`}
                                            accessibilityState={records ? { checked: on } : undefined}
                                            aria-checked={records ? on : undefined}
                                            dataSet={{ yulorHover: 'inset' }}
                                            onPress={() => setChosen((current) => toggleConflict(records!, conflicts, current, recordId))}
                                            style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, minHeight: 44, paddingVertical: 6, paddingHorizontal: 10, borderTopWidth: index ? 1 : 0, borderTopColor: theme.colors.divider, backgroundColor: on ? tones.warning.bg : 'transparent' }}
                                        >
                                            {records ? <Ionicons name={on ? 'checkbox' : 'square-outline'} size={17} color={on ? tones.warning.fg : theme.colors.textSecondary} /> : null}
                                            <View style={{ flex: 1, minWidth: 0 }}>
                                                <MText size="caption" strong lines={1}>{titleOf(recordId)}</MText>
                                                <MText size="micro" tone="sub">{conflictReasonLabel(reason)}</MText>
                                            </View>
                                            <Badge tone={on || overwriteAll ? 'warning' : 'neutral'} label={t(on || overwriteAll ? 'lmc.memory.overwrite' : 'lmc.memory.keepLocal')} />
                                        </Pressable>
                                    );
                                })}
                            </View>
                            {conflicts.length > SHOWN_CONFLICTS ? <MText size="caption" tone="sub">{t('lmc.memory.conflictsMore', { count: conflicts.length - SHOWN_CONFLICTS })}</MText> : null}
                        </View>
                    ) : null}
                </View>
            ) : null}
            {outcome ? <Notice testID="memory-import-done" tone="success" icon="checkmark-circle-outline" body={t('lmc.memory.importDone', { inserted: outcome.inserted, updated: outcome.updated, kept: outcome.kept })} /> : null}
        </Card>
    );
});
