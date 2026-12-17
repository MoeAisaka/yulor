import * as React from 'react';
import { TextInput, View } from 'react-native';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { usePaneInset } from '../settings/flatSettings';
import { ItemList } from '@/components/ItemList';
import { Switch } from '@/components/Switch';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import {
    SettingsBadge,
    SettingsBanner,
    SettingsButton,
    SettingsCard,
    SettingsRowIcon,
    SettingsSegmentedControl,
    useSettingsTokens,
} from '@/components/lmc/settings/settingsPrimitives';
import { invalidateAdminSharingOverview } from '@/sync/adminSharingOverview';
import {
    currentOidcCopy,
    oidcConfigGet,
    oidcConfigPut,
    oidcConfigTest,
    type OidcConfig,
    type OidcConfigPatch,
    type OidcDiscoveryTest,
    type OidcTokenAuthMethod,
} from '@/sync/apiOidc';
import {
    buildOidcConfigPatch,
    DEFAULT_DISPLAY_NAME_CLAIM,
    DEFAULT_SCOPES,
    DEFAULT_USERNAME_CLAIM,
    formFromConfig,
    patchSignature,
    type OidcAdminForm,
    type OidcAdminFormField,
} from './oidcAdminForm';

function Field({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }) {
    const tokens = useSettingsTokens();
    return (
        <View style={{ gap: 6 }}>
            <Text style={{ fontSize: 12.5, lineHeight: 17, color: tokens.theme.colors.text, ...Typography.default('semiBold') }}>{label}</Text>
            {children}
            {hint ? <Text style={{ fontSize: 11.5, lineHeight: 16, color: tokens.theme.colors.textSecondary }}>{hint}</Text> : null}
        </View>
    );
}

/**
 * Admin-only single sign-on settings for any OpenID Connect provider: master
 * switch, password switch, provider connection (secret is write-only), advanced
 * endpoint and claim overrides, the redirect URL to register, and a discovery test.
 */
