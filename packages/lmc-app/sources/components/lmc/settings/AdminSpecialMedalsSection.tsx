import * as React from 'react';
import { Platform, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { uiSettingsFont, uiSpace } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import {
    adminCreateSpecialMedal,
    ADMIN_POINTS_GRANT_MAX_AMOUNT,
    adminDeleteSpecialMedal,
    adminGrantHonorPoints,
    adminGrantSpecialMedal,
    adminListSpecialMedals,
    adminRevokeSpecialMedal,
    adminUpdateSpecialMedal,
    SPECIAL_MEDAL_CATEGORIES,
    SPECIAL_MEDAL_ICONS,
    SPECIAL_MEDAL_STYLES,
    type AdminHonorMemberOption,
    type AdminSpecialMedalItem,
    type AdminSpecialMedalsResponse,
    type CommunityFeaturesConfig,
    type CreateSpecialMedalInput,
    type HonorFrameId,
} from '@/sync/apiHonors';
import { refreshHonorDirectory, refreshMyHonors, saveAdminCommunityConfig, useHonorDirectory } from '@/sync/useMemberHonors';
import { honorBadgeInk } from '../honors/HonorBadgePill';
import { honorCopy, honorZh, type HonorCopy } from '../honors/honorCopy';
import { parsePoints, pointsText, wasRefused } from '../honors/PointsTransfer';
import { showToast } from '../Toast';
import { SettingsBadge, SettingsButton, SettingsCard, useSettingsTokens } from './settingsPrimitives';

const SWITCHES: Array<{ key: keyof CommunityFeaturesConfig; label: (copy: HonorCopy, zh: boolean) => string }> = [
    { key: 'leaderboardEnabled', label: (copy) => copy.switchLeaderboard },
    { key: 'excludeAdminsFromLeaderboard', label: (_copy, zh) => (zh ? '管理员不参与天梯榜' : 'Exclude admins from leaderboard') },
    { key: 'honorsEnabled', label: (copy) => copy.switchHonors },
    { key: 'pointsShopEnabled', label: (copy) => copy.switchShop },
    { key: 'holidayFramesEnabled', label: (copy) => copy.switchHoliday },
    { key: 'feedbackBoardEnabled', label: (copy) => copy.switchFeedback },
    { key: 'marketplaceCommentsEnabled', label: (copy) => copy.switchMarketplaceComments },
    { key: 'communityPlazaEnabled', label: (copy) => copy.switchPlaza },
    { key: 'memberWeeklyQuotaEnabled', label: (copy) => copy.switchMemberWeeklyQuota },
];

const allSwitches = (on: boolean): CommunityFeaturesConfig => ({
    leaderboardEnabled: on,
    excludeAdminsFromLeaderboard: true,
    honorsEnabled: on,
    pointsShopEnabled: on,
    holidayFramesEnabled: on,
    feedbackBoardEnabled: on,
    marketplaceCommentsEnabled: on,
    communityPlazaEnabled: on,
    memberWeeklyQuotaEnabled: on,
});

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

/** Admin only: community feature switches, then `children`, then the special / anniversary medal console. */
export function AdminSpecialMedalsSection({ children }: { children?: React.ReactNode }) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const zh = honorZh();
    const copy = honorCopy(zh);
    const { communityConfig } = useHonorDirectory();
    const [data, setData] = React.useState<AdminSpecialMedalsResponse | null>(null);
    const [error, setError] = React.useState<string | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [editing, setEditing] = React.useState<AdminSpecialMedalItem | 'new' | null>(null);

    const load = React.useCallback(async () => {
        try {
            setData(await adminListSpecialMedals());
        } catch (cause) {
            setError(cause instanceof Error && cause.message ? cause.message : honorCopy().failed);
        }
    }, []);
    React.useEffect(() => { void load(); }, [load]);

    const run: Run = React.useCallback(async (action) => {
        setBusy(true);
        setError(null);
        try {
            await action();
            await load();
            void refreshHonorDirectory(true);
            void refreshMyHonors();
            return true;
        } catch (cause) {
            setError(cause instanceof Error && cause.message ? cause.message : honorCopy().failed);
            return false;
        } finally {
            setBusy(false);
        }
    }, [load]);

    return (
        <View testID="community-admin" style={{ gap: uiSpace.lg }}>
            {error ? <Text testID="community-admin-error" style={{ ...uiSettingsFont.body, color: tokens.tones.danger.fg, ...Typography.default() }}>{error}</Text> : null}
            <SettingsCard testID="community-switches">
                <Text accessibilityRole="header" style={{ ...uiSettingsFont.item, color: colors.text, ...Typography.default('semiBold') }}>{copy.switches}</Text>
                <Text style={{ ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() }}>{copy.switchesHint}</Text>
                {SWITCHES.map(({ key, label }) => (
                    <View key={key} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 36 }}>
                        <Text style={{ ...uiSettingsFont.body, color: colors.text, flex: 1, ...Typography.default() }}>{label(copy, zh)}</Text>
                        <Switch
                            testID={`community-switch-${key}`}
                            accessibilityLabel={label(copy, zh)}
                            value={Boolean(communityConfig[key])}
                            disabled={busy}
                            onValueChange={(value) => { void run(() => saveAdminCommunityConfig({ [key]: value })); }}
                        />
                    </View>
                ))}
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    <SettingsButton testID="community-enable-all" size="sm" label={copy.enableAll} disabled={busy} onPress={() => { void run(() => saveAdminCommunityConfig(allSwitches(true))); }} />
                    <SettingsButton testID="community-minimal" size="sm" label={copy.minimal} disabled={busy} onPress={() => { void run(() => saveAdminCommunityConfig(allSwitches(false))); }} />
                </View>
            </SettingsCard>

            {data ? <PointsGrantCard members={data.members} locked={busy} copy={copy} /> : null}

            {children}

            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <Text accessibilityRole="header" style={{ ...uiSettingsFont.item, color: colors.text, flex: 1, ...Typography.default('semiBold') }}>{copy.medalConsole}</Text>
                <SettingsButton testID="community-new-medal" size="sm" icon="add" label={copy.newMedal} disabled={busy} onPress={() => setEditing('new')} />
            </View>
            {editing === 'new' && data ? (
                <MedalForm data={data} busy={busy} run={run} copy={copy} zh={zh} onClose={() => setEditing(null)} />
            ) : null}
            {data?.medals.map((medal) => (
                editing !== 'new' && editing?.id === medal.id ? (
                    <MedalForm key={medal.id} medal={medal} data={data} busy={busy} run={run} copy={copy} zh={zh} onClose={() => setEditing(null)} />
                ) : (
                    <MedalCard key={medal.id} medal={medal} members={data.members} busy={busy} run={run} copy={copy} zh={zh} onEdit={() => setEditing(medal)} />
                )
            ))}
        </View>
    );
}

