import * as React from 'react';
import { ActivityIndicator, Platform, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import { uiFont, uiHeight, uiRadius, uiSpace, uiTones } from '@/components/ui/tokens';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import {
    fetchAdminMarketplaceAudienceOptions,
    type MarketplaceAudience,
    type MarketplaceAudienceOptionsResponse,
} from '@/sync/apiMarketplace';
import { lmcColors } from '../lmcColors';
import { FloatingBlurShell } from './MarketplaceDialogShell';
import {
    AUDIENCE_LIMITS,
    buildDepartmentTreeRows,
    computeAudienceMatchedMembers,
    filterAudienceMembers,
    filterDepartmentRows,
    normalizeMarketplaceAudience,
    toggleAudienceDepartment,
    toggleAudienceMember,
} from './marketplaceAudience';

export type AudienceOptionsState =
    | { status: 'idle' | 'loading' | 'unsupported' | 'error'; data: null }
    | { status: 'ready'; data: MarketplaceAudienceOptionsResponse };

const IDLE: AudienceOptionsState = { status: 'idle', data: null };

/** The pickable departments and members, asked for on first use and then kept for this account. */
export function useMarketplaceAudienceOptions(accountScope: string): { options: AudienceOptionsState; load: () => void } {
    const [entry, setEntry] = React.useState<{ scope: string; state: AudienceOptionsState }>({ scope: accountScope, state: IDLE });
    const latest = React.useRef({ scope: accountScope, state: IDLE });
    if (latest.current.scope !== accountScope) latest.current = { scope: accountScope, state: IDLE };
    const mounted = React.useRef(true);
    React.useEffect(() => {
        mounted.current = true;
        return () => { mounted.current = false; };
    }, []);
    const load = React.useCallback(() => {
        const { scope, state } = latest.current;
        if (state.status === 'loading' || state.status === 'ready') return;
        const settle = (next: AudienceOptionsState) => {
            // The answer belongs to the account that asked.
            if (!mounted.current || latest.current.scope !== scope) return;
            latest.current = { scope, state: next };
            setEntry({ scope, state: next });
        };
        settle({ status: 'loading', data: null });
        fetchAdminMarketplaceAudienceOptions().then(
            (data) => settle({ status: 'ready', data: { departments: data?.departments ?? [], members: data?.members ?? [] } }),
            (error) => {
                const status = (error as { status?: number } | null)?.status;
                settle({ status: status === 404 || status === 405 || status === 501 ? 'unsupported' : 'error', data: null });
            },
        );
    }, []);
    return { options: entry.scope === accountScope ? entry.state : IDLE, load };
}

/** Long lists stay quick: past this many, searching is faster than scrolling anyway. */
const MEMBER_ROWS = 60;

function AudienceNotice({ text, warn = false, testID, action }: { text: string; warn?: boolean; testID: string; action?: React.ReactNode }) {
    const { theme } = useUnistyles();
    const tone = uiTones(theme)[warn ? 'warning' : 'neutral'];
    return (
        <View testID={testID} style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, paddingHorizontal: 10, paddingVertical: uiSpace.sm, borderRadius: uiRadius.control, borderWidth: 1, borderColor: tone.border, backgroundColor: tone.bg }}>
            <Ionicons name={warn ? 'warning-outline' : 'people-outline'} size={15} color={tone.fg} />
            <Text style={{ flex: 1, minWidth: 0, ...uiFont.caption, color: tone.fg, ...Typography.default('semiBold') }}>{text}</Text>
            {action}
        </View>
    );
}

/**
 * Chooses who an item applies to. It only edits a draft: `onSave` decides whether that is stored at
 * once (an existing item) or kept in a form (a new one). A rejected save stays open with its reason.
 */
