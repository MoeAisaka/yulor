import * as React from 'react';
import { ActivityIndicator, Image, ScrollView, TextInput, View, useWindowDimensions, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { MarkdownView } from '@/components/markdown/MarkdownView';
import { Text } from '@/components/StyledText';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import { uiDialog, uiFont, uiRadius, uiSegmentedColors, uiStableGutter, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { getFileAsset } from '@/sync/apiFileAssets';
import {
    collectMessageForwardFiles,
    detectClientSensitiveHints,
    getDingtalkForwardTargets,
    splitForwardExcerpts,
    useMessageDingtalkReceipts,
    type DingtalkForwardContentMode,
    type DingtalkForwardReceipt,
    type DingtalkForwardRecipientResult,
    type DingtalkForwardTargetsResponse,
} from '@/sync/apiDingtalkForward';
import { getDateLocale, t } from '@/text';
import { lmcColors } from '../lmcColors';
import { MissionButton, MissionCheckbox, MissionNotice } from '../missionUi';
import { showToast } from '../Toast';
import { UtilityDialog } from '../UtilityDialog';
import {
    FORWARD_COMFORTABLE_CHARS,
    FORWARD_MAX_CHARS,
    FORWARD_NOTE_MAX,
    buildForwardPreview,
    filesWithinLimits,
    formatFileSize,
    forwardFailure,
    matchesQuery,
    mergeResults,
    openFailures,
    reachableRecipients,
    recipientFailure,
    recipientKey,
    runForward,
    sensitiveHintLabel,
    toRecipient,
    toggleParagraph,
    willBeZipped,
    type ForwardDialogRequest,
    type ForwardProgress,
    type ForwardRecipient,
    type UploadTokens,
} from './dingtalkForwardModel';

const LIST_CAP = 60;
const hiddenOutline = { outlineStyle: 'none' } as object;

function useLook() {
    const { theme } = useUnistyles();
    return { theme, colors: lmcColors(theme), tones: uiTones(theme) };
}

function Label({ children, trailing }: { children: React.ReactNode; trailing?: React.ReactNode }) {
    const { theme } = useLook();
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 20 }}>
            <Text style={{ flex: 1, minWidth: 0, ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') }}>{children}</Text>
            {trailing}
        </View>
    );
}

const Hint = ({ children, tone, testID }: { children: React.ReactNode; tone?: 'danger' | 'warning'; testID?: string }) => {
    const { theme, tones } = useLook();
    return <Text testID={testID} style={{ ...uiFont.caption, color: tone ? tones[tone].fg : theme.colors.textSecondary, ...Typography.default() }}>{children}</Text>;
};

function Segmented<T extends string>({ options, value, onChange, label, testID }: {
    options: ReadonlyArray<{ value: T; label: string; disabled?: boolean }>;
    value: T;
    onChange: (value: T) => void;
    label: string;
    testID: string;
}) {
    const { theme, colors } = useLook();
    const palette = uiSegmentedColors(theme);
    const thumb = useSlidingThumb(value, options.map((option) => option.label).join('|'));
    const surface = { backgroundColor: palette.thumb, boxShadow: `0 0 0 1px ${colors.border}, ${palette.thumbShadow}` } as unknown as ViewStyle;
    const onKeyDown = (event: React.KeyboardEvent, index: number) => {
        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
        if (!step) return;
        event.preventDefault();
        let next = index;
        do next = (next + step + options.length) % options.length; while (options[next].disabled);
        (event.currentTarget as HTMLElement).parentElement?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
        onChange(options[next].value);
    };
    return (
        <View testID={testID} accessibilityRole="tablist" accessibilityLabel={label} style={{ flexDirection: 'row', padding: 3, borderRadius: 10, backgroundColor: colors.subtle }}>
            <SlidingThumb testID={`${testID}-thumb`} state={thumb} style={[{ top: 3, height: 30, borderRadius: 7 }, surface]} />
            {options.map((option, index) => {
                const active = option.value === value;
                return (
                    <Pressable
                        key={option.value}
                        {...thumb.segmentProps(option.value)}
                        testID={`${testID}-${option.value}`}
                        interaction="none"
                        disabled={option.disabled}
                        accessibilityRole="tab"
                        accessibilityLabel={option.label}
                        accessibilityState={{ selected: active, disabled: option.disabled }}
                        {...({ 'aria-selected': active, tabIndex: active ? 0 : -1, onKeyDown: (event: React.KeyboardEvent) => onKeyDown(event, index) } as object)}
                        onPress={() => { if (!active) onChange(option.value); }}
                        style={[{ flex: 1, flexBasis: 0, minWidth: 0, height: 30, paddingHorizontal: 6, borderRadius: 7, alignItems: 'center', justifyContent: 'center', opacity: option.disabled ? 0.45 : 1 }, active && !thumb.box ? surface : null]}
                    >
                        <Text numberOfLines={1} style={{ ...uiFont.caption, color: active ? theme.colors.text : theme.colors.textSecondary, ...Typography.default('semiBold') }}>{option.label}</Text>
                    </Pressable>
                );
            })}
        </View>
    );
}

function Avatar({ label, url, group }: { label: string; url?: string | null; group?: boolean }) {
    const { theme, colors } = useLook();
    const [broken, setBroken] = React.useState(false);
    const box = { width: 28, height: 28, borderRadius: group ? 8 : 14 };
    if (url && !broken) return <Image source={{ uri: url }} onError={() => setBroken(true)} style={box} />;
    return (
        <View style={{ ...box, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.subtle }}>
            {group
                ? <Ionicons name="people-outline" size={15} color={theme.colors.textSecondary} />
                : <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{[...label.trim()].slice(0, 1).join('').toUpperCase()}</Text>}
        </View>
    );
}

function Chip({ label, icon, active, disabled, onPress, testID }: {
    label: string; icon: keyof typeof Ionicons.glyphMap; active: boolean; disabled?: boolean; onPress: () => void; testID: string;
}) {
    const { theme, colors, tones } = useLook();
    return (
        <Pressable
            testID={testID}
            interaction="control"
            accessibilityRole="checkbox"
            accessibilityLabel={label}
            accessibilityState={{ checked: active, disabled }}
            disabled={disabled}
            hitSlop={5}
            onPress={onPress}
            style={{
                flexDirection: 'row', alignItems: 'center', gap: 5, height: 30, maxWidth: 200, paddingHorizontal: 11, borderRadius: uiRadius.pill, borderWidth: 1,
                borderColor: active ? tones.accent.border : colors.border, backgroundColor: active ? tones.accent.bg : 'transparent', opacity: disabled ? 0.45 : 1,
            }}
        >
            <Ionicons name={active ? 'checkmark' : icon} size={13} color={active ? tones.accent.fg : theme.colors.textSecondary} />
            <Text numberOfLines={1} style={{ flexShrink: 1, ...uiFont.caption, color: active ? tones.accent.fg : theme.colors.text, ...Typography.default('semiBold') }}>{label}</Text>
        </Pressable>
    );
}

/** The tick on its own; the row around it is what gets pressed. */
function Tick({ on }: { on: boolean }) {
    const { colors } = useLook();
    return <Ionicons name={on ? 'checkbox' : 'square-outline'} size={18} color={on ? colors.brandInk : colors.tertiary} />;
}

function PickRow({ on, disabled, onPress, label, testID, children }: { on: boolean; disabled?: boolean; onPress: () => void; label: string; testID: string; children: React.ReactNode }) {
    return (
        <Pressable
            testID={testID}
            interaction="surface"
            accessibilityRole="checkbox"
            accessibilityLabel={label}
            accessibilityState={{ checked: on, disabled }}
            disabled={disabled}
            onPress={onPress}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingHorizontal: 10, paddingVertical: 6, borderRadius: uiRadius.control, opacity: disabled ? 0.45 : 1 }}
        >
            {children}
            <Tick on={on} />
        </Pressable>
    );
}

