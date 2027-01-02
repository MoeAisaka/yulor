import * as React from 'react';
import { View } from 'react-native';
import { uiRadius, uiSpace } from '@/components/ui/tokens';
import { runShadowCompare, type MemorySpace, type ShadowCompareResult, type ShadowHit } from '@/sync/apiMemory';
import { t } from '@/text';
import { parseQueries, spaceLabel } from './memoryModel';
import { Badge, Card, Chip, ErrorNotice, Field, Input, MemoryButton, MText, Notice, useAction, useMemoryTheme } from './memoryUi';

const MAX_QUERIES = 32;
const ms = (value: number | null) => (value === null ? '—' : `${Math.round(value)} ms`);
const percent = (value: number) => `${Math.round(value * 100)}%`;
const nameKey = (title: string) => title.normalize('NFKC').trim().toLowerCase();

const Hits = React.memo(function Hits({ title, hits, latency, only, note }: { title: string; hits: readonly ShadowHit[]; latency: string; only: readonly string[]; note?: string }) {
    const { colors } = useMemoryTheme();
    return (
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 200, minWidth: 0, gap: 4, padding: 10, borderRadius: uiRadius.control, backgroundColor: colors.subtle }}>
            <View style={{ flexDirection: 'row', gap: 6 }}>
                <MText size="caption" strong style={{ flex: 1 }}>{title}</MText>
                <MText size="micro" tone="sub">{latency}</MText>
            </View>
            {note ? <MText size="caption" tone="sub">{note}</MText> : hits.length ? hits.map((hit, index) => (
                <View key={index} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <MText size="caption" lines={1} style={{ flex: 1, minWidth: 0 }}>{index + 1}. {hit.title}</MText>
                    {only.includes(nameKey(hit.title)) ? <Badge tone="warning" label={t('lmc.memory.shadowOnly')} /> : null}
                </View>
            )) : <MText size="caption" tone="sub">{t('lmc.memory.shadowNoHits')}</MText>}
        </View>
    );
});

/** The same questions to both memories, side by side. */
export const MemoryShadowCard = React.memo(function MemoryShadowCard({ spaces }: { spaces: readonly MemorySpace[] }) {
    // The server refuses confidential and specialist spaces here.
    const open = spaces.filter(({ kind }) => kind === 'personal' || kind === 'dept' || kind === 'company');
    const [spaceId, setSpaceId] = React.useState(() => open.find(({ kind }) => kind === 'company')?.id ?? open[0]?.id ?? 'shared-all');
    const [text, setText] = React.useState('');
    const [result, setResult] = React.useState<ShadowCompareResult | null>(null);
    const { busy, error, run, cancel } = useAction();
    // An answer belongs to the questions and the space it was asked for, so a change drops it, on its way or shown.
    const ask = (change: () => void) => { cancel(); setResult(null); change(); };
    const queries = parseQueries(text);
    const tooMany = queries.length > MAX_QUERIES || queries.some((query) => query.length > 256);
    const compare = () => void run('compare', (signal) => runShadowCompare({ queries, spaceId, limit: 5 }, signal), setResult);
    return (
        <Card testID="memory-shadow" icon="git-compare-outline" title={t('lmc.memory.shadowTitle')} hint={t('lmc.memory.shadowHint')}>
            <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {open.map((space) => <Chip key={space.id} testID={`memory-shadow-space-${space.id}`} label={spaceLabel(space, spaces)} selected={space.id === spaceId} onPress={() => ask(() => setSpaceId(space.id))} />)}
            </View>
            <Field label={t('lmc.memory.shadowQueries')} hint={tooMany ? undefined : t('lmc.memory.shadowQueriesHint', { max: MAX_QUERIES })} error={tooMany ? t('lmc.memory.shadowTooMany', { max: MAX_QUERIES }) : null}>
                <Input testID="memory-shadow-queries" label={t('lmc.memory.shadowQueries')} rows={3} value={text} invalid={tooMany} onChangeText={(next) => ask(() => setText(next))} />
            </Field>
            <View style={{ flexDirection: 'row' }}><MemoryButton testID="memory-shadow-run" icon="play-outline" label={t('lmc.memory.shadowRun')} onPress={compare} disabled={!queries.length || tooMany} busy={busy !== null} /></View>
            <ErrorNotice error={error} />
            {result ? (
                <View testID="memory-shadow-result" style={{ gap: uiSpace.md }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        <Badge tone="accent" label={t('lmc.memory.shadowOverlap', { value: result.overlapAtK === null ? '—' : percent(result.overlapAtK) })} />
                        <Badge label={`${t('lmc.memory.shadowNative')} p50 ${ms(result.latencyMs.native.p50)} · p95 ${ms(result.latencyMs.native.p95)}`} />
                        {result.latencyMs.external.count ? <Badge label={`${t('lmc.memory.shadowExternal')} p50 ${ms(result.latencyMs.external.p50)} · p95 ${ms(result.latencyMs.external.p95)}`} /> : null}
                    </View>
                    {result.results.length && result.results.every(({ external }) => external === null) ? <Notice tone="warning" icon="cloud-offline-outline" body={t('lmc.memory.shadowNotConfigured')} /> : null}
                    {result.results.map((row) => (
                        <View key={row.query} style={{ gap: 6 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                <MText size="caption" strong lines={2} style={{ flex: 1, minWidth: 0 }}>{row.query}</MText>
                                {row.comparison ? <Badge tone="accent" label={percent(row.comparison.overlapAtK)} /> : null}
                            </View>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.sm }}>
                                <Hits title={t('lmc.memory.shadowNative')} hits={row.native.hits} latency={ms(row.native.latencyMs)} only={row.comparison?.nativeOnly ?? []} />
                                {row.external ? <Hits title={t('lmc.memory.shadowExternal')} hits={row.external.hits} latency={ms(row.external.latencyMs)} only={row.comparison?.externalOnly ?? []} note={row.external.status === 'ok' ? undefined : t('lmc.memory.shadowUnavailable')} /> : null}
                            </View>
                        </View>
                    ))}
                </View>
            ) : null}
        </Card>
    );
});
