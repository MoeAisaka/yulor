import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { usePaneInset } from '../settings/flatSettings';
import { ItemList } from '@/components/ItemList';
import { Switch } from '@/components/Switch';
import {
    SettingsBadge,
    SettingsBanner,
    SettingsButton,
    SettingsCard,
    SettingsRowIcon,
    useSettingsTokens,
} from '@/components/lmc/settings/settingsPrimitives';
import { Modal } from '@/modal';
import {
    dingtalkConfigGet,
    dingtalkConfigPut,
    dingtalkRunSync,
    type DingtalkConfig,
    type DingtalkConfigPatch,
} from '@/sync/apiDingtalk';
import { invalidateAdminSharingOverview } from '@/sync/adminSharingOverview';
import { t } from '@/text';
import { listRoleProfiles, type RoleProfile } from '@/sync/apiAccounts';
import { ManualApprovalRow } from './ManualApprovalRow';
import { MultiAccessShortcut } from '../settings/MultiAccessPaneShortcut';
import { Field, useFieldInputStyle } from './DingtalkField';

/**
 * Admin-only DingTalk settings: master switch, password switch, app credentials
 * (secret is write-only), redirect URL to register and a manual membership check.
 * The robot itself is set up under multi-device access.
 */
export function DingtalkAdminPanel({ onConfigChanged, onOpenRoleProfiles }: {
    /** The view that opened this panel shows some of the same settings. */
    onConfigChanged?: () => void;
    onOpenRoleProfiles?: () => void;
} = {}) {
    const inset = usePaneInset();
    const tokens = useSettingsTokens();
    const input = useFieldInputStyle();
    const [config, setConfig] = React.useState<DingtalkConfig | null>(null);
    const [callbackUrl, setCallbackUrl] = React.useState('');
    const [appKey, setAppKey] = React.useState('');
    const [corpId, setCorpId] = React.useState('');
    const [appSecret, setAppSecret] = React.useState('');
    const [interval, setIntervalText] = React.useState('');
    const [busy, setBusy] = React.useState(false);
    const [error, setError] = React.useState('');
    const [notice, setNotice] = React.useState('');
    const [profiles, setProfiles] = React.useState<readonly RoleProfile[] | null>(null);

    const apply = React.useCallback((next: { config: DingtalkConfig; callbackUrl: string }) => {
        setConfig(next.config);
        setCallbackUrl(next.callbackUrl);
        setAppKey(next.config.appKeySource === 'stored' ? next.config.appKey ?? '' : '');
        setCorpId(next.config.corpIdSource === 'stored' ? next.config.corpId ?? '' : '');
        setIntervalText(next.config.syncIntervalSource === 'stored' ? String(next.config.syncIntervalMinutes) : '');
        setAppSecret('');
    }, []);

    React.useEffect(() => {
        let active = true;
        void dingtalkConfigGet().then((value) => { if (active) apply(value); }).catch((e) => { if (active) setError((e as Error).message); });
        void listRoleProfiles().then((value) => { if (active) setProfiles(value?.profiles ?? null); }).catch(() => {});
        return () => { active = false; };
    }, [apply]);

    const save = async (patch: DingtalkConfigPatch, successNotice?: string) => {
        setBusy(true);
        setError('');
        setNotice('');
        try {
            apply(await dingtalkConfigPut(patch));
            invalidateAdminSharingOverview();
            onConfigChanged?.();
            if (successNotice) setNotice(successNotice);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    const saveCredentials = () => {
        const patch: DingtalkConfigPatch = {
            appKey: appKey.trim() || null,
            corpId: corpId.trim() || null,
        };
        if (appSecret) patch.appSecret = appSecret;
        const minutes = interval.trim() ? Number(interval.trim()) : null;
        if (minutes !== null && (!Number.isInteger(minutes) || minutes < 5 || minutes > 1440)) {
            setError(t('lmc.sharing.actionFailed'));
            return;
        }
        patch.syncIntervalMinutes = minutes;
        void save(patch, t('dingtalk.admin.saved'));
    };

    const runSync = async () => {
        setBusy(true);
        setError('');
        setNotice('');
        try {
            const { report } = await dingtalkRunSync();
            const text = report.aborted
                ? t('dingtalk.admin.syncAborted')
                : t('dingtalk.admin.syncReport', { total: report.checked, count: report.gone, n: report.suspended });
            setNotice(text);
            Modal.alert(t('dingtalk.admin.runSync'), text);
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setBusy(false);
        }
    };

    if (!config) {
        return (
            <ItemList>
                <ItemGroup title={t('dingtalk.admin.title')} footer={error || undefined}>
                    <Item title={t('dingtalk.admin.title')} loading showChevron={false} showDivider={false} />
                </ItemGroup>
            </ItemList>
        );
    }

    const secretPlaceholder = config.appSecret.source === 'stored'
        ? t('dingtalk.admin.secretKeep')
        : config.appSecret.source === 'env'
            ? t('dingtalk.admin.secretFromEnv')
            : t('dingtalk.admin.secretMissing');

    return (
        <ItemList>
            {!config.multiAccountEnabled && (
                <View style={{ paddingHorizontal: inset, paddingTop: 12 }}>
                    <SettingsBanner tone="warning" icon="alert-circle-outline" message={t('dingtalk.admin.multiAccountRequired')} />
                </View>
            )}
            <ItemGroup title={t('dingtalk.admin.title')} footer={error || notice || undefined}>
                <Item
                    title={t('dingtalk.admin.enable')}
                    subtitle={t('dingtalk.admin.enableHint')}
                    subtitleLines={0}
                    icon={<SettingsRowIcon name="chatbubbles-outline" tone={config.active ? 'success' : 'neutral'} />}
                    rightElement={<Switch
                        value={config.enabled}
                        disabled={busy}
                        accessibilityLabel={t('dingtalk.admin.enable')}
                        onValueChange={(value: boolean) => void save({ enabled: value })}
                    />}
                    showChevron={false}
                />
                <Item
                    title={t('dingtalk.admin.allowPassword')}
                    subtitle={t('dingtalk.admin.allowPasswordHint')}
                    subtitleLines={0}
                    icon={<SettingsRowIcon name="key-outline" tone={config.allowPasswordLogin ? 'neutral' : 'warning'} />}
                    rightElement={<Switch
                        value={config.allowPasswordLogin}
                        disabled={busy}
                        accessibilityLabel={t('dingtalk.admin.allowPassword')}
                        onValueChange={(value: boolean) => void save({ allowPasswordLogin: value })}
                    />}
                    showChevron={false}
                />
                <Item
                    title={t('dingtalk.admin.autoProvisionPending')}
                    subtitle={t('dingtalk.admin.autoProvisionPendingHint')}
                    subtitleLines={0}
                    icon={<SettingsRowIcon name="person-add-outline" tone={config.autoProvisionPending ? 'warning' : 'neutral'} />}
                    rightElement={<Switch
                        testID="dingtalk-admin-auto-provision"
                        value={config.autoProvisionPending === true}
                        disabled={busy}
                        accessibilityLabel={t('dingtalk.admin.autoProvisionPending')}
                        onValueChange={(value: boolean) => void save({ autoProvisionPending: value })}
                    />}
                    showChevron={false}
                    showDivider={config.autoApproveByDepartment !== undefined}
                />
                <ManualApprovalRow config={config} busy={busy} onSave={(patch) => void save(patch)} profiles={profiles} onOpenRoles={onOpenRoleProfiles} />
            </ItemGroup>

            <ItemGroup title={t('dingtalk.admin.credentials')}>
                <View style={{ padding: 16 }}>
                    <SettingsCard style={{ gap: 14 }}>
                        <Field label={t('dingtalk.admin.clientId')} hint={config.appKeySource === 'env' ? `${t('dingtalk.admin.fromEnv')}: ${config.appKey}` : undefined}>
                            <TextInput
                                testID="dingtalk-admin-app-key"
                                accessibilityLabel={t('dingtalk.admin.clientId')}
                                value={appKey}
                                onChangeText={setAppKey}
                                autoCapitalize="none"
                                autoCorrect={false}
                                maxLength={128}
                                placeholder={config.appKeySource === 'env' ? config.appKey ?? '' : 'dingxxxxxxxx'}
                                placeholderTextColor={tokens.theme.colors.textSecondary}
                                style={input}
                            />
                        </Field>
                        <Field label={t('dingtalk.admin.appSecret')}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                <TextInput
                                    testID="dingtalk-admin-app-secret"
                                    accessibilityLabel={t('dingtalk.admin.appSecret')}
                                    value={appSecret}
                                    onChangeText={setAppSecret}
                                    secureTextEntry
                                    autoComplete="off"
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    maxLength={256}
                                    placeholder={secretPlaceholder}
                                    placeholderTextColor={tokens.theme.colors.textSecondary}
                                    style={[input, { flex: 1, minWidth: 180, width: undefined }]}
                                />
                                <SettingsBadge
                                    label={config.appSecret.configured ? t('dingtalk.account.statusBound') : t('dingtalk.admin.secretMissing')}
                                    tone={config.appSecret.configured ? 'success' : 'warning'}
                                    icon={config.appSecret.configured ? 'lock-closed' : 'alert-circle-outline'}
                                />
                            </View>
                        </Field>
                        <Field label={t('dingtalk.admin.corpId')} hint={config.corpIdSource === 'env' ? `${t('dingtalk.admin.fromEnv')}: ${config.corpId}` : undefined}>
                            <TextInput
                                testID="dingtalk-admin-corp-id"
                                accessibilityLabel={t('dingtalk.admin.corpId')}
                                value={corpId}
                                onChangeText={setCorpId}
                                autoCapitalize="none"
                                autoCorrect={false}
                                maxLength={64}
                                placeholder={config.corpIdSource === 'env' ? config.corpId ?? '' : 'dingxxxxxxxx'}
                                placeholderTextColor={tokens.theme.colors.textSecondary}
                                style={input}
                            />
                        </Field>
                        <Field label={t('dingtalk.admin.syncInterval')}>
                            <TextInput
                                testID="dingtalk-admin-interval"
                                accessibilityLabel={t('dingtalk.admin.syncInterval')}
                                value={interval}
                                onChangeText={(v) => setIntervalText(v.replace(/[^0-9]/g, '').slice(0, 4))}
                                keyboardType="number-pad"
                                placeholder={String(config.syncIntervalMinutes)}
                                placeholderTextColor={tokens.theme.colors.textSecondary}
                                style={[input, { maxWidth: 160 }]}
                            />
                        </Field>
                        <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                            <SettingsButton
                                testID="dingtalk-admin-save"
                                label={t('dingtalk.admin.save')}
                                icon="save-outline"
                                variant="primary"
                                loading={busy}
                                disabled={busy}
                                onPress={saveCredentials}
                            />
                        </View>
                    </SettingsCard>
                </View>
            </ItemGroup>

            <ItemGroup title={t('dingtalk.admin.callbackUrl')} footer={t('dingtalk.admin.callbackHint')}>
                <Item
                    title={callbackUrl}
                    titleStyle={{ fontSize: 13 }}
                    icon={<SettingsRowIcon name="return-down-back-outline" />}
                    copy={callbackUrl}
                    showDivider={false}
                />
            </ItemGroup>

            {config.active && (
                <ItemGroup>
                    <Item
                        title={t('dingtalk.admin.runSync')}
                        icon={<SettingsRowIcon name="people-circle-outline" tone="accent" />}
                        onPress={() => void runSync()}
                        loading={busy}
                        disabled={busy}
                        showDivider={false}
                    />
                </ItemGroup>
            )}

            <MultiAccessShortcut testID="dingtalk-admin-multi-access" />
        </ItemList>
    );
}
