import * as React from 'react';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { SettingsBadge, SettingsRowIcon } from '@/components/lmc/settings/settingsPrimitives';
import { Modal } from '@/modal';
import { dingtalkUnbindSelf, startDingtalkBind } from '@/sync/apiDingtalk';
import { getDateLocale, t } from '@/text';
import { refreshDingtalkMe, useDingtalkMe } from './useDingtalkMe';

/** Personal settings: binding status and the one-step link / unlink actions. */
export function DingtalkAccountGroup({ enabled }: { enabled: boolean }) {
    const me = useDingtalkMe(enabled);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');
    if (!enabled || !me) return null;

    const link = async () => {
        setBusy(true);
        setError('');
        try {
            await startDingtalkBind();
        } catch (e) {
            setError(e instanceof Error ? e.message : t('dingtalk.login.startFailed'));
            setBusy(false);
        }
    };
    const unlink = async () => {
        if (!await Modal.confirm(t('dingtalk.account.unlinkConfirmTitle'), t('dingtalk.account.unlinkConfirmBody'), {
            cancelText: t('common.cancel'), confirmText: t('dingtalk.account.unlink'), destructive: true,
        })) return;
        setBusy(true);
        setError('');
        try {
            await dingtalkUnbindSelf();
            await refreshDingtalkMe();
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };
    const boundDate = me.boundAt ? new Date(me.boundAt).toLocaleDateString(getDateLocale()) : '';
    const footer = error
        || (me.bound && !me.canSelfUnbind ? t('dingtalk.account.unlinkAdminOnly') : '')
        || (me.passwordLoginBlocked ? t('dingtalk.account.passwordBlockedNote') : '')
        || undefined;
    return (
        <ItemGroup title={t('dingtalk.account.section')} footer={footer}>
            <Item
                title={t('dingtalk.account.section')}
                subtitle={me.bound ? t('dingtalk.account.boundSubtitle', { date: boundDate }) : t('dingtalk.account.unboundSubtitle')}
                subtitleLines={0}
                icon={<SettingsRowIcon name="chatbubbles-outline" tone={me.bound ? 'success' : 'accent'} />}
                rightElement={<SettingsBadge
                    label={me.bound ? t('dingtalk.account.statusBound') : t('dingtalk.account.statusUnbound')}
                    tone={me.bound ? 'success' : 'warning'}
                    icon={me.bound ? 'checkmark-circle' : 'alert-circle-outline'}
                />}
                showChevron={false}
                showDivider={!me.bound || me.canSelfUnbind}
            />
            {!me.bound && (
                <Item
                    title={t('dingtalk.account.link')}
                    icon={<SettingsRowIcon name="link-outline" tone="accent" />}
                    onPress={() => void link()}
                    loading={busy}
                    disabled={busy}
                    showDivider={false}
                />
            )}
            {me.bound && me.canSelfUnbind && (
                <Item
                    title={t('dingtalk.account.unlink')}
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
