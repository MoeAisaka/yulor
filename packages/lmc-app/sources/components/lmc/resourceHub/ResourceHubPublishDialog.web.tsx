import * as React from 'react';
import { ActivityIndicator, ScrollView, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { uiDialog, uiFont, uiRadius, uiStableGutter, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import {
    checkResourceHubDuplicates,
    isRevisionConflict,
    loadResourceHubConfig,
    useSessionResourceHubPublications,
    type ResourceHubAccess,
    type ResourceHubConfig,
    type ResourceHubLiveResource,
    type ResourceHubMatch,
    type ResourceHubPublication,
} from '@/sync/apiResourceHub';
import { getDateLocale, isChineseLanguage, t } from '@/text';
import { fileSize } from '@/utils/fileSize';
import { lmcColors } from '../lmcColors';
import { MissionButton, MissionField, MissionNotice, MissionSegmented } from '../missionUi';
import { showToast } from '../Toast';
import { UtilityDialog } from '../UtilityDialog';
import { HUB_DESCRIPTION_MAX, HUB_NAME_MAX, buildHubPrefill, type HubTarget } from './resourceHubExtract';
import { canonicalHubResourceUrl, copyHubResourceUrl, openHubResource, openHubResourceInNewTab } from './resourceHubController';
import {
    EMPTY_FIELDS,
    canTakeOver,
    entryOfMatch,
    entryOfPublication,
    fieldsOfPrefill,
    hubFailure,
    publicationForTarget,
    submitToHub,
    type HubDialogRequest,
    type HubEntry,
    type HubFields,
    type HubSubmission,
} from './resourceHubModel';

type Mode = 'create' | 'update';
type Stage = 'checking' | 'reading' | 'sending';
type Duplicates = { key: string; matches: ResourceHubMatch[]; failed: boolean };

const CHECK_DELAY_MS = 600;
const SHOWN_MATCHES = 3;

function useLook() {
    const { theme } = useUnistyles();
    return { theme, colors: lmcColors(theme), tones: uiTones(theme) };
}

/** The hub sends its own kind of date text; anything unreadable is shown as it came. */
export function hubDate(value: string | number | undefined): string {
    if (!value) return '';
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return String(value);
    const day: Intl.DateTimeFormatOptions = { month: '2-digit', day: '2-digit', ...(date.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) };
    // A date without a time of day must not gain one.
    if (typeof value === 'string' && /^\d{4}-\d{1,2}-\d{1,2}$/.test(value)) return date.toLocaleDateString(getDateLocale(), { ...day, timeZone: 'UTC' });
    return date.toLocaleString(getDateLocale(), { ...day, hour: '2-digit', minute: '2-digit', hour12: false });
}

const Label = ({ children }: { children: React.ReactNode }) => {
    const { theme } = useLook();
    return <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{children}</Text>;
};

const Hint = ({ children, testID }: { children: React.ReactNode; testID?: string }) => {
    const { theme } = useLook();
    return <Text testID={testID} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{children}</Text>;
};

/** The browser's own picker: long lists stay usable on a phone and never get clipped by the dialog. */
function Choice({ label, value, options, onChange, testID }: {
    label: string; value: string; options: ReadonlyArray<{ value: string; label: string }>; onChange: (value: string) => void; testID: string;
}) {
    const { theme, colors } = useLook();
    return (
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 140, minWidth: 0, gap: 4 }}>
            <Label>{label}</Label>
            <View style={{ position: 'relative' }}>
                <select
                    data-testid={testID}
                    aria-label={label}
                    value={value}
                    onChange={(event) => onChange(event.target.value)}
                    style={{
                        appearance: 'none', WebkitAppearance: 'none', width: '100%', height: 36, padding: '0 30px 0 10px', borderRadius: uiRadius.control, border: `1px solid ${colors.border}`,
                        background: theme.colors.surface, color: theme.colors.text, fontSize: uiFont.bodySm.fontSize, fontFamily: 'inherit', textOverflow: 'ellipsis', colorScheme: theme.dark ? 'dark' : 'light', cursor: 'pointer',
                    }}
                >
                    {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
                <View pointerEvents="none" style={{ position: 'absolute', right: 10, top: 11 }}><Ionicons name="chevron-down" size={14} color={theme.colors.textSecondary} /></View>
            </View>
        </View>
    );
}

const targetTitle = (target: HubTarget) => (target.kind === 'hosted_html' ? target.filename : target.label || target.url);
const targetDetail = (target: HubTarget) => (target.kind === 'hosted_html'
    ? [t('lmc.resourceHub.htmlPage'), target.size > 0 ? fileSize(target.size) : '', target.newer ? t('lmc.resourceHub.newerVersion') : ''].filter(Boolean).join(' · ')
    : target.label ? target.url : t('lmc.resourceHub.webLink'));

function TargetRow({ target, selected, single, last, onPress }: { target: HubTarget; selected: boolean; single: boolean; last: boolean; onPress: () => void }) {
    const { theme, colors } = useLook();
    const body = (
        <>
            <Ionicons name={target.kind === 'hosted_html' ? 'document-text-outline' : 'link-outline'} size={17} color={theme.colors.textSecondary} />
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>{targetTitle(target)}</Text>
                <Text numberOfLines={1} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{targetDetail(target)}</Text>
            </View>
        </>
    );
    const row = { flexDirection: 'row' as const, alignItems: 'center' as const, gap: 10, minHeight: 48, paddingHorizontal: 12, paddingVertical: 6 };
    if (single) return <View testID="resource-hub-target" style={row}>{body}</View>;
    return (
        <Pressable
            testID={`resource-hub-target-${target.key}`}
            interaction="surface"
            dataSet={{ yulorHover: 'inset' }}
            accessibilityRole="radio"
            accessibilityLabel={targetTitle(target)}
            accessibilityState={{ checked: selected }}
            onPress={onPress}
            style={{ ...row, ...(last ? {} : { borderBottomWidth: 1, borderBottomColor: colors.border }) }}
        >
            {body}
            <Ionicons name={selected ? 'radio-button-on' : 'radio-button-off'} size={18} color={selected ? colors.brandInk : colors.tertiary} />
        </Pressable>
    );
}

function reasonText(match: ResourceHubMatch): string {
    if (match.matchReason === 'same_session_file') return t('lmc.resourceHub.matchFile');
    return match.matchReason === 'same_url' ? t('lmc.resourceHub.matchUrl') : t('lmc.resourceHub.matchTitle');
}

function DuplicateBanner({ matches, target, onTakeOver }: { matches: readonly ResourceHubMatch[]; target: HubTarget; onTakeOver: (match: ResourceHubMatch) => void }) {
    const { theme, tones, colors } = useLook();
    const [all, setAll] = React.useState(false);
    const shown = all ? matches : matches.slice(0, SHOWN_MATCHES);
    return (
        <View testID="resource-hub-duplicates" accessibilityLiveRegion="polite" style={{ borderRadius: uiRadius.card, borderWidth: 1, borderColor: tones.warning.border, backgroundColor: tones.warning.bg, paddingHorizontal: 12, paddingVertical: 10, gap: 4 }}>
            <Text style={{ ...uiFont.bodySm, color: tones.warning.fg, ...Typography.default('semiBold') }}>{t('lmc.resourceHub.duplicatesTitle', { count: matches.length })}</Text>
            <Hint>{t('lmc.resourceHub.duplicatesHint')}</Hint>
            {shown.map((match) => (
                <View key={match.resourceId} testID={`resource-hub-match-${match.resourceId}`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 10, rowGap: 6, paddingTop: 8, marginTop: 4, borderTopWidth: 1, borderTopColor: tones.warning.border }}>
                    <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 190, minWidth: 0 }}>
                        <Text numberOfLines={2} style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{match.name}</Text>
                        <Hint>{[reasonText(match), match.owner, hubDate(match.updated)].filter(Boolean).join(' · ')}</Hint>
                    </View>
                    {canTakeOver(match, target.kind)
                        ? <MissionButton testID={`resource-hub-take-over-${match.resourceId}`} label={t('lmc.resourceHub.updateThis')} onPress={() => onTakeOver(match)} />
                        : <Hint>{match.canEdit === false ? t('lmc.resourceHub.cannotEdit') : t('lmc.resourceHub.otherKind')}</Hint>}
                </View>
            ))}
            {matches.length > SHOWN_MATCHES ? (
                <Pressable testID="resource-hub-more-matches" interaction="control" accessibilityRole="button" onPress={() => setAll(!all)} hitSlop={6} style={{ alignSelf: 'flex-start', minHeight: 28, justifyContent: 'center', marginLeft: -6, paddingHorizontal: 6, borderRadius: uiRadius.control }}>
                    <Text style={{ ...uiFont.caption, color: colors.brandInk, ...Typography.default('semiBold') }}>{all ? t('lmc.resourceHub.showLess') : t('lmc.resourceHub.showMore', { count: matches.length - SHOWN_MATCHES })}</Text>
                </Pressable>
            ) : null}
        </View>
    );
}