export function OidcAdminPanel() {
    const inset = usePaneInset();
    const tokens = useSettingsTokens();
    const copy = currentOidcCopy().admin;
    const [config, setConfig] = React.useState<OidcConfig | null>(null);
    const [callbackUrl, setCallbackUrl] = React.useState('');
    const [form, setForm] = React.useState<OidcAdminForm | null>(null);
    const savedSignature = React.useRef('');
    const [advancedOpen, setAdvancedOpen] = React.useState(false);
    const [busy, setBusy] = React.useState(false);
    const [testing, setTesting] = React.useState(false);
    const [error, setError] = React.useState('');
    const [notice, setNotice] = React.useState('');
    const [testResult, setTestResult] = React.useState<OidcDiscoveryTest | null>(null);

    const apply = React.useCallback((next: { config: OidcConfig; callbackUrl: string }, keepEdits = false) => {
        setConfig(next.config);
        setCallbackUrl(next.callbackUrl);
        // A toggle saves on its own; it must not wipe what the admin is typing in the form.
        if (keepEdits) return;
        const nextForm = formFromConfig(next.config);
        setForm(nextForm);
        savedSignature.current = patchSignature(nextForm);
    }, []);

    React.useEffect(() => {
        let active = true;
        void oidcConfigGet().then((value) => { if (active) apply(value); }).catch((e) => { if (active) setError((e as Error).message); });
        return () => { active = false; };
    }, [apply]);

    const save = async (patch: OidcConfigPatch, successNotice?: string, keepEdits = false): Promise<boolean> => {
        setBusy(true);
        setError('');
        setNotice('');
        try {
            apply(await oidcConfigPut(patch), keepEdits);
            setTestResult(null);
            invalidateAdminSharingOverview();
            if (successNotice) setNotice(successNotice);
            return true;
        } catch (e) {
            setError((e as Error).message);
            return false;
        } finally {
            setBusy(false);
        }
    };

    const fieldLabel = (field: OidcAdminFormField): string => ({
        displayName: copy.displayName,
        issuer: copy.issuer,
        clientId: copy.clientId,
        clientSecret: copy.clientSecret,
        scopes: copy.scopes,
        tokenAuthMethod: copy.tokenAuthMethod,
        authorizationEndpoint: copy.authorizationEndpoint,
        tokenEndpoint: copy.tokenEndpoint,
        jwksUri: copy.jwksUri,
        userinfoEndpoint: copy.userinfoEndpoint,
        endSessionEndpoint: copy.endSessionEndpoint,
        postLogoutRedirectUri: copy.postLogoutRedirectUri,
        usernameClaim: copy.usernameClaim,
        displayNameClaim: copy.displayNameClaim,
        dingtalkUserIdClaim: copy.dingtalkUserIdClaim,
        dingtalkUnionIdClaim: copy.dingtalkUnionIdClaim,
    })[field];

    /** Validates the form and saves it; resolves false (with the error shown) when nothing was saved. */
    const saveForm = async (successNotice?: string): Promise<boolean> => {
        if (!form) return false;
        const result = buildOidcConfigPatch(form);
        if ('invalid' in result) {
            if (result.invalid !== 'clientSecret' && result.invalid !== 'displayName' && result.invalid !== 'clientId' && result.invalid !== 'scopes') setAdvancedOpen(true);
            setNotice('');
            setError(copy.invalidField(fieldLabel(result.invalid)));
            return false;
        }
        return save(result.patch, successNotice);
    };

    const runTest = async () => {
        if (!form) return;
        setTestResult(null);
        // The test reads the saved settings, so save pending edits first.
        const dirty = patchSignature(form) !== savedSignature.current || form.clientSecret !== '';
        if (dirty && !await saveForm()) return;
        setTesting(true);
        setError('');
        setNotice('');
        try {
            setTestResult(await oidcConfigTest());
        } catch (e) {
            setError((e as Error).message);
        } finally {
            setTesting(false);
        }
    };

    const set = (field: OidcAdminFormField) => (value: string) => {
        setForm((prev) => prev ? { ...prev, [field]: value } : prev);
    };

    const input = {
        borderWidth: 1,
        borderColor: tokens.borderStrong,
        borderRadius: tokens.radius.control,
        backgroundColor: tokens.inputBg,
        paddingHorizontal: 12,
        paddingVertical: 9,
        fontSize: 14,
        color: tokens.theme.colors.text,
        minWidth: 0,
        width: '100%',
    } as const;

    if (!config || !form) {
        return (
            <ItemList>
                <ItemGroup title={copy.title} footer={error || undefined}>
                    <Item title={copy.title} loading showChevron={false} showDivider={false} />
                </ItemGroup>
            </ItemList>
        );
    }

    const textInput = (field: OidcAdminFormField, placeholder: string, extra?: { maxLength?: number; testID?: string }) => (
        <TextInput
            testID={extra?.testID ?? `oidc-admin-${field}`}
            accessibilityLabel={fieldLabel(field)}
            value={form[field]}
            onChangeText={set(field)}
            autoCapitalize="none"
            autoCorrect={false}
            maxLength={extra?.maxLength ?? 512}
            placeholder={placeholder}
            placeholderTextColor={tokens.theme.colors.textSecondary}
            style={input}
        />
    );
    const endpointHint = (value: string | null, source: string | null) => source === 'env' && value ? `${copy.fromEnv}: ${value}` : undefined;

    const secretPlaceholder = config.clientSecret.source === 'stored'
        ? copy.secretKeep
        : config.clientSecret.source === 'env'
            ? copy.secretFromEnv
            : copy.secretMissing;

    return (
        <ItemList>
            {!config.multiAccountEnabled && (
                <View style={{ paddingHorizontal: inset, paddingTop: 12 }}>
                    <SettingsBanner tone="warning" icon="alert-circle-outline" message={copy.multiAccountRequired} />
                </View>
            )}
            <ItemGroup title={copy.title} footer={error || notice || undefined}>
                <Item
                    title={copy.enable}
                    subtitle={copy.enableHint}
                    subtitleLines={0}
                    icon={<SettingsRowIcon name="shield-checkmark-outline" tone={config.active ? 'success' : 'neutral'} />}
                    rightElement={<Switch
                        testID="oidc-admin-enable"
                        value={config.enabled}
                        disabled={busy}
                        accessibilityLabel={copy.enable}
                        onValueChange={(value: boolean) => void save({ enabled: value }, undefined, true)}
                    />}
                    showChevron={false}
                />
                <Item
                    title={copy.allowPassword}
                    subtitle={copy.allowPasswordHint}
                    subtitleLines={0}
                    icon={<SettingsRowIcon name="key-outline" tone={config.allowPasswordLogin ? 'neutral' : 'warning'} />}
                    rightElement={<Switch
                        testID="oidc-admin-allow-password"
                        value={config.allowPasswordLogin}
                        disabled={busy}
                        accessibilityLabel={copy.allowPassword}
                        onValueChange={(value: boolean) => void save({ allowPasswordLogin: value }, undefined, true)}
                    />}
                    showChevron={false}
                />
                <Item
                    title={copy.autoProvisionPending}
                    subtitle={copy.autoProvisionPendingHint}
                    subtitleLines={0}
                    icon={<SettingsRowIcon name="person-add-outline" tone={config.autoProvisionPending ? 'warning' : 'neutral'} />}
                    rightElement={<Switch
                        testID="oidc-admin-auto-provision"
                        value={config.autoProvisionPending === true}
                        disabled={busy}
                        accessibilityLabel={copy.autoProvisionPending}
                        onValueChange={(value: boolean) => void save({ autoProvisionPending: value }, undefined, true)}
                    />}
                    showChevron={false}
                    showDivider={false}
                />
            </ItemGroup>

            <ItemGroup title={copy.callbackUrl} footer={copy.callbackHint}>
                <Item
                    title={callbackUrl}
                    titleStyle={{ fontSize: 13 }}
                    icon={<SettingsRowIcon name="return-down-back-outline" />}
                    copy={callbackUrl}
                    showDivider={false}
                />
            </ItemGroup>

            <ItemGroup title={copy.connection}>
                <View style={{ padding: 16 }}>
                    <SettingsCard style={{ gap: 14 }}>
                        <Field label={copy.displayName} hint={copy.displayNameHint}>
                            {textInput('displayName', config.displayName, { maxLength: 40 })}
                        </Field>
                        <Field label={copy.issuer} hint={endpointHint(config.issuer, config.issuerSource) ?? copy.issuerHint}>
                            {textInput('issuer', config.issuerSource === 'env' ? config.issuer ?? '' : 'https://idp.example.com/realms/main')}
                        </Field>
                        <Field label={copy.clientId} hint={endpointHint(config.clientId, config.clientIdSource)}>
                            {textInput('clientId', config.clientIdSource === 'env' ? config.clientId ?? '' : 'yulor', { maxLength: 256 })}
                        </Field>
                        <Field label={copy.clientSecret}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                                <TextInput
                                    testID="oidc-admin-client-secret"
                                    accessibilityLabel={copy.clientSecret}
                                    value={form.clientSecret}
                                    onChangeText={set('clientSecret')}
                                    secureTextEntry
                                    autoComplete="off"
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    maxLength={512}
                                    placeholder={secretPlaceholder}
                                    placeholderTextColor={tokens.theme.colors.textSecondary}
                                    style={[input, { flex: 1, minWidth: 180, width: undefined }]}
                                />
                                <SettingsBadge
                                    label={config.clientSecret.configured ? copy.secretSaved : copy.secretMissing}
                                    tone={config.clientSecret.configured ? 'success' : 'warning'}
                                    icon={config.clientSecret.configured ? 'lock-closed' : 'alert-circle-outline'}
                                />
                            </View>
                        </Field>
                        <Field label={copy.scopes} hint={copy.scopesHint}>
                            {textInput('scopes', DEFAULT_SCOPES, { maxLength: 256 })}
                        </Field>
                        <Field label={copy.tokenAuthMethod}>
                            <SettingsSegmentedControl<OidcTokenAuthMethod>
                                testIDPrefix="oidc-admin-token-auth"
                                value={form.tokenAuthMethod}
                                disabled={busy}
                                onChange={(next) => setForm((prev) => prev ? { ...prev, tokenAuthMethod: next } : prev)}
                                options={[
                                    { value: 'client_secret_post', label: copy.methodPost },
                                    { value: 'client_secret_basic', label: copy.methodBasic },
                                ]}
                            />
                        </Field>

                        <SettingsButton
                            testID="oidc-admin-advanced-toggle"
                            size="sm"
                            variant="ghost"
                            icon={advancedOpen ? 'chevron-up' : 'chevron-down'}
                            label={advancedOpen ? copy.advancedHide : copy.advancedShow}
                            onPress={() => setAdvancedOpen((v) => !v)}
                        />
                        {advancedOpen && (
                            <View testID="oidc-admin-advanced" style={{ gap: 14 }}>
                                <Text style={{ fontSize: 12, lineHeight: 17, color: tokens.theme.colors.textSecondary }}>
                                    {copy.endpoints} · {copy.endpointsHint}
                                </Text>
                                <Field label={copy.authorizationEndpoint} hint={endpointHint(config.authorizationEndpoint, config.authorizationEndpointSource)}>
                                    {textInput('authorizationEndpoint', 'https://idp.example.com/authorize')}
                                </Field>
                                <Field label={copy.tokenEndpoint} hint={endpointHint(config.tokenEndpoint, config.tokenEndpointSource)}>
                                    {textInput('tokenEndpoint', 'https://idp.example.com/token')}
                                </Field>
                                <Field label={copy.jwksUri} hint={endpointHint(config.jwksUri, config.jwksUriSource)}>
                                    {textInput('jwksUri', 'https://idp.example.com/jwks')}
                                </Field>
                                <Field label={copy.userinfoEndpoint} hint={endpointHint(config.userinfoEndpoint, config.userinfoEndpointSource)}>
                                    {textInput('userinfoEndpoint', 'https://idp.example.com/userinfo')}
                                </Field>
                                <Field label={copy.endSessionEndpoint} hint={endpointHint(config.endSessionEndpoint, config.endSessionEndpointSource)}>
                                    {textInput('endSessionEndpoint', 'https://idp.example.com/logout')}
                                </Field>
                                <Field label={copy.postLogoutRedirectUri} hint={endpointHint(config.postLogoutRedirectUri, config.postLogoutRedirectUriSource)}>
                                    {textInput('postLogoutRedirectUri', 'https://yulor.example.com/')}
                                </Field>
                                <Text style={{ fontSize: 12, lineHeight: 17, color: tokens.theme.colors.textSecondary }}>
                                    {copy.claims} · {copy.claimsHint}
                                </Text>
                                <Field label={copy.usernameClaim}>
                                    {textInput('usernameClaim', DEFAULT_USERNAME_CLAIM, { maxLength: 64 })}
                                </Field>
                                <Field label={copy.displayNameClaim}>
                                    {textInput('displayNameClaim', DEFAULT_DISPLAY_NAME_CLAIM, { maxLength: 64 })}
                                </Field>
                                <Field label={copy.dingtalkUserIdClaim}>
                                    {textInput('dingtalkUserIdClaim', 'dingtalk_userid', { maxLength: 64 })}
                                </Field>
                                <Field label={copy.dingtalkUnionIdClaim}>
                                    {textInput('dingtalkUnionIdClaim', 'dingtalk_unionid', { maxLength: 64 })}
                                </Field>
                            </View>
                        )}

                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
                            <SettingsButton
                                testID="oidc-admin-test"
                                label={testing ? copy.testing : copy.testDiscovery}
                                icon="pulse-outline"
                                variant="secondary"
                                loading={testing}
                                disabled={busy || testing}
                                onPress={() => void runTest()}
                            />
                            <SettingsButton
                                testID="oidc-admin-save"
                                label={copy.save}
                                icon="save-outline"
                                variant="primary"
                                loading={busy}
                                disabled={busy || testing}
                                onPress={() => void saveForm(copy.saved)}
                            />
                        </View>
                        {testResult && (
                            <View testID="oidc-admin-test-result" style={{ gap: 8 }}>
                                <SettingsBanner tone="success" icon="checkmark-circle" message={copy.testOk(testResult.keyCount)} />
                                <Text selectable style={{ fontSize: 11.5, lineHeight: 16, color: tokens.theme.colors.textSecondary }}>
                                    {`${copy.testIssuer}: ${testResult.issuer}`}
                                </Text>
                                <Text selectable style={{ fontSize: 11.5, lineHeight: 16, color: tokens.theme.colors.textSecondary }}>
                                    {`${copy.testEndpoints}: ${[
                                        testResult.authorizationEndpoint,
                                        testResult.tokenEndpoint,
                                        testResult.jwksUri,
                                        testResult.userinfoEndpoint,
                                        testResult.endSessionEndpoint,
                                    ].filter(Boolean).join(' · ')}`}
                                </Text>
                            </View>
                        )}
                    </SettingsCard>
                </View>
            </ItemGroup>
        </ItemList>
    );
}
