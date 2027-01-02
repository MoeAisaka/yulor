import * as React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { uiSpace } from '@/components/ui/tokens';
import { Modal } from '@/modal';
import {
    exportMemoryBackup,
    isMemoryAborted,
    listDistillRuns,
    reindexMemoryEmbeddings,
    restoreMemoryBackup,
    resyncResourceHubToMemory,
    type MemoryBackend,
    type MemoryConfig,
    type MemoryDistillRun,
    type MemorySpace,
    type ResourceResyncResult,
} from '@/sync/apiMemory';
import { getDateLocale, t } from '@/text';
import { SegmentedTabs } from '../SegmentedTabs';
import { showToast } from '../Toast';
import { MemoryImportCard } from './MemoryImportCard';
import { MemoryShadowCard } from './MemoryShadowCard';
import type { MemorySettings } from './MemoryPage';
import { readBackupHeader, spaceLabel } from './memoryModel';
import { Badge, Card, Chip, ErrorNotice, Field, Input, MemoryAccessContext, MemoryButton, MText, Notice, pickJsonFile, saveJsonFile, ToggleRow, useAction, useMemoryTheme } from './memoryUi';

/** What the server takes in one request. */
export const MAX_FILE_BYTES = 32 * 1024 * 1024;
const BACKENDS: readonly MemoryBackend[] = ['native', 'dual-shadow', 'external-nmem'];
const backendKey = { native: 'native', 'dual-shadow': 'dual', 'external-nmem': 'external' } as const;
const when = (iso: string) => new Date(iso).toLocaleString(getDateLocale(), { dateStyle: 'short', timeStyle: 'short' });

const BackendCard = React.memo(function BackendCard({ config, settings }: { config: MemoryConfig; settings: MemorySettings }) {
    const { update, switching, overridden } = settings;
    const { error, run } = useAction();
    const active = config.memoryBackend;
    const choose = async (next: MemoryBackend) => {
        if (next === active || switching) return;
        if (!await Modal.confirm(t('lmc.memory.backendSwitchTitle', { name: t(`lmc.memory.backend_${backendKey[next]}` as const) }), t(`lmc.memory.backendHint_${backendKey[next]}` as const), { cancelText: t('common.cancel'), confirmText: t('lmc.memory.backendSwitch') })) return;
        void run('switch', () => update({ memoryBackend: next }));
    };
    return (
        <Card testID="memory-backend" icon="swap-horizontal-outline" title={t('lmc.memory.backendTitle')} hint={t('lmc.memory.backendHint')} right={<Badge testID="memory-backend-active" icon="ellipse" tone={active === 'external-nmem' ? 'warning' : 'success'} label={t(`lmc.memory.backend_${backendKey[active]}` as const)} />}>
            <SegmentedTabs compact testID="memory-backend-tabs" idPrefix="memory-backend" selected={active} onSelect={(next) => void choose(next)} items={BACKENDS.map((value) => ({ value, label: t(`lmc.memory.backendShort_${backendKey[value]}` as const), accessibilityLabel: t(`lmc.memory.backend_${backendKey[value]}` as const) }))} />
            <View nativeID={`memory-backend-panel-${active}`} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: uiSpace.sm }}>
                {switching ? <ActivityIndicator testID="memory-backend-switching" size="small" /> : null}
                <MText size="caption" tone="sub" style={{ flex: 1 }}>{t(`lmc.memory.backendHint_${backendKey[active]}` as const)}</MText>
            </View>
            {overridden ? <Notice testID="memory-backend-overridden" tone="warning" icon="lock-closed-outline" body={t('lmc.memory.backendOverridden')} /> : null}
            <ErrorNotice error={error} />
        </Card>
    );
});

const isAddress = (value: string) => {
    try {
        const url = new URL(value);
        return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash;
    } catch {
        return false;
    }
};
const wholeNumber = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : NaN);

