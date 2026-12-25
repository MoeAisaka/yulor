import * as React from 'react';
import { ActivityIndicator, Animated, Easing, Platform, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { touchSlop, uiDangerSolid, uiHeight, uiSettingsFont } from '@/components/ui/tokens';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import {
    computePointsTransferTax,
    DEFAULT_POINTS_TRANSFER_RULES,
    fetchHonorPointsLedger,
    transferHonorPoints,
    type HonorPointsLedgerEntry,
    type PointsTransferRules,
} from '@/sync/apiHonors';
import { refreshMyHonors, useHonorDirectory } from '@/sync/useMemberHonors';
import { SettingsBadge, SettingsButton, SettingsSegmentedControl, useSettingsTokens } from '../settings/settingsPrimitives';
import { showToast } from '../Toast';
import { UtilityDialog } from '../UtilityDialog';
import { honorCopy, honorZh, type HonorCopy } from './honorCopy';
import { MemberFramedAvatar } from './MemberFramedAvatar';

const QUICK_AMOUNTS = [100, 300, 500] as const;
export const GIFT_CONFIRM_TIMEOUT_MS = 5_000;

/** Digits only, so a pasted "1,000 pts" still reads as an amount and a decimal or minus never slips in. */
export function parsePoints(text: string): number {
    return /^\d+$/.test(text) ? Number(text) : 0;
}
export const pointsText = (text: string, digits: number) => text.replace(/\D/g, '').replace(/^0+(?=\d)/, '').slice(0, digits);

/** Refused by the server, so nothing moved. A timeout, a lost connection or a gateway error leaves that open. */
export function wasRefused(cause: unknown): boolean {
    const status = (cause as { status?: unknown } | null)?.status;
    return typeof status === 'number' && status >= 400 && status < 500 && status !== 408;
}

/** Why this gift cannot be sent yet, in words, or null when it can. Nothing is said before an amount is typed. */
export function giftProblem(amount: number, available: number, rules: PointsTransferRules, copy: HonorCopy): string | null {
    if (amount <= 0) return null;
    if (amount < rules.minAmount) return copy.giftTooLittle(rules.minAmount);
    if (amount > rules.maxAmount) return copy.giftTooMuch(rules.maxAmount);
    return amount > available ? copy.giftShort(amount - available) : null;
}

export function openPointsTransfer() {
    Modal.show({ component: PointsTransferDialog, props: {}, animateExit: true });
}

export function openPointsLedger() {
    Modal.show({ component: PointsLedgerDialog, props: {}, animateExit: true });
}

export type PointsLedgerFilter = 'all' | 'in' | 'out';

export function resolveLedgerRow(entry: HonorPointsLedgerEntry, selfId: string | null, copy: HonorCopy, zh: boolean): {
    direction: 'in' | 'out';
    amount: number;
    icon: React.ComponentProps<typeof Ionicons>['name'];
    title: string;
    detail: string | null;
} {
    const itemName = (zh ? entry.itemNameZh || entry.itemNameEn : entry.itemNameEn || entry.itemNameZh) || null;
    if (entry.kind === 'admin_grant') {
        return {
            direction: 'in',
            amount: entry.amount ?? entry.netAmount,
            icon: 'ribbon-outline',
            title: copy.ledgerGrant,
            detail: null,
        };
    }
    if (entry.kind === 'shop_redeem') {
        return {
            direction: 'out',
            amount: entry.amount ?? entry.grossAmount,
            icon: 'bag-handle-outline',
            title: itemName ? copy.ledgerShopRedeem(itemName) : copy.ledgerShopRedeemGeneric,
            detail: null,
        };
    }
    if (entry.kind === 'personal_custom') {
        const title = entry.customSlot === 'banner'
            ? copy.ledgerCustomBanner
            : entry.customSlot === 'bubble'
                ? copy.ledgerCustomBubble
                : copy.ledgerCustomTitle;
        return {
            direction: 'out',
            amount: entry.amount ?? entry.grossAmount,
            icon: 'color-palette-outline',
            title,
            detail: null,
        };
    }
    if (entry.kind === 'workshop_royalty') {
        return {
            direction: 'in',
            amount: entry.amount ?? entry.netAmount,
            icon: 'sparkles-outline',
            title: itemName ? copy.ledgerWorkshopRoyalty(itemName) : copy.ledgerWorkshopRoyaltyGeneric,
            detail: entry.fromName ? copy.ledgerRoyaltyBuyer(entry.fromName) : null,
        };
    }
    if (entry.kind === 'shop_refund') {
        return {
            direction: 'in',
            amount: entry.amount ?? entry.netAmount,
            icon: 'return-up-back-outline',
            title: itemName ? copy.ledgerShopRefund(itemName) : copy.ledgerShopRefundGeneric,
            detail: null,
        };
    }
    if (entry.kind === 'royalty_clawback') {
        return {
            direction: 'out',
            amount: entry.amount ?? entry.grossAmount,
            icon: 'remove-circle-outline',
            title: itemName ? copy.ledgerRoyaltyClawback(itemName) : copy.ledgerRoyaltyClawbackGeneric,
            detail: null,
        };
    }
    const sent = entry.direction ? entry.direction === 'out' : entry.fromAccountId === selfId;
    return {
        direction: sent ? 'out' : 'in',
        amount: entry.amount ?? (sent ? entry.grossAmount : entry.netAmount),
        icon: sent ? 'arrow-up-outline' : 'arrow-down-outline',
        title: sent
            ? copy.ledgerSent(entry.toName || copy.versionUnknownActor)
            : copy.ledgerReceived(entry.fromName || copy.versionUnknownActor),
        detail: sent && entry.taxAmount > 0 ? copy.ledgerFee(entry.taxAmount) : null,
    };
}

/**
 * Full standalone Points Statement dialog: shows how available points are composed across ladder
 * earnings, admin grants, creator royalties, gifts, shop redemptions, and refunds, with All /
 * Income / Spent filters.
 */
export function PointsLedgerDialog({ onClose }: { onClose?: () => void }) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const zh = honorZh();
    const copy = honorCopy(zh);
    const { myHonors, directory } = useHonorDirectory();
    const selfId = myHonors?.accountId ?? directory?.viewer.accountId ?? null;
    const [wallet, setWallet] = React.useState(myHonors?.wallet ?? null);
    const [entries, setEntries] = React.useState<HonorPointsLedgerEntry[] | null>(null);
    const [failed, setFailed] = React.useState(false);
    const [filter, setFilter] = React.useState<PointsLedgerFilter>('all');
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
    React.useEffect(() => { if (myHonors?.wallet) setWallet(myHonors.wallet); }, [myHonors?.wallet]);

    const load = React.useCallback(async () => {
        try {
            const next = await fetchHonorPointsLedger(100);
            if (mounted.current) {
                setEntries(next.entries);
                setWallet(next.wallet);
                setFailed(false);
            }
        } catch {
            if (mounted.current) setFailed(true);
        }
    }, []);
    React.useEffect(() => { void load(); void refreshMyHonors(); }, [load]);

    const activeWallet = wallet ?? myHonors?.wallet ?? { earnedPoints: 0, spentPoints: 0, availablePoints: 0 };
    const chips = ([
        ['earned', 'neutral', 'trophy-outline', activeWallet.earnedPoints ?? 0, copy.ledgerEarnedChip],
        ['bonus', 'accent', 'ribbon-outline', activeWallet.bonusPoints ?? 0, copy.bonusPill],
        ['royalty', 'success', 'sparkles-outline', activeWallet.royaltyPoints ?? 0, copy.royaltyPill],
        ['received', 'neutral', 'gift-outline', activeWallet.transferInPoints ?? 0, copy.receivedPill],
        ['spent', 'neutral', 'bag-handle-outline', activeWallet.spentPoints ?? 0, copy.ledgerSpentChip],
        ['sent', 'neutral', 'arrow-up-outline', activeWallet.transferOutPoints ?? 0, copy.sentPill],
    ] as const).filter(([, , , pts]) => pts > 0);

    const visibleEntries = React.useMemo(() => {
        if (!entries) return null;
        if (filter === 'all') return entries;
        return entries.filter((entry) => resolveLedgerRow(entry, selfId, copy, zh).direction === filter);
    }, [entries, filter, selfId, copy, zh]);

    const meta = { fontSize: 12, lineHeight: 16, color: colors.textSecondary, ...Typography.default() };
    return (
        <UtilityDialog title={copy.ledgerTitle} onClose={onClose} maxWidth={520} fitContent testID="points-ledger-dialog">
            <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ padding: 16, gap: 14 }}>
                <View style={{ padding: 12, borderRadius: tokens.radius.card, borderWidth: 1, borderColor: tokens.border, backgroundColor: tokens.cardBg, gap: 8 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'baseline', justifyContent: 'space-between', gap: 12 }}>
                        <Text style={meta}>{copy.availablePoints}</Text>
                        <Text testID="points-ledger-available" style={{ fontSize: 22, lineHeight: 28, color: colors.text, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>
                            {activeWallet.availablePoints}
                        </Text>
                    </View>
                    {chips.length > 0 ? (
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {chips.map(([key, tone, icon, pts, fmt]) => (
                                <SettingsBadge key={key} testID={`points-ledger-chip-${key}`} tone={tone} icon={icon} label={fmt(pts)} />
                            ))}
                        </View>
                    ) : null}
                    <Text style={meta}>{copy.ledgerFormulaNote}</Text>
                </View>

                <SettingsSegmentedControl
                    testID="points-ledger-filter"
                    testIDPrefix="points-ledger-filter"
                    size="sm"
                    value={filter}
                    onChange={setFilter}
                    options={[
                        { value: 'all', label: copy.ledgerFilterAll },
                        { value: 'in', label: copy.ledgerFilterIn },
                        { value: 'out', label: copy.ledgerFilterOut },
                    ]}
                />

                <View testID="points-ledger-list" style={{ gap: 10 }}>
                    {entries === null && !failed ? (
                        <View testID="points-ledger-loading" style={{ paddingVertical: 14, alignItems: 'center' }}>
                            <ActivityIndicator size="small" color={colors.textSecondary} />
                        </View>
                    ) : null}
                    {failed ? <View style={{ flexDirection: 'row' }}><SettingsButton testID="points-ledger-retry" size="sm" label={copy.retry} onPress={() => { void load(); }} /></View> : null}
                    {visibleEntries && visibleEntries.length === 0 ? (
                        <Text testID="points-ledger-empty" style={meta}>{filter === 'all' ? copy.ledgerEmpty : copy.ledgerFilterEmpty}</Text>
                    ) : null}
                    {visibleEntries?.map((entry) => <LedgerRow key={entry.id} entry={entry} selfId={selfId} copy={copy} zh={zh} />)}
                </View>
            </ScrollView>
        </UtilityDialog>
    );
}