const GRANT_PRESETS = [500, 1000, 2000] as const;

/** Gives spendable points to the whole team or to a few people. The last step names how many and how much. */
function PointsGrantCard({ members, locked, copy }: { members: readonly AdminHonorMemberOption[]; locked: boolean; copy: HonorCopy }) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const [all, setAll] = React.useState(true);
    const [picked, setPicked] = React.useState<readonly string[]>([]);
    const [query, setQuery] = React.useState('');
    const [amountText, setAmountText] = React.useState('');
    const [note, setNote] = React.useState('');
    const [confirming, setConfirming] = React.useState(false);
    const [sending, setSending] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const meta = { ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() };
    const busy = locked || sending;

    const needle = query.trim().toLowerCase();
    const shown = needle ? members.filter((member) => `${member.displayName} ${member.department ?? ''}`.toLowerCase().includes(needle)) : members;
    // Someone who left the team since being picked is neither counted nor sent.
    const chosen = members.filter((member) => picked.includes(member.id)).map((member) => member.id);
    const count = all ? members.length : chosen.length;
    const amount = parsePoints(amountText);
    const ready = count > 0 && amount >= 1 && amount <= ADMIN_POINTS_GRANT_MAX_AMOUNT;
    // Any change to who or how much asks again.
    React.useEffect(() => { setConfirming(false); }, [all, picked, amountText, members]);

    const grant = async () => {
        if (busy || !ready) return;
        if (!confirming) { setConfirming(true); return; }
        setSending(true);
        setError(null);
        try {
            const result = await adminGrantHonorPoints({ ...(all ? { grantAllActive: true } : { accountIds: chosen }), amount, ...(note.trim() ? { note: note.trim() } : {}) });
            showToast(copy.grantDone(result.grantedCount, result.totalGranted), 'success');
            setAmountText('');
            setNote('');
            setPicked([]);
        } catch (cause) {
            setError(wasRefused(cause) && cause instanceof Error && cause.message ? cause.message : copy.grantUnsure);
        } finally {
            void refreshMyHonors();
            setConfirming(false);
            setSending(false);
        }
    };

    return (
        <SettingsCard testID="community-points-grant">
            <Text accessibilityRole="header" style={{ ...uiSettingsFont.item, color: colors.text, ...Typography.default('semiBold') }}>{copy.grantPoints}</Text>
            <Text style={meta}>{copy.grantPointsHint}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <Option testID="community-points-grant-all" label={copy.grantAll(members.length)} selected={all} onPress={() => setAll(true)} />
                <Option testID="community-points-grant-some" label={copy.grantSome} selected={!all} onPress={() => setAll(false)} />
            </View>
            {!all ? (
                <View style={{ gap: 8 }}>
                    <Input testID="community-points-grant-search" placeholder={copy.searchMembers} value={query} onChangeText={setQuery} />
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        <Text testID="community-points-grant-picked" style={meta}>{copy.grantPicked(chosen.length)}</Text>
                        <SettingsButton testID="community-points-grant-select-shown" size="sm" variant="ghost" label={copy.grantSelectShown} disabled={busy || shown.length === 0} onPress={() => setPicked((ids) => [...new Set([...ids, ...shown.map((member) => member.id)])])} />
                        <SettingsButton testID="community-points-grant-clear" size="sm" variant="ghost" label={copy.grantClear} disabled={busy || chosen.length === 0} onPress={() => setPicked([])} />
                    </View>
                    <ScrollView testID="community-points-grant-members" nestedScrollEnabled style={{ maxHeight: 200, borderRadius: tokens.radius.control, borderWidth: 1, borderColor: tokens.border }} contentContainerStyle={{ padding: 4 }}>
                        {shown.map((member) => {
                            const selected = picked.includes(member.id);
                            return (
                                <Pressable
                                    key={member.id}
                                    testID={`community-points-grant-member-${member.id}`}
                                    accessibilityRole="checkbox"
                                    accessibilityState={{ checked: selected, disabled: busy }}
                                    accessibilityLabel={[member.displayName, member.department].filter(Boolean).join(' · ')}
                                    disabled={busy}
                                    onPress={() => setPicked((ids) => (selected ? ids.filter((id) => id !== member.id) : [...ids, member.id]))}
                                    style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 36, paddingHorizontal: 8, borderRadius: 8 }}
                                >
                                    <Ionicons name={selected ? 'checkbox' : 'square-outline'} size={16} color={selected ? tokens.tones.accent.fg : colors.textSecondary} />
                                    <Text numberOfLines={1} style={{ ...uiSettingsFont.body, color: colors.text, flexShrink: 1, ...Typography.default() }}>{member.displayName}</Text>
                                    <Text numberOfLines={1} style={{ ...meta, flex: 1, minWidth: 0 }}>{member.department ?? ''}</Text>
                                </Pressable>
                            );
                        })}
                        {shown.length === 0 ? <Text style={{ ...meta, padding: 8 }}>{copy.noMembers}</Text> : null}
                    </ScrollView>
                </View>
            ) : null}
            <Field label={copy.grantAmount}>
                <Input testID="community-points-grant-amount" numeric placeholder={copy.giftAmountRange(1, ADMIN_POINTS_GRANT_MAX_AMOUNT)} label={copy.grantAmount} value={amountText} editable={!busy} onChangeText={(value) => setAmountText(pointsText(value, 6))} />
                {GRANT_PRESETS.map((value) => <Option key={value} testID={`community-points-grant-preset-${value}`} label={String(value)} selected={amount === value} onPress={() => { if (!busy) setAmountText(String(value)); }} />)}
            </Field>
            {amount > ADMIN_POINTS_GRANT_MAX_AMOUNT ? <Text testID="community-points-grant-problem" accessibilityRole="alert" style={{ ...meta, color: tokens.tones.danger.fg }}>{copy.giftAmountRange(1, ADMIN_POINTS_GRANT_MAX_AMOUNT)}</Text> : null}
            <Input testID="community-points-grant-note" placeholder={copy.grantReason} value={note} maxLength={120} editable={!busy} onChangeText={(value) => setNote(value.slice(0, 120))} />
            {error ? <Text testID="community-points-grant-error" accessibilityRole="alert" style={{ ...meta, color: tokens.tones.danger.fg }}>{error}</Text> : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <SettingsButton testID="community-points-grant-submit" size="sm" variant="primary" label={confirming ? copy.grantConfirm(count, count * amount) : copy.grantSubmit} loading={sending} disabled={!ready || busy} onPress={() => { void grant(); }} />
                {confirming && !sending ? <SettingsButton testID="community-points-grant-cancel" size="sm" variant="ghost" label={copy.cancel} onPress={() => setConfirming(false)} /> : null}
            </View>
        </SettingsCard>
    );
}