function RecipientPicker({ targets, selected, onChange }: {
    targets: DingtalkForwardTargetsResponse;
    selected: ForwardRecipient[];
    onChange: (next: ForwardRecipient[]) => void;
}) {
    const { theme, colors, tones } = useLook();
    const [query, setQuery] = React.useState('');
    const [tab, setTab] = React.useState<'colleagues' | 'groups'>('colleagues');
    const max = targets.limits.maxRecipients;
    const chosen = new Set(selected.map(recipientKey));
    const full = selected.length >= max;
    const toggle = (r: ForwardRecipient) => {
        const key = recipientKey(r);
        if (chosen.has(key)) onChange(selected.filter((item) => recipientKey(item) !== key));
        else if (!full) onChange([...selected, toRecipient(r)]);
    };

    const searching = query.trim().length > 0;
    const colleagues = targets.colleagues.filter((c) => !searching || matchesQuery(query, c.label, c.username, c.department));
    const groups = targets.groups.filter((g) => !searching || matchesQuery(query, g.label));
    // A search that only finds groups should not read as "nothing found".
    const shownTab = searching && tab === 'colleagues' && colleagues.length === 0 && groups.length > 0 ? 'groups'
        : searching && tab === 'groups' && groups.length === 0 && colleagues.length > 0 ? 'colleagues' : tab;
    const rows = shownTab === 'colleagues' ? colleagues : groups;
    const self = targets.sender.selfTarget;
    const selfKey = self ? recipientKey(self) : '';
    const recent = targets.recent.filter((r) => recipientKey(r) !== selfKey);
    const tabLabel = (name: string, count: number) => (searching ? `${name} ${count}` : name);

    return (
        <View style={{ gap: 10 }}>
            <Label trailing={<Text testID="dingtalk-forward-count" style={{ ...uiFont.caption, color: full ? tones.warning.fg : theme.colors.textSecondary, ...Typography.default() }}>{t('dingtalk.forward.selected', { current: selected.length, max })}</Text>}>
                {t('dingtalk.forward.recipients')}
            </Label>
            {self || recent.length > 0 ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    {self ? <Chip testID="dingtalk-forward-self" label={t('dingtalk.forward.toSelf')} icon="person-outline" active={chosen.has(selfKey)} disabled={full && !chosen.has(selfKey)}
                        onPress={() => toggle({ kind: self.kind, id: self.id, channel: self.channel, label: t('dingtalk.forward.toSelf') })} /> : null}
                    {recent.length > 0 ? <Text style={{ ...uiFont.caption, marginLeft: self ? 6 : 0, color: colors.tertiary, ...Typography.default() }}>{t('dingtalk.forward.recent')}</Text> : null}
                    {recent.slice(0, 6).map((r) => {
                        const key = recipientKey(r);
                        return <Chip key={key} testID={`dingtalk-forward-recent-${r.id}`} label={r.label} icon={r.kind === 'group' ? 'people-outline' : 'time-outline'} active={chosen.has(key)} disabled={full && !chosen.has(key)} onPress={() => toggle(r)} />;
                    })}
                </View>
            ) : null}

            <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: uiRadius.card, overflow: 'hidden' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, height: 40, borderBottomWidth: 1, borderBottomColor: colors.border }}>
                    <Ionicons name="search" size={15} color={colors.tertiary} />
                    <TextInput
                        testID="dingtalk-forward-search"
                        accessibilityLabel={t('dingtalk.forward.searchPlaceholder')}
                        placeholder={t('dingtalk.forward.searchPlaceholder')}
                        placeholderTextColor={colors.tertiary}
                        value={query}
                        onChangeText={setQuery}
                        style={{ flex: 1, minWidth: 0, height: 38, fontSize: uiFont.bodySm.fontSize, color: theme.colors.text, ...Typography.default(), ...hiddenOutline }}
                    />
                </View>
                <View style={{ paddingHorizontal: 8, paddingTop: 8, gap: 6 }}>
                    <Segmented
                        testID="dingtalk-forward-tab"
                        label={t('dingtalk.forward.recipients')}
                        value={shownTab}
                        onChange={setTab}
                        options={[
                            { value: 'colleagues', label: tabLabel(t('dingtalk.forward.colleagues'), colleagues.length) },
                            { value: 'groups', label: tabLabel(t('dingtalk.forward.groups'), groups.length) },
                        ]}
                    />
                    {shownTab === 'groups' ? <View style={{ paddingHorizontal: 4 }}><Hint testID="dingtalk-forward-groups-hint">{t('dingtalk.forward.groupsHint')}</Hint></View> : null}
                </View>
                <ScrollView style={[{ height: 188 }, uiStableGutter]} contentContainerStyle={{ padding: 6 }} keyboardShouldPersistTaps="handled">
                    {rows.length === 0 ? (
                        <View style={{ height: 170, alignItems: 'center', justifyContent: 'center' }}>
                            <Hint>{shownTab === 'groups' && !searching ? t('dingtalk.forward.noGroups') : t('dingtalk.forward.noMatch')}</Hint>
                        </View>
                    ) : null}
                    {rows.slice(0, LIST_CAP).map((r) => {
                        const key = recipientKey(r);
                        const on = chosen.has(key);
                        const person = 'isSelf' in r ? r : null;
                        return (
                            <PickRow key={key} testID={`dingtalk-forward-target-${r.id}`} label={r.label} on={on} disabled={full && !on} onPress={() => toggle(r)}>
                                <Avatar label={r.label} url={person?.avatarUrl} group={!person} />
                                <View style={{ flex: 1, minWidth: 0 }}>
                                    <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>
                                        {person?.isSelf ? `${r.label} (${t('dingtalk.forward.you')})` : r.label}
                                    </Text>
                                    {person?.department ? <Text numberOfLines={1} style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{person.department}</Text> : null}
                                </View>
                                {'isPersonalBot' in r && r.isPersonalBot ? (
                                    <View style={{ paddingHorizontal: 6, paddingVertical: 2, borderRadius: uiRadius.tag, backgroundColor: colors.subtle }}>
                                        <Text style={{ ...uiFont.micro, color: theme.colors.textSecondary, ...Typography.default() }}>{t('dingtalk.forward.personalBot')}</Text>
                                    </View>
                                ) : null}
                            </PickRow>
                        );
                    })}
                    {rows.length > LIST_CAP ? <View style={{ padding: 10 }}><Hint>{t('dingtalk.forward.moreResults', { count: rows.length - LIST_CAP })}</Hint></View> : null}
                </ScrollView>
                {selected.length > 0 ? (
                    <View testID="dingtalk-forward-selected" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, padding: 8, borderTopWidth: 1, borderTopColor: colors.border }}>
                        {selected.map((r) => (
                            <View key={recipientKey(r)} style={{ flexDirection: 'row', alignItems: 'center', height: 28, maxWidth: 220, paddingLeft: 10, borderRadius: uiRadius.pill, backgroundColor: colors.subtle }}>
                                <Text numberOfLines={1} style={{ flexShrink: 1, ...uiFont.caption, color: theme.colors.text, ...Typography.default() }}>{r.label}</Text>
                                <Pressable
                                    testID={`dingtalk-forward-remove-${r.id}`}
                                    interaction="control"
                                    accessibilityRole="button"
                                    accessibilityLabel={t('dingtalk.forward.removeRecipient', { name: r.label })}
                                    hitSlop={6}
                                    onPress={() => toggle(r)}
                                    style={{ width: 28, height: 28, borderRadius: 14, alignItems: 'center', justifyContent: 'center' }}
                                >
                                    <Ionicons name="close" size={13} color={theme.colors.textSecondary} />
                                </Pressable>
                            </View>
                        ))}
                    </View>
                ) : null}
            </View>
            {full ? <Hint>{t('dingtalk.forward.maxReached', { max })}</Hint> : null}
        </View>
    );
}

