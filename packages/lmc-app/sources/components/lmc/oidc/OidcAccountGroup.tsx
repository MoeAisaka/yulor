import * as React from 'react';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { SettingsBadge, SettingsRowIcon } from '@/components/lmc/settings/settingsPrimitives';
import { Modal } from '@/modal';
import { currentOidcCopy, oidcUnbindSelf, startOidcBind } from '@/sync/apiOidc';
import { getDateLocale, t } from '@/text';
import { refreshOidcMe, useOidcMe } from './useOidcMe';

/** Personal settings: binding status and the one-step link / unlink actions. */
export function OidcAccountGroup({ enabled }: { enabled: boolean }) {
    const me = useOidcMe(enabled);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');
    if (!enabled || !me) return null;

    const copy = currentOidcCopy().account;
    const name = me.displayName;
    const link = async () => {
        setBusy(true);
        setError('');
        try {
            await startOidcBind(); // leaves the page on success
        } catch (e) {
            setError(e instanceof Error ? e.message : currentOidcCopy().login.startFailed);
            setBusy(false);
        }
    };
    const unlink = async () => {
        if (!await Modal.confirm(copy.unlinkConfirmTitle, copy.unlinkConfirmBody(name), {
            cancelText: t('common.cancel'), confirmText: copy.unlink, destructive: true,
        })) return;
        setBusy(true);
        setError('');
        try {
            await oidcUnbindSelf();
            await refreshOidcMe();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };
    const boundDate = me.boundAt ? new Date(me.boundAt).toLocaleDateString(getDateLocale()) : '';
    const identity = me.preferredUsername || me.oidcDisplayName || '';
    const footer = error
        || (me.bound && !me.canSelfUnbind ? copy.unlinkAdminOnly : '')
        || (me.passwordLoginBlocked ? copy.passwordBlockedNote : '')
        || undefined;
    return (
        <ItemGroup title={copy.section} footer={footer}>
            <Item
                title={name}
                subtitle={me.bound ? copy.boundSubtitle(name, identity, boundDate) : copy.unboundSubtitle(name)}
                subtitleLines={0}
                icon={<SettingsRowIcon name="shield-checkmark-outline" tone={me.bound ? 'success' : 'accent'} />}
                rightElement={<SettingsBadge
                    label={me.bound ? copy.statusBound : copy.statusUnbound}
                    tone={me.bound ? 'success' : 'warning'}
                    icon={me.bound ? 'checkmark-circle' : 'alert-circle-outline'}
                />}
                showChevron={false}
                showDivider={!me.bound || me.canSelfUnbind}
            />
            {!me.bound && (
                <Item
                    title={copy.link(name)}
                    icon={<SettingsRowIcon name="link-outline" tone="accent" />}
                    onPress={() => void link()}
                    loading={busy}
                    disabled={busy}
                    showDivider={false}
                />
            )}
            {me.bound && me.canSelfUnbind && (
                <Item
                    title={copy.unlink}
                    destructive
                    showChevron={false}
                    onPress={() => void unlink()}
                    loading={busy}
                    disabled={busy}
                    showDivider={false}
                />
            )}
        </ItemGroup>
    );
}