function EntryCard({ entry }: { entry: HubEntry }) {
    const { theme, colors } = useLook();
    const detail = [entry.owner, hubDate(entry.updated)].filter(Boolean).join(' · ');
    return (
        <View style={{ gap: 4 }}>
            <Label>{t('lmc.resourceHub.updating')}</Label>
            <Pressable
                testID="resource-hub-entry"
                interaction="surface"
                accessibilityRole="link"
                accessibilityLabel={t('lmc.resourceHub.openOnline', { name: entry.name })}
                onPress={() => { void openHubResource(entry.url); }}
                style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 12, paddingVertical: 7, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border }}
            >
                <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{entry.name}</Text>
                    {detail ? <Hint>{detail}</Hint> : null}
                </View>
                <Ionicons name="open-outline" size={16} color={theme.colors.textSecondary} />
            </Pressable>
        </View>
    );
}

function ConflictCard({ live, entry }: { live: ResourceHubLiveResource | undefined; entry: HubEntry }) {
    const { theme, colors, tones } = useLook();
    const rows: Array<[string, string | undefined]> = [
        [t('lmc.resourceHub.name'), live?.name ?? entry.name],
        [t('lmc.resourceHub.owner'), live?.owner],
        [t('lmc.resourceHub.updatedAt'), hubDate(live?.updated)],
        [t('lmc.resourceHub.description'), live?.description],
        [t('lmc.resourceHub.file'), live?.filename ? [live.filename, live.size ? fileSize(live.size) : ''].filter(Boolean).join(' · ') : undefined],
    ];
    return (
        <View testID="resource-hub-conflict" accessibilityLiveRegion="assertive" style={{ gap: 14 }}>
            <View style={{ flexDirection: 'row', gap: 10, padding: 12, borderRadius: uiRadius.card, borderWidth: 1, borderColor: tones.warning.border, backgroundColor: tones.warning.bg }}>
                <Ionicons name="warning-outline" size={18} color={tones.warning.fg} style={{ marginTop: 1 }} />
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text style={{ ...uiFont.bodySm, color: tones.warning.fg, ...Typography.default('semiBold') }}>{t('lmc.resourceHub.conflictTitle')}</Text>
                    <Text style={{ ...uiFont.caption, color: theme.colors.text, ...Typography.default() }}>{t('lmc.resourceHub.conflictBody')}</Text>
                </View>
            </View>
            <View style={{ gap: 4 }}>
                <Label>{t('lmc.resourceHub.onlineNow')}</Label>
                <View style={{ borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 12, paddingVertical: 4 }}>
                    {rows.filter(([, value]) => value).map(([label, value], index) => (
                        <View key={label} style={{ flexDirection: 'row', gap: 12, paddingVertical: 8, ...(index > 0 ? { borderTopWidth: 1, borderTopColor: colors.border } : {}) }}>
                            <Text style={{ width: 84, flexShrink: 0, ...uiFont.bodySm, color: theme.colors.textSecondary, ...Typography.default() }}>{label}</Text>
                            <Text style={{ flex: 1, minWidth: 0, ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>{value}</Text>
                        </View>
                    ))}
                </View>
            </View>
            <View style={{ alignSelf: 'flex-start' }}>
                <MissionButton testID="resource-hub-open-live" icon="open-outline" label={t('lmc.resourceHub.viewOnline')} onPress={() => { void openHubResource(live?.url || entry.url); }} />
            </View>
        </View>
    );
}

function Footer({ hint, children }: { hint?: React.ReactNode; children: React.ReactNode }) {
    const { theme } = useLook();
    return (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'flex-end', alignItems: 'center', gap: 8, paddingHorizontal: 20, paddingVertical: 12, borderTopWidth: 1, borderTopColor: theme.colors.divider }}>
            <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 120, minWidth: 0 }}>{hint}</View>
            <View style={{ flexDirection: 'row', gap: 8, flexShrink: 0 }}>{children}</View>
        </View>
    );
}

