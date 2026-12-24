import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import {
    adminReviewWorkshopItem,
    withdrawMyWorkshopItem,
    type MyHonorsResponse,
    type PointsShopItemDef,
    type WorkshopReviewStatus,
    type WorkshopRulesSummary,
} from '@/sync/apiHonors';
import { refreshMyHonors } from '@/sync/useMemberHonors';
import { SettingsBadge, SettingsButton, SettingsCard, useSettingsTokens, type SettingsTone } from '../settings/settingsPrimitives';
import type { HonorCopy } from './honorCopy';
import { ShopItemPreview } from './ShopItemPreview';

/** Used until the server sends its own rules: 20% of a 300 or 500 point item. */
const FALLBACK_RULES = { percent: 20, royalties: [60, 100] as number[] };

const STATUS_TONE: Record<WorkshopReviewStatus, SettingsTone> = { pending: 'warning', published: 'success', rejected: 'danger' };

/** The royalty share as a whole percent, and each distinct royalty a sale can pay, smallest first. */
export function workshopRoyaltyTerms(rules: WorkshopRulesSummary | null | undefined): { percent: number; royalties: number[] } {
    if (!rules) return FALLBACK_RULES;
    const royalties = [...new Set(Object.values(rules.pricing).map((price) => price.royaltyPerSale))].filter((value) => value > 0).sort((a, b) => a - b);
    return { percent: Math.round(rules.royaltyRate * 100), royalties: royalties.length > 0 ? royalties : FALLBACK_RULES.royalties };
}

/** What a member's submissions have sold and earned in total. */
export function workshopTotals(items: readonly PointsShopItemDef[]): { sales: number; royalty: number } {
    return items.reduce((sum, item) => ({ sales: sum.sales + (item.salesCount ?? 0), royalty: sum.royalty + (item.totalRoyaltyPaid ?? 0) }), { sales: 0, royalty: 0 });
}

interface Avatar { name: string; avatarUrl?: string | null }

function useText() {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    return {
        tokens,
        title: { fontSize: 14, lineHeight: 20, color: colors.text, ...Typography.default('semiBold') },
        body: { fontSize: 13, lineHeight: 18, color: colors.text, ...Typography.default() },
        meta: { fontSize: 12, lineHeight: 16, color: colors.textSecondary, ...Typography.default() },
        figure: { fontSize: 16, lineHeight: 24, color: colors.text, fontVariant: ['tabular-nums' as const], ...Typography.default('semiBold') },
    };
}

function Thumb({ item, zh, avatar, level }: { item: PointsShopItemDef; zh: boolean; avatar: Avatar; level?: number }) {
    const { tokens } = useText();
    return (
        <View style={{ width: 92, flexShrink: 0, borderRadius: tokens.radius.control, overflow: 'hidden' }}>
            <ShopItemPreview compact item={item} zh={zh} name={avatar.name} avatarUrl={avatar.avatarUrl} level={level} />
        </View>
    );
}

/**
 * A member's own Creative Workshop: what their submissions earned, how to submit one, and each
 * submission with its review state. Withdrawing asks twice, because a published item leaves the shelf.
 */