function Editor({ value, onChange, placeholder, label, height, testID, maxLength }: {
    value: string; onChange: (text: string) => void; placeholder?: string; label: string; height: number; testID: string; maxLength?: number;
}) {
    const { theme, colors } = useLook();
    return (
        <TextInput
            testID={testID}
            multiline
            accessibilityLabel={label}
            placeholder={placeholder}
            placeholderTextColor={colors.tertiary}
            maxLength={maxLength}
            value={value}
            onChangeText={onChange}
            style={{
                height, paddingHorizontal: 12, paddingVertical: 10, borderRadius: uiRadius.control, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface,
                fontSize: uiFont.bodySm.fontSize, lineHeight: 20, color: theme.colors.text, textAlignVertical: 'top', ...Typography.default(), ...hiddenOutline,
            }}
        />
    );
}

function ResultRows({ results }: { results: readonly DingtalkForwardRecipientResult[] }) {
    const { theme, tones } = useLook();
    return (
        <View style={{ gap: 2 }}>
            {results.map((r) => {
                const ok = r.status === 'sent';
                const tone = ok ? tones.success : tones.danger;
                return (
                    <View key={recipientKey(r)} testID={`dingtalk-forward-result-${r.id}`} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingVertical: 7 }}>
                        <View style={{ paddingTop: 1 }}><Ionicons name={ok ? 'checkmark-circle' : 'alert-circle'} size={17} color={tone.fg} /></View>
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>{r.label}</Text>
                            {ok ? null : <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{recipientFailure(r)}</Text>}
                        </View>
                        <Text style={{ ...uiFont.caption, color: tone.fg, ...Typography.default('semiBold') }}>{ok ? t('dingtalk.forward.delivered') : t('dingtalk.forward.failed')}</Text>
                    </View>
                );
            })}
        </View>
    );
}