export function MarketplaceAudienceModal({ visible, itemName, audience, options, onLoadOptions, onClose, onSave }: {
    visible: boolean;
    itemName?: string;
    audience?: MarketplaceAudience;
    options: AudienceOptionsState;
    onLoadOptions: () => void;
    onClose: () => void;
    onSave: (audience: MarketplaceAudience) => Promise<void> | void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const [draft, setDraft] = React.useState<MarketplaceAudience>(() => normalizeMarketplaceAudience(audience));
    const [query, setQuery] = React.useState('');
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const latestAudience = React.useRef(audience);
    latestAudience.current = audience;

    // Each opening starts from what is stored; a refresh behind the open dialog leaves the draft alone.
    React.useEffect(() => {
        if (!visible) return;
        setDraft(normalizeMarketplaceAudience(latestAudience.current));
        setQuery('');
        setSaving(false);
        setError(null);
        onLoadOptions();
    }, [visible, onLoadOptions]);

    const departments = options.data?.departments;
    const members = options.data?.members;
    const rows = React.useMemo(() => buildDepartmentTreeRows(departments ?? []), [departments]);
    const shownRows = React.useMemo(() => filterDepartmentRows(rows, query), [rows, query]);
    const memberById = React.useMemo(() => new Map((members ?? []).map((member) => [member.id, member])), [members]);
    const shownMembers = React.useMemo(() => filterAudienceMembers((members ?? []).filter((member) => member.enabled), query), [members, query]);
    const matched = React.useMemo(() => computeAudienceMatchedMembers(draft, members ?? []).length, [draft, members]);

    if (!visible) return null;

    const targeted = draft.mode === 'targeted';
    const ready = options.status === 'ready';
    const nothingChosen = draft.deptIds.length === 0 && draft.accountIds.length === 0;
    const overLimit = draft.deptIds.length > AUDIENCE_LIMITS.deptIds
        || draft.accountIds.length > AUDIENCE_LIMITS.accountIds
        || draft.excludeAccountIds.length > AUDIENCE_LIMITS.excludeAccountIds;
    const canSave = !saving && (targeted ? ready && !overLimit : options.status !== 'unsupported');
    const chosenDepts = new Set(draft.deptIds);
    // Departments that left the directory still count on the server until someone removes them here.
    const goneDepts = ready ? draft.deptIds.filter((id) => !rows.some((row) => row.dept.deptId === id)) : [];

    const save = async () => {
        if (!canSave) return;
        setSaving(true);
        setError(null);
        try {
            await onSave(normalizeMarketplaceAudience(draft));
        } catch (cause) {
            setError(cause instanceof Error && cause.message ? cause.message : (zh ? '保存失败，请重试' : 'Could not save. Try again.'));
        } finally {
            setSaving(false);
        }
    };

    const heading = { ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') };
    const secondary = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };
    const box = { borderRadius: uiRadius.control, borderWidth: 1, borderColor: theme.colors.divider };

    const chips = (list: 'accountIds' | 'excludeAccountIds', label: string) => draft[list].length === 0 ? null : (
        <View testID={`marketplace-audience-chips-${list}`} style={{ gap: 6 }}>
            <Text style={secondary}>{label}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {draft[list].map((id) => {
                    const name = memberById.get(id)?.displayName ?? id;
                    return <RemovableChip key={id} testID={`marketplace-audience-chip-${id}`} label={name} danger={list === 'excludeAccountIds'} removeLabel={zh ? `移除 ${name}` : `Remove ${name}`} onRemove={() => setDraft((current) => toggleAudienceMember(current, id, list))} />;
                })}
            </View>
        </View>
    );

    return (
        <FloatingBlurShell
            visible
            title={zh ? '生效人群' : 'Audience'}
            subtitle={itemName}
            onClose={onClose}
            maxWidth={560}
            testID="marketplace-audience-modal"
            footer={(
                <>
                    {targeted && ready ? (
                        <AudienceNotice
                            testID="marketplace-audience-preview"
                            warn={matched === 0 || overLimit}
                            text={overLimit
                                ? (zh ? `最多可选 ${AUDIENCE_LIMITS.deptIds} 个部门、${AUDIENCE_LIMITS.accountIds} 位指定成员和 ${AUDIENCE_LIMITS.excludeAccountIds} 位排除成员` : `At most ${AUDIENCE_LIMITS.deptIds} departments, ${AUDIENCE_LIMITS.accountIds} added and ${AUDIENCE_LIMITS.excludeAccountIds} excluded members`)
                                : nothingChosen
                                    ? (zh ? '未选择任何部门或成员，当前不会对任何人自动生效' : 'No department or member chosen, so this applies to nobody')
                                    : matched === 0
                                        ? (zh ? '所选范围没有命中任何成员，当前不会对任何人自动生效' : 'Nobody is in the chosen scope, so this applies to nobody')
                                        : (zh ? `预计命中 ${matched} 位成员` : `Matches ${matched} ${matched === 1 ? 'member' : 'members'}`)}
                        />
                    ) : null}
                    {error ? <Text testID="marketplace-audience-error" style={{ ...uiFont.caption, color: uiTones(theme).danger.fg }}>{error}</Text> : null}
                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: uiSpace.sm }}>
                        <Pressable testID="marketplace-audience-cancel" accessibilityRole="button" onPress={onClose} style={{ height: uiHeight.md, paddingHorizontal: uiSpace.lg, borderRadius: uiRadius.control, borderWidth: 1, borderColor: theme.colors.divider, alignItems: 'center', justifyContent: 'center' }}>
                            <Text style={{ ...uiFont.bodySm, color: theme.colors.text }}>{zh ? '取消' : 'Cancel'}</Text>
                        </Pressable>
                        <Pressable
                            testID="marketplace-audience-save"
                            accessibilityRole="button"
                            accessibilityState={{ disabled: !canSave, busy: saving }}
                            disabled={!canSave}
                            onPress={() => void save()}
                            style={({ pressed }) => ({ minWidth: 72, height: uiHeight.md, paddingHorizontal: uiSpace.lg, borderRadius: uiRadius.control, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brand, opacity: !canSave ? 0.45 : pressed ? 0.85 : 1 })}
                        >
                            {saving
                                ? <ActivityIndicator size="small" color={colors.onBrand} />
                                : <Text style={{ ...uiFont.bodySm, color: colors.onBrand, ...Typography.default('semiBold') }}>{zh ? '保存' : 'Save'}</Text>}
                        </Pressable>
                    </View>
                </>
            )}
        >
            <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: 3, padding: 3, borderRadius: uiRadius.control + 3, backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : '#F1F5F9' }}>
                {(['all', 'targeted'] as const).map((mode) => {
                    const active = draft.mode === mode;
                    return (
                        <Pressable
                            key={mode}
                            testID={`marketplace-audience-mode-${mode}`}
                            interaction="none"
                            accessibilityRole="radio"
                            accessibilityState={{ checked: active }}
                            onPress={() => setDraft((current) => ({ ...current, mode }))}
                            style={{ flex: 1, minWidth: 0, minHeight: uiHeight.md, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center', borderRadius: uiRadius.control, backgroundColor: active ? (theme.dark ? 'rgba(255,255,255,0.14)' : theme.colors.surface) : 'transparent' }}
                        >
                            <StableTabLabel
                                label={mode === 'all' ? (zh ? '全员生效' : 'Everyone') : (zh ? '按部门与成员定向' : 'Departments & members')}
                                active={active}
                                color={active ? theme.colors.text : theme.colors.textSecondary}
                                style={uiFont.bodySm}
                            />
                        </Pressable>
                    );
                })}
            </View>

            {options.status === 'unsupported' ? (
                <AudienceNotice testID="marketplace-audience-unsupported" text={zh ? '当前服务端版本还不支持按人群定向，升级服务端后即可使用。目前仍对全员生效。' : 'This server does not support audiences yet. Items apply to everyone until it is upgraded.'} />
            ) : !targeted ? (
                <Text style={secondary}>{zh ? '策略对全部成员生效，包括以后加入的成员。' : 'The policy applies to every member, including those who join later.'}</Text>
            ) : options.status === 'error' ? (
                <AudienceNotice
                    testID="marketplace-audience-load-error"
                    warn
                    text={zh ? '没能读取部门与成员' : 'Could not load departments and members'}
                    action={(
                        <Pressable testID="marketplace-audience-retry" accessibilityRole="button" onPress={onLoadOptions} style={{ borderRadius: uiRadius.tag, paddingHorizontal: uiSpace.sm, paddingVertical: 2 }}>
                            <Text style={{ ...uiFont.caption, color: colors.brandInk, ...Typography.default('semiBold') }}>{zh ? '重试' : 'Retry'}</Text>
                        </Pressable>
                    )}
                />
            ) : !ready ? (
                <View testID="marketplace-audience-loading" style={{ paddingVertical: uiSpace.xl, alignItems: 'center' }}><ActivityIndicator color={colors.brandInk} /></View>
            ) : (
                <>
                    <View style={{ ...box, flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, height: uiHeight.md + 4, paddingHorizontal: 10 }}>
                        <Ionicons name="search" size={14} color={theme.colors.textSecondary} />
                        <TextInput
                            testID="marketplace-audience-search"
                            value={query}
                            onChangeText={setQuery}
                            placeholder={zh ? '搜索部门或成员' : 'Search departments or members'}
                            placeholderTextColor={theme.colors.textSecondary}
                            autoCapitalize="none"
                            autoCorrect={false}
                            style={{ flex: 1, minWidth: 0, fontSize: uiFont.bodySm.fontSize, color: theme.colors.text, ...Typography.default(), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) }}
                        />
                    </View>

                    <View style={{ gap: 6 }}>
                        <Text style={heading}>{zh ? '部门' : 'Departments'}</Text>
                        {rows.length > 0 ? <Text style={secondary}>{zh ? '选中上级部门自动包含全部子部门' : 'Choosing a department includes everything below it'}</Text> : null}
                        {goneDepts.length > 0 ? (
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {goneDepts.map((id) => <RemovableChip key={id} testID={`marketplace-audience-gone-${id}`} label={zh ? `已失效部门 ${id}` : `Missing department ${id}`} danger removeLabel={zh ? `移除部门 ${id}` : `Remove department ${id}`} onRemove={() => setDraft((current) => ({ ...current, deptIds: current.deptIds.filter((other) => other !== id) }))} />)}
                            </View>
                        ) : null}
                        {rows.length === 0 ? (
                            <Text testID="marketplace-audience-no-departments" style={{ ...secondary, ...box, padding: uiSpace.md }}>{zh ? '还没有同步通讯录部门，可以先在下方直接指定成员。' : 'No directory departments are synced yet. You can still add members below.'}</Text>
                        ) : shownRows.length === 0 ? (
                            <Text style={secondary}>{zh ? '没有匹配的部门' : 'No matching departments'}</Text>
                        ) : (
                            <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ ...box, maxHeight: 232, flexGrow: 0 }} contentContainerStyle={{ padding: 4 }}>
                                {shownRows.map((row) => {
                                    const inherited = row.ancestorIds.some((id) => chosenDepts.has(id));
                                    const checked = inherited || chosenDepts.has(row.dept.deptId);
                                    return (
                                        <Pressable
                                            key={row.key}
                                            testID={`marketplace-audience-dept-${row.dept.deptId}`}
                                            accessibilityRole="checkbox"
                                            accessibilityLabel={row.dept.name}
                                            accessibilityState={{ checked, disabled: inherited }}
                                            aria-checked={checked}
                                            disabled={inherited}
                                            onPress={() => setDraft((current) => toggleAudienceDepartment(current, row, rows))}
                                            style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, minHeight: 34, paddingLeft: 8 + Math.min(row.depth, 6) * 18, paddingRight: 8, borderRadius: uiRadius.tag, opacity: inherited ? 0.6 : 1 }}
                                        >
                                            <Ionicons name={checked ? 'checkbox' : 'square-outline'} size={17} color={checked ? colors.brandInk : theme.colors.textSecondary} />
                                            <Text numberOfLines={1} style={{ flex: 1, minWidth: 0, ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>{row.dept.name}</Text>
                                            <View style={{ flexShrink: 0, paddingHorizontal: 7, borderRadius: uiRadius.pill, backgroundColor: theme.dark ? 'rgba(255,255,255,0.08)' : '#F1F5F9' }}>
                                                <Text style={{ ...uiFont.micro, color: theme.colors.textSecondary }}>{zh ? `${row.dept.memberCount} 人` : String(row.dept.memberCount)}</Text>
                                            </View>
                                        </Pressable>
                                    );
                                })}
                            </ScrollView>
                        )}
                    </View>

                    <View style={{ gap: uiSpace.sm }}>
                        <Text style={heading}>{zh ? '成员' : 'Members'}</Text>
                        {chips('accountIds', zh ? '额外指定成员' : 'Added members')}
                        {chips('excludeAccountIds', zh ? '排除成员' : 'Excluded members')}
                        {shownMembers.length === 0 ? <Text style={secondary}>{zh ? '没有匹配的成员' : 'No matching members'}</Text> : (
                            <ScrollView nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ ...box, maxHeight: 248, flexGrow: 0 }} contentContainerStyle={{ padding: 4 }}>
                                {shownMembers.slice(0, MEMBER_ROWS).map((member) => (
                                    <View key={member.id} testID={`marketplace-audience-member-${member.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.sm, minHeight: 42, paddingHorizontal: 8 }}>
                                        <View style={{ flex: 1, minWidth: 0 }}>
                                            <Text numberOfLines={1} style={{ ...uiFont.bodySm, color: theme.colors.text, ...Typography.default() }}>{member.displayName}</Text>
                                            {member.deptPath || member.username ? <Text numberOfLines={1} style={{ ...uiFont.micro, color: theme.colors.textSecondary }}>{member.deptPath || member.username}</Text> : null}
                                        </View>
                                        {(['accountIds', 'excludeAccountIds'] as const).map((list) => {
                                            const active = draft[list].includes(member.id);
                                            const tone = uiTones(theme).danger;
                                            const label = list === 'accountIds' ? (zh ? '指定' : 'Add') : (zh ? '排除' : 'Exclude');
                                            return (
                                                <Pressable
                                                    key={list}
                                                    testID={`marketplace-audience-${list === 'accountIds' ? 'include' : 'exclude'}-${member.id}`}
                                                    accessibilityRole="checkbox"
                                                    accessibilityLabel={`${label} ${member.displayName}`}
                                                    accessibilityState={{ checked: active }}
                                                    aria-checked={active}
                                                    onPress={() => setDraft((current) => toggleAudienceMember(current, member.id, list))}
                                                    style={{
                                                        flexShrink: 0, height: uiHeight.sm, paddingHorizontal: 10, borderRadius: uiRadius.tag, borderWidth: 1, alignItems: 'center', justifyContent: 'center',
                                                        borderColor: active ? (list === 'accountIds' ? colors.brandInk : tone.border) : theme.colors.divider,
                                                        backgroundColor: active ? (list === 'accountIds' ? colors.brandSoft : tone.bg) : 'transparent',
                                                    }}
                                                >
                                                    <Text style={{ ...uiFont.caption, color: active ? (list === 'accountIds' ? colors.brandInk : tone.fg) : theme.colors.textSecondary }}>{label}</Text>
                                                </Pressable>
                                            );
                                        })}
                                    </View>
                                ))}
                            </ScrollView>
                        )}
                        {shownMembers.length > MEMBER_ROWS ? <Text style={secondary}>{zh ? `还有 ${shownMembers.length - MEMBER_ROWS} 位成员，搜索姓名可快速找到` : `${shownMembers.length - MEMBER_ROWS} more. Search to find someone quickly.`}</Text> : null}
                    </View>
                </>
            )}
        </FloatingBlurShell>
    );
}

function RemovableChip({ label, removeLabel, danger, onRemove, testID }: { label: string; removeLabel: string; danger?: boolean; onRemove: () => void; testID: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const tone = uiTones(theme).danger;
    const ink = danger ? tone.fg : colors.brandInk;
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={removeLabel} onPress={onRemove} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, maxWidth: '100%', height: uiHeight.xs, paddingLeft: 9, paddingRight: 6, borderRadius: uiRadius.pill, backgroundColor: danger ? tone.bg : colors.brandSoft }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, minWidth: 0, ...uiFont.caption, color: ink }}>{label}</Text>
            <Ionicons name="close" size={13} color={ink} />
        </Pressable>
    );
}