export function MyWorkshopPanel({ myHonors, copy, zh, run, avatar }: {
    myHonors: MyHonorsResponse;
    copy: HonorCopy;
    zh: boolean;
    run: (action: () => Promise<unknown>) => Promise<unknown>;
    avatar: Avatar;
}) {
    const text = useText();
    const [confirming, setConfirming] = React.useState<string | null>(null);
    const [busy, setBusy] = React.useState<string | null>(null);
    const items = myHonors.myWorkshopItems ?? [];
    const totals = workshopTotals(items);
    const terms = workshopRoyaltyTerms(myHonors.workshopRules);
    // The wallet is the ledger; the per-item sum covers a server that does not send it yet.
    const royalty = myHonors.wallet.royaltyPoints ?? totals.royalty;

    const withdraw = async (id: string) => {
        if (busy) return;
        if (confirming !== id) { setConfirming(id); return; }
        setConfirming(null);
        setBusy(id);
        await run(async () => {
            await withdrawMyWorkshopItem(id);
            await refreshMyHonors();
        });
        setBusy(null);
    };

    return (
        <SettingsCard testID="community-my-workshop">
            <View style={{ gap: 2 }}>
                <Text accessibilityRole="header" style={text.title}>{copy.myWorkshop}</Text>
                <Text testID="community-my-workshop-guide" style={text.meta}>{copy.myWorkshopGuide(terms.percent, terms.royalties.join(' / '))}</Text>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 24 }}>
                {([['royalty', copy.workshopTotalRoyalty, royalty], ['sales', copy.workshopTotalSales, totals.sales]] as const).map(([key, label, value]) => (
                    <View key={key} style={{ gap: 2 }}>
                        <Text style={text.meta}>{label}</Text>
                        <Text testID={`community-my-workshop-${key}`} style={text.figure}>{value}</Text>
                    </View>
                ))}
            </View>
            {items.length === 0 ? <Text testID="community-my-workshop-empty" style={text.meta}>{copy.myWorkshopEmpty}</Text> : null}
            {items.map((item) => {
                const status = item.reviewStatus ?? 'pending';
                const published = status === 'published';
                const asking = confirming === item.id;
                return (
                    <View key={item.id} testID={`community-my-workshop-${item.id}`} style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12 }}>
                        <Thumb item={item} zh={zh} avatar={avatar} level={myHonors.highestTierLevel} />
                        <View style={{ flex: 1, minWidth: 140, gap: 4 }}>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                                <Text numberOfLines={1} style={[text.body, { flexShrink: 1, ...Typography.default('semiBold') }]}>{zh ? item.nameZh : item.nameEn}</Text>
                                <SettingsBadge testID={`community-my-workshop-status-${item.id}`} tone={STATUS_TONE[status]} label={copy.workshopStatus[status]} />
                            </View>
                            <Text numberOfLines={2} style={text.meta}>
                                {[copy.kinds[item.kind], copy.cost(item.cost), ...(published ? [copy.workshopItemStats(item.salesCount ?? 0, item.totalRoyaltyPaid ?? 0)] : [])].join(' · ')}
                            </Text>
                            {status === 'rejected' && item.rejectionNote ? (
                                <Text testID={`community-my-workshop-note-${item.id}`} style={[text.meta, { color: text.tokens.tones.danger.fg }]}>{copy.workshopRejectedNote(item.rejectionNote)}</Text>
                            ) : null}
                        </View>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            <SettingsButton
                                testID={`community-my-workshop-withdraw-${item.id}`}
                                size="sm"
                                variant={asking ? 'danger' : 'secondary'}
                                label={asking ? (published ? copy.confirmWorkshopUnlist : copy.confirmWorkshopWithdraw) : (published ? copy.workshopUnlist : copy.workshopWithdraw)}
                                loading={busy === item.id}
                                disabled={Boolean(busy)}
                                onPress={() => { void withdraw(item.id); }}
                            />
                            {asking ? <SettingsButton testID={`community-my-workshop-keep-${item.id}`} size="sm" variant="ghost" label={copy.cancel} onPress={() => setConfirming(null)} /> : null}
                        </View>
                    </View>
                );
            })}
        </SettingsCard>
    );
}

/**
 * Admin only: member submissions waiting for a decision. Approving puts the item on the shelf at
 * its fixed price; rejecting may carry a reason the creator will read.
 */