function resultTitle(results: readonly DingtalkForwardRecipientResult[]): string {
    const sent = results.filter((r) => r.status === 'sent').length;
    if (sent === results.length) return t('dingtalk.forward.resultAll', { count: sent });
    return sent === 0 ? t('dingtalk.forward.resultNone') : t('dingtalk.forward.resultPartial', { count: sent, total: results.length });
}

function Footer({ hint, children }: { hint?: React.ReactNode; children: React.ReactNode }) {
    const { theme } = useLook();
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 20, paddingVertical: 12, borderTopWidth: 1, borderTopColor: theme.colors.divider }}>
            <View style={{ flex: 1, minWidth: 0 }}>{hint}</View>
            {children}
        </View>
    );
}

function Centered({ children, testID }: { children: React.ReactNode; testID?: string }) {
    return <View testID={testID} style={{ minHeight: 240, padding: 28, gap: 14, alignItems: 'center', justifyContent: 'center' }}>{children}</View>;
}

const message = (color: string) => ({ ...uiFont.bodySm, maxWidth: 380, textAlign: 'center' as const, color, ...Typography.default() });

/** Picks people and content for one reply, sends it and says how it went. */
export function DingtalkForwardDialog({ request, onClose }: { request: ForwardDialogRequest; onClose?: () => void }) {
    const { theme } = useLook();
    const [targets, setTargets] = React.useState<DingtalkForwardTargetsResponse | null>(null);
    const [failed, setFailed] = React.useState(false);
    const [attempt, setAttempt] = React.useState(0);
    React.useEffect(() => {
        let gone = false;
        setFailed(false);
        getDingtalkForwardTargets().then((next) => { if (!gone) setTargets(next); }, () => { if (!gone) setFailed(true); });
        return () => { gone = true; };
    }, [attempt]);

    const body = (() => {
        if (failed) return (
            <Centered testID="dingtalk-forward-load-failed">
                <Text style={message(theme.colors.textSecondary)}>{t('dingtalk.forward.loadFailed')}</Text>
                <MissionButton testID="dingtalk-forward-reload" label={t('dingtalk.forward.retry')} onPress={() => setAttempt((n) => n + 1)} />
            </Centered>
        );
        if (!targets) return (
            <Centered testID="dingtalk-forward-loading">
                <ActivityIndicator size="small" color={theme.colors.textSecondary} />
                <Text style={message(theme.colors.textSecondary)}>{t('dingtalk.forward.loading')}</Text>
            </Centered>
        );
        if (!targets.available) {
            const unlinked = targets.unavailableCode === 'dingtalk_not_bound';
            return (
                <Centered testID="dingtalk-forward-unavailable">
                    <Text style={message(theme.colors.text)}>
                        {unlinked ? t('dingtalk.forward.notBound') : targets.unavailableCode === 'company_bot_not_allowed' ? t('dingtalk.forward.notAllowed') : t('dingtalk.forward.notEnabled')}
                    </Text>
                    {unlinked ? <MissionButton testID="dingtalk-forward-open-settings" kind="primary" label={t('dingtalk.forward.openSettings')} onPress={() => {
                        onClose?.();
                        void import('../settings/LmcSettingsDialog').then((m) => m.openLmcSettings('account')).catch(() => showToast(t('dingtalk.forward.loadFailed'), 'error'));
                    }} /> : null}
                </Centered>
            );
        }
        return <ForwardForm request={request} targets={targets} onClose={onClose} />;
    })();

    return (
        <UtilityDialog title={t('dingtalk.forward.action')} onClose={onClose} maxWidth={uiDialog.compactWidth} fitContent testID="dingtalk-forward-dialog">
            {body}
        </UtilityDialog>
    );
}

