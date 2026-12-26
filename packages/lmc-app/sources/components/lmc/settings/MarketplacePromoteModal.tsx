import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Text } from '@/components/StyledText';
import { uiFont, uiHeight, uiRadius, uiSpace, uiTones } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import {
    promoteCommunityMarketplaceItemToTeam,
    refreshMarketplaceStore,
    type MarketplaceAudience,
    type MarketplaceItemView,
} from '@/sync/apiMarketplace';
import { lmcColors } from '../lmcColors';
import { MarketplaceAudienceModal, useMarketplaceAudienceOptions } from './MarketplaceAudienceModal';
import { FloatingBlurShell } from './MarketplaceDialogShell';
import { DialogButton, Notice } from './MarketplaceEditOverlay';
import { DEFAULT_MARKETPLACE_AUDIENCE, formatAudienceBadge } from './marketplaceAudience';
import { PolicyRequiredHint } from './McpServerRelayFields';

const POLICIES = ['optional', 'default_on', 'required'] as const;
type PromotePolicy = (typeof POLICIES)[number];

const policyLabel = (policy: PromotePolicy, zh: boolean): string =>
    policy === 'required' ? (zh ? '全员必用' : 'Required') : policy === 'default_on' ? (zh ? '默认开启' : 'Default on') : (zh ? '成员可选' : 'Optional');