export function WorkshopReviewQueue({ items, busy, run, copy, zh, avatar }: {
    items: readonly PointsShopItemDef[];
    /** Another admin action is running. */
    busy: boolean;
    run: (action: () => Promise<unknown>) => Promise<unknown>;
    copy: HonorCopy;
    zh: boolean;
    avatar: Avatar;
}) {
    const text = useText();
    const { tokens } = text;
    const [rejecting, setRejecting] = React.useState<string | null>(null);
    const [note, setNote] = React.useState('');
    const stopRejecting = () => { setRejecting(null); setNote(''); };

    return (
        <SettingsCard testID="workshop-review-queue">
            <Text accessibilityRole="header" style={text.title}>{copy.workshopQueue(items.length)}</Text>
            {items.length === 0 ? <Text testID="workshop-review-empty" style={text.meta}>{copy.workshopQueueEmpty}</Text> : null}
            {items.map((item) => {
                const asking = rejecting === item.id;
                const royalty = item.royaltyPerSale ?? Math.round(item.cost * (item.royaltyRate ?? FALLBACK_RULES.percent / 100));
                return (
                    <View key={item.id} testID={`workshop-review-${item.id}`} style={{ gap: 8, paddingTop: 12, borderTopWidth: 1, borderTopColor: tokens.border }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 12 }}>
                            <View style={{ width: 200, maxWidth: '100%', borderRadius: tokens.radius.control, overflow: 'hidden' }}>
                                <ShopItemPreview item={item} zh={zh} name={avatar.name} avatarUrl={avatar.avatarUrl} />
                            </View>
                            <View style={{ flex: 1, minWidth: 180, gap: 4 }}>
                                <Text numberOfLines={2} style={[text.body, { ...Typography.default('semiBold') }]}>{zh ? item.nameZh : item.nameEn}</Text>
                                <Text testID={`workshop-review-author-${item.id}`} numberOfLines={1} style={text.meta}>
                                    {[item.creatorName || copy.workshopAuthorUnknown, item.creatorDepartment].filter(Boolean).join(' · ')}
                                </Text>
                                <Text testID={`workshop-review-pricing-${item.id}`} style={text.meta}>{[copy.kinds[item.kind], copy.workshopPricing(item.cost, royalty)].join(' · ')}</Text>
                            </View>
                        </View>
                        {asking ? (
                            <TextInput
                                testID={`workshop-review-note-${item.id}`}
                                accessibilityLabel={copy.workshopRejectReason}
                                placeholder={copy.workshopRejectReason}
                                placeholderTextColor={tokens.theme.colors.textSecondary}
                                value={note}
                                onChangeText={setNote}
                                maxLength={200}
                                editable={!busy}
                                style={{ minHeight: 36, paddingHorizontal: 10, paddingVertical: 8, borderRadius: tokens.radius.control, borderWidth: 1, borderColor: tokens.border, backgroundColor: tokens.inputBg, fontSize: 13, lineHeight: 18, color: tokens.theme.colors.text, ...Typography.default() }}
                            />
                        ) : null}
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                            {asking ? null : (
                                <SettingsButton
                                    testID={`workshop-approve-${item.id}`}
                                    size="sm"
                                    variant="primary"
                                    icon="checkmark"
                                    label={copy.workshopApprove}
                                    disabled={busy}
                                    onPress={() => {
                                        void run(() => adminReviewWorkshopItem(item.id, {
                                            decision: 'approve',
                                            ...(typeof item.updatedAt === 'number' ? { expectedUpdatedAt: item.updatedAt } : {}),
                                        }));
                                    }}
                                />
                            )}
                            <SettingsButton
                                testID={`workshop-reject-${item.id}`}
                                size="sm"
                                variant={asking ? 'danger' : 'secondary'}
                                label={asking ? copy.confirmWorkshopReject : copy.workshopReject}
                                disabled={busy}
                                onPress={() => {
                                    if (!asking) { setRejecting(item.id); setNote(''); return; }
                                    const reason = note.trim();
                                    stopRejecting();
                                    void run(() => adminReviewWorkshopItem(item.id, {
                                        decision: 'reject',
                                        ...(reason ? { note: reason } : {}),
                                        ...(typeof item.updatedAt === 'number' ? { expectedUpdatedAt: item.updatedAt } : {}),
                                    }));
                                }}
                            />
                            {asking ? <SettingsButton testID={`workshop-reject-cancel-${item.id}`} size="sm" variant="ghost" label={copy.cancel} onPress={stopRejecting} /> : null}
                        </View>
                    </View>
                );
            })}
        </SettingsCard>
    );
}
