import React from 'react';
import { Platform, ScrollView, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Typography } from '@/constants/Typography';
import { uiStableGutter } from '@/components/ui/tokens';
import { useDialogInset } from './settings/flatSettings';
import {
    SettingsBadge,
    SettingsBanner,
    SettingsButton,
    SettingsCard,
    useSettingsTokens,
} from './settings/settingsPrimitives';
import type { LmcAccount, MachineDeviceRole, OnboardingPreset, RoleProfile } from '@/sync/apiAccounts';
import type { DingtalkBindingRow } from '@/sync/apiDingtalk';
import type { OidcBindingRow } from '@/sync/apiOidc';
import type { Machine } from '@/sync/storageTypes';
import { t } from '@/text';
import type { SupportedLanguage } from '@/text/_all';
import { formatMemberUsernameWithNote } from '@/utils/lmc/memberDisplayName';
import { getMembersDirectoryCopy } from '@/utils/lmc/membersDirectoryCopy';
import { formatYulorMemberTierBadgeLabel, getYulorTierCopy } from '@/utils/lmc/yulorTierCopy';
import { YulorTierMicroBadge } from './YulorTierMicroBadge';
import { MemberGovernanceEditor } from './MemberGovernanceEditor';
import { RoleProfileStrip } from './RoleProfileStrip';
import { MemberPoolBadges } from './cluster/MemberPoolBadges';
import type { ClusterPoolView } from '@/utils/lmc/clusterPools';
import { MemberDingtalkControls } from './dingtalk/MemberDingtalkControls';
import { MemberOidcControls } from './oidc/MemberOidcControls';
import { currentOidcCopy } from '@/sync/apiOidc';
import { UsernameEditor } from './settings/UsernameEditor';
import { MemberDepartmentRow } from './dingtalk/MemberDepartmentRow';
import { MemberPersonalBotAdminSection } from './dingtalk/MemberPersonalBotAdminSection';

export function memberRoleLabel(role: LmcAccount['role']): string {
    return role === 'admin'
        ? t('lmc.sharing.roleAdmin')
        : role === 'executive'
            ? t('lmc.sharing.roleExecutive')
            : role === 'co_admin'
                ? t('lmc.sharing.roleCoAdmin')
                : t('lmc.sharing.roleMember');
}

/** Initial in a tinted circle: tone follows role, quiet when the account is disabled. */
export function MemberAvatar({ member, size }: { member: LmcAccount; size: number }) {
    const tokens = useSettingsTokens();
    const initial = [...(member.username ?? member.id).trim()].slice(0, 1).join('').toUpperCase() || '?';
    const tone = !member.enabled
        ? tokens.tones.neutral
        : member.role === 'admin'
            ? tokens.tones.accent
            : member.role === 'executive'
                ? tokens.tones.warning
                : member.role === 'co_admin'
                    ? tokens.tones.success
                    : tokens.tones.neutral;
    return (
        <View
            style={{
                width: size,
                height: size,
                borderRadius: size / 2,
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: tone.bg,
                borderWidth: 1,
                borderColor: tone.border,
                flexShrink: 0,
            }}
        >
            <Text style={{ fontSize: size * 0.4, color: tone.fg, ...Typography.default('semiBold') }}>{initial}</Text>
        </View>
    );
}

function SectionTitle({ children }: { children: string }) {
    const { theme } = useUnistyles();
    return (
        <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, paddingHorizontal: 2, ...Typography.default('semiBold') }}>
            {children}
        </Text>
    );
}

/** One hairline-separated key/value row inside an unpadded SettingsCard. */
function DetailRow({ label, first, children }: { label: string; first?: boolean; children: React.ReactNode }) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    return (
        <View
            style={{
                gap: 8,
                paddingHorizontal: 14,
                paddingVertical: 12,
                borderTopWidth: first ? 0 : 1,
                borderTopColor: tokens.divider,
            }}
        >
            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>{label}</Text>
            {children}
        </View>
    );
}

/**
 * Level-2 page for one member: identity, permissions and resources, and the
 * destructive account action. Everything the old inline card offered lives here.
 */