const EmbeddingCard = React.memo(function EmbeddingCard({ config, spaces, update }: { config: MemoryConfig; spaces: readonly MemorySpace[]; update: MemorySettings['update'] }) {
    const saved = config.embedding;
    const fresh = React.useCallback((value: MemoryConfig['embedding']) => ({
        enabled: value.enabled, baseUrl: value.baseUrl ?? '', model: value.model ?? '', dims: value.dims ? String(value.dims) : '',
        timeoutMs: String(value.timeoutMs), allowPrivateEndpoint: value.allowPrivateEndpoint, apiKey: '',
    }), []);
    const [form, setForm] = React.useState(() => fresh(saved));
    /** Of the indexing started under the settings in effect now; `configVersion` keeps anything older from writing here. */
    const [progress, setProgress] = React.useState<{ queued: number; done: boolean } | null>(null);
    const configVersion = React.useRef(0);
    const indexedFor = React.useRef<string | null>(null);
    const { busy, error, run, clearError } = useAction();
    const rebuild = useAction();
    // Settings read again without a change leave what is being typed alone.
    const savedKey = JSON.stringify(saved);
    const latest = React.useRef(saved);
    latest.current = saved;
    const { cancel: stopRebuild } = rebuild;
    /** Ends the indexing of the settings so far and everything it had to say. */
    const supersede = React.useCallback(() => {
        stopRebuild();
        indexedFor.current = null;
        setProgress(null);
        configVersion.current += 1;
        return configVersion.current;
    }, [stopRebuild]);
    React.useEffect(() => {
        setForm(fresh(latest.current));
        // Someone else changed the settings under a running or finished indexing.
        if (indexedFor.current !== null && indexedFor.current !== savedKey) supersede();
    }, [savedKey, fresh, supersede]);
    const change = (patch: Partial<typeof form>) => { clearError(); setProgress((current) => (current?.done ? null : current)); setForm((current) => ({ ...current, ...patch })); };
    const baseUrl = form.baseUrl.trim();
    const dims = form.dims.trim() ? wholeNumber(form.dims) : null;
    const timeoutMs = wholeNumber(form.timeoutMs);
    const urlBad = baseUrl !== '' && !isAddress(baseUrl);
    const dimsBad = dims !== null && !(dims >= 1 && dims <= 16384);
    const timeoutBad = !(timeoutMs >= 100 && timeoutMs <= 15000);
    const valid = !urlBad && !dimsBad && !timeoutBad && (!form.enabled || (baseUrl !== '' && form.model.trim() !== ''));
    // The server drops a saved key when the address changes, so it cannot be sent somewhere new.
    const keyDropped = saved.apiKeyConfigured && baseUrl !== (saved.baseUrl ?? '') && !form.apiKey;
    const native = config.memoryBackend !== 'external-nmem';
    const body = (apiKey?: string | null) => ({
        embedding: {
            enabled: form.enabled, ...(baseUrl ? { baseUrl } : {}), ...(form.model.trim() ? { model: form.model.trim() } : {}), ...(dims !== null ? { dims } : {}),
            timeoutMs, allowPrivateEndpoint: form.allowPrivateEndpoint, ...(apiKey !== undefined ? { apiKey } : {}),
        },
    });
    // The settings are in effect and the typed key is gone before any indexing starts; that has its own progress and its own errors.
    const settle = (answer: MemoryConfig) => setForm(fresh(answer.embedding));
    const save = (thenRebuild: boolean) => {
        const version = supersede();
        void run(thenRebuild ? 'rebuild' : 'save', () => update(body(form.apiKey || undefined)), (answer) => {
            settle(answer);
            showToast(t('lmc.memory.saved'), 'success');
            if (!thenRebuild || !answer.embedding.enabled || answer.memoryBackend === 'external-nmem') return;
            // The server never sends confidential texts out to be indexed, and a service space is not ours to read.
            const open = spaces.filter(({ kind }) => kind !== 'service' && kind !== 'confidential').map(({ id }) => id);
            const report = (queued: number, done: boolean) => { if (version === configVersion.current) setProgress({ queued, done }); };
            indexedFor.current = JSON.stringify(answer.embedding);
            report(0, false);
            void rebuild.run('reindex', (signal) => reindexMemoryEmbeddings(open, { signal, onProgress: (count) => report(count, false) }), (count) => report(count, true));
        });
    };
    const clearKey = () => { supersede(); void run('key', () => update(body(null)), settle); };

    return (
        <Card testID="memory-embedding" icon="git-network-outline" title={t('lmc.memory.embeddingTitle')} hint={t('lmc.memory.embeddingHint')}>
            <ToggleRow testID="memory-embedding-enabled" label={t('lmc.memory.embeddingEnabled')} hint={t('lmc.memory.embeddingFallback')} value={form.enabled} onChange={(enabled) => change({ enabled })} />
            <Field label="Base URL" hint={t('lmc.memory.embeddingUrlHint')} error={urlBad ? t('lmc.memory.addressInvalid') : null}>
                <Input testID="memory-embedding-url" label="Base URL" mono inputMode="url" placeholder="https://api.example.com/v1/embeddings" value={form.baseUrl} invalid={urlBad} onChangeText={(next) => change({ baseUrl: next })} />
            </Field>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.md }}>
                <Field label={t('lmc.memory.embeddingModel')} style={{ flexGrow: 2, flexShrink: 1, flexBasis: 180 }}>
                    <Input testID="memory-embedding-model" label={t('lmc.memory.embeddingModel')} mono placeholder="text-embedding-3-small" maxLength={128} value={form.model} onChangeText={(model) => change({ model })} />
                </Field>
                <Field label={t('lmc.memory.embeddingDims')} style={{ flexGrow: 1, flexShrink: 1, flexBasis: 90 }}>
                    <Input label={t('lmc.memory.embeddingDims')} inputMode="numeric" placeholder={t('lmc.memory.auto')} value={form.dims} invalid={dimsBad} onChangeText={(next) => change({ dims: next })} />
                </Field>
                <Field label={t('lmc.memory.embeddingTimeout')} style={{ flexGrow: 1, flexShrink: 1, flexBasis: 90 }}>
                    <Input label={t('lmc.memory.embeddingTimeout')} inputMode="numeric" value={form.timeoutMs} invalid={timeoutBad} onChangeText={(next) => change({ timeoutMs: next })} />
                </Field>
            </View>
            <Field label="API Key" hint={keyDropped ? undefined : t(saved.apiKeyConfigured ? 'lmc.memory.keySaved' : 'lmc.memory.keyNone')} error={keyDropped ? t('lmc.memory.keyDropped') : null}>
                <View style={{ flexDirection: 'row', gap: uiSpace.sm, alignItems: 'center' }}>
                    <View style={{ flex: 1, minWidth: 0 }}><Input testID="memory-embedding-key" label="API Key" secureTextEntry autoComplete="off" placeholder={saved.apiKeyConfigured ? '••••••••••••' : 'sk-…'} maxLength={8192} value={form.apiKey} onChangeText={(apiKey) => change({ apiKey })} /></View>
                    {saved.apiKeyConfigured ? <MemoryButton label={t('lmc.memory.keyClear')} onPress={clearKey} busy={busy === 'key'} disabled={!valid || busy !== null} /> : null}
                </View>
            </Field>
            <ToggleRow testID="memory-embedding-private" label={t('lmc.memory.allowPrivate')} hint={t('lmc.memory.allowPrivateHint')} value={form.allowPrivateEndpoint} onChange={(allowPrivateEndpoint) => change({ allowPrivateEndpoint })} />
            <ErrorNotice error={error} />
            <ErrorNotice testID="memory-reindex-error" error={rebuild.error} />
            {rebuild.busy && progress ? <Notice testID="memory-reindexing" icon="sync-outline" body={t('lmc.memory.reindexing', { count: progress.queued })} /> : null}
            {progress?.done ? <Notice testID="memory-reindexed" tone="success" icon="checkmark-circle-outline" body={t('lmc.memory.reindexQueued', { count: progress.queued })} /> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.sm }}>
                <MemoryButton testID="memory-embedding-save" label={t('common.save')} onPress={() => save(false)} disabled={!valid || busy !== null} busy={busy === 'save'} />
                {native ? <MemoryButton testID="memory-embedding-rebuild" kind="primary" icon="refresh" label={t('lmc.memory.saveAndReindex')} onPress={() => save(true)} disabled={!valid || !form.enabled || busy !== null || rebuild.busy !== null} busy={busy === 'rebuild' || rebuild.busy !== null} /> : null}
            </View>
        </Card>
    );
});