function ForwardForm({ request, targets, onClose }: { request: ForwardDialogRequest; targets: DingtalkForwardTargetsResponse; onClose?: () => void }) {
    const { theme, colors, tones } = useLook();
    const { height: windowHeight } = useWindowDimensions();
    const { limits } = targets;
    const paragraphs = React.useMemo(() => splitForwardExcerpts(request.fullText), [request.fullText]);
    const listed = React.useMemo(() => collectMessageForwardFiles(request.fullText, request.savedFiles), [request.fullText, request.savedFiles]);
    // A link alone says neither name nor size; the file's own record does.
    const [looked, setLooked] = React.useState<Record<string, { name: string; size: number }>>({});
    React.useEffect(() => {
        let gone = false;
        for (const file of listed.filter((item) => item.size === 0).slice(0, 12)) {
            getFileAsset(file.id).then(({ manifest }) => { if (!gone) setLooked((prev) => ({ ...prev, [file.id]: { name: manifest.name, size: manifest.size } })); }, () => {});
        }
        return () => { gone = true; };
    }, [listed]);
    const files = React.useMemo(() => listed.map((file) => ({ ...file, ...looked[file.id] })), [listed, looked]);

    const [recipients, setRecipients] = React.useState(() => reachableRecipients(request.initialRecipients ?? [], targets));
    const [mode, setMode] = React.useState<DingtalkForwardContentMode>(() => (request.initialMode === 'files_only' && listed.length === 0 ? 'full' : request.initialMode ?? 'full'));
    const [view, setView] = React.useState<'edit' | 'preview'>('edit');
    const [fullDraft, setFullDraft] = React.useState(request.fullText);
    const [excerpt, setExcerpt] = React.useState(request.initialExcerpt ?? '');
    const [picked, setPicked] = React.useState<ReadonlySet<string>>(() => new Set());
    const [listOpen, setListOpen] = React.useState(!request.initialExcerpt);
    const [fileIds, setFileIds] = React.useState<string[]>(() => request.initialFileIds?.filter((id) => listed.some((file) => file.id === id)).slice(0, limits.maxFiles)
        ?? (mode === 'excerpt' ? [] : filesWithinLimits(listed, limits)));
    const [note, setNote] = React.useState(request.initialNote ?? '');
    const [confirmedFor, setConfirmedFor] = React.useState('');
    const [progress, setProgress] = React.useState<ForwardProgress | null>(null);
    const [error, setError] = React.useState('');
    const [results, setResults] = React.useState<DingtalkForwardRecipientResult[] | null>(null);
    const tokens = React.useRef<UploadTokens>(new Map());
    const requestIds = React.useRef(new Map<string, string>());
    const textDelivered = React.useRef(new Set(request.initialTextDelivered));
    const receipts = useMessageDingtalkReceipts(request.sessionId, request.messageId, true);
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

    const markdown = mode === 'full' ? fullDraft : mode === 'excerpt' ? excerpt : '';
    const chosenFiles = files.filter((file) => fileIds.includes(file.id));
    const fileNames = chosenFiles.map((file) => file.name);
    const hints = React.useMemo(() => detectClientSensitiveHints(`${markdown}\n${note}`, fileNames), [markdown, note, fileNames.join('\n')]);
    // Agreeing covers what was shown at that moment: new findings or new recipients ask again.
    const confirmKey = `${hints.join('|')}#${recipients.map(recipientKey).sort().join('|')}`;
    const confirmed = hints.length === 0 || confirmedFor === confirmKey;
    const totalSize = chosenFiles.reduce((sum, file) => sum + file.size, 0);
    const oversized = chosenFiles.some((file) => file.size > limits.maxFileBytes);
    const totalTooLarge = totalSize > limits.maxTotalFileBytes;
    const tooLong = markdown.trim().length > FORWARD_MAX_CHARS;

    const blocked = recipients.length === 0 ? t('dingtalk.forward.needRecipient')
        : mode === 'files_only' && chosenFiles.length === 0 ? t('dingtalk.forward.needFile')
            : mode !== 'files_only' && !markdown.trim() ? t('dingtalk.forward.needContent')
                : tooLong ? t('dingtalk.forward.overLimit', { limit: FORWARD_MAX_CHARS.toLocaleString(getDateLocale()) })
                    : oversized || totalTooLarge ? t('dingtalk.forward.totalTooLarge', { limit: formatFileSize(limits.maxTotalFileBytes) })
                        : !confirmed ? t('dingtalk.forward.needConfirm') : '';

    const run = async (to: readonly ForwardRecipient[], previous: readonly DingtalkForwardRecipientResult[]) => {
        setError('');
        setProgress({ stage: 'sending' });
        try {
            const next = await runForward({
                sessionId: request.sessionId, messageId: request.messageId, mode, markdown, note, recipients: to, files: chosenFiles, maxFileBytes: limits.maxFileBytes,
                textDelivered: textDelivered.current, tokens: tokens.current, requestIds: requestIds.current, knownReceiptIds: new Set(receipts.map((r) => r.id)),
                onProgress: (step) => { if (mounted.current) setProgress(step); },
            });
            for (const r of next) if (r.textSent) textDelivered.current.add(recipientKey(r));
            const merged = mergeResults(previous, next);
            if (mounted.current) setResults(merged);
            // The dialog was closed while this ran; the outcome still has to reach the person.
            else showToast(resultTitle(merged), merged.some((r) => r.status === 'failed') ? 'error' : 'success');
        } catch (cause) {
            if (mounted.current) setError(forwardFailure(cause));
            else showToast(forwardFailure(cause), 'error');
        } finally {
            if (mounted.current) setProgress(null);
        }
    };

    if (progress) return (
        <Centered testID="dingtalk-forward-progress">
            <ActivityIndicator size="small" color={theme.colors.text} />
            <Text accessibilityLiveRegion="polite" style={message(theme.colors.text)}>
                {progress.stage === 'uploading' ? t('dingtalk.forward.uploading', { current: progress.current, total: progress.total }) : t('dingtalk.forward.sending')}
            </Text>
            <Hint>{t('dingtalk.forward.keepsSending')}</Hint>
        </Centered>
    );

    if (results) {
        const missed = results.filter((r) => r.status === 'failed');
        return (
            <>
                <ScrollView testID="dingtalk-forward-results" style={{ flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 20, paddingVertical: 16, gap: 8 }}>
                    <Label>{resultTitle(results)}</Label>
                    {error ? <MissionNotice tone="danger" icon="alert-circle-outline">{error}</MissionNotice> : null}
                    <ResultRows results={results} />
                </ScrollView>
                <Footer>
                    {missed.length > 0 ? <MissionButton testID="dingtalk-forward-retry-failed" label={t('dingtalk.forward.retryFailed')} icon="refresh" onPress={() => { void run(missed.map(toRecipient), results); }} /> : null}
                    <MissionButton testID="dingtalk-forward-done" kind="primary" label={t('dingtalk.forward.done')} onPress={() => onClose?.()} />
                </Footer>
            </>
        );
    }

    const changeMode = (next: DingtalkForwardContentMode) => {
        setMode(next);
        setView('edit');
        if (next === 'files_only' && fileIds.length === 0) setFileIds(filesWithinLimits(files, limits));
    };
    const editorHeight = Math.max(120, Math.min(200, Math.round(windowHeight * 0.22)));
    const filesFull = fileIds.length >= limits.maxFiles;

    return (
        <>
            <ScrollView style={[{ flexShrink: 1 }, uiStableGutter]} contentContainerStyle={{ paddingLeft: 20, paddingRight: 12, paddingVertical: 16, gap: 22 }} keyboardShouldPersistTaps="handled">
                <RecipientPicker targets={targets} selected={recipients} onChange={setRecipients} />

                <View style={{ gap: 10 }}>
                    <Label trailing={(
                        <Pressable
                            testID="dingtalk-forward-view"
                            interaction="control"
                            accessibilityRole="button"
                            hitSlop={6}
                            onPress={() => setView(view === 'edit' ? 'preview' : 'edit')}
                            style={{ flexDirection: 'row', alignItems: 'center', gap: 5, height: 26, paddingHorizontal: 8, marginRight: -8, borderRadius: uiRadius.control }}
                        >
                            <Ionicons name={view === 'edit' ? 'eye-outline' : 'create-outline'} size={14} color={colors.brandInk} />
                            <Text style={{ ...uiFont.caption, color: colors.brandInk, ...Typography.default('semiBold') }}>{view === 'edit' ? t('dingtalk.forward.preview') : t('dingtalk.forward.edit')}</Text>
                        </Pressable>
                    )}>{t('dingtalk.forward.content')}</Label>
                    <Segmented
                        testID="dingtalk-forward-mode"
                        label={t('dingtalk.forward.content')}
                        value={mode}
                        onChange={changeMode}
                        options={[
                            { value: 'full', label: t('dingtalk.forward.modeFull') },
                            { value: 'excerpt', label: t('dingtalk.forward.modeExcerpt') },
                            { value: 'files_only', label: t('dingtalk.forward.modeFiles'), disabled: files.length === 0 },
                        ]}
                    />
                    {view === 'preview' ? (
                        <ScrollView testID="dingtalk-forward-preview" style={{ maxHeight: 320, borderRadius: uiRadius.card, backgroundColor: colors.subtle }} contentContainerStyle={{ padding: 12 }}>
                            <View style={{ paddingHorizontal: 14, paddingVertical: 4, borderRadius: uiRadius.card, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface }}>
                                <MarkdownView markdown={buildForwardPreview({ senderName: targets.sender.displayName, department: targets.sender.department, note, mode, markdown, files: chosenFiles })} />
                            </View>
                        </ScrollView>
                    ) : mode === 'full' ? (
                        <Editor testID="dingtalk-forward-full" label={t('dingtalk.forward.modeFull')} height={editorHeight} value={fullDraft} onChange={setFullDraft} />
                    ) : mode === 'excerpt' ? (
                        <>
                            <Editor testID="dingtalk-forward-excerpt" label={t('dingtalk.forward.modeExcerpt')} placeholder={t('dingtalk.forward.excerptPlaceholder')} height={editorHeight - 20} value={excerpt} onChange={setExcerpt} />
                            {paragraphs.length > 0 ? (
                                <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: uiRadius.card, overflow: 'hidden' }}>
                                    <Pressable
                                        testID="dingtalk-forward-paragraphs-toggle"
                                        interaction="surface"
                                        dataSet={{ yulorHover: 'inset' }}
                                        accessibilityRole="button"
                                        accessibilityState={{ expanded: listOpen }}
                                        onPress={() => setListOpen(!listOpen)}
                                        style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 38, paddingHorizontal: 12 }}
                                    >
                                        <Text style={{ flex: 1, ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>{t('dingtalk.forward.paragraphs', { count: paragraphs.length })}</Text>
                                        <Ionicons name={listOpen ? 'chevron-up' : 'chevron-down'} size={14} color={colors.tertiary} />
                                    </Pressable>
                                    {listOpen ? (
                                        <ScrollView style={[{ maxHeight: 190, borderTopWidth: 1, borderTopColor: colors.border }, uiStableGutter]} contentContainerStyle={{ padding: 6 }}>
                                            {paragraphs.map((p) => (
                                                <PickRow key={p.id} testID={`dingtalk-forward-paragraph-${p.id}`} label={p.heading} on={picked.has(p.id)} onPress={() => {
                                                    const next = toggleParagraph(excerpt, paragraphs, picked, p.id);
                                                    setExcerpt(next.excerpt);
                                                    setPicked(next.picked);
                                                }}>
                                                    <Text numberOfLines={2} style={{ flex: 1, minWidth: 0, ...uiFont.caption, color: theme.colors.text, ...Typography.default() }}>{p.heading}</Text>
                                                </PickRow>
                                            ))}
                                        </ScrollView>
                                    ) : null}
                                </View>
                            ) : null}
                        </>
                    ) : null}
                    {tooLong ? <Hint tone="danger">{t('dingtalk.forward.overLimit', { limit: FORWARD_MAX_CHARS.toLocaleString(getDateLocale()) })}</Hint>
                        : markdown.length > FORWARD_COMFORTABLE_CHARS ? <Hint tone="warning" testID="dingtalk-forward-long">{t('dingtalk.forward.tooLong')}</Hint> : null}
                </View>

                {files.length > 0 ? (
                    <View testID="dingtalk-forward-files" style={{ gap: 8 }}>
                        <Label trailing={<Hint>{t('dingtalk.forward.selected', { current: fileIds.length, max: limits.maxFiles })}</Hint>}>{t('dingtalk.forward.files')}</Label>
                        <View style={{ borderWidth: 1, borderColor: colors.border, borderRadius: uiRadius.card, padding: 4 }}>
                            {files.map((file) => {
                                const on = fileIds.includes(file.id);
                                const heavy = file.size > limits.maxFileBytes;
                                const detail = heavy ? t('dingtalk.forward.fileTooLarge', { limit: formatFileSize(limits.maxFileBytes) }) : [formatFileSize(file.size), willBeZipped(file.name) ? 'zip' : ''].filter(Boolean).join(' · ');
                                return (
                                    <PickRow key={file.id} testID={`dingtalk-forward-file-${file.id}`} label={file.name} on={on} disabled={!on && (heavy || filesFull)}
                                        onPress={() => setFileIds(on ? fileIds.filter((id) => id !== file.id) : [...fileIds, file.id])}>
                                        <Ionicons name="document-outline" size={17} color={theme.colors.textSecondary} />
                                        <View style={{ flex: 1, minWidth: 0 }}>
                                            <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>{file.name}</Text>
                                            {detail ? <Text style={{ ...uiFont.caption, color: heavy ? tones.danger.fg : theme.colors.textSecondary, ...Typography.default() }}>{detail}</Text> : null}
                                        </View>
                                    </PickRow>
                                );
                            })}
                        </View>
                        {totalTooLarge ? <Hint tone="danger" testID="dingtalk-forward-total">{t('dingtalk.forward.totalTooLarge', { limit: formatFileSize(limits.maxTotalFileBytes) })}</Hint>
                            : filesFull && files.length > limits.maxFiles ? <Hint>{t('dingtalk.forward.filesMax', { max: limits.maxFiles })}</Hint> : null}
                        <Hint>{t('dingtalk.forward.filesHint')}</Hint>
                    </View>
                ) : null}

                <View style={{ gap: 8 }}>
                    <Label trailing={note.length > FORWARD_NOTE_MAX - 100 ? <Hint>{`${note.length}/${FORWARD_NOTE_MAX}`}</Hint> : null}>{t('dingtalk.forward.note')}</Label>
                    <Editor testID="dingtalk-forward-note" label={t('dingtalk.forward.note')} placeholder={t('dingtalk.forward.notePlaceholder')} height={62} maxLength={FORWARD_NOTE_MAX} value={note} onChange={setNote} />
                </View>

                {hints.length > 0 ? (
                    <View testID="dingtalk-forward-sensitive" style={{ gap: 8, padding: 12, borderRadius: uiRadius.card, borderWidth: 1, borderColor: tones.warning.border, backgroundColor: tones.warning.bg }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                            <Ionicons name="warning-outline" size={16} color={tones.warning.fg} />
                            <Text style={{ flex: 1, ...uiFont.bodySm, color: tones.warning.fg, ...Typography.default('semiBold') }}>{t('dingtalk.forward.sensitiveTitle')}</Text>
                        </View>
                        {hints.map((hint) => <Text key={hint} style={{ ...uiFont.caption, color: theme.colors.text, ...Typography.default() }}>{`· ${sensitiveHintLabel(hint)}`}</Text>)}
                        <Hint>{t('dingtalk.forward.sensitiveBody')}</Hint>
                        <MissionCheckbox testID="dingtalk-forward-confirm" checked={confirmed} label={t('dingtalk.forward.sensitiveConfirm')} onToggle={() => setConfirmedFor(confirmed ? '' : confirmKey)} />
                    </View>
                ) : null}
            </ScrollView>
            {error ? <View style={{ paddingHorizontal: 20, paddingBottom: 12 }}><MissionNotice testID="dingtalk-forward-error" tone="danger" icon="alert-circle-outline">{error}</MissionNotice></View> : null}
            <Footer hint={blocked ? <Hint testID="dingtalk-forward-blocked">{blocked}</Hint> : null}>
                <MissionButton testID="dingtalk-forward-cancel" kind="cancel" label={t('common.cancel')} onPress={() => onClose?.()} />
                <MissionButton testID="dingtalk-forward-send" kind="primary" icon="paper-plane-outline" label={t('dingtalk.forward.send')} disabled={Boolean(blocked)} onPress={() => { void run(recipients, []); }} />
            </Footer>
        </>
    );
}

