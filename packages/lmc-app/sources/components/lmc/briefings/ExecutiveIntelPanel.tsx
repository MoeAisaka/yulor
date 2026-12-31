/** One search across the eight team sources an executive may read, with the results handed on to a chat. */
import * as React from 'react';
import { ActivityIndicator, TextInput, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { INTEL_SOURCES, LIAISON_LIMITS, fetchExecutiveIntelligence, type ExecutiveIntelResponse, type IntelSource } from '@/sync/apiLiaison';
import { storage } from '@/sync/storage';
import { t } from '@/text';
import { formatIssueNumber } from '@/utils/lmc/briefingsViewModel';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { getSessionName } from '@/utils/sessionUtils';
import { liveStatusLabel } from './liveSpecialists';
import { LoungeButton, SectionHeading } from './loungeControls';
import { isWeb, serif, useLoungePalette, webData, webStyle } from './loungeTheme';
import type { ExecutiveAsk } from './useExecutiveAsk';
import { IDENTITY_FILTERS, isSpecialistIdentity, specialistTag, type IdentityFilter } from '@/utils/lmc/accountIdentity';
import { identityFilterLabel, specialistOwnerLine } from '@/utils/lmc/accountIdentityLabels';
import { hubEntryUrl, openHubPathInNewTab } from '../resourceHub/native/hubNewTab';

export type IntelFilter = 'all' | IntelSource;
export type IntelRow = { key: string; /** What sort of thing it is, where one source mixes several. */ tag?: string; title: string; detail: string | null; meta: string; open: { kind: 'briefing' | 'session' | 'plaza' | 'feedback' | 'specialist' | 'crystal' | 'resource'; id: string } | null };
export type IntelGroup = { source: IntelSource; rows: IntelRow[] };

/** Typing pauses this long before a search goes out; the server allows sixty in a quarter of an hour. */
const SEARCH_DELAY_MS = 450;
const PER_SOURCE = 6;
const PER_SINGLE_SOURCE = 20;
const ASK_CHARACTERS = 6_000;

export function intelSourceLabel(source: IntelSource): string {
    switch (source) {
        case 'knowledge': return t('lmc.intel.knowledge');
        case 'briefingsRoutines': return t('lmc.intel.briefingsRoutines');
        case 'communityFeedback': return t('lmc.intel.communityFeedback');
        case 'sharedSessions': return t('lmc.intel.sharedSessions');
        case 'openWorkDigests': return t('lmc.intel.openWorkDigests');
        case 'specialists': return t('lmc.specialists.tab');
        case 'resources': return t('lmc.hub.title');
        case 'memberSessions': return t('lmc.identity.memberSessions');
    }
}

const line = (...parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(' · ');

/** The eight differently shaped answers as one kind of row. Sources with nothing to show are left out. */
export function intelGroups(response: ExecutiveIntelResponse, sessionTitle: (id: string) => string | null, now: number): IntelGroup[] {
    const { knowledge, briefingsRoutines, communityFeedback, sharedSessions, openWorkDigests, specialists, resources, memberSessions } = response.sources;
    const ago = (at: number | null) => (at ? formatRelativeShort(at, now) : null);
    const rows: Record<IntelSource, IntelRow[]> = {
        knowledge: (knowledge?.items ?? []).map((item): IntelRow => (item.kind === 'crystal' ? {
            // The server puts the importance where other entries count their uses.
            key: item.id, tag: t('lmc.crystals.crystal'), title: item.name, detail: item.description || null,
            meta: line(item.authorName, item.usageCount > 0 && t('lmc.crystals.importance', { percent: Math.min(100, item.usageCount) })), open: { kind: 'crystal', id: item.id.replace(/^nmem:/, '') },
        } : { key: item.id, title: item.name, detail: item.description || null, meta: line(item.authorName, item.usageCount > 0 && t('lmc.intel.uses', { count: item.usageCount })), open: null })),
        briefingsRoutines: [
            ...(briefingsRoutines?.briefings ?? []).map((item): IntelRow => ({
                key: `briefing-${item.id}`, title: item.title,
                detail: item.kpis.length > 0 ? item.kpis.map((kpi) => `${kpi.label} ${kpi.value}`).join(' · ') : item.subtitle || item.highlightTitles.join(' · ') || null,
                meta: line(formatIssueNumber(item.issueNumber), item.periodLabel), open: { kind: 'briefing', id: item.id },
            })),
            ...(briefingsRoutines?.routines ?? []).map((item): IntelRow => ({
                key: `routine-${item.ownerAccountId}-${item.id}`, title: item.title, detail: item.lastSummary || null,
                meta: line(item.ownerName, item.department, item.lastStatus === 'error' ? t('lmc.intel.routineFailed') : null, ago(item.lastRunAt)), open: null,
            })),
        ],
        communityFeedback: (communityFeedback?.items ?? []).map((item) => ({
            key: item.id, title: item.title, detail: item.excerpt || null,
            meta: line(item.authorName, item.department, item.commentCount > 0 && t('lmc.intel.comments', { count: item.commentCount }), ago(item.updatedAt)), open: { kind: item.board === 'plaza' ? 'plaza' : 'feedback', id: item.id },
        })),
        sharedSessions: (sharedSessions?.items ?? []).map((item) => ({
            key: item.sessionId, title: sessionTitle(item.sessionId) ?? t('lmc.intel.sharedBy', { name: item.ownerName }), detail: null,
            meta: line(item.ownerName, item.department, item.active && t('lmc.liaison.online'), ago(item.updatedAt)), open: { kind: 'session', id: item.sessionId },
        })),
        openWorkDigests: (openWorkDigests?.items ?? []).map((item) => ({
            key: `${item.accountId}-${item.sessionId}`, title: item.title, detail: item.summary || null,
            meta: line(item.ownerName, item.department, item.project, item.status === 'working' && t('lmc.liaison.workWorking'), ago(item.updatedAt)), open: null,
        })),
        specialists: (specialists?.items ?? []).map((item) => ({
            key: item.id, title: `${item.name} · ${item.role}`, detail: item.lastSummary || item.duty || null,
            meta: line(liveStatusLabel(item.status), t('lmc.specialists.weekStats', { runs: item.runs7d, done: item.completed7d }), item.latestDeliverable?.label, ago(item.lastRunAt)), open: { kind: 'specialist', id: item.id },
        })),
        resources: (resources?.items ?? []).map((item) => ({
            key: item.id, title: item.name, detail: item.conclusion || item.description || null,
            meta: line(item.project, item.type, item.ownerName, ago(item.updatedAt)), open: { kind: 'resource', id: item.id },
        })),
        memberSessions: (memberSessions?.items ?? []).map((item): IntelRow => {
            const staff = isSpecialistIdentity(item);
            return {
                key: item.sessionId, tag: staff ? specialistTag(item, item.accountId) : undefined, title: item.title, detail: item.summary || null,
                meta: line(item.ownerName, staff && specialistOwnerLine(item), item.department, item.project, item.active && t('lmc.liaison.online'), ago(item.updatedAt)),
                // Reading about a session is not being let into it; only one this device already holds can be opened.
                open: sessionTitle(item.sessionId) ? { kind: 'session', id: item.sessionId } : null,
            };
        }),
    };
    return INTEL_SOURCES.map((source) => ({ source, rows: rows[source] })).filter((group) => group.rows.length > 0);
}

function intelQuestion(query: string): string {
    const topic = query.trim();
    return topic ? t('lmc.intel.askAboutQuery', { query: topic }) : t('lmc.intel.askLatest');
}

/** The question for a new chat, with the results as reference material and cut to a sensible length. */
export function composeIntelAsk(query: string, groups: readonly IntelGroup[]): string {
    const lines: string[] = [];
    let left = ASK_CHARACTERS;
    outer: for (const group of groups) {
        const heading = `\n### ${intelSourceLabel(group.source)}`;
        for (const [index, row] of group.rows.entries()) {
            const text = `- ${[row.tag ? `[${row.tag}] ${row.title}` : row.title, row.detail, row.meta].filter(Boolean).join(' — ').replace(/\s+/g, ' ')}`;
            const next = index === 0 ? [heading, text] : [text];
            const cost = next.join('\n').length + 1;
            if (cost > left) break outer;
            left -= cost;
            lines.push(...next);
        }
    }
    return `${intelQuestion(query)}\n${t('lmc.intel.askNote')}\n${lines.join('\n')}`;
}

/** This device's own name for a shared chat; the server never knows it, and a locked one is not told. */
function titleOf(sessionId: string): string | null {
    const { sessions, settings } = storage.getState();
    const session = sessions[sessionId];
    return session && !settings.lockedSessionIds.includes(sessionId) ? getSessionName(session) : null;
}

type PanelProps = { width: number; ask: ExecutiveAsk['ask']; pending: string | null };

/** Nothing is mounted, and nothing is asked of the server, for anyone who may not open the Reading Room. */
export const ExecutiveIntelPanel = React.memo(function ExecutiveIntelPanel(props: PanelProps) {
    return useCurrentLmcAccount().canViewBriefings ? <IntelSearch {...props} /> : null;
});

function IntelSearch({ width, ask, pending }: PanelProps) {
    const c = useLoungePalette();
    const router = useRouter();
    const wide = width >= 860;
    const [query, setQuery] = React.useState('');
    const [picked, setFilter] = React.useState<IntelFilter>('all');
    const account = useCurrentLmcAccount();
    const [identity, setIdentity] = React.useState<IdentityFilter>('all');
    /** The server refuses this source to everyone else, so it is not offered to them. */
    const mayReadMembers = account.isAdmin || account.isExecutive;
    const filter = picked === 'memberSessions' && !mayReadMembers ? 'all' : picked;
    const sources = mayReadMembers ? INTEL_SOURCES : INTEL_SOURCES.filter((source) => source !== 'memberSessions');
    const [focused, setFocused] = React.useState(false);
    /** Set by Enter, a chip or a retry: that search does not wait for the pause. */
    const hurry = React.useRef(false);
    const [attempt, setAttempt] = React.useState(0);
    const [result, setResult] = React.useState<{ key: string; query: string; response: ExecutiveIntelResponse } | null>(null);
    const [failure, setFailure] = React.useState<{ key: string; limited: boolean } | null>(null);
    const answers = React.useRef(new Map<string, ExecutiveIntelResponse>());

    const topic = query.trim();
    // With no words, one source still shows its latest; all of them at once wait for a question.
    const idle = topic === '' && filter === 'all';
    const identityFilter = filter === 'memberSessions' ? identity : 'all';
    // Answers belong to the rights they were given under, so a change of role asks again.
    const key = `${mayReadMembers ? 'members' : 'team'}:${filter}${identityFilter === 'all' ? '' : `:${identityFilter}`}\n${topic}`;
    React.useEffect(() => {
        if (mayReadMembers) return;
        answers.current.clear();
        setResult(null);
        setIdentity('all');
        setFilter((current) => (current === 'memberSessions' ? 'all' : current));
    }, [mayReadMembers]);
    React.useEffect(() => {
        const delay = hurry.current ? 0 : SEARCH_DELAY_MS;
        hurry.current = false;
        if (idle) { setResult(null); setFailure(null); return; }
        const known = answers.current.get(key);
        if (known) { setResult({ key, query: topic, response: known }); setFailure(null); return; }
        const request = new AbortController();
        const timer = setTimeout(() => {
            fetchExecutiveIntelligence({ q: topic, ...(filter === 'all' ? { limit: PER_SOURCE } : { sources: [filter], limit: PER_SINGLE_SOURCE, ...(identityFilter !== 'all' ? { identityFilter } : {}) }) }, request.signal).then(
                (response) => {
                    if (request.signal.aborted) return;
                    if (answers.current.size > 30) answers.current.clear();
                    answers.current.set(key, response);
                    setResult({ key, query: topic, response });
                    setFailure(null);
                },
                (error: { status?: number }) => { if (!request.signal.aborted) setFailure({ key, limited: error?.status === 429 }); },
            );
        }, delay);
        return () => { clearTimeout(timer); request.abort(); };
    }, [key, idle, attempt, filter, identityFilter, topic]);

    const failed = failure?.key === key ? failure : null;
    const searching = !idle && result?.key !== key && !failed;
    const groups = React.useMemo(() => (result ? intelGroups(result.response, titleOf, Date.now()).filter((group) => mayReadMembers || group.source !== 'memberSessions') : []), [result, mayReadMembers]);
    const shown = idle || failed ? [] : groups;
    const total = shown.reduce((sum, group) => sum + group.rows.length, 0);

    const open = (target: NonNullable<IntelRow['open']>, title: string) => {
        if (target.kind === 'crystal') void import('./KnowledgeCrystalModal').then((m) => m.openKnowledgeCrystalHit({ id: target.id, title }, ask)).catch(() => {});
        else if (target.kind === 'briefing') router.push({ pathname: '/briefings/[id]', params: { id: target.id } });
        else if (target.kind === 'specialist') void import('../ScheduledRoutinesDialog').then((m) => m.openSpecialistsHub()).catch(() => {});
        else if (target.kind === 'resource') {
            if (!openHubPathInNewTab(hubEntryUrl(target.id))) {
                router.push({ pathname: '/resources/[id]', params: { id: target.id } });
            }
        }
        else if (target.kind === 'session') router.push({ pathname: '/session/[id]', params: { id: target.id } });
        else void import('../FeedbackDialog').then((m) => m.openFeedback({ initialSegment: target.kind === 'plaza' ? 'plaza' : 'feedback', initialItemId: target.id })).catch(() => {});
    };
    const again = () => { hurry.current = true; setFailure(null); setAttempt((count) => count + 1); };

    return (
        <View testID="executive-intel" style={{ gap: 20 }}>
            <SectionHeading title={t('lmc.intel.title')} aside={t('lmc.intel.subtitle')} />
            <View style={{ gap: 14 }}>
                <View style={[{ minHeight: 52, borderRadius: 26, paddingLeft: 20, paddingRight: 8, flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: c.paper, borderWidth: 1, borderColor: focused ? c.sub : c.line }]}>
                    <Ionicons name="search-outline" size={18} color={c.sub} />
                    <TextInput
                        testID="intel-search"
                        value={query}
                        onChangeText={setQuery}
                        onFocus={() => setFocused(true)}
                        onBlur={() => setFocused(false)}
                        onSubmitEditing={() => { if (searching || failed) again(); }}
                        maxLength={LIAISON_LIMITS.intelQuery}
                        returnKeyType="search"
                        accessibilityLabel={t('lmc.intel.placeholder')}
                        placeholder={t('lmc.intel.placeholder')}
                        placeholderTextColor={c.mute}
                        style={[{ flex: 1, minWidth: 0, height: 44, fontSize: 15, color: c.ink, ...Typography.default() }, webStyle({ outlineStyle: 'none' })]}
                    />
                    <View style={{ width: 36, height: 36, alignItems: 'center', justifyContent: 'center' }}>
                        {searching ? <ActivityIndicator testID="intel-searching" size="small" color={c.sub} /> : query ? (
                            <Pressable testID="intel-clear" accessibilityRole="button" accessibilityLabel={t('lmc.intel.clear')} onPress={() => setQuery('')} style={{ width: 36, height: 36, borderRadius: 18, alignItems: 'center', justifyContent: 'center' }}>
                                <Ionicons name="close" size={16} color={c.sub} />
                            </Pressable>
                        ) : null}
                    </View>
                </View>
                <View accessibilityRole="radiogroup" accessibilityLabel={t('lmc.intel.title')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {(['all', ...sources] as const).map((source) => <Choice key={source} testID={`intel-source-${source}`} label={source === 'all' ? t('lmc.intel.all') : intelSourceLabel(source)} active={filter === source} onPress={() => { hurry.current = true; setFilter(source); }} />)}
                </View>
                {filter === 'memberSessions' ? (
                    <View testID="intel-identity" accessibilityRole="radiogroup" accessibilityLabel={t('lmc.identity.filter')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        {IDENTITY_FILTERS.map((kind) => <Choice key={kind} testID={`intel-identity-${kind}`} label={identityFilterLabel(kind)} active={identity === kind} onPress={() => { hurry.current = true; setIdentity(kind); }} />)}
                    </View>
                ) : null}
            </View>
            {failed ? (
                <View testID="intel-failed" style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
                    <Text style={{ fontSize: 14, lineHeight: 22, color: c.sub }}>{failed.limited ? t('lmc.liaison.errRate') : t('lmc.intel.failed')}</Text>
                    <LoungeButton testID="intel-retry" kind="outline" size={34} label={t('common.retry')} onPress={again} />
                </View>
            ) : null}
            {!idle && !failed && result?.key === key && total === 0 ? <Text testID="intel-empty" style={{ fontSize: 14, lineHeight: 22, color: c.sub }}>{t('lmc.intel.empty')}</Text> : null}
            {shown.length > 0 ? (
                <View testID="intel-results" {...webData({ busy: searching ? 'true' : 'false' })} style={{ gap: 28, opacity: searching ? 0.55 : 1 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                        <Text accessibilityLiveRegion="polite" style={{ fontSize: 13, lineHeight: 20, color: c.mute }}>{t('lmc.intel.results', { count: total })}</Text>
                        <LoungeButton testID="intel-ask" kind="outline" size={36} icon="sparkles-outline" label={t('lmc.intel.ask')} busy={pending === 'intel'} disabled={searching || (pending !== null && pending !== 'intel')} onPress={() => void ask(composeIntelAsk(result?.query ?? topic, shown), 'intel', { displayQuestion: intelQuestion(result?.query ?? topic), complete: true })} />
                    </View>
                    {shown.map((group) => (
                        <View key={group.source} testID={`intel-group-${group.source}`} style={{ flexDirection: wide ? 'row' : 'column', gap: wide ? 32 : 6, borderTopWidth: 1, borderTopColor: c.line, paddingTop: 16 }}>
                            <Text accessibilityRole="header" style={{ width: wide ? 180 : undefined, fontSize: 18, lineHeight: 26, color: c.ink, ...serif }}>{intelSourceLabel(group.source)}</Text>
                            <View style={{ flex: wide ? 1 : undefined, minWidth: 0, gap: 4, marginTop: wide ? -7 : 0 }}>
                                {group.rows.map((row) => <ResultRow key={row.key} row={row} onOpen={row.open ? () => open(row.open!, row.title) : null} />)}
                            </View>
                        </View>
                    ))}
                </View>
            ) : null}
        </View>
    );
}

function Choice({ label, active, onPress, testID }: { label: string; active: boolean; onPress: () => void; testID: string }) {
    const c = useLoungePalette();
    return (
        <Pressable
            testID={testID}
            accessibilityRole="radio"
            accessibilityLabel={label}
            accessibilityState={{ checked: active }}
            aria-checked={active}
            onPress={onPress}
            style={({ pressed }) => ({ minHeight: 34, borderRadius: 17, paddingHorizontal: 14, justifyContent: 'center', borderWidth: 1, borderColor: active ? c.ink : c.line, backgroundColor: active ? c.ink : 'transparent', opacity: pressed ? 0.75 : 1 })}
        >
            <Text style={{ fontSize: 13, lineHeight: 18, color: active ? c.canvas : c.sub }}>{label}</Text>
        </Pressable>
    );
}

function ResultRow({ row, onOpen }: { row: IntelRow; onOpen: (() => void) | null }) {
    const c = useLoungePalette();
    const body = (
        <>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text numberOfLines={2} style={{ fontSize: 15, lineHeight: 22, color: c.ink, ...Typography.default('semiBold') }}>{row.title}</Text>
                {row.detail ? <Text numberOfLines={2} style={{ fontSize: 13, lineHeight: 21, color: c.sub }}>{row.detail}</Text> : null}
                {row.tag || row.meta ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        {row.tag ? <View style={{ flexShrink: 0, borderRadius: 10, paddingHorizontal: 8, paddingVertical: 1, backgroundColor: c.soft }}><Text style={{ fontSize: 12, lineHeight: 18, color: c.accent, ...Typography.default('semiBold') }}>{row.tag}</Text></View> : null}
                        {row.meta ? <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 18, color: c.mute }}>{row.meta}</Text> : null}
                    </View>
                ) : null}
            </View>
            {onOpen ? <Ionicons name="chevron-forward" size={15} color={c.mute} /> : null}
        </>
    );
    // The same inset either way, so titles that open something line up with those that do not.
    const box = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 12, paddingVertical: 9, paddingHorizontal: 10, marginHorizontal: isWeb ? -10 : 0, borderRadius: 10 };
    return onOpen
        ? <Pressable testID={`intel-row-${row.key}`} accessibilityRole="button" accessibilityLabel={row.title} onPress={onOpen} style={box}>{body}</Pressable>
        : <View testID={`intel-row-${row.key}`} style={box}>{body}</View>;
}
