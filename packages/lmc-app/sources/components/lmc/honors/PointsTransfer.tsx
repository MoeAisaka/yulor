import * as React from 'react';
import { Platform, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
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
import { SettingsButton, useSettingsTokens } from '../settings/settingsPrimitives';
import { showToast } from '../Toast';
import { UtilityDialog } from '../UtilityDialog';
import { honorCopy, honorZh, type HonorCopy } from './honorCopy';
import { MemberFramedAvatar } from './MemberFramedAvatar';

const QUICK_AMOUNTS = [100, 300, 500] as const;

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
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const [ledger, setLedger] = React.useState<HonorPointsLedgerEntry[] | null>(null);
    const [ledgerFailed, setLedgerFailed] = React.useState(false);
    const mounted = React.useRef(true);
    React.useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

    const loadLedger = React.useCallback(async () => {
        try {
            const next = await fetchHonorPointsLedger();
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

    const send = async () => {
        if (busy || !ready || !recipient) return;
        if (!confirming) { setConfirming(true); return; }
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
                    {confirming ? <Text testID="points-transfer-confirm-hint" style={meta}>{copy.giftConfirmHint}</Text> : null}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                        <SettingsButton
                            testID="points-transfer-send"
                            size="sm"
                            variant="primary"
                            icon={confirming ? undefined : 'gift-outline'}
                            label={confirming && recipient ? copy.giftConfirm(amount, recipient.displayName) : copy.giftSubmit}
                            loading={busy}
                            disabled={!ready || busy}
                            onPress={() => { void send(); }}
                        />
                        {confirming && !busy ? <SettingsButton testID="points-transfer-cancel" size="sm" variant="ghost" label={copy.cancel} onPress={() => setConfirming(false)} /> : null}
                    </View>
                </View>
                <View testID="points-transfer-ledger" style={{ gap: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: tokens.border }}>
                    <Text style={label}>{copy.ledger}</Text>
                    {ledgerFailed ? <View style={{ flexDirection: 'row' }}><SettingsButton testID="points-transfer-ledger-retry" size="sm" label={copy.retry} onPress={() => { void loadLedger(); }} /></View> : null}
                    {ledger && ledger.length === 0 ? <Text testID="points-transfer-ledger-empty" style={meta}>{copy.ledgerEmpty}</Text> : null}
                    {ledger?.map((entry) => <LedgerRow key={entry.id} entry={entry} selfId={selfId} copy={copy} zh={zh} />)}
                </View>
            </ScrollView>
        </UtilityDialog>
    );
}

function LedgerRow({ entry, selfId, copy, zh }: { entry: HonorPointsLedgerEntry; selfId: string | null; copy: HonorCopy; zh: boolean }) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const sent = entry.kind === 'transfer' && entry.fromAccountId === selfId;
    const title = entry.kind === 'admin_grant' ? copy.ledgerGrant
        : sent ? copy.ledgerSent(entry.toName || copy.versionUnknownActor)
            : copy.ledgerReceived(entry.fromName || copy.versionUnknownActor);
    const time = new Date(entry.at).toLocaleString(zh ? 'zh-CN' : 'en-US', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const meta = { fontSize: 12, lineHeight: 16, color: colors.textSecondary, ...Typography.default() };
    return (
        <View testID={`points-ledger-${entry.id}`} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
            <Ionicons name={entry.kind === 'admin_grant' ? 'ribbon-outline' : sent ? 'arrow-up-outline' : 'arrow-down-outline'} size={14} color={colors.textSecondary} style={{ marginTop: 2 }} />
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: colors.text, ...Typography.default() }}>{title}</Text>
                <Text numberOfLines={2} style={meta}>{[time, sent && entry.taxAmount > 0 ? copy.ledgerFee(entry.taxAmount) : null, entry.note].filter(Boolean).join(' · ')}</Text>
            </View>
            <Text style={{ fontSize: 13, lineHeight: 18, color: sent ? colors.text : tokens.tones.success.fg, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>
                {sent ? `−${entry.grossAmount}` : `+${entry.netAmount}`}
            </Text>
        </View>
    );
}