export function MemberDetailView({
    member,
    isSelf,
    isSoleEnabledAdmin,
    busy,
    error,
    machines,
    machineRoles,
    clusterPools = [],
    savedDefaultPreset,
    roleProfiles = null,
    dingtalkRows,
    oidcRows = null,
    language,
    onBack,
    onUpdate,
    onSaveNote,
    onRenameUsername,
    onReload,
    onDingtalkChanged,
    onOidcChanged,
    onOpenSharedResources,
}: {
    member: LmcAccount;
    isSelf: boolean;
    isSoleEnabledAdmin: boolean;
    busy: boolean;
    error?: string;
    machines: readonly Machine[];
    machineRoles: Record<string, MachineDeviceRole>;
    /** Pool names for the member's badges; empty on servers without pools. */
    clusterPools?: readonly ClusterPoolView[];
    savedDefaultPreset: OnboardingPreset | null;
    /** Null on servers without Role Profiles. */
    roleProfiles?: readonly RoleProfile[] | null;
    dingtalkRows: Record<string, DingtalkBindingRow> | null;
    /** Single sign-on bindings per member; null while the feature is off. */
    oidcRows?: Record<string, OidcBindingRow> | null;
    language: SupportedLanguage;
    onBack: () => void;
    onUpdate: (member: LmcAccount, patch: Pick<LmcAccount, 'role' | 'enabled'>) => Promise<void> | void;
    onSaveNote: (member: LmcAccount, note: string | null) => Promise<boolean> | boolean | Promise<void> | void;
    /** Admin rename: only the sign-in name changes; account id and DingTalk binding stay. */
    onRenameUsername: (member: LmcAccount, username: string) => Promise<unknown>;
    onReload: () => Promise<void> | void;
    onDingtalkChanged: () => Promise<void> | void;
    onOidcChanged?: () => Promise<void> | void;
    onOpenSharedResources: (member: LmcAccount, displayName: string) => void;
}) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const inset = useDialogInset();
    const copy = getMembersDirectoryCopy(language);
    const tierCopy = getYulorTierCopy(language);
    const displayName = formatMemberUsernameWithNote(member.username, member.adminNote, member.id);
    const [editingNote, setEditingNote] = React.useState(false);
    const [noteDraft, setNoteDraft] = React.useState('');
    // Bumped when a role is applied: the editor holds its own copy of the permissions, and
    // saving that stale copy would undo the role.
    const [policyRevision, setPolicyRevision] = React.useState(0);
    const outdated = (member.yulorTier?.outdatedCompanionCount ?? 0) > 0;
    const submitNote = async (next: string | null) => {
        const result = await onSaveNote(member, next);
        if (result !== false) {
            setEditingNote(false);
        }
    };

    return (
        <View testID="member-detail-view" style={{ flex: 1, minHeight: 0 }}>
            <View style={{ paddingHorizontal: inset, paddingVertical: 8, borderBottomWidth: 1, borderBottomColor: tokens.divider }}>
                <Pressable
                    testID="member-detail-back"
                    accessibilityRole="button"
                    accessibilityLabel={copy.backToList}
                    onPress={onBack}
                    style={({ pressed }) => ({
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 4,
                        alignSelf: 'flex-start',
                        minHeight: 32,
                        // Hangs the padding outside the column, so the chevron lines up with the cards below.
                        marginLeft: -6,
                        paddingLeft: 6,
                        paddingRight: 12,
                        borderRadius: 9,
                        opacity: pressed ? 0.7 : 1,
                    })}
                >
                    <Ionicons name="chevron-back" size={16} color={theme.colors.textSecondary} />
                    <Text style={{ fontSize: 14, lineHeight: 20, color: theme.colors.textSecondary, ...Typography.default('semiBold'), fontWeight: '500' }}>
                        {copy.backToList}
                    </Text>
                </Pressable>
            </View>

            <ScrollView
                style={[{ flexGrow: 0, flexShrink: 1 }, Platform.OS === 'web' && uiStableGutter]}
                contentContainerStyle={{ paddingHorizontal: inset, paddingVertical: 16, gap: 16 }}
                keyboardShouldPersistTaps="handled"
            >
                {error ? (
                    <SettingsBanner
                        testID="member-detail-error"
                        tone="danger"
                        icon="alert-circle-outline"
                        message={error}
                    />
                ) : null}

                {/* Identity hero */}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <MemberAvatar member={member} size={42} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 16, lineHeight: 24, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {displayName}
                            </Text>
                            {isSelf ? <SettingsBadge label={t('lmc.sharing.meBadge')} tone="neutral" /> : null}
                            {!member.enabled ? <SettingsBadge label={t('lmc.sharing.disabledBadge')} tone="danger" /> : null}
                        </View>
                        <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary }}>
                            {[member.username ? `@${member.username}` : null, memberRoleLabel(member.role)].filter(Boolean).join(' · ')}
                        </Text>
                        <MemberPoolBadges member={member} pools={clusterPools} showUnrestricted />
                    </View>
                    <View style={{ alignItems: 'flex-end', gap: 4, flexShrink: 0 }}>
                        {member.yulorTier ? (
                            <YulorTierMicroBadge
                                testID={`member-detail-tier-${member.id}`}
                                tier={member.yulorTier.tier}
                                label={formatYulorMemberTierBadgeLabel(tierCopy, member.yulorTier)}
                            />
                        ) : null}
                        {outdated ? (
                            <SettingsBadge
                                testID={`member-detail-upgradable-${member.id}`}
                                label={copy.upgradable}
                                tone="warning"
                                icon="arrow-up-circle-outline"
                            />
                        ) : null}
                    </View>
                </View>

                {/* Section 1: identity and account */}
                <View style={{ gap: 8 }}>
                    <SectionTitle>{copy.sectionIdentity}</SectionTitle>
                    <SettingsCard padded={false}>
                        <DetailRow label={copy.usernameLabel} first>
                            <UsernameEditor
                                testIDPrefix={`member-username-${member.id}`}
                                value={member.username ?? ''}
                                language={language}
                                disabled={busy}
                                onSave={(username) => onRenameUsername(member, username)}
                            />
                        </DetailRow>

                        <DetailRow label={copy.noteLabel}>
                            {editingNote ? (
                                <View
                                    testID={`member-note-editor-${member.id}`}
                                    style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}
                                >
                                    <TextInput
                                        testID={`member-note-input-${member.id}`}
                                        accessibilityLabel={copy.noteLabel}
                                        value={noteDraft}
                                        onChangeText={setNoteDraft}
                                        maxLength={64}
                                        autoFocus
                                        editable={!busy}
                                        placeholder={copy.notePlaceholder}
                                        placeholderTextColor={theme.colors.textSecondary}
                                        returnKeyType="done"
                                        onSubmitEditing={() => void submitNote(noteDraft)}
                                        style={{
                                            flex: 1,
                                            minWidth: 160,
                                            height: 34,
                                            paddingHorizontal: 10,
                                            borderRadius: 8,
                                            borderWidth: 1,
                                            borderColor: tokens.borderStrong,
                                            backgroundColor: tokens.inputBg,
                                            color: theme.colors.text,
                                            fontSize: 13,
                                        }}
                                    />
                                    <SettingsButton
                                        testID={`member-note-save-${member.id}`}
                                        size="sm"
                                        variant="primary"
                                        disabled={busy}
                                        label={copy.noteSave}
                                        onPress={() => void submitNote(noteDraft)}
                                    />
                                    {member.adminNote ? (
                                        <SettingsButton
                                            testID={`member-note-clear-${member.id}`}
                                            size="sm"
                                            variant="danger"
                                            disabled={busy}
                                            label={copy.noteClear}
                                            onPress={() => void submitNote(null)}
                                        />
                                    ) : null}
                                    <SettingsButton
                                        size="sm"
                                        variant="ghost"
                                        disabled={busy}
                                        label={t('common.cancel')}
                                        onPress={() => { setEditingNote(false); setNoteDraft(''); }}
                                    />
                                </View>
                            ) : (
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                                    <Text
                                        numberOfLines={2}
                                        style={{ flex: 1, minWidth: 0, fontSize: 14, lineHeight: 20, color: member.adminNote ? theme.colors.text : theme.colors.textSecondary }}
                                    >
                                        {member.adminNote || '—'}
                                    </Text>
                                    <SettingsButton
                                        testID={`member-note-edit-${member.id}`}
                                        size="sm"
                                        variant="secondary"
                                        icon="create-outline"
                                        disabled={busy}
                                        label={copy.noteEdit}
                                        onPress={() => { setNoteDraft(member.adminNote ?? ''); setEditingNote(true); }}
                                    />
                                </View>
                            )}
                        </DetailRow>

                        <DetailRow label={copy.roleLabel}>
                            <View
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    alignSelf: 'flex-start',
                                    borderRadius: 10,
                                    borderWidth: 1,
                                    borderColor: tokens.border,
                                    backgroundColor: tokens.trackBg,
                                    padding: 2,
                                    gap: 2,
                                }}
                            >
                                {(['member', 'co_admin', 'executive', 'admin'] as const).map((nextRole) => {
                                    const activeRole = member.role === nextRole;
                                    const roleDisabled = activeRole || (isSoleEnabledAdmin && nextRole !== 'admin') || busy;
                                    return (
                                        <Pressable
                                            key={nextRole}
                                            testID={`member-role-${member.id}-${nextRole}`}
                                            accessibilityRole="button"
                                            accessibilityState={{ selected: activeRole, disabled: roleDisabled }}
                                            disabled={roleDisabled}
                                            onPress={() => void onUpdate(member, { role: nextRole, enabled: member.enabled })}
                                            style={({ pressed }) => ({
                                                paddingHorizontal: 12,
                                                height: 30,
                                                borderRadius: 7.5,
                                                alignItems: 'center',
                                                justifyContent: 'center',
                                                backgroundColor: activeRole ? tokens.thumbBg : 'transparent',
                                                borderWidth: 1,
                                                borderColor: activeRole ? tokens.borderStrong : 'transparent',
                                                opacity: !activeRole && roleDisabled ? 0.45 : pressed ? 0.72 : 1,
                                            })}
                                        >
                                            <StableTabLabel
                                                label={memberRoleLabel(nextRole)}
                                                active={activeRole}
                                                color={activeRole ? theme.colors.text : theme.colors.textSecondary}
                                                style={{ fontSize: 13, lineHeight: 18 }}
                                            />
                                        </Pressable>
                                    );
                                })}
                            </View>
                        </DetailRow>

                        {dingtalkRows ? (
                            <DetailRow label={copy.dingtalkIdLabel}>
                                <MemberDingtalkControls
                                    accountId={member.id}
                                    binding={dingtalkRows[member.id] ?? null}
                                    disabled={busy}
                                    onChanged={onDingtalkChanged}
                                />
                            </DetailRow>
                        ) : null}

                        {dingtalkRows ? (
                            <DetailRow label={t('orgAccess.department.label')}>
                                <MemberDepartmentRow
                                    accountId={member.id}
                                    department={member.department ?? null}
                                    disabled={busy}
                                    onChanged={onReload}
                                />
                            </DetailRow>
                        ) : null}

                        {oidcRows ? (
                            <DetailRow label={currentOidcCopy().members.label}>
                                <MemberOidcControls
                                    accountId={member.id}
                                    binding={oidcRows[member.id] ?? null}
                                    disabled={busy}
                                    onChanged={onOidcChanged ?? (() => undefined)}
                                />
                            </DetailRow>
                        ) : null}
                    </SettingsCard>
                </View>

                {/* Section 2: permissions and resources */}
                <View style={{ gap: 8 }}>
                    <SectionTitle>{copy.sectionAccess}</SectionTitle>
                    {roleProfiles && !isSelf && member.role !== 'admin' ? (
                        <RoleProfileStrip
                            member={member}
                            profiles={roleProfiles}
                            disabled={busy}
                            onApplied={async () => {
                                await onReload();
                                setPolicyRevision((value) => value + 1);
                            }}
                            onCreated={onReload}
                        />
                    ) : null}
                    <MemberGovernanceEditor
                        key={`${member.id}:${policyRevision}`}
                        member={member}
                        isSelf={isSelf}
                        machines={machines}
                        machineRoles={machineRoles}
                        defaultPreset={savedDefaultPreset}
                        dingtalkEnabled={dingtalkRows !== null}
                        onSaved={onReload}
                    />
                    {dingtalkRows && (member.role === 'admin' || member.effectivePolicy?.dingtalkBotAccess?.personalBot === true) ? (
                        <MemberPersonalBotAdminSection accountId={member.id} disabled={busy} />
                    ) : null}
                    <Pressable
                        testID="member-detail-shared-resources"
                        accessibilityRole="button"
                        accessibilityLabel={t('lmc.sharing.sharedResources')}
                        disabled={busy}
                        onPress={() => onOpenSharedResources(member, displayName)}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 10,
                            minHeight: 52,
                            paddingHorizontal: 14,
                            paddingVertical: 10,
                            borderRadius: tokens.radius.card,
                            borderWidth: 1,
                            borderColor: tokens.border,
                            backgroundColor: tokens.cardBg,
                            opacity: busy ? 0.5 : pressed ? 0.75 : 1,
                        })}
                    >
                        <Ionicons name="share-social-outline" size={18} color={theme.colors.textSecondary} />
                        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                            <Text numberOfLines={1} style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold'), fontWeight: '500' }}>
                                {t('lmc.sharing.sharedResources')}
                            </Text>
                            <Text numberOfLines={2} style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                                {copy.sharedResourcesHint}
                            </Text>
                        </View>
                        <Ionicons name="chevron-forward" size={16} color={theme.colors.textSecondary} />
                    </Pressable>
                </View>

                {/* Section 3: danger zone (never for the signed-in admin) */}
                {!isSelf && (
                    <View style={{ gap: 8 }}>
                        <SectionTitle>{copy.sectionDanger}</SectionTitle>
                        <SettingsCard testID="member-detail-danger" style={{ borderColor: tokens.tones.danger.border }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 12 }}>
                                <Text style={{ flex: 1, minWidth: 200, fontSize: 13, lineHeight: 18, color: theme.colors.textSecondary }}>
                                    {member.enabled ? copy.disableCaption : copy.enableCaption}
                                </Text>
                                <SettingsButton
                                    testID={`member-toggle-enabled-${member.id}`}
                                    size="sm"
                                    variant={member.enabled ? 'danger' : 'secondary'}
                                    icon={member.enabled ? 'pause-circle-outline' : 'play-circle-outline'}
                                    disabled={busy || isSoleEnabledAdmin}
                                    label={member.enabled ? t('lmc.sharing.disable') : t('lmc.sharing.enable')}
                                    onPress={() => void onUpdate(member, { role: member.role, enabled: !member.enabled })}
                                />
                            </View>
                        </SettingsCard>
                    </View>
                )}
            </ScrollView>
        </View>
    );
}