export function Input({ testID, placeholder, label = placeholder, value, onChangeText, editable = true, maxLength, numeric = false }: {
    testID: string;
    placeholder: string;
    /** Spoken name, when a visible label already says it and the box starts empty. */
    label?: string;
    value: string;
    onChangeText: (value: string) => void;
    editable?: boolean;
    maxLength?: number;
    numeric?: boolean;
}) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    return (
        <TextInput
            testID={testID}
            accessibilityLabel={label}
            placeholder={placeholder}
            placeholderTextColor={colors.textSecondary}
            value={value}
            onChangeText={onChangeText}
            editable={editable}
            maxLength={maxLength}
            inputMode={numeric ? 'numeric' : undefined}
            autoCapitalize="none"
            style={{
                minHeight: 36,
                minWidth: 0,
                paddingHorizontal: 10,
                borderRadius: tokens.radius.control,
                borderWidth: 1,
                borderColor: tokens.border,
                backgroundColor: tokens.inputBg,
                color: colors.text,
                opacity: editable ? 1 : 0.6,
                ...uiSettingsFont.body,
                ...Typography.default(),
                ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}),
            }}
        />
    );
}

export function Option({ testID, label, selected, onPress, children }: { testID: string; label: string; selected: boolean; onPress: () => void; children?: React.ReactNode }) {
    const tokens = useSettingsTokens();
    return (
        <Pressable
            testID={testID}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected }}
            accessibilityLabel={label}
            onPress={onPress}
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                minHeight: 32,
                minWidth: 32,
                paddingHorizontal: 8,
                borderRadius: tokens.radius.control,
                borderWidth: 1,
                borderColor: selected ? tokens.accent : tokens.border,
                backgroundColor: selected ? tokens.tones.accent.bg : tokens.cardElevatedBg,
            }}
        >
            {children ?? <Text style={{ ...uiSettingsFont.meta, color: tokens.theme.colors.text, ...Typography.default() }}>{label}</Text>}
        </Pressable>
    );
}

