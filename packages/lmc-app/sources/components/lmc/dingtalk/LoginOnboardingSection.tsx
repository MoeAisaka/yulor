import * as React from 'react';
import { View } from 'react-native';
import { Item } from '@/components/Item';
import { useSettingsNavigation } from '@/components/lmc/settings/settingsNavigation';
import { SettingsBanner, SettingsCard, SettingsRowIcon } from '@/components/lmc/settings/settingsPrimitives';
import { OidcAdminPanel } from '@/components/lmc/oidc/OidcAdminPanel';
import type { RoleProfile } from '@/sync/apiAccounts';
import { dingtalkConfigGet, dingtalkConfigPut, type DingtalkConfig, type DingtalkConfigPatch } from '@/sync/apiDingtalk';
import { currentOidcCopy } from '@/sync/apiOidc';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';
import { DingtalkAdminPanel } from './DingtalkAdminPanel';
import { ManualApprovalRow } from './ManualApprovalRow';

/**
 * Administrator-only: how people sign in and get an account. Lives with the
 * members, next to the onboarding defaults it feeds.
 */
export function LoginOnboardingSection({ dingtalkEnabled, oidcEnabled, profiles, onOpenRoles }: {
    dingtalkEnabled: boolean;
    oidcEnabled: boolean;
    profiles: readonly RoleProfile[] | null;
    onOpenRoles?: () => void;
}) {
    const settingsNav = useSettingsNavigation();
    const [config, setConfig] = React.useState<DingtalkConfig | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');

    const load = React.useCallback(() => {
        // Without DingTalk settings there is simply no approval switch to show.
        void dingtalkConfigGet().then((value) => setConfig(value.config)).catch(() => {});
    }, []);
    React.useEffect(load, [load]);

    const save = async (patch: DingtalkConfigPatch) => {
        setBusy(true);
        setError('');
        try {
            setConfig((await dingtalkConfigPut(patch)).config);
        } catch (e) {
            setError(e instanceof Error ? e.message : t('lmc.sharing.actionFailed'));
        } finally {
            setBusy(false);
        }
    };

    const openDingtalk = () => {
        if (!settingsNav) {
            void import('./openDingtalkAdmin').then((m) => m.openDingtalkAdmin());
            return;
        }
        settingsNav.pushSubpage({
            key: 'dingtalk-admin',
            title: t('dingtalk.admin.title'),
            render: () => (
                <DingtalkAdminPanel
                    // The panel saves the same settings, so read them again when it changes them.
                    onConfigChanged={load}
                    onOpenRoleProfiles={onOpenRoles && (() => { settingsNav.popSubpage(); onOpenRoles(); })}
                />
            ),
        });
    };
    const openOidc = () => {
        if (!settingsNav) {
            void import('@/components/lmc/oidc/openOidcAdmin').then((m) => m.openOidcAdmin());
            return;
        }
        settingsNav.pushSubpage({ key: 'oidc-admin', title: currentOidcCopy().admin.title, render: () => <OidcAdminPanel /> });
    };

    return (
        <SettingsCard testID="members-login-onboarding" style={{ padding: 0, gap: 0, overflow: 'hidden' }}>
            <View style={{ paddingHorizontal: 16, paddingTop: 12, gap: 8 }}>
                {error ? <SettingsBanner tone="danger" icon="alert-circle-outline" message={error} /> : null}
            </View>
            {config && <ManualApprovalRow config={config} busy={busy} onSave={(patch) => void save(patch)} profiles={profiles} onOpenRoles={onOpenRoles} showDivider />}
            <View testID="members-dingtalk-admin">
                <Item
                    title={isChineseLanguage(getCurrentLanguage()) ? '钉钉登录与组织同步' : 'DingTalk Sign-in & Org Sync'}
                    subtitle={dingtalkEnabled ? t('dingtalk.admin.entryOn') : t('dingtalk.admin.entryOff')}
                    icon={<SettingsRowIcon name="chatbubbles-outline" tone={dingtalkEnabled ? 'success' : 'neutral'} />}
                    onPress={openDingtalk}
                />
            </View>
            <View testID="members-oidc-admin">
                <Item
                    title={currentOidcCopy().admin.entry}
                    subtitle={oidcEnabled ? currentOidcCopy().admin.entryOn : currentOidcCopy().admin.entryOff}
                    icon={<SettingsRowIcon name="shield-checkmark-outline" tone={oidcEnabled ? 'success' : 'neutral'} />}
                    onPress={openOidc}
                    showDivider={false}
                />
            </View>
        </SettingsCard>
    );
}