/**
 * Give points to a teammate: who, how much, what the fee leaves them, and the recent gifts and
 * grants. A gift cannot be undone, so sending asks twice.
 */
export function PointsTransferDialog({ onClose }: { onClose?: () => void }) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const zh = honorZh();
    const copy = honorCopy(zh);
    const { myHonors, directory } = useHonorDirectory();
    const rules = myHonors?.transferRules ?? DEFAULT_POINTS_TRANSFER_RULES;
    const available = myHonors?.wallet.availablePoints ?? 0;
    const selfId = myHonors?.accountId ?? directory?.viewer.accountId ?? null;
    const [query, setQuery] = React.useState('');
    const [recipientId, setRecipientId] = React.useState<string | null>(null);
    const [amountText, setAmountText] = React.useState('');
    const [note, setNote] = React.useState('');
    const [confirming, setConfirming] = React.useState(false);
    const [confirmCycle, setConfirmCycle] = React.useState(0);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const [ledger, setLedger] = React.useState<HonorPointsLedgerEntry[] | null>(null);
    const [ledgerFailed, setLedgerFailed] = React.useState(false);
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

    const loadLedger = React.useCallback(async () => {
        try {
            const next = await fetchHonorPointsLedger(8);
            if (mounted.current) { setLedger(next.entries); setLedgerFailed(false); }
        } catch {
            if (mounted.current) setLedgerFailed(true);
        }
    }, []);
    React.useEffect(() => { void loadLedger(); void refreshMyHonors(); }, [loadLedger]);

    const members = React.useMemo(
        () => Object.values(directory?.members ?? {}).filter((member) => member.accountId !== selfId).sort((a, b) => a.displayName.localeCompare(b.displayName, zh ? 'zh-CN' : 'en')),
        [directory, selfId, zh],
    );
    const needle = query.trim().toLowerCase();
    const shown = needle ? members.filter((member) => `${member.displayName} ${member.department?.topDeptName ?? ''}`.toLowerCase().includes(needle)) : members;
    const recipient = members.find((member) => member.accountId === recipientId) ?? null;
    const amount = parsePoints(amountText);
    const tax = computePointsTransferTax(amount, rules.taxRate);
    const percent = Math.round(rules.taxRate * 100);
    const problem = giftProblem(amount, available, rules, copy);
    const ready = Boolean(recipient) && amount >= rules.minAmount && !problem;
    // A changed draft is a new question.
    React.useEffect(() => { setConfirming(false); }, [recipientId, amountText]);
    // Second-step confirmation automatically expires after 5 seconds unless clicked or in flight.
    React.useEffect(() => {
        if (!confirming || busy) return;
        const timer = setTimeout(() => {
            if (mounted.current) setConfirming(false);
        }, GIFT_CONFIRM_TIMEOUT_MS);
        return () => clearTimeout(timer);
    }, [confirming, busy, confirmCycle]);

    const send = async () => {
        if (busy || !ready || !recipient) return;
        if (!confirming) {
            setConfirmCycle((c) => c + 1);
            setConfirming(true);
            return;
        }
        setBusy(true);
        setError(null);
        try {
            const result = await transferHonorPoints({ recipientAccountId: recipient.accountId, amount, ...(note.trim() ? { note: note.trim() } : {}) });
            showToast(copy.giftDone(result.recipientName || recipient.displayName, result.entry.netAmount), 'success');
            if (mounted.current) { setAmountText(''); setNote(''); }
        } catch (cause) {
            const message = cause instanceof Error && cause.message ? cause.message : copy.failed;
            if (mounted.current) setError(wasRefused(cause) ? message : copy.giftUnsure);
        } finally {
            void refreshMyHonors();
            void loadLedger();
            if (mounted.current) { setConfirming(false); setBusy(false); }
        }
    };

    const meta = { fontSize: 12, lineHeight: 16, color: colors.textSecondary, ...Typography.default() };
    const label = { ...meta, color: colors.text, ...Typography.default('semiBold') };
    const input = {
        minHeight: 36, minWidth: 0, paddingHorizontal: 10, borderRadius: tokens.radius.control, borderWidth: 1, borderColor: tokens.border, backgroundColor: tokens.inputBg,
        fontSize: 13, lineHeight: 18, color: colors.text, ...Typography.default(), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}),
    };
    return (
        <UtilityDialog title={copy.giftPoints} onClose={onClose} maxWidth={480} fitContent testID="points-transfer">
            <ScrollView style={{ flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ padding: 16, gap: 14 }} keyboardShouldPersistTaps="handled">
                <View style={{ gap: 2 }}>
                    <Text testID="points-transfer-available" style={{ fontSize: 14, lineHeight: 20, color: colors.text, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{copy.giftAvailable(available)}</Text>
                    <Text style={meta}>{copy.giftHint(percent, rules.minAmount)}</Text>
                </View>
                <View style={{ gap: 6 }}>
                    <Text style={label}>{copy.giftRecipient}</Text>
                    <TextInput testID="points-transfer-search" value={query} onChangeText={setQuery} placeholder={copy.giftSearch} accessibilityLabel={copy.giftSearch} placeholderTextColor={colors.textSecondary} autoCapitalize="none" editable={!busy} style={input} />
                    <ScrollView testID="points-transfer-members" nestedScrollEnabled keyboardShouldPersistTaps="handled" style={{ maxHeight: 176, borderRadius: tokens.radius.control, borderWidth: 1, borderColor: tokens.border }} contentContainerStyle={{ padding: 4 }}>
                        {shown.map((member) => {
                            const selected = member.accountId === recipientId;
                            return (
                                <Pressable
                                    key={member.accountId}
                                    testID={`points-transfer-member-${member.accountId}`}
                                    accessibilityRole="radio"
                                    accessibilityState={{ checked: selected, disabled: busy }}
                                    accessibilityLabel={[member.displayName, member.department?.topDeptName].filter(Boolean).join(' · ')}
                                    disabled={busy}
                                    onPress={() => setRecipientId(member.accountId)}
                                    style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 40, paddingHorizontal: 8, borderRadius: 8, backgroundColor: selected ? tokens.tones.accent.bg : 'transparent' }}
                                >
                                    <MemberFramedAvatar name={member.displayName} avatarUrl={member.avatarUrl} level={member.highestTierLevel} size={24} />
                                    <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: colors.text, flexShrink: 1, ...Typography.default(selected ? 'semiBold' : undefined) }}>{member.displayName}</Text>
                                    <Text numberOfLines={1} style={{ ...meta, flex: 1, minWidth: 0 }}>{member.department?.topDeptName ?? ''}</Text>
                                    {selected ? <Ionicons name="checkmark" size={16} color={tokens.tones.accent.fg} /> : null}
                                </Pressable>
                            );
                        })}
                        {shown.length === 0 ? <Text style={{ ...meta, padding: 8 }}>{copy.giftNoMembers}</Text> : null}
                    </ScrollView>
                </View>
                <View style={{ gap: 6 }}>
                    <Text style={label}>{copy.giftAmount}</Text>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        <TextInput
                            testID="points-transfer-amount"
                            value={amountText}
                            onChangeText={(value) => setAmountText(pointsText(value, 6))}
                            placeholder={copy.giftAmountRange(rules.minAmount, rules.maxAmount)}
                            accessibilityLabel={`${copy.giftAmount}, ${copy.giftAmountRange(rules.minAmount, rules.maxAmount)}`}
                            placeholderTextColor={colors.textSecondary}
                            inputMode="numeric"
                            editable={!busy}
                            style={{ ...input, flexGrow: 1, flexBasis: 120 }}
                        />
                        {QUICK_AMOUNTS.map((value) => (
                            <SettingsButton key={value} testID={`points-transfer-quick-${value}`} size="sm" label={String(value)} disabled={busy || value > available} onPress={() => setAmountText(String(value))} />
                        ))}
                    </View>
                    {problem
                        ? <Text testID="points-transfer-problem" accessibilityRole="alert" style={{ ...meta, color: tokens.tones.danger.fg }}>{problem}</Text>
                        : amount > 0 ? <Text testID="points-transfer-breakdown" accessibilityLiveRegion="polite" style={{ ...meta, color: colors.text, fontVariant: ['tabular-nums'] }}>{copy.giftBreakdown(amount, tax, amount - tax, percent)}</Text> : null}
                </View>
                <TextInput testID="points-transfer-note" value={note} onChangeText={(value) => setNote(value.slice(0, 80))} maxLength={80} placeholder={copy.giftNote} accessibilityLabel={copy.giftNote} placeholderTextColor={colors.textSecondary} editable={!busy} style={input} />
                {error ? <Text testID="points-transfer-error" accessibilityRole="alert" style={{ ...meta, color: tokens.tones.danger.fg }}>{error}</Text> : null}
                <View style={{ gap: 6 }}>
                    {confirming && recipient ? <Text testID="points-transfer-confirm-hint" style={meta}>{copy.giftConfirmHint(amount, recipient.displayName)}</Text> : null}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                        <ConfirmGiftButton
                            testID="points-transfer-send"
                            label={confirming ? copy.giftConfirm : copy.giftSubmit}
                            confirming={confirming}
                            confirmCycle={confirmCycle}
                            minWidth={zh ? 92 : 108}
                            loading={busy}
                            disabled={!ready || busy}
                            onPress={() => { void send(); }}
                        />
                        {confirming && !busy ? <SettingsButton testID="points-transfer-cancel" size="sm" variant="ghost" label={copy.cancel} onPress={() => setConfirming(false)} /> : null}
                    </View>
                </View>
                <View testID="points-transfer-ledger" style={{ gap: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: tokens.border }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <Text style={label}>{copy.ledger}</Text>
                        <SettingsButton testID="points-transfer-open-ledger" size="sm" variant="ghost" label={copy.ledgerViewAll} onPress={() => openPointsLedger()} />
                    </View>
                    {ledgerFailed ? <View style={{ flexDirection: 'row' }}><SettingsButton testID="points-transfer-ledger-retry" size="sm" label={copy.retry} onPress={() => { void loadLedger(); }} /></View> : null}
                    {ledger && ledger.length === 0 ? <Text testID="points-transfer-ledger-empty" style={meta}>{copy.ledgerEmpty}</Text> : null}
                    {ledger?.slice(0, 8).map((entry) => <LedgerRow key={entry.id} entry={entry} selfId={selfId} copy={copy} zh={zh} />)}
                </View>
            </ScrollView>
        </UtilityDialog>
    );
}