export function Field({ label, children }: { label: string; children: React.ReactNode }) {
    const { theme } = useSettingsTokens();
    return (
        <View style={{ gap: 4 }}>
            <Text style={{ ...uiSettingsFont.meta, color: theme.colors.textSecondary, ...Typography.default() }}>{label}</Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{children}</View>
        </View>
    );
}

function MedalCard({ medal, members, busy, run, copy, zh, onEdit }: {
    medal: AdminSpecialMedalItem;
    members: AdminSpecialMedalsResponse['members'];
    busy: boolean;
    run: Run;
    copy: HonorCopy;
    zh: boolean;
    onEdit: () => void;
}) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const ink = honorBadgeInk(medal, tokens.dark);
    const [granting, setGranting] = React.useState(false);
    const [query, setQuery] = React.useState('');
    const [picked, setPicked] = React.useState<string[]>([]);
    const [note, setNote] = React.useState('');
    const [confirming, setConfirming] = React.useState(false);
    const held = new Set(medal.recipients.map((item) => item.accountId));
    const needle = query.trim().toLowerCase();
    const candidates = members.filter((member) => !held.has(member.id)
        && `${member.displayName} ${member.department ?? ''}`.toLowerCase().includes(needle));

    const grant = async () => {
        const ok = await run(() => adminGrantSpecialMedal(medal.id, { accountIds: picked, note: note.trim() || null }));
        if (ok) {
            setGranting(false);
            setPicked([]);
            setNote('');
            setQuery('');
        }
    };

    return (
        <SettingsCard testID={`community-admin-medal-${medal.id}`}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={{ width: 36, height: 36, borderRadius: 18, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.bg, alignItems: 'center', justifyContent: 'center' }}>
                    <Ionicons name={medal.icon} size={18} color={ink.ink} />
                </View>
                <View style={{ flex: 1, minWidth: 0 }}>
                    <Text numberOfLines={1} style={{ ...uiSettingsFont.item, color: colors.text, ...Typography.default('semiBold') }}>{zh ? medal.nameZh : medal.nameEn}</Text>
                    <Text numberOfLines={2} style={{ ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() }}>{zh ? medal.descriptionZh : medal.descriptionEn}</Text>
                </View>
                {medal.builtIn ? <SettingsBadge label={copy.builtIn} /> : null}
            </View>
            <Text style={{ ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() }}>
                {medal.recipients.length ? copy.recipients(medal.recipients.length) : copy.noRecipients}
            </Text>
            {medal.recipients.length > 0 ? (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {medal.recipients.map((recipient) => (
                        <Pressable
                            key={recipient.accountId}
                            testID={`community-revoke-${medal.id}-${recipient.accountId}`}
                            accessibilityRole="button"
                            accessibilityLabel={copy.revoke(recipient.displayName)}
                            disabled={busy}
                            onPress={() => { void run(() => adminRevokeSpecialMedal(medal.id, recipient.accountId)); }}
                            style={{ flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 28, maxWidth: '100%', paddingHorizontal: 10, borderRadius: tokens.radius.pill, borderWidth: 1, borderColor: tokens.border }}
                        >
                            <Text numberOfLines={1} style={{ ...uiSettingsFont.meta, color: colors.text, flexShrink: 1, ...Typography.default() }}>{recipient.displayName}</Text>
                            <Ionicons name="close" size={12} color={colors.textSecondary} />
                        </Pressable>
                    ))}
                </View>
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <SettingsButton testID={`community-grant-${medal.id}`} size="sm" icon="person-add-outline" label={granting ? copy.cancel : copy.grant} onPress={() => setGranting((open) => !open)} />
                {!medal.builtIn ? (
                    <>
                        <SettingsButton testID={`community-edit-${medal.id}`} size="sm" label={copy.edit} onPress={onEdit} />
                        <SettingsButton
                            testID={`community-delete-${medal.id}`}
                            size="sm"
                            variant="danger"
                            disabled={busy}
                            label={confirming ? copy.confirmRemove : copy.remove}
                            onPress={() => {
                                if (!confirming) { setConfirming(true); return; }
                                setConfirming(false);
                                void run(() => adminDeleteSpecialMedal(medal.id));
                            }}
                        />
                    </>
                ) : null}
            </View>
            {granting ? (
                <View testID={`community-grant-drawer-${medal.id}`} style={{ gap: 8 }}>
                    <Input testID="community-grant-search" placeholder={copy.searchMembers} value={query} onChangeText={setQuery} />
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {candidates.slice(0, 40).map((member) => {
                            const selected = picked.includes(member.id);
                            return (
                                <Option
                                    key={member.id}
                                    testID={`community-grant-member-${member.id}`}
                                    label={[member.displayName, member.department].filter(Boolean).join(' · ')}
                                    selected={selected}
                                    onPress={() => setPicked((ids) => (selected ? ids.filter((id) => id !== member.id) : [...ids, member.id]))}
                                />
                            );
                        })}
                        {candidates.length === 0 ? <Text style={{ ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() }}>{copy.noMembers}</Text> : null}
                    </View>
                    <Input testID="community-grant-note" placeholder={copy.grantNote} value={note} onChangeText={setNote} />
                    <SettingsButton testID="community-grant-confirm" variant="primary" size="sm" label={copy.grantSelected(picked.length)} disabled={busy || picked.length === 0} onPress={() => { void grant(); }} />
                </View>
            ) : null}
        </SettingsCard>
    );
}

function MedalForm({ medal, data, busy, run, copy, zh, onClose }: {
    medal?: AdminSpecialMedalItem;
    data: AdminSpecialMedalsResponse;
    busy: boolean;
    run: Run;
    copy: HonorCopy;
    zh: boolean;
    onClose: () => void;
}) {
    const tokens = useSettingsTokens();
    const [form, setForm] = React.useState<CreateSpecialMedalInput>(() => ({
        slug: medal?.slug ?? '',
        category: medal?.category ?? 'special',
        icon: medal?.icon ?? 'ribbon',
        style: medal?.style ?? 'champagne_gold',
        nameZh: medal?.nameZh ?? '',
        nameEn: medal?.nameEn ?? '',
        descriptionZh: medal?.descriptionZh ?? '',
        descriptionEn: medal?.descriptionEn ?? '',
        grantsFrameId: medal?.grantsFrameId ?? null,
        titleZh: medal?.titleZh ?? '',
        titleEn: medal?.titleEn ?? '',
    }));
    const set = <K extends keyof CreateSpecialMedalInput>(key: K, value: CreateSpecialMedalInput[K]) => setForm((prev) => ({ ...prev, [key]: value }));
    const valid = /^[a-z0-9][a-z0-9_-]*$/.test(form.slug) && form.nameZh.trim().length > 0;

    const submit = async () => {
        const { slug, ...rest } = form;
        const patch = { ...rest, titleZh: rest.titleZh?.trim() || null, titleEn: rest.titleEn?.trim() || null };
        const ok = await run(() => (medal ? adminUpdateSpecialMedal(medal.id, patch) : adminCreateSpecialMedal({ slug, ...patch })));
        if (ok) onClose();
    };

    return (
        <SettingsCard testID="community-medal-form">
            <Input testID="community-medal-slug" placeholder={copy.slug} value={form.slug} editable={!medal} onChangeText={(value) => set('slug', value)} />
            <Input testID="community-medal-name-zh" placeholder={copy.nameZh} value={form.nameZh} onChangeText={(value) => set('nameZh', value)} />
            <Input testID="community-medal-name-en" placeholder={copy.nameEn} value={form.nameEn ?? ''} onChangeText={(value) => set('nameEn', value)} />
            <Input testID="community-medal-desc-zh" placeholder={copy.descZh} value={form.descriptionZh ?? ''} onChangeText={(value) => set('descriptionZh', value)} />
            <Input testID="community-medal-desc-en" placeholder={copy.descEn} value={form.descriptionEn ?? ''} onChangeText={(value) => set('descriptionEn', value)} />
            <Field label={copy.category}>
                {SPECIAL_MEDAL_CATEGORIES.map((category) => (
                    <Option key={category} testID={`community-medal-category-${category}`} label={copy.categories[category]} selected={form.category === category} onPress={() => set('category', category)} />
                ))}
            </Field>
            <Field label={copy.icon}>
                {SPECIAL_MEDAL_ICONS.map((icon) => (
                    <Option key={icon} testID={`community-medal-icon-${icon}`} label={icon} selected={form.icon === icon} onPress={() => set('icon', icon)}>
                        <Ionicons name={icon} size={16} color={tokens.theme.colors.text} />
                    </Option>
                ))}
            </Field>
            <Field label={copy.style}>
                {SPECIAL_MEDAL_STYLES.map((style) => {
                    const ink = honorBadgeInk({ icon: form.icon, style }, tokens.dark);
                    return (
                        <Option key={style} testID={`community-medal-style-${style}`} label={style} selected={form.style === style} onPress={() => set('style', style)}>
                            <View style={{ width: 20, height: 20, borderRadius: 10, borderWidth: 1, borderColor: ink.border, backgroundColor: ink.bg, alignItems: 'center', justifyContent: 'center' }}>
                                <Ionicons name={form.icon} size={12} color={ink.ink} />
                            </View>
                        </Option>
                    );
                })}
            </Field>
            <Field label={copy.pairedFrame}>
                <Option testID="community-medal-frame-none" label={copy.none} selected={!form.grantsFrameId} onPress={() => set('grantsFrameId', null)} />
                {data.honorFrames.map((frame) => (
                    <Option key={frame.id} testID={`community-medal-frame-${frame.id}`} label={zh ? frame.nameZh : frame.nameEn} selected={form.grantsFrameId === frame.id} onPress={() => set('grantsFrameId', frame.id as HonorFrameId)} />
                ))}
            </Field>
            <Input testID="community-medal-title-zh" placeholder={copy.titleZh} value={form.titleZh ?? ''} onChangeText={(value) => set('titleZh', value)} />
            <Input testID="community-medal-title-en" placeholder={copy.titleEn} value={form.titleEn ?? ''} onChangeText={(value) => set('titleEn', value)} />
            <View style={{ flexDirection: 'row', gap: 8 }}>
                <SettingsButton testID="community-medal-save" variant="primary" size="sm" label={copy.save} disabled={busy || !valid} onPress={() => { void submit(); }} />
                <SettingsButton testID="community-medal-cancel" size="sm" variant="ghost" label={copy.cancel} onPress={onClose} />
            </View>
        </SettingsCard>
    );
}