const BackupCard = React.memo(function BackupCard({ spaces, onBulkWrite }: { spaces: readonly MemorySpace[]; onBulkWrite: () => void }) {
    const writable = spaces.filter((space) => space.writable);
    const [spaceId, setSpaceId] = React.useState(writable[0]?.id ?? null);
    const [fileProblem, setFileProblem] = React.useState<string | null>(null);
    const [restored, setRestored] = React.useState<number | null>(null);
    const { busy, error, run, clearError } = useAction();
    const save = () => void run('export', () => exportMemoryBackup(spaceId!), (text) => saveJsonFile(`yulor-memory-${spaceId!.replace(/[^\w-]+/g, '-')}-${new Date().toISOString().slice(0, 10)}.json`, text));
    const restore = async () => {
        clearError();
        setFileProblem(null);
        setRestored(null);
        const file = await pickJsonFile(MAX_FILE_BYTES);
        if (!file) return;
        if (file === 'too_large') { setFileProblem(t('lmc.memory.error_memory_payload_too_large')); return; }
        const header = readBackupHeader(file.text);
        if (!header) { setFileProblem(t('lmc.memory.error_invalid_backup')); return; }
        const space = spaces.find(({ id }) => id === header.spaceId);
        if (!await Modal.confirm(t('lmc.memory.restoreTitle'), t('lmc.memory.restoreBody', { name: space ? spaceLabel(space, spaces) : header.spaceId, count: header.units }), { cancelText: t('common.cancel'), confirmText: t('lmc.memory.restoreBackup') })) return;
        void run('restore', () => restoreMemoryBackup(file.text).finally(onBulkWrite), ({ restored: count }) => setRestored(count));
    };
    return (
        <Card testID="memory-backup" icon="archive-outline" title={t('lmc.memory.backupTitle')} hint={t('lmc.memory.backupHint')}>
            <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {writable.map((space) => <Chip key={space.id} label={spaceLabel(space, spaces)} selected={space.id === spaceId} onPress={() => setSpaceId(space.id)} />)}
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.sm }}>
                <MemoryButton testID="memory-export" icon="download-outline" label={t('lmc.memory.exportBackup')} onPress={save} disabled={!spaceId || busy !== null} busy={busy === 'export'} />
                <MemoryButton testID="memory-restore-backup" icon="push-outline" label={t('lmc.memory.restoreBackup')} onPress={() => void restore()} disabled={busy !== null} busy={busy === 'restore'} />
            </View>
            {fileProblem ? <Notice tone="danger" icon="alert-circle-outline" body={fileProblem} /> : null}
            {restored !== null ? <Notice tone="success" icon="checkmark-circle-outline" body={t('lmc.memory.restoredCount', { count: restored })} /> : null}
            <ErrorNotice error={error} />
        </Card>
    );
});

