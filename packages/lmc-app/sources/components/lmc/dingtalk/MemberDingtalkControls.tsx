import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Text } from '@/components/StyledText';
import { SettingsBadge, SettingsButton, useSettingsTokens } from '@/components/lmc/settings/settingsPrimitives';
import { Modal } from '@/modal';
import {
    dingtalkAdminBind,
    dingtalkAdminRestore,
    dingtalkAdminUnbind,
    dingtalkBindings,
    type DingtalkBindingRow,
} from '@/sync/apiDingtalk';
import { t } from '@/text';

/** Loads the admin binding list once per change; returns null while the feature is off. */
export function useDingtalkBindings(enabled: boolean) {
    const [rows, setRows] = React.useState<Record<string, DingtalkBindingRow> | null>(null);
    const reload = React.useCallback(async () => {
        if (!enabled) { setRows(null); return; }
        try {
            const { bindings } = await dingtalkBindings();
            setRows(Object.fromEntries(bindings.map((row) => [row.accountId, row])));
        } catch {
            setRows(null);
        }
    }, [enabled]);
    React.useEffect(() => { void reload(); }, [reload]);
    return { rows, reload };
}

/** Per-member DingTalk status and admin actions inside the member card. */
export function MemberDingtalkControls({ accountId, binding, disabled, onChanged }: {
    accountId: string;
    binding: DingtalkBindingRow | null;
    disabled?: boolean;
    onChanged: () => Promise<void> | void;
}) {
    const tokens = useSettingsTokens();
    const [editing, setEditing] = React.useState(false);
    const [userId, setUserId] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');

    const run = async (work: () => Promise<unknown>) => {
        setBusy(true);
        setError('');
        try {
            await work();
            setEditing(false);
            setUserId('');
            await onChanged();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };
    const unlink = async () => {
        if (!await Modal.confirm(t('dingtalk.members.unlink'), t('dingtalk.members.unlinkConfirm'), {
            cancelText: t('common.cancel'), confirmText: t('dingtalk.members.unlink'), destructive: true,
        })) return;
        await run(() => dingtalkAdminUnbind(accountId));
    };
    const restore = async () => {
        if (!await Modal.confirm(t('dingtalk.members.restoreConfirmTitle'), t('dingtalk.members.restoreConfirmBody'), {
            cancelText: t('common.cancel'), confirmText: t('dingtalk.members.restore'),
        })) return;
        await run(() => dingtalkAdminRestore(accountId));
    };
    const off = disabled || busy;

    return (
        <View testID={`member-dingtalk-${accountId}`} style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                {binding?.offboarded ? (
                    <SettingsBadge label={t('dingtalk.members.offboarded')} tone="danger" icon="exit-outline" />
                ) : binding ? (
                    <SettingsBadge label={`${t('dingtalk.members.linked')} · ${binding.userId}`} tone="success" icon="checkmark-circle" />
                ) : (
                    <SettingsBadge label={t('dingtalk.members.unlinked')} tone="neutral" icon="link-outline" />
                )}
                {binding?.offboarded && (
                    <SettingsButton size="sm" variant="secondary" icon="refresh-outline" label={t('dingtalk.members.restore')} disabled={off} onPress={() => void restore()} testID={`member-dingtalk-restore-${accountId}`} />
                )}
                {binding ? (
                    <SettingsButton size="sm" variant="ghost" icon="unlink-outline" label={t('dingtalk.members.unlink')} disabled={off} onPress={() => void unlink()} testID={`member-dingtalk-unlink-${accountId}`} />
                ) : !editing ? (
                    <SettingsButton size="sm" variant="secondary" icon="link-outline" label={t('dingtalk.members.link')} disabled={off} onPress={() => setEditing(true)} testID={`member-dingtalk-link-${accountId}`} />
                ) : null}
            </View>
            {editing && !binding && (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: 10, borderRadius: 11, borderWidth: 1, borderColor: tokens.tones.accent.border, backgroundColor: tokens.cardElevatedBg }}>
                    <TextInput
                        testID={`member-dingtalk-userid-${accountId}`}
                        accessibilityLabel={t('dingtalk.members.userIdPlaceholder')}
                        value={userId}
                        onChangeText={setUserId}
                        autoFocus
                        autoCapitalize="none"
                        autoCorrect={false}
                        maxLength={128}
                        editable={!busy}
                        placeholder={t('dingtalk.members.userIdPlaceholder')}
                        placeholderTextColor={tokens.theme.colors.textSecondary}
                        onSubmitEditing={() => userId.trim() && void run(() => dingtalkAdminBind(accountId, userId.trim()))}
                        style={{ flex: 1, minWidth: 160, height: 32, paddingHorizontal: 10, borderRadius: tokens.radius.control, borderWidth: 1, borderColor: tokens.borderStrong, backgroundColor: tokens.inputBg, color: tokens.theme.colors.text, fontSize: 13 }}
                    />
                    <SettingsButton size="sm" variant="primary" label={t('dingtalk.members.confirmLink')} loading={busy} disabled={busy || !userId.trim()} onPress={() => void run(() => dingtalkAdminBind(accountId, userId.trim()))} />
                    <SettingsButton size="sm" variant="ghost" label={t('common.cancel')} disabled={busy} onPress={() => { setEditing(false); setUserId(''); setError(''); }} />
                </View>
            )}
            {!!error && <Text accessibilityRole="alert" style={{ fontSize: 12, lineHeight: 17, color: tokens.tones.danger.fg }}>{error}</Text>}
        </View>
    );
}