function ConfirmCountdownBar({ durationMs, trackColor, fillColor }: { durationMs: number; trackColor: string; fillColor: string }) {
    const isWeb = Platform.OS === 'web';
    const [draining, setDraining] = React.useState(false);
    const nativeProgress = React.useRef<Animated.Value | null>(null);
    if (!isWeb && !nativeProgress.current) nativeProgress.current = new Animated.Value(1);

    React.useEffect(() => {
        if (isWeb) {
            if (typeof requestAnimationFrame !== 'function') { setDraining(true); return; }
            let raf2 = 0;
            const raf1 = requestAnimationFrame(() => {
                raf2 = requestAnimationFrame(() => setDraining(true));
            });
            return () => {
                cancelAnimationFrame(raf1);
                if (raf2) cancelAnimationFrame(raf2);
            };
        }
        const value = nativeProgress.current;
        if (!value) return;
        value.setValue(1);
        const anim = Animated.timing(value, {
            toValue: 0,
            duration: durationMs,
            easing: Easing.linear,
            useNativeDriver: false,
        });
        anim.start();
        return () => anim.stop();
    }, [durationMs, isWeb]);

    return (
        <View
            testID="points-transfer-confirm-progress"
            pointerEvents="none"
            style={{ position: 'absolute', left: 0, right: 0, bottom: 0, height: 3, backgroundColor: trackColor }}
        >
            {isWeb ? (
                <View
                    style={{
                        height: '100%',
                        width: '100%',
                        backgroundColor: fillColor,
                        transform: draining ? 'scaleX(0)' as any : 'scaleX(1)' as any,
                        ...( { transformOrigin: 'left center', transition: draining ? `transform ${durationMs}ms linear` : 'none' } as any ),
                    }}
                />
            ) : (
                <Animated.View
                    style={{
                        height: '100%',
                        backgroundColor: fillColor,
                        width: nativeProgress.current!.interpolate({ inputRange: [0, 1], outputRange: ['0%', '100%'] }),
                    }}
                />
            )}
        </View>
    );
}