const statText = (stats: Record<string, unknown>) => Object.entries(stats)
    .filter(([, value]) => typeof value === 'number' && value > 0).map(([key, value]) => `${key} ${value}`).join(' · ');

const RunsCard = React.memo(function RunsCard({ onBulkWrite }: { onBulkWrite: () => void }) {
    const { theme } = useMemoryTheme();
    const onAccess = React.useContext(MemoryAccessContext);
    const [runs, setRuns] = React.useState<MemoryDistillRun[] | null>(null);
    const [loadError, setLoadError] = React.useState<unknown>(null);
    const [attempt, setAttempt] = React.useState(0);
    const [result, setResult] = React.useState<{ dryRun: boolean; value: ResourceResyncResult } | null>(null);
    const { busy, error, run } = useAction();
    React.useEffect(() => {
        const controller = new AbortController();
        setLoadError(null);
        listDistillRuns(20, controller.signal).then(setRuns, (failure) => { if (!isMemoryAborted(failure)) { setLoadError(failure); onAccess(failure); } });
        return () => controller.abort();
    }, [attempt, onAccess]);
    const resync = (dryRun: boolean) => void run(dryRun ? 'preview' : 'resync', () => resyncResourceHubToMemory(dryRun).finally(() => { if (!dryRun) onBulkWrite(); }), (value) => { setResult({ dryRun, value }); setAttempt((count) => count + 1); });
    return (
        <Card testID="memory-runs" icon="library-outline" title={t('lmc.memory.resyncTitle')} hint={t('lmc.memory.resyncHint')}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.sm }}>
                <MemoryButton testID="memory-resync" icon="sync-outline" label={t('lmc.memory.resync')} onPress={() => resync(false)} disabled={busy !== null} busy={busy === 'resync'} />
                <MemoryButton testID="memory-resync-preview" icon="eye-outline" label={t('lmc.memory.preview')} onPress={() => resync(true)} disabled={busy !== null} busy={busy === 'preview'} />
            </View>
            {result ? <Notice testID="memory-resync-result" tone={result.dryRun ? 'neutral' : 'success'} icon={result.dryRun ? 'eye-outline' : 'checkmark-circle-outline'} title={result.dryRun ? t('lmc.memory.previewOnly') : undefined} body={t('lmc.memory.resyncResult', { created: result.value.created, updated: result.value.updated, unchanged: result.value.unchanged, archived: result.value.archived, blocked: result.value.blocked })} /> : null}
            <ErrorNotice error={error} />
            <View style={{ gap: 4 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                    <MText strong style={{ flex: 1 }}>{t('lmc.memory.runsTitle')}</MText>
                    <MemoryButton compact testID="memory-runs-refresh" icon="refresh" label={t('lmc.memory.refresh')} onPress={() => setAttempt((count) => count + 1)} />
                </View>
                <ErrorNotice error={loadError} />
                {runs?.map((entry, index) => (
                    <View key={entry.id} testID={`memory-run-${entry.id}`} style={{ gap: 2, paddingVertical: uiSpace.sm, borderTopWidth: index ? 1 : 0, borderTopColor: theme.colors.divider }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                            <MText size="caption" strong>{entry.jobKind === 'resource_sync' ? t('lmc.memory.job_resource') : entry.jobKind === 'dept_company_distill' ? t('lmc.memory.job_distill') : entry.jobKind}</MText>
                            <Badge tone={entry.status === 'completed' ? 'success' : entry.status === 'failed' ? 'danger' : 'neutral'} label={entry.status} />
                            <MText size="micro" tone="sub" style={{ marginLeft: 'auto' }}>{when(entry.startedAt)}</MText>
                        </View>
                        {statText(entry.stats) ? <MText size="micro" tone="sub">{statText(entry.stats)}</MText> : null}
                    </View>
                ))}
                {runs === null && !loadError ? <ActivityIndicator color={theme.colors.textSecondary} /> : null}
                {runs?.length === 0 ? <MText size="caption" tone="sub">{t('lmc.memory.runsNone')}</MText> : null}
            </View>
        </Card>
    );
});

/** Running the memory of the whole server. Full administrators only, as on the server. */
export const MemoryAdminPanel = React.memo(function MemoryAdminPanel({ settings, spaces, width, onRetry, onBulkWrite }: {
    settings: MemorySettings;
    spaces: readonly MemorySpace[];
    width: number;
    onRetry: () => void;
    /** Many memories may have changed at once. */
    onBulkWrite: () => void;
}) {
    const { theme } = useMemoryTheme();
    const { config, error, update } = settings;
    if (!config) return error ? <ErrorNotice error={error} onRetry={onRetry} /> : <ActivityIndicator color={theme.colors.textSecondary} />;
    const external = config.memoryBackend === 'external-nmem';
    const columns = width >= 980 && !external;
    const left = (
        <>
            <EmbeddingCard config={config} spaces={spaces} update={update} />
            {external ? null : <RunsCard onBulkWrite={onBulkWrite} />}
        </>
    );
    const right = external ? <Notice testID="memory-admin-paused" tone="warning" icon="pause-circle-outline" title={t('lmc.memory.adminPausedTitle')} body={t('lmc.memory.adminPausedBody')} /> : (
        // These start with a space already chosen, so they start over once the spaces are known.
        <React.Fragment key={spaces.length > 0 ? 'ready' : 'waiting'}>
            <MemoryImportCard spaces={spaces} onBulkWrite={onBulkWrite} />
            <BackupCard spaces={spaces} onBulkWrite={onBulkWrite} />
            <MemoryShadowCard spaces={spaces} />
        </React.Fragment>
    );
    return (
        <View testID="memory-admin" style={{ gap: uiSpace.lg }}>
            <BackendCard config={config} settings={settings} />
            {/* Shown next to what was known before, which may be out of date. */}
            <ErrorNotice testID="memory-config-error" error={error} onRetry={onRetry} />
            <View style={{ flexDirection: columns ? 'row' : 'column', alignItems: columns ? 'flex-start' : 'stretch', gap: uiSpace.lg }}>
                <View style={{ ...(columns ? { flex: 1 } : {}), minWidth: 0, gap: uiSpace.lg }}>{columns ? left : external ? <>{right}{left}</> : left}</View>
                {external ? null : <View style={{ ...(columns ? { flex: 1 } : {}), minWidth: 0, gap: uiSpace.lg }}>{right}</View>}
            </View>
        </View>
    );
});