const Centered = ({ children, testID }: { children: React.ReactNode; testID?: string }) => (
    <View testID={testID} style={{ minHeight: 220, padding: 28, gap: 14, alignItems: 'center', justifyContent: 'center' }}>{children}</View>
);

/** Puts one page or link of a reply into the resource hub, as a new entry or in place of an old one. */
export function ResourceHubPublishDialog({ request, onClose }: { request: HubDialogRequest; onClose?: () => void }) {
    const { theme } = useLook();
    const [config, setConfig] = React.useState<ResourceHubConfig | null>(null);
    const [failure, setFailure] = React.useState('');
    const [attempt, setAttempt] = React.useState(0);
    React.useEffect(() => {
        let gone = false;
        setFailure('');
        loadResourceHubConfig(attempt > 0).then((next) => { if (!gone) setConfig(next); }, (error) => { if (!gone) setFailure(hubFailure(error)); });
        return () => { gone = true; };
    }, [attempt]);
    const targets = React.useMemo(() => {
        if (!config) return [];
        let home = '';
        try { home = new URL(config.webUrl).origin; } catch { /* Nothing to leave out. */ }
        // A link into the hub is already in the hub.
        return request.targets.filter((target) => target.kind === 'hosted_html' || request.publication || new URL(target.url).origin !== home);
    }, [config, request]);
    const text = { ...uiFont.bodySm, maxWidth: 380, textAlign: 'center' as const, color: theme.colors.textSecondary, ...Typography.default() };
    return (
        <UtilityDialog title={t('lmc.resourceHub.title')} onClose={onClose} maxWidth={uiDialog.compactWidth} fitContent testID="resource-hub-dialog">
            {failure ? (
                <Centered testID="resource-hub-load-failed">
                    <Text style={text}>{failure}</Text>
                    <MissionButton testID="resource-hub-reload" label={t('common.retry')} onPress={() => setAttempt((n) => n + 1)} />
                </Centered>
            ) : !config ? (
                <Centered testID="resource-hub-loading">
                    <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                    <Text style={text}>{t('lmc.resourceHub.loading')}</Text>
                </Centered>
            ) : targets.length === 0 ? (
                <Centered testID="resource-hub-empty"><Text style={text}>{t('lmc.resourceHub.nothing')}</Text></Centered>
            ) : <PublishForm request={request} targets={targets} config={config} onClose={onClose} />}
        </UtilityDialog>
    );
}