/** Confirms turning a shared item into a team capability, with its policy and who it applies to. */
export function MarketplacePromoteModal({ item, zh, onClose, onPromoted }: {
    item: MarketplaceItemView;
    zh: boolean;
    onClose: () => void;
    onPromoted?: () => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [policy, setPolicy] = React.useState<PromotePolicy>('optional');
    const [audience, setAudience] = React.useState<MarketplaceAudience>(DEFAULT_MARKETPLACE_AUDIENCE);
    const [picking, setPicking] = React.useState(false);
    const [saving, setSaving] = React.useState(false);
    const [error, setError] = React.useState<string | null>(null);
    const { options, load } = useMarketplaceAudienceOptions('promote');
    // What the administrator opened and reviewed; the server refuses if the author changed it since.
    const reviewedVersion = React.useRef(item.version);
    const meta = item.community;
    if (!meta) return null;

    const name = zh ? item.name : item.nameEn;
    const kind = item.kind === 'mcp' ? 'MCP' : item.kind === 'skill' ? 'Skill' : item.kind === 'workflow' ? 'Workflow' : (zh ? '固定上下文' : 'Pinned context');
    const author = meta.authorName || (zh ? '团队成员' : 'Teammate');
    const count = meta.subscriberCount;
    const targeted = audience.mode === 'targeted';
    const secondary = { ...uiFont.caption, color: theme.colors.textSecondary, ...Typography.default() };
    const heading = { ...uiFont.bodySm, color: theme.colors.text, ...Typography.default('semiBold') };

    const submit = async () => {
        if (saving) return;
        setSaving(true);
        setError(null);
        try {
            await promoteCommunityMarketplaceItemToTeam(meta.sharedItemId, {
                policy,
                ...(targeted ? { audience } : {}),
                ...(reviewedVersion.current !== undefined ? { expectedVersion: reviewedVersion.current } : {}),
            });
        } catch (err) {
            setError(err instanceof Error && err.message ? err.message : (zh ? '转换失败，请重试' : 'Could not promote. Try again.'));
            setSaving(false);
            // The item moved on meanwhile: bring the list up to date behind the dialog.
            if ((err as { status?: number } | null)?.status === 409) void refreshMarketplaceStore(true)?.catch(() => undefined);
            return;
        }
        // Promoted: a failed refresh must not invite a second attempt.
        await refreshMarketplaceStore(true).catch(() => undefined);
        onClose();
        onPromoted?.();
    };

    return (
        <FloatingBlurShell
            visible
            title={zh ? '转为团队能力' : 'Promote to Team'}
            subtitle={name}
            onClose={onClose}
            maxWidth={500}
            testID="marketplace-promote-modal"
            footer={(
                <>
                    {error ? <Text testID="marketplace-promote-error" accessibilityLiveRegion="polite" style={{ ...uiFont.bodySm, color: uiTones(theme).danger.fg }}>{error}</Text> : null}
                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: uiSpace.sm }}>
                        <DialogButton testID="marketplace-promote-cancel" label={zh ? '取消' : 'Cancel'} onPress={onClose} disabled={saving} />
                        <DialogButton testID="marketplace-promote-submit" label={zh ? '确认转换' : 'Promote'} onPress={() => void submit()} primary busy={saving} />
                    </View>
                </>
            )}
        >
            <Text testID="marketplace-promote-summary" style={secondary}>
                {zh ? `${kind} · 作者 ${author} · ${count} 人订阅` : `${kind} · by ${author} · ${count} ${count === 1 ? 'subscriber' : 'subscribers'}`}
            </Text>
            <Notice
                testID="marketplace-promote-note"
                text={zh
                    ? '订阅成员的开关、已填配置和授权会一起迁移，原共享副本随之下线。转换后按管理员配置对待，其中固定的地址可访问内网服务，请先确认可信。'
                    : 'Subscribers keep their switches, settings and sign-ins, and the shared copy is retired. It then counts as admin configuration, so its fixed addresses may reach intranet services. Check that you trust them.'}
            />
            <View style={{ gap: 6 }}>
                <Text style={heading}>{zh ? '团队策略' : 'Team policy'}</Text>
                <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', gap: 3, padding: 3, borderRadius: uiRadius.control + 3, backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : '#F1F5F9' }}>
                    {POLICIES.map((value) => {
                        const active = policy === value;
                        return (
                            <Pressable
                                key={value}
                                testID={`marketplace-promote-policy-${value}`}
                                interaction="none"
                                accessibilityRole="radio"
                                accessibilityState={{ checked: active }}
                                onPress={() => setPolicy(value)}
                                style={{ flex: 1, minWidth: 0, minHeight: uiHeight.md, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center', borderRadius: uiRadius.control, backgroundColor: active ? (theme.dark ? 'rgba(255,255,255,0.14)' : theme.colors.surface) : 'transparent' }}
                            >
                                <StableTabLabel label={policyLabel(value, zh)} active={active} color={active ? theme.colors.text : theme.colors.textSecondary} style={uiFont.bodySm} />
                            </Pressable>
                        );
                    })}
                </View>
                <PolicyRequiredHint policy={policy} zh={zh} />
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: uiSpace.sm }}>
                <Text style={heading}>{zh ? '生效人群' : 'Audience'}</Text>
                <Pressable
                    testID="marketplace-promote-audience"
                    accessibilityRole="button"
                    accessibilityLabel={zh ? '设置生效人群' : 'Choose audience'}
                    onPress={() => setPicking(true)}
                    style={{ flexDirection: 'row', alignItems: 'center', gap: 5, maxWidth: '100%', paddingHorizontal: uiSpace.md, paddingVertical: 5, borderRadius: uiRadius.pill, borderWidth: 1, borderColor: targeted ? colors.brand : theme.colors.divider }}
                >
                    <Ionicons name={targeted ? 'people' : 'people-outline'} size={13} color={targeted ? colors.brandInk : theme.colors.text} />
                    <Text numberOfLines={1} style={{ flexShrink: 1, ...uiFont.caption, color: targeted ? colors.brandInk : theme.colors.text, ...Typography.default() }}>
                        {targeted ? formatAudienceBadge(audience, options.data?.departments ?? [], zh) : (zh ? '全员' : 'Everyone')}
                    </Text>
                    <Ionicons name="chevron-forward" size={12} color={theme.colors.textSecondary} />
                </Pressable>
            </View>
            <MarketplaceAudienceModal
                visible={picking}
                itemName={name}
                audience={audience}
                options={options}
                onLoadOptions={load}
                onClose={() => setPicking(false)}
                onSave={(next) => { setAudience(next); setPicking(false); }}
            />
        </FloatingBlurShell>
    );
}