function ConfirmGiftButton({
    label,
    confirming,
    confirmCycle,
    minWidth,
    disabled,
    loading,
    onPress,
    testID,
}: {
    label: string;
    confirming: boolean;
    confirmCycle: number;
    minWidth: number;
    disabled: boolean;
    loading: boolean;
    onPress: () => void;
    testID: string;
}) {
    const tokens = useSettingsTokens();
    const dangerSolid = uiDangerSolid(tokens.theme);
    const bg = confirming ? dangerSolid.bg : tokens.accent;
    const fg = confirming ? dangerSolid.fg : tokens.onAccent;
    const text = (
        <Text
            numberOfLines={1}
            style={{
                ...uiSettingsFont.meta,
                color: fg,
                ...Typography.default('semiBold'),
                ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}),
            }}
        >
            {label}
        </Text>
    );

    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            disabled={disabled || loading}
            onPress={onPress}
            hitSlop={touchSlop(uiHeight.sm, uiHeight.lg)}
            style={({ pressed }) => ({
                position: 'relative',
                overflow: 'hidden',
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 4,
                minWidth,
                minHeight: uiHeight.sm,
                paddingHorizontal: 12,
                paddingVertical: 4,
                borderRadius: tokens.radius.control,
                borderWidth: 1,
                borderColor: bg,
                backgroundColor: bg,
                opacity: disabled || loading ? 0.5 : pressed ? 0.8 : 1,
                flexShrink: 0,
                ...(Platform.OS === 'web' ? ({ transition: 'background-color 140ms ease, border-color 140ms ease' } as any) : {}),
            })}
        >
            {!confirming ? <BusySlot busy={loading} color={fg}><Ionicons name="gift-outline" size={13} color={fg} /></BusySlot> : null}
            {!confirming ? text : <BusySlot busy={loading} color={fg}>{text}</BusySlot>}
            {confirming && !loading ? (
                <ConfirmCountdownBar
                    key={confirmCycle}
                    durationMs={GIFT_CONFIRM_TIMEOUT_MS}
                    trackColor={dangerSolid.track}
                    fillColor={dangerSolid.fill}
                />
            ) : null}
        </Pressable>
    );
}

function LedgerRow({ entry, selfId, copy, zh }: { entry: HonorPointsLedgerEntry; selfId: string | null; copy: HonorCopy; zh: boolean }) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const row = resolveLedgerRow(entry, selfId, copy, zh);
    const isOut = row.direction === 'out';
    const time = new Date(entry.at).toLocaleString(zh ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const meta = { fontSize: 12, lineHeight: 16, color: colors.textSecondary, ...Typography.default() };
    return (
        <View testID={`points-ledger-${entry.id}`} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
            <Ionicons name={row.icon} size={14} color={colors.textSecondary} style={{ marginTop: 2 }} />
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: colors.text, ...Typography.default() }}>{row.title}</Text>
                <Text numberOfLines={2} style={meta}>{[time, row.detail, entry.note].filter(Boolean).join(' · ')}</Text>
            </View>
            <Text style={{ fontSize: 13, lineHeight: 18, color: isOut ? colors.text : tokens.tones.success.fg, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>
                {isOut ? `−${row.amount}` : `+${row.amount}`}
            </Text>
        </View>
    );
}