function PublishForm({ request, targets, config, onClose }: { request: HubDialogRequest; targets: readonly HubTarget[]; config: ResourceHubConfig; onClose?: () => void }) {
    const { theme, colors } = useLook();
    const { height: windowHeight } = useWindowDimensions();
    const publications = useSessionResourceHubPublications(request.sessionId, true);
    const hubName = isChineseLanguage() ? config.name : config.nameEn || config.name;

    const [targetKey, setTargetKey] = React.useState(() => (targets.find((item) => item.key === request.initialKey) ?? targets[0]).key);
    const target = targets.find((item) => item.key === targetKey) ?? targets[0];
    const [takenOver, setTakenOver] = React.useState<HubEntry | null>(null);
    const bound = request.publication ? publications.find((pub) => pub.resourceId === request.publication!.resourceId) ?? request.publication : publicationForTarget(target, publications);
    const entry = React.useMemo(() => takenOver ?? (bound ? entryOfPublication(bound) : null), [takenOver, bound]);
    // Until somebody chooses, an entry that exists already is updated rather than doubled.
    const [chosenMode, setChosenMode] = React.useState<Mode | null>(null);
    const mode: Mode = entry && chosenMode !== 'create' ? 'update' : 'create';
    const activeEntry = mode === 'update' ? entry : null;

    const prefill = React.useMemo(() => fieldsOfPrefill(buildHubPrefill({
        target, markdown: request.markdown, alone: request.targets.length === 1, projects: config.projects, types: config.types, chatTitle: request.chatTitle, lastProject: publications[0]?.project,
    })), [target, request, config, publications]);
    // Each target and each entry keeps what was typed for it, so switching back loses nothing.
    const [edits, setEdits] = React.useState<Record<string, Partial<HubFields>>>({});
    const draftKey = activeEntry ? `update:${activeEntry.resourceId}` : `create:${target.key}`;
    const fields: HubFields = { ...EMPTY_FIELDS, ...(activeEntry ? activeEntry.baseline : prefill), ...edits[draftKey] };
    const set = (patch: Partial<HubFields>) => { setEdits((all) => ({ ...all, [draftKey]: { ...all[draftKey], ...patch } })); setError(''); };

    const [stage, setStage] = React.useState<Stage | null>(null);
    const [error, setError] = React.useState('');
    const [conflict, setConflict] = React.useState<{ live?: ResourceHubLiveResource; revision?: string } | null>(null);
    const [publishedResult, setPublishedResult] = React.useState<{ publication: ResourceHubPublication; updated: boolean } | null>(null);
    const [copiedLink, setCopiedLink] = React.useState(false);
    const [duplicates, setDuplicates] = React.useState<Duplicates | null>(null);
    React.useEffect(() => {
        setPublishedResult(null);
        setCopiedLink(false);
    }, [request]);
    const requestIds = React.useRef<HubSubmission['requestIds']>(new Map());
    const files = React.useRef<HubSubmission['files']>(new Map());
    const checks = React.useRef(new Map<string, Promise<Duplicates>>());
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

    const name = fields.name.trim();
    const checkKey = JSON.stringify([target.key, name]);
    const check = (): Promise<Duplicates> => {
        const key = checkKey;
        const running = checks.current.get(key);
        if (running) return running;
        const next = checkResourceHubDuplicates({
            sessionId: request.sessionId,
            ...(name ? { name } : {}),
            ...(target.kind === 'link' ? { url: target.url } : { filename: target.filename.slice(0, 180) }),
        }).then(({ matches, warning }) => ({ key, matches: matches ?? [], failed: Boolean(warning) }), () => ({ key, matches: [], failed: true }));
        checks.current.set(key, next);
        void next.then((result) => {
            if (result.failed) checks.current.delete(key);
            if (mounted.current) setDuplicates(result);
        });
        return next;
    };
    const checkRef = React.useRef(check);
    checkRef.current = check;
    React.useEffect(() => {
        if (mode !== 'create' || !name) return;
        const timer = setTimeout(() => { void checkRef.current(); }, CHECK_DELAY_MS);
        return () => clearTimeout(timer);
    }, [mode, name, checkKey]);
    const current = mode === 'create' && duplicates?.key === checkKey ? duplicates : null;
    const matches = current?.matches ?? [];

    const blocked = !name ? t('lmc.resourceHub.needName') : mode === 'create' && (!fields.project || !fields.type) ? t('lmc.resourceHub.needCategory') : '';

    const submit = async (overwrite?: HubSubmission['overwrite']) => {
        if (stage || blocked) return;
        setError('');
        if (mode === 'create' && matches.length === 0) {
            // Pressed before the check was through: wait for it, and stop if there is something to look at.
            setStage('checking');
            const result = await check();
            if (result.matches.length > 0) {
                if (mounted.current) setStage(null);
                else showToast(t('lmc.resourceHub.stoppedForDuplicates'), 'error');
                return;
            }
        }
        setStage(target.kind === 'hosted_html' ? 'reading' : 'sending');
        try {
            const publication = await submitToHub({
                request, target, fields, entry: activeEntry, ...(overwrite ? { overwrite } : {}), maxHtmlBytes: config.maxHtmlBytes,
                topicName: config.topics.find((topic) => topic.id === fields.topicId)?.name,
                requestIds: requestIds.current, files: files.current,
                onStage: (next) => { if (mounted.current) setStage(next); },
            });
            const wasUpdate = Boolean(activeEntry);
            showToast(wasUpdate ? t('lmc.resourceHub.updatedToast', { name: publication.name }) : t('lmc.resourceHub.publishedToast', { name: publication.name }), 'success');
            if (mounted.current) {
                setConflict(null);
                setCopiedLink(false);
                setPublishedResult({ publication, updated: wasUpdate });
            }
        } catch (cause) {
            if (!mounted.current) showToast(hubFailure(cause), 'error');
            else if (isRevisionConflict(cause)) setConflict({ live: cause.liveResource, revision: cause.liveRevision });
            else setError(hubFailure(cause));
        } finally {
            if (mounted.current) setStage(null);
        }
    };

    const stageText = stage === 'checking' ? t('lmc.resourceHub.checking') : stage === 'reading' ? t('lmc.resourceHub.reading') : stage === 'sending' ? t('lmc.resourceHub.sending') : '';
    const errorNotice = error ? <View style={{ paddingHorizontal: 20, paddingBottom: 12 }}><MissionNotice testID="resource-hub-error" tone="danger" icon="alert-circle-outline">{error}</MissionNotice></View> : null;
    const progress = stage ? <Hint testID="resource-hub-stage">{stageText}</Hint> : null;

    if (publishedResult) {
        const { publication, updated } = publishedResult;
        const shareUrl = canonicalHubResourceUrl(publication.resourceUrl);
        const tones = uiTones(theme);
        return (
            <>
                <View testID="resource-hub-success" style={{ paddingHorizontal: 20, paddingVertical: 20, gap: 14 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        <View style={{ width: 34, height: 34, borderRadius: 17, backgroundColor: tones.success.bg, alignItems: 'center', justifyContent: 'center' }}>
                            <Ionicons name="checkmark-circle-outline" size={20} color={tones.success.fg} />
                        </View>
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {updated ? t('lmc.resourceHub.updatedToast', { name: publication.name }) : t('lmc.resourceHub.publishedToast', { name: publication.name })}
                            </Text>
                            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>
                                {t('lmc.resourceHub.successHint')}
                            </Text>
                        </View>
                    </View>
                    {shareUrl ? (
                        <View style={{ borderRadius: uiRadius.control, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle, paddingHorizontal: 12, paddingVertical: 10, gap: 4 }}>
                            <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{t('lmc.resourceHub.resourceLink')}</Text>
                            <Text testID="resource-hub-success-url" selectable numberOfLines={2} style={{ ...uiFont.caption, color: theme.colors.text, ...Typography.default() }}>{shareUrl}</Text>
                        </View>
                    ) : null}
                </View>
                <Footer>
                    <MissionButton
                        testID="resource-hub-success-copy"
                        icon={copiedLink ? 'checkmark-outline' : 'copy-outline'}
                        label={copiedLink ? t('lmc.resourceHub.linkCopiedShort') : t('lmc.resourceHub.copyResourceLink')}
                        onPress={() => {
                            void copyHubResourceUrl(publication.resourceUrl).then((ok) => {
                                if (ok && mounted.current) setCopiedLink(true);
                            });
                        }}
                    />
                    <MissionButton
                        testID="resource-hub-success-open"
                        kind="primary"
                        icon="open-outline"
                        label={t('lmc.resourceHub.openNow')}
                        onPress={() => { void openHubResourceInNewTab(publication.resourceUrl); }}
                    />
                    <MissionButton testID="resource-hub-success-done" label={t('lmc.hub.done')} onPress={() => onClose?.()} />
                </Footer>
            </>
        );
    }

    if (conflict && activeEntry) return (
        <>
            <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 20, paddingVertical: 16 }}>
                <ConflictCard live={conflict.live} entry={activeEntry} />
            </ScrollView>
            {errorNotice}
            <Footer hint={progress}>
                <MissionButton testID="resource-hub-conflict-cancel" label={t('common.cancel')} disabled={Boolean(stage)} onPress={() => { setConflict(null); setError(''); }} />
                <MissionButton testID="resource-hub-overwrite" kind="danger" label={t('lmc.resourceHub.overwrite')} busy={Boolean(stage)} onPress={() => { void submit({ liveRevision: conflict.revision }); }} />
            </Footer>
        </>
    );

    const accessOptions = (known: boolean): Array<{ value: ResourceHubAccess; label: string }> => [
        { value: '', label: activeEntry && !known ? t('lmc.resourceHub.keep') : t('lmc.resourceHub.unstated') },
        { value: '是', label: t('lmc.resourceHub.yes') },
        { value: '否', label: t('lmc.resourceHub.no') },
    ];
    const listed = (values: readonly string[], value: string) => (value && !values.includes(value) ? [value, ...values] : values).map((item) => ({ value: item, label: item }));
    const topicKnown = !activeEntry || activeEntry.baseline.topicId !== undefined;
    const topics = [
        { value: '', label: topicKnown ? t('lmc.resourceHub.noTopic') : t('lmc.resourceHub.keep') },
        ...(fields.topicId && !config.topics.some((topic) => topic.id === fields.topicId) ? [{ value: fields.topicId, label: bound?.topicName || fields.topicId }] : []),
        ...config.topics.map((topic) => ({ value: topic.id, label: topic.name })),
    ];
    const descriptionUnknown = Boolean(activeEntry) && activeEntry!.baseline.description === undefined;

    return (
        <>
            <ScrollView
                style={[{ flexShrink: 1, opacity: stage ? 0.6 : 1 }, uiStableGutter]}
                pointerEvents={stage ? 'none' : 'auto'}
                contentContainerStyle={{ paddingLeft: 20, paddingRight: 12, paddingVertical: 16, gap: 16 }}
                keyboardShouldPersistTaps="handled"
            >
                <View style={{ gap: 6 }}>
                    <MissionSegmented<Mode>
                        testID="resource-hub-mode"
                        value={mode}
                        onChange={(next) => { setChosenMode(next); setError(''); }}
                        options={[
                            { value: 'create', label: t('lmc.resourceHub.modeCreate') },
                            { value: 'update', label: t('lmc.resourceHub.modeUpdate'), disabled: !entry },
                        ]}
                    />
                    <Hint testID="resource-hub-mode-hint">{mode === 'update' ? t('lmc.resourceHub.modeUpdateHint') : t('lmc.resourceHub.modeCreateHint', { name: hubName })}</Hint>
                </View>

                {activeEntry ? <EntryCard entry={activeEntry} /> : null}

                <View style={{ gap: 4 }}>
                    <Label>{targets.length > 1 ? t('lmc.resourceHub.chooseContent') : t('lmc.resourceHub.content')}</Label>
                    <View accessibilityRole={targets.length > 1 ? 'radiogroup' : undefined} style={{ borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' }}>
                        <ScrollView style={{ maxHeight: 196 }}>
                            {targets.map((item, index) => (
                                <TargetRow
                                    key={item.key}
                                    target={item}
                                    single={targets.length === 1}
                                    last={index === targets.length - 1}
                                    selected={item.key === target.key}
                                    onPress={() => { if (item.key !== target.key) { setTargetKey(item.key); setTakenOver(null); setChosenMode(null); setError(''); } }}
                                />
                            ))}
                        </ScrollView>
                    </View>
                </View>

                {matches.length > 0 ? <DuplicateBanner matches={matches} target={target} onTakeOver={(match) => { setTakenOver(entryOfMatch(match, publications)); setChosenMode('update'); setError(''); }} />
                    : current?.failed ? <Hint testID="resource-hub-check-failed">{t('lmc.resourceHub.checkFailed')}</Hint> : null}

                <MissionField testID="resource-hub-name" label={t('lmc.resourceHub.name')} value={fields.name} maxLength={HUB_NAME_MAX} onChangeText={(value) => set({ name: value })} />
                <MissionField
                    testID="resource-hub-description"
                    label={t('lmc.resourceHub.description')}
                    placeholder={descriptionUnknown ? t('lmc.resourceHub.descriptionKeep') : t('lmc.resourceHub.descriptionPlaceholder')}
                    value={fields.description}
                    maxLength={HUB_DESCRIPTION_MAX}
                    multiline
                    onChangeText={(value) => set({ description: value })}
                    style={{ height: windowHeight < 700 ? 68 : 84, lineHeight: 20, textAlignVertical: 'top' }}
                />
                {config.mode === 'native' ? <MissionField testID="resource-hub-conclusion" label={t('lmc.hub.conclusion')} placeholder={t('lmc.hub.conclusionHint')} value={fields.conclusion} maxLength={600} onChangeText={(conclusion) => set({ conclusion })} /> : null}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                    <Choice testID="resource-hub-project" label={t('lmc.resourceHub.project')} value={fields.project} options={listed(config.projects, fields.project)} onChange={(project) => set({ project })} />
                    <Choice testID="resource-hub-type" label={t('lmc.resourceHub.type')} value={fields.type} options={listed(config.types, fields.type)} onChange={(type) => set({ type })} />
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                    <Choice testID="resource-hub-lan" label={t('lmc.resourceHub.lanOnly')} value={fields.lanOnly} options={accessOptions(activeEntry?.baseline.lanOnly !== undefined)} onChange={(value) => set({ lanOnly: value as ResourceHubAccess })} />
                    <Choice testID="resource-hub-account" label={t('lmc.resourceHub.accountRequired')} value={fields.accountRequired} options={accessOptions(activeEntry?.baseline.accountRequired !== undefined)} onChange={(value) => set({ accountRequired: value as ResourceHubAccess })} />
                </View>
                {config.supportsTopics ? <View style={{ flexDirection: 'row' }}><Choice testID="resource-hub-topic" label={t('lmc.resourceHub.topic')} value={fields.topicId} options={topics} onChange={(topicId) => set({ topicId })} /></View> : null}
                {config.supportsVisibility ? (
                    <View style={{ gap: 4 }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                            <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 140, minWidth: 0 }}><MissionField testID="resource-hub-read" label={t('lmc.resourceHub.readScope')} placeholder={t('lmc.resourceHub.scopeDefault')} value={fields.readScope} maxLength={60} onChangeText={(readScope) => set({ readScope })} /></View>
                            <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 140, minWidth: 0 }}><MissionField testID="resource-hub-download" label={t('lmc.resourceHub.downloadScope')} placeholder={t('lmc.resourceHub.scopeDefault')} value={fields.downloadScope} maxLength={60} onChangeText={(downloadScope) => set({ downloadScope })} /></View>
                        </View>
                        <Hint>{t('lmc.resourceHub.scopeHint')}</Hint>
                    </View>
                ) : null}
                {config.mode === 'native' ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{t('lmc.hub.submit')}</Text>
                            <Hint>{t('lmc.hub.submitHint')}</Hint>
                        </View>
                        <Switch testID="resource-hub-submit-executive" accessibilityLabel={t('lmc.hub.submit')} value={fields.submittedToExecutive} onValueChange={(submittedToExecutive) => set({ submittedToExecutive })} />
                    </View>
                ) : null}
                {target.kind === 'hosted_html' ? (
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingTop: 12, borderTopWidth: 1, borderTopColor: colors.border }}>
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{t('lmc.resourceHub.autoSync')}</Text>
                            <Hint>{t('lmc.resourceHub.autoSyncHint')}</Hint>
                        </View>
                        <Switch testID="resource-hub-auto-sync" accessibilityLabel={t('lmc.resourceHub.autoSync')} value={fields.autoSync} onValueChange={(autoSync) => set({ autoSync })} />
                    </View>
                ) : null}
            </ScrollView>
            {errorNotice}
            <Footer hint={progress ?? (blocked ? <Hint testID="resource-hub-blocked">{blocked}</Hint> : null)}>
                <MissionButton testID="resource-hub-cancel" label={t('common.cancel')} onPress={() => onClose?.()} />
                <MissionButton
                    testID="resource-hub-submit"
                    kind="primary"
                    icon="cloud-upload-outline"
                    label={mode === 'update' ? t('lmc.resourceHub.update') : matches.length > 0 ? t('lmc.resourceHub.publishAnyway') : t('lmc.resourceHub.publish')}
                    disabled={Boolean(blocked)}
                    busy={Boolean(stage)}
                    onPress={() => { void submit(); }}
                />
            </Footer>
        </>
    );
}
