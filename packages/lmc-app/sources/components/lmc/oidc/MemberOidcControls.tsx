import * as React from 'react';
import { View } from 'react-native';
import { Text } from '@/components/StyledText';
import { SettingsBadge, SettingsButton, useSettingsTokens } from '@/components/lmc/settings/settingsPrimitives';
import { Modal } from '@/modal';
import { currentOidcCopy, oidcAdminUnbind, oidcBindings, type OidcBindingRow } from '@/sync/apiOidc';
import { getDateLocale, t } from '@/text';

/**
 * Loads the admin binding list once per change; returns null while the feature
 * is off. A reload that finishes after the feature was switched off (or after
 * a newer reload started) is dropped.
 */
export function useOidcBindings(enabled: boolean) {
    const [rows, setRows] = React.useState<Record<string, OidcBindingRow> | null>(null);
    const seq = React.useRef(0);
    const reload = React.useCallback(async () => {
        const mine = ++seq.current;
        if (!enabled) { setRows(null); return; }
        try {
            const { bindings } = await oidcBindings();
            if (mine === seq.current) setRows(Object.fromEntries(bindings.map((row) => [row.accountId, row])));
        } catch {
            if (mine === seq.current) setRows(null);
        }
    }, [enabled]);
    React.useEffect(() => {
        void reload();
        return () => { seq.current += 1; };
    }, [reload]);
    return { rows, reload };
}

/** Per-member single sign-on status and the admin unlink action inside the member card. */
export function MemberOidcControls({ accountId, binding, disabled, onChanged }: {
    accountId: string;
    binding: OidcBindingRow | null;
    disabled?: boolean;
    onChanged: () => Promise<void> | void;
}) {
    const tokens = useSettingsTokens();
    const copy = currentOidcCopy().members;
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');

    const unlink = async () => {
        if (!await Modal.confirm(copy.unlink, copy.unlinkConfirm, {
            cancelText: t('common.cancel'), confirmText: copy.unlink, destructive: true,
        })) return;
        setBusy(true);
        setError('');
        try {
            await oidcAdminUnbind(accountId);
            await onChanged();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };
    const identity = binding?.preferredUsername || binding?.displayName || '';
    const lastLogin = binding?.lastLoginAt ? new Date(binding.lastLoginAt).toLocaleDateString(getDateLocale()) : copy.noLastLogin;

    return (
        <View testID={`member-oidc-${accountId}`} style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                {binding ? (
                    <SettingsBadge label={identity ? `${copy.linked} · ${identity}` : copy.linked} tone="success" icon="checkmark-circle" />
                ) : (
                    <SettingsBadge label={copy.unlinked} tone="neutral" icon="link-outline" />
                )}
                {binding ? (
                    <SettingsButton
                        size="sm"
                        variant="ghost"
                        icon="unlink-outline"
                        label={copy.unlink}
                        disabled={disabled || busy}
                        loading={busy}
                        onPress={() => void unlink()}
                        testID={`member-oidc-unlink-${accountId}`}
                    />
                ) : null}
            </View>
            {binding ? (
                <Text style={{ fontSize: 11.5, lineHeight: 16, color: tokens.theme.colors.textSecondary }}>
                    {`${copy.lastLogin}: ${lastLogin}`}
                </Text>
            ) : null}
            {!!error && <Text accessibilityRole="alert" style={{ fontSize: 12, lineHeight: 17, color: tokens.tones.danger.fg }}>{error}</Text>}
        </View>
    );
}