/** Everything one reply was sent to, newest first. */
export function DingtalkReceiptsDialog({ sessionId, messageId, onRetry, onClose }: {
    sessionId: string;
    messageId: string;
    onRetry: (receipt: DingtalkForwardReceipt, receipts: readonly DingtalkForwardReceipt[]) => void;
    onClose?: () => void;
}) {
    const { theme, colors } = useLook();
    const receipts = useMessageDingtalkReceipts(sessionId, messageId, true);
    const modeName: Record<DingtalkForwardContentMode, string> = { full: t('dingtalk.forward.modeFull'), excerpt: t('dingtalk.forward.modeExcerpt'), files_only: t('dingtalk.forward.modeFiles') };
    return (
        <UtilityDialog title={t('dingtalk.forward.receiptTitle')} onClose={onClose} maxWidth={uiDialog.compactWidth} fitContent testID="dingtalk-receipts-dialog">
            <ScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingVertical: 16, gap: 18 }}>
                {receipts.map((receipt, index) => (
                    <View key={receipt.id} testID={`dingtalk-receipt-${receipt.id}`} style={{ gap: 6, ...(index > 0 ? { paddingTop: 16, borderTopWidth: 1, borderTopColor: colors.border } : {}) }}>
                        <Label trailing={openFailures(receipt, receipts).length > 0 ? (
                            <MissionButton testID={`dingtalk-receipt-retry-${receipt.id}`} icon="refresh" label={t('dingtalk.forward.retryFailed')} onPress={() => { onClose?.(); onRetry(receipt, receipts); }} />
                        ) : null}>
                            {`${new Date(receipt.sentAt).toLocaleString(getDateLocale(), { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false })} · ${modeName[receipt.contentMode]}`}
                        </Label>
                        <ResultRows results={receipt.recipients} />
                        {receipt.fileNames.map((name) => (
                            <View key={name} style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                                <Ionicons name="document-outline" size={14} color={theme.colors.textSecondary} />
                                <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{name}</Text>
                            </View>
                        ))}
                        {receipt.note ? <Text style={{ ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() }}>{`${t('dingtalk.forward.note')}: ${receipt.note}`}</Text> : null}
                    </View>
                ))}
            </ScrollView>
        </UtilityDialog>
    );
}
