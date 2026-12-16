import * as React from 'react';
import { uiTones } from '@/components/ui/tokens';
import { ActivityIndicator, Platform, TextInput, View } from 'react-native';
import { Switch } from '@/components/Switch';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { lmcColors } from './lmcColors';
import {
    getMemberManagedMarketplace,
    revokeMemberManagedItem,
    revokeMemberManagedSecret,
    upsertMemberManagedItem,
    upsertMemberManagedSecret,
    wipeAllMemberManagedSecrets,
    type DatabasePermission,
    type DatabaseType,
    type ManagedSecretMetadata,
    type ManagedSecretSlotView,
    type MarketplaceItemView,
    type SecretSlotType,
} from '@/sync/apiMarketplace';

const SECRET_TYPE_OPTIONS: Array<{
    type: SecretSlotType;
    labelZh: string;
    labelEn: string;
    icon: keyof typeof Ionicons.glyphMap;
    accent: string;
}> = [
    { type: 'api_key', labelZh: 'API Key', labelEn: 'API Key', icon: 'key-outline', accent: '#2563EB' },
    { type: 'ssh', labelZh: 'SSH 主机', labelEn: 'SSH Host', icon: 'terminal-outline', accent: '#7C3AED' },
    { type: 'account', labelZh: '账号密码', labelEn: 'Account', icon: 'person-circle-outline', accent: '#0891B2' },
    { type: 'database', labelZh: '数据库权限', labelEn: 'Database', icon: 'server-outline', accent: '#D97706' },
    { type: 'custom', labelZh: '其他密钥', labelEn: 'Custom', icon: 'lock-closed-outline', accent: '#4B5563' },
];

const DB_TYPE_OPTIONS: Array<{ value: DatabaseType; label: string; defaultPort: string }> = [
    { value: 'mysql', label: 'MySQL', defaultPort: '3306' },
    { value: 'postgresql', label: 'PostgreSQL', defaultPort: '5432' },
    { value: 'redis', label: 'Redis', defaultPort: '6379' },
    { value: 'mongodb', label: 'MongoDB', defaultPort: '27017' },
    { value: 'clickhouse', label: 'ClickHouse', defaultPort: '8123' },
];

const DB_PERMISSION_OPTIONS: Array<{ value: DatabasePermission; labelZh: string; labelEn: string; tone: 'success' | 'warning' | 'danger' }> = [
    { value: 'read_only', labelZh: '只读', labelEn: 'Read Only', tone: 'success' },
    { value: 'read_write', labelZh: '读写', labelEn: 'Read/Write', tone: 'warning' },
    { value: 'admin', labelZh: '管理', labelEn: 'Admin', tone: 'danger' },
];

function getTypeMeta(type: SecretSlotType | undefined) {
    return SECRET_TYPE_OPTIONS.find((opt) => opt.type === type) ?? SECRET_TYPE_OPTIONS[0];
}

function summarizeSlotMetadata(slot: ManagedSecretSlotView, zh: boolean): string {
    const m = slot.metadata ?? {};
    const type = slot.secretType ?? 'api_key';
    if (type === 'ssh') {
        const hostPart = [m.username ? `${m.username}@` : '', m.host || '', m.port ? `:${m.port}` : ''].join('');
        const aliasPart = m.alias ? `ssh ${m.alias}` : '';
        const authPart = m.authMethod === 'password' ? (zh ? '密码认证' : 'Password') : (zh ? '私钥认证' : 'Private Key');
        return [aliasPart, hostPart, authPart].filter(Boolean).join(' · ');
    }
    if (type === 'database') {
        const permMeta = DB_PERMISSION_OPTIONS.find((p) => p.value === m.permission);
        const permLabel = permMeta ? (zh ? permMeta.labelZh : permMeta.labelEn) : '';
        const endpoint = [m.host, m.port ? `:${m.port}` : ''].join('');
        return [m.dbType?.toUpperCase(), endpoint, m.database ? `/${m.database}` : '', m.username ? `(${m.username})` : '', permLabel]
            .filter(Boolean)
            .join(' · ');
    }
    if (type === 'account') {
        return [m.service, m.username ? `${zh ? '账号' : 'User'}: ${m.username}` : '', m.loginUrl].filter(Boolean).join(' · ');
    }
    return [m.service, m.format ? m.format.toUpperCase() : ''].filter(Boolean).join(' · ');
}

export const MemberManagedSecretsSection = React.memo(function MemberManagedSecretsSection({
    accountId,
    displayName,
}: {
    accountId: string;
    displayName: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());

    const [loading, setLoading] = React.useState(true);
    const [error, setError] = React.useState<string | null>(null);
    const [items, setItems] = React.useState<MarketplaceItemView[]>([]);
    const [managedItemIds, setManagedItemIds] = React.useState<string[]>([]);
    const [secrets, setSecrets] = React.useState<ManagedSecretSlotView[]>([]);
    const [activeTab, setActiveTab] = React.useState<'mcp' | 'secrets'>('mcp');

    // MCP managed item editor state
    const [selectedItemId, setSelectedItemId] = React.useState<string>('');
    const [itemEnabled, setItemEnabled] = React.useState(true);
    const [itemLocked, setItemLocked] = React.useState(true);
    const [itemConfigDraft, setItemConfigDraft] = React.useState<Record<string, string>>({});
    const [itemSecretDraft, setItemSecretDraft] = React.useState<Record<string, string>>({});
    const [savingItem, setSavingItem] = React.useState(false);

    // Multi-type secret vault form state
    const [secretType, setSecretType] = React.useState<SecretSlotType>('api_key');
    const [secretKey, setSecretKey] = React.useState('');
    const [secretDesc, setSecretDesc] = React.useState('');
    const [secretInjectEnv, setSecretInjectEnv] = React.useState(false);
    const [isRotatingKey, setIsRotatingKey] = React.useState<string | null>(null);

    // Non-secret metadata fields
    const [metaService, setMetaService] = React.useState('');
    const [metaHost, setMetaHost] = React.useState('');
    const [metaPort, setMetaPort] = React.useState('');
    const [metaUsername, setMetaUsername] = React.useState('');
    const [metaAlias, setMetaAlias] = React.useState('');
    const [metaAuthMethod, setMetaAuthMethod] = React.useState<'private_key' | 'password'>('private_key');
    const [metaLoginUrl, setMetaLoginUrl] = React.useState('');
    const [metaDbType, setMetaDbType] = React.useState<DatabaseType>('mysql');
    const [metaDatabase, setMetaDatabase] = React.useState('');
    const [metaDbPermission, setMetaDbPermission] = React.useState<DatabasePermission>('read_only');
    const [metaCustomFormat, setMetaCustomFormat] = React.useState<'text' | 'json' | 'pem'>('text');

    // Write-only secret fields
    const [secretValue, setSecretValue] = React.useState('');
    const [secretPassword, setSecretPassword] = React.useState('');
    const [secretPrivateKey, setSecretPrivateKey] = React.useState('');
    const [secretPassphrase, setSecretPassphrase] = React.useState('');
    const [secretTotp, setSecretTotp] = React.useState('');
    const [secretConnectionUri, setSecretConnectionUri] = React.useState('');
    const [savingSecret, setSavingSecret] = React.useState(false);

    const resetSecretForm = React.useCallback((nextType: SecretSlotType = 'api_key') => {
        setSecretType(nextType);
        setSecretKey('');
        setSecretDesc('');
        setSecretInjectEnv(false);
        setIsRotatingKey(null);
        setMetaService('');
        setMetaHost('');
        setMetaPort(nextType === 'ssh' ? '22' : nextType === 'database' ? '3306' : '');
        setMetaUsername('');
        setMetaAlias('');
        setMetaAuthMethod('private_key');
        setMetaLoginUrl('');
        setMetaDbType('mysql');
        setMetaDatabase('');
        setMetaDbPermission('read_only');
        setMetaCustomFormat('text');
        setSecretValue('');
        setSecretPassword('');
        setSecretPrivateKey('');
        setSecretPassphrase('');
        setSecretTotp('');
        setSecretConnectionUri('');
    }, []);

    const handleSelectSecretType = (nextType: SecretSlotType) => {
        setSecretType(nextType);
        if (!metaPort) {
            if (nextType === 'ssh') setMetaPort('22');
            else if (nextType === 'database') setMetaPort(DB_TYPE_OPTIONS.find((d) => d.value === metaDbType)?.defaultPort ?? '3306');
        }
    };

    const load = React.useCallback(async () => {
        setLoading(true);
        setError(null);
        try {
            const res = await getMemberManagedMarketplace(accountId);
            setItems(res.items);
            setManagedItemIds(res.managedItemIds);
            setSecrets(res.managedSecrets);
        } catch (err) {
            setError(err instanceof Error ? err.message : (zh ? '加载成员密钥托管失败' : 'Failed to load managed secrets'));
        } finally {
            setLoading(false);
        }
    }, [accountId, zh]);

    React.useEffect(() => {
        void load();
    }, [load]);

    const configurableMcps = React.useMemo(
        () => items.filter((i) => i.kind === 'mcp' && i.mcp?.transport !== 'builtin' && i.policy !== 'disabled'),
        [items],
    );

    const selectedItem = React.useMemo(
        () => configurableMcps.find((i) => i.id === selectedItemId) ?? null,
        [configurableMcps, selectedItemId],
    );

    const selectMcpItem = (item: MarketplaceItemView) => {
        setSelectedItemId(item.id);
        setItemEnabled(item.enabled || true);
        setItemLocked(item.lockReason === 'admin_managed' ? true : true);
        const cfg: Record<string, string> = {};
        for (const f of item.fields) {
            if (typeof f.value === 'string') cfg[f.key] = f.value;
        }
        setItemConfigDraft(cfg);
        setItemSecretDraft({});
    };

    const handleSaveManagedItem = async () => {
        if (!selectedItem) return;
        setSavingItem(true);
        setError(null);
        try {
            const config: Record<string, string> = {};
            const secretPayload: Record<string, string> = {};
            for (const spec of selectedItem.mcp?.fields ?? []) {
                if (spec.secret) {
                    const v = (itemSecretDraft[spec.key] ?? '').trim();
                    if (v) secretPayload[spec.key] = v;
                } else {
                    const v = (itemConfigDraft[spec.key] ?? '').trim();
                    if (v) config[spec.key] = v;
                }
            }
            await upsertMemberManagedItem(accountId, selectedItem.id, {
                enabled: itemEnabled,
                locked: itemLocked,
                ...(Object.keys(config).length > 0 ? { config } : {}),
                ...(Object.keys(secretPayload).length > 0 ? { secrets: secretPayload } : {}),
            });
            setItemSecretDraft({});
            await load();
        } catch (err) {
            setError(err instanceof Error ? err.message : (zh ? '保存托管配置失败' : 'Failed to save managed item'));
        } finally {
            setSavingItem(false);
        }
    };

    const handleRevokeManagedItem = async (itemId: string) => {
        setSavingItem(true);
        try {
            await revokeMemberManagedItem(accountId, itemId);
            if (selectedItemId === itemId) setSelectedItemId('');
            await load();
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setSavingItem(false);
        }
    };

    const handleSaveSecretSlot = async () => {
        const cleanKey = secretKey.trim().toUpperCase();
        if (!cleanKey || !/^[A-Z][A-Z0-9_]{1,63}$/.test(cleanKey)) {
            setError(zh ? '请填写大写字母开头的密钥名称（如 PROD_SSH、ORDER_DB_RO、DINGTALK_TOKEN）' : 'Secret key must be UPPER_SNAKE_CASE (e.g. PROD_SSH, ORDER_DB_RO)');
            return;
        }

        const metadata: ManagedSecretMetadata = {};
        const secretFields: Record<string, string> = {};
        let value: string | undefined;

        if (secretType === 'api_key' || secretType === 'custom') {
            if (metaService.trim()) metadata.service = metaService.trim();
            if (secretType === 'custom') metadata.format = metaCustomFormat;
            if (secretValue.trim()) value = secretValue.trim();
            if (!value && isRotatingKey !== cleanKey) {
                setError(zh ? '请填写密钥明文内容' : 'Secret value is required');
                return;
            }
        } else if (secretType === 'ssh') {
            if (!metaHost.trim()) {
                setError(zh ? '请填写 SSH 主机地址（IP 或域名）' : 'SSH host is required');
                return;
            }
            metadata.host = metaHost.trim();
            metadata.port = (metaPort.trim() || '22');
            if (metaUsername.trim()) metadata.username = metaUsername.trim();
            if (metaAlias.trim()) metadata.alias = metaAlias.trim();
            metadata.authMethod = metaAuthMethod;
            if (metaAuthMethod === 'private_key') {
                if (secretPrivateKey.trim()) secretFields.privateKey = secretPrivateKey.trim();
                if (secretPassphrase.trim()) secretFields.passphrase = secretPassphrase.trim();
                if (!secretFields.privateKey && isRotatingKey !== cleanKey) {
                    setError(zh ? '请粘贴 SSH 私钥内容（PEM / OpenSSH 格式）' : 'SSH private key is required');
                    return;
                }
            } else {
                if (secretPassword.trim()) secretFields.password = secretPassword.trim();
                if (!secretFields.password && isRotatingKey !== cleanKey) {
                    setError(zh ? '请填写 SSH 登录密码' : 'SSH password is required');
                    return;
                }
            }
        } else if (secretType === 'account') {
            if (metaService.trim()) metadata.service = metaService.trim();
            if (metaLoginUrl.trim()) metadata.loginUrl = metaLoginUrl.trim();
            if (metaUsername.trim()) metadata.username = metaUsername.trim();
            if (secretPassword.trim()) secretFields.password = secretPassword.trim();
            if (secretTotp.trim()) secretFields.totpSecret = secretTotp.trim();
            if (!secretFields.password && !secretFields.totpSecret && isRotatingKey !== cleanKey) {
                setError(zh ? '请填写账号密码或 2FA 密钥' : 'Password or TOTP secret is required');
                return;
            }
        } else if (secretType === 'database') {
            metadata.dbType = metaDbType;
            metadata.permission = metaDbPermission;
            if (metaHost.trim()) metadata.host = metaHost.trim();
            if (metaPort.trim()) metadata.port = metaPort.trim();
            if (metaDatabase.trim()) metadata.database = metaDatabase.trim();
            if (metaUsername.trim()) metadata.username = metaUsername.trim();
            if (secretPassword.trim()) secretFields.password = secretPassword.trim();
            if (secretConnectionUri.trim()) secretFields.connectionUri = secretConnectionUri.trim();
            if (!secretFields.password && !secretFields.connectionUri && isRotatingKey !== cleanKey) {
                setError(zh ? '请填写数据库密码或完整连接串 URI' : 'Database password or connection URI is required');
                return;
            }
        }

        setSavingSecret(true);
        setError(null);
        try {
            await upsertMemberManagedSecret(accountId, cleanKey, {
                secretType,
                ...(value ? { value } : {}),
                ...(Object.keys(secretFields).length > 0 ? { secretFields } : {}),
                ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
                description: secretDesc.trim(),
                injectAsEnv: secretInjectEnv,
            });
            resetSecretForm(secretType);
            await load();
        } catch (err) {
            setError(err instanceof Error ? err.message : (zh ? '保存托管密钥失败' : 'Failed to save secret'));
        } finally {
            setSavingSecret(false);
        }
    };

    const handleStartRotate = (slot: ManagedSecretSlotView) => {
        const t = slot.secretType ?? 'api_key';
        const m = slot.metadata ?? {};
        setSecretType(t);
        setSecretKey(slot.key);
        setIsRotatingKey(slot.key);
        setSecretDesc(slot.description);
        setSecretInjectEnv(slot.injectAsEnv);
        setMetaService(m.service ?? '');
        setMetaHost(m.host ?? '');
        setMetaPort(m.port ?? (t === 'ssh' ? '22' : ''));
        setMetaUsername(m.username ?? '');
        setMetaAlias(m.alias ?? '');
        setMetaAuthMethod(m.authMethod ?? 'private_key');
        setMetaLoginUrl(m.loginUrl ?? '');
        setMetaDbType(m.dbType ?? 'mysql');
        setMetaDatabase(m.database ?? '');
        setMetaDbPermission(m.permission ?? 'read_only');
        setMetaCustomFormat(m.format ?? 'text');
        // Never echo plaintext; blank means keep current ciphertext on save
        setSecretValue('');
        setSecretPassword('');
        setSecretPrivateKey('');
        setSecretPassphrase('');
        setSecretTotp('');
        setSecretConnectionUri('');
        setError(null);
    };

    const handleRevokeSecretSlot = async (key: string) => {
        setSavingSecret(true);
        try {
            await revokeMemberManagedSecret(accountId, key);
            if (isRotatingKey === key) resetSecretForm(secretType);
            await load();
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setSavingSecret(false);
        }
    };

    const handleWipeAll = async () => {
        const confirmed = await Modal.confirm(
            zh ? '一键清空全部托管密钥' : 'Wipe All Managed Secrets',
            zh
                ? `确认立即吊销并清除「${displayName}」的所有管理员托管 MCP 密钥、SSH 私钥、账号密码与数据库凭据？清除后该成员新会话与运行中授权将失效。`
                : `Revoke and wipe all admin-managed MCP credentials, SSH keys, accounts, and DB secrets for "${displayName}"?`,
            { cancelText: zh ? '取消' : 'Cancel', confirmText: zh ? '确认清空' : 'Wipe All' },
        );
        if (!confirmed) return;
        setSavingSecret(true);
        try {
            await wipeAllMemberManagedSecrets(accountId);
            setSelectedItemId('');
            resetSecretForm('api_key');
            await load();
        } catch (err) {
            setError(err instanceof Error ? err.message : String(err));
        } finally {
            setSavingSecret(false);
        }
    };

    const inputStyle = {
        minWidth: 0,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.04)' : theme.colors.surface,
        color: theme.colors.text,
        fontSize: 12.5,
        ...Typography.default(),
        ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as any) : {}),
    };

    const managedSet = new Set(managedItemIds);

    return (
        <View
            testID="member-managed-secrets-section"
            style={{
                borderRadius: 12,
                borderWidth: 1,
                borderColor: theme.colors.divider,
                backgroundColor: theme.dark ? 'rgba(255,255,255,0.02)' : theme.colors.surface,
                padding: 12,
                gap: 10,
            }}
        >
            {/* Header */}
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                    <Ionicons name="key-outline" size={15} color={colors.brand} />
                    <Text style={{ fontSize: 13.5, color: theme.colors.text, ...Typography.default('semiBold') }}>
                        {zh ? '密钥与能力托管（员工零明文可见）' : 'Managed Secrets & Capabilities (Blind Provisioning)'}
                    </Text>
                </View>
                {(managedItemIds.length > 0 || secrets.length > 0) ? (
                    <Pressable
                        testID="member-managed-wipe-all"
                        onPress={() => void handleWipeAll()}
                        style={{
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 4,
                            paddingHorizontal: 8,
                            paddingVertical: 4,
                            borderRadius: 7,
                            borderWidth: 1,
                            borderColor: 'rgba(220,38,38,0.35)',
                            backgroundColor: 'rgba(220,38,38,0.08)',
                        }}
                    >
                        <Ionicons name="trash-outline" size={12} color="#DC2626" />
                        <Text style={{ fontSize: 11.5, color: '#DC2626', ...Typography.default('semiBold') }}>
                            {zh ? '一键清空托管' : 'Wipe All'}
                        </Text>
                    </Pressable>
                ) : null}
            </View>

            <Text style={{ fontSize: 11.5, lineHeight: 17, color: theme.colors.textSecondary }}>
                {zh
                    ? '新员工入职时在此统一预配 API Key、SSH 主机私钥、账号密码、数据库权限及 MCP 凭据；服务端 AES-256-GCM 静态加密且永不回显明文，离职时一键清空。'
                    : 'Pre-provision API Keys, SSH hosts, accounts, DB permissions, and MCP credentials. Encrypted with AES-256-GCM at rest, never echoed in plaintext, and wiped in one click.'}
            </Text>

            {/* Stable Sub-tabs (fixed fontWeight & no press scale jitter) */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                <Pressable
                    interaction="none"
                    testID="member-managed-tab-mcp"
                    onPress={() => setActiveTab('mcp')}
                    style={{
                        paddingHorizontal: 11,
                        paddingVertical: 5.5,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: activeTab === 'mcp' ? colors.brand : theme.colors.divider,
                        backgroundColor: activeTab === 'mcp' ? `${colors.brand}16` : 'transparent',
                    }}
                >
                    <Text style={{ fontSize: 12, color: activeTab === 'mcp' ? colors.brand : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {zh ? `MCP 能力托管 (${managedItemIds.length})` : `Managed MCPs (${managedItemIds.length})`}
                    </Text>
                </Pressable>
                <Pressable
                    interaction="none"
                    testID="member-managed-tab-secrets"
                    onPress={() => setActiveTab('secrets')}
                    style={{
                        paddingHorizontal: 11,
                        paddingVertical: 5.5,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: activeTab === 'secrets' ? colors.brand : theme.colors.divider,
                        backgroundColor: activeTab === 'secrets' ? `${colors.brand}16` : 'transparent',
                    }}
                >
                    <Text style={{ fontSize: 12, color: activeTab === 'secrets' ? colors.brand : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {zh ? `密钥凭据库 (${secrets.length})` : `Secret Vault (${secrets.length})`}
                    </Text>
                </Pressable>
            </View>

            {error ? <Text style={{ fontSize: 12, color: '#DC2626' }}>{error}</Text> : null}

            {loading ? (
                <ActivityIndicator size="small" color={colors.brand} />
            ) : activeTab === 'mcp' ? (
                <View style={{ gap: 10 }}>
                    {/* MCP selector chips */}
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                        {configurableMcps.map((item) => {
                            const isManaged = managedSet.has(item.id);
                            const isSelected = selectedItemId === item.id;
                            return (
                                <Pressable
                                    key={item.id}
                                    interaction="none"
                                    testID={`member-managed-mcp-chip-${item.id}`}
                                    onPress={() => selectMcpItem(item)}
                                    style={{
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 5,
                                        paddingHorizontal: 9,
                                        paddingVertical: 5,
                                        borderRadius: 8,
                                        borderWidth: 1,
                                        borderColor: isSelected ? colors.brand : isManaged ? '#16A34A' : theme.colors.divider,
                                        backgroundColor: isSelected ? `${colors.brand}18` : isManaged ? 'rgba(22,163,74,0.09)' : 'transparent',
                                    }}
                                >
                                    {isManaged ? <Ionicons name="shield-checkmark" size={12} color="#16A34A" /> : null}
                                    <Text style={{ fontSize: 12, color: isSelected ? colors.brand : theme.colors.text, ...Typography.default('semiBold') }}>
                                        {zh ? item.name : item.nameEn}
                                    </Text>
                                </Pressable>
                            );
                        })}
                    </View>

                    {selectedItem ? (
                        <View
                            style={{
                                padding: 10,
                                borderRadius: 10,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                backgroundColor: theme.dark ? 'rgba(255,255,255,0.025)' : 'rgba(15,23,42,0.02)',
                                gap: 8,
                            }}
                        >
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                                <Text style={{ fontSize: 13, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                    {zh ? `预配 · ${selectedItem.name}` : `Provision · ${selectedItem.nameEn}`}
                                </Text>
                                {managedSet.has(selectedItem.id) ? (
                                    <Pressable style={{ borderRadius: 6 }} onPress={() => void handleRevokeManagedItem(selectedItem.id)}>
                                        <Text style={{ fontSize: 11.5, color: '#DC2626', ...Typography.default('semiBold') }}>
                                            {zh ? '吊销此项托管' : 'Revoke'}
                                        </Text>
                                    </Pressable>
                                ) : null}
                            </View>

                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                    <Switch value={itemEnabled} onValueChange={setItemEnabled} />
                                    <Text style={{ fontSize: 12, color: theme.colors.text }}>{zh ? '为该成员启用' : 'Enabled'}</Text>
                                </View>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                                    <Switch value={itemLocked} onValueChange={setItemLocked} />
                                    <Text style={{ fontSize: 12, color: theme.colors.text }}>{zh ? '锁定（不可停用/修改）' : 'Locked'}</Text>
                                </View>
                            </View>

                            {(selectedItem.mcp?.fields ?? []).map((spec) => {
                                const st = selectedItem.fields.find((f) => f.key === spec.key);
                                return (
                                    <View key={spec.key} style={{ gap: 4 }}>
                                        <View style={{ flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: 4 }}>
                                            <Text style={{ fontSize: 12, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                                {zh ? spec.label : (spec.labelEn || spec.label)}
                                            </Text>
                                            {spec.secret && st?.source === 'admin' ? (
                                                <Text style={{ fontSize: 11, color: '#16A34A' }}>
                                                    {zh ? '已加密托管（留空保持不变）' : 'Encrypted (blank keeps current)'}
                                                </Text>
                                            ) : null}
                                        </View>
                                        <TextInput
                                            value={spec.secret ? (itemSecretDraft[spec.key] ?? '') : (itemConfigDraft[spec.key] ?? '')}
                                            onChangeText={(val) => {
                                                if (spec.secret) setItemSecretDraft((prev) => ({ ...prev, [spec.key]: val }));
                                                else setItemConfigDraft((prev) => ({ ...prev, [spec.key]: val }));
                                            }}
                                            secureTextEntry={spec.secret}
                                            autoCapitalize="none"
                                            autoCorrect={false}
                                            placeholder={spec.placeholder ?? (spec.secret ? '${secret:KEY} 或直接填写密钥' : '')}
                                            placeholderTextColor={colors.tertiary}
                                            style={inputStyle}
                                        />
                                    </View>
                                );
                            })}

                            <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
                                <Pressable
                                    testID="member-managed-mcp-save"
                                    disabled={savingItem}
                                    onPress={() => void handleSaveManagedItem()}
                                    style={{
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 5,
                                        paddingHorizontal: 12,
                                        paddingVertical: 6.5,
                                        borderRadius: 8,
                                        backgroundColor: colors.brand,
                                        opacity: savingItem ? 0.6 : 1,
                                    }}
                                >
                                    {savingItem ? <ActivityIndicator size="small" color={colors.onBrand} /> : null}
                                    <Text style={{ fontSize: 12, color: colors.onBrand, ...Typography.default('semiBold') }}>
                                        {zh ? '保存托管配置' : 'Save Provisioning'}
                                    </Text>
                                </Pressable>
                            </View>
                        </View>
                    ) : (
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                            {zh ? '点选上方任意 MCP 项为其预配加密凭据并锁定启用。' : 'Select any MCP above to pre-provision encrypted credentials.'}
                        </Text>
                    )}
                </View>
            ) : (
                <View style={{ gap: 10 }}>
                    {/* Existing secret slots list */}
                    {secrets.length > 0 ? (
                        <View style={{ gap: 6 }}>
                            {secrets.map((slot) => {
                                const typeMeta = getTypeMeta(slot.secretType);
                                const summaryLine = summarizeSlotMetadata(slot, zh);
                                const fieldsCount = slot.configuredFields?.length ?? 1;
                                return (
                                    <View
                                        key={slot.key}
                                        testID={`member-secret-slot-${slot.key}`}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'flex-start',
                                            justifyContent: 'space-between',
                                            gap: 8,
                                            paddingHorizontal: 10,
                                            paddingVertical: 8,
                                            borderRadius: 9,
                                            borderWidth: 1,
                                            borderColor: theme.colors.divider,
                                            backgroundColor: theme.dark ? 'rgba(255,255,255,0.02)' : theme.colors.surfaceHigh,
                                        }}
                                    >
                                        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 3, paddingHorizontal: 6, paddingVertical: 1.5, borderRadius: 5, backgroundColor: `${typeMeta.accent}1A` }}>
                                                    <Ionicons name={typeMeta.icon} size={11} color={typeMeta.accent} />
                                                    <Text style={{ fontSize: 10.5, color: typeMeta.accent, ...Typography.default('semiBold') }}>
                                                        {zh ? typeMeta.labelZh : typeMeta.labelEn}
                                                    </Text>
                                                </View>
                                                <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.mono('semiBold') }}>
                                                    {slot.key}
                                                </Text>
                                                <View style={{ paddingHorizontal: 6, paddingVertical: 1, borderRadius: 5, backgroundColor: slot.injectAsEnv ? 'rgba(217,119,6,0.14)' : 'rgba(22,163,74,0.12)' }}>
                                                    <Text style={{ fontSize: 11, color: uiTones(theme)[slot.injectAsEnv ? 'warning' : 'success'].fg }}>
                                                        {slot.secretType === 'ssh'
                                                            ? (zh ? '自动同步 .ssh/config' : 'Auto .ssh/config')
                                                            : slot.injectAsEnv
                                                                ? (zh ? '模板 + 环境变量' : 'Template + Env')
                                                                : (zh ? '仅盲注模板引用' : 'Blind Template Only')}
                                                    </Text>
                                                </View>
                                            </View>
                                            {summaryLine ? (
                                                <Text numberOfLines={1} style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                                                    {summaryLine}
                                                </Text>
                                            ) : null}
                                            <Text numberOfLines={1} style={{ fontSize: 11, color: theme.colors.textSecondary }}>
                                                {[
                                                    slot.description,
                                                    zh ? `已加密字段 ${fieldsCount} 项（零明文回显）` : `${fieldsCount} encrypted field(s)`,
                                                ].filter(Boolean).join(' · ')}
                                            </Text>
                                        </View>
                                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 2 }}>
                                            <Pressable style={{ borderRadius: 6 }} onPress={() => handleStartRotate(slot)}>
                                                <Text style={{ fontSize: 11.5, color: colors.brand, ...Typography.default('semiBold') }}>
                                                    {zh ? '轮换' : 'Rotate'}
                                                </Text>
                                            </Pressable>
                                            <Pressable style={{ borderRadius: 6 }} onPress={() => void handleRevokeSecretSlot(slot.key)}>
                                                <Text style={{ fontSize: 11.5, color: '#DC2626', ...Typography.default('semiBold') }}>
                                                    {zh ? '吊销' : 'Revoke'}
                                                </Text>
                                            </Pressable>
                                        </View>
                                    </View>
                                );
                            })}
                        </View>
                    ) : null}

                    {/* Add / Rotate Multi-Type Secret Form */}
                    <View
                        style={{
                            padding: 11,
                            borderRadius: 10,
                            borderWidth: 1,
                            borderColor: theme.colors.divider,
                            gap: 9,
                        }}
                    >
                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                            <Text style={{ fontSize: 12.5, color: theme.colors.text, ...Typography.default('semiBold'), flexShrink: 1, minWidth: 0 }}>
                                {isRotatingKey
                                    ? (zh ? `轮换或修改凭据 · ${isRotatingKey}` : `Rotate Credential · ${isRotatingKey}`)
                                    : (zh ? '新增成员托管凭据（支持 ${secret:KEY.字段} 引用）' : 'Provision Managed Credential')}
                            </Text>
                            {isRotatingKey ? (
                                <Pressable style={{ borderRadius: 6 }} onPress={() => resetSecretForm('api_key')}>
                                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>{zh ? '取消轮换' : 'Cancel'}</Text>
                                </Pressable>
                            ) : null}
                        </View>

                        {/* 5-Type Selector */}
                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }} testID="member-secret-type-selector">
                            {SECRET_TYPE_OPTIONS.map((opt) => {
                                const active = secretType === opt.type;
                                return (
                                    <Pressable
                                        key={opt.type}
                                        interaction="none"
                                        testID={`member-secret-type-${opt.type}`}
                                        onPress={() => handleSelectSecretType(opt.type)}
                                        style={{
                                            flexDirection: 'row',
                                            alignItems: 'center',
                                            gap: 4,
                                            paddingHorizontal: 9,
                                            paddingVertical: 5,
                                            borderRadius: 8,
                                            borderWidth: 1,
                                            borderColor: active ? opt.accent : theme.colors.divider,
                                            backgroundColor: active ? `${opt.accent}18` : 'transparent',
                                        }}
                                    >
                                        <Ionicons name={opt.icon} size={12.5} color={active ? opt.accent : theme.colors.textSecondary} />
                                        <Text style={{ fontSize: 11.5, color: active ? opt.accent : theme.colors.text, ...Typography.default('semiBold') }}>
                                            {zh ? opt.labelZh : opt.labelEn}
                                        </Text>
                                    </Pressable>
                                );
                            })}
                        </View>

                        {/* Slot Key */}
                        <TextInput
                            testID="member-secret-key-input"
                            value={secretKey}
                            onChangeText={setSecretKey}
                            editable={!isRotatingKey}
                            autoCapitalize="characters"
                            autoCorrect={false}
                            placeholder={
                                secretType === 'ssh'
                                    ? (zh ? '密钥代号，如 PROD_JUMP_SSH' : 'KEY_NAME (e.g. PROD_JUMP_SSH)')
                                    : secretType === 'database'
                                        ? (zh ? '密钥代号，如 ORDER_MYSQL_RO' : 'KEY_NAME (e.g. ORDER_MYSQL_RO)')
                                        : secretType === 'account'
                                            ? (zh ? '密钥代号，如 INTERNAL_PORTAL_ACC' : 'KEY_NAME (e.g. PORTAL_ACCOUNT)')
                                            : (zh ? '密钥代号，如 DINGTALK_TOKEN / OPENAI_KEY' : 'KEY_NAME (e.g. GITHUB_TOKEN)')
                            }
                            placeholderTextColor={colors.tertiary}
                            style={[inputStyle, isRotatingKey ? { opacity: 0.7 } : undefined]}
                        />

                        {/* Type-Specific Fields */}
                        {secretType === 'api_key' ? (
                            <>
                                <TextInput
                                    value={metaService}
                                    onChangeText={setMetaService}
                                    placeholder={zh ? '所属平台/服务名（可选，如 OpenAI / 云效 / 钉钉）' : 'Service name (optional)'}
                                    placeholderTextColor={colors.tertiary}
                                    style={inputStyle}
                                />
                                <TextInput
                                    testID="member-secret-value-input"
                                    value={secretValue}
                                    onChangeText={setSecretValue}
                                    secureTextEntry
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    placeholder={isRotatingKey
                                        ? (zh ? '新 API Key 明文（留空则保持原密钥不变）' : 'New secret value (blank keeps current)')
                                        : (zh ? 'API Key / Token 明文（保存后加密隐藏，不可再次查看）' : 'API Key / Token (write-only)')}
                                    placeholderTextColor={colors.tertiary}
                                    style={inputStyle}
                                />
                            </>
                        ) : secretType === 'ssh' ? (
                            <>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                    <TextInput
                                        testID="member-secret-ssh-alias"
                                        value={metaAlias}
                                        onChangeText={setMetaAlias}
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                        placeholder={zh ? 'SSH 别名（如 prod-jump）' : 'SSH Host Alias'}
                                        placeholderTextColor={colors.tertiary}
                                        style={[inputStyle, { flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 0 }]}
                                    />
                                    <TextInput
                                        testID="member-secret-ssh-user"
                                        value={metaUsername}
                                        onChangeText={setMetaUsername}
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                        placeholder={zh ? '登录用户名（如 deploy）' : 'Username (e.g. deploy)'}
                                        placeholderTextColor={colors.tertiary}
                                        style={[inputStyle, { flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 0 }]}
                                    />
                                </View>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                    <TextInput
                                        testID="member-secret-ssh-host"
                                        value={metaHost}
                                        onChangeText={setMetaHost}
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                        placeholder={zh ? '主机 IP 或域名（必填）' : 'Host IP or domain'}
                                        placeholderTextColor={colors.tertiary}
                                        style={[inputStyle, { flexGrow: 2, flexShrink: 1, flexBasis: 170, minWidth: 0 }]}
                                    />
                                    <TextInput
                                        value={metaPort}
                                        onChangeText={setMetaPort}
                                        keyboardType="numeric"
                                        placeholder="22"
                                        placeholderTextColor={colors.tertiary}
                                        style={[inputStyle, { flexGrow: 0.7, flexShrink: 1, flexBasis: 76, minWidth: 0 }]}
                                    />
                                </View>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                    {([
                                        { value: 'private_key', label: zh ? 'SSH 私钥认证（推荐）' : 'Private Key' },
                                        { value: 'password', label: zh ? 'SSH 密码认证' : 'Password' },
                                    ] as const).map((m) => (
                                        <Pressable
                                            key={m.value}
                                            interaction="none"
                                            onPress={() => setMetaAuthMethod(m.value)}
                                            style={{
                                                paddingHorizontal: 9,
                                                paddingVertical: 4.5,
                                                borderRadius: 7,
                                                borderWidth: 1,
                                                borderColor: metaAuthMethod === m.value ? '#7C3AED' : theme.colors.divider,
                                                backgroundColor: metaAuthMethod === m.value ? 'rgba(124,58,237,0.12)' : 'transparent',
                                            }}
                                        >
                                            <Text style={{ fontSize: 11.5, color: metaAuthMethod === m.value ? '#7C3AED' : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                {m.label}
                                            </Text>
                                        </Pressable>
                                    ))}
                                </View>
                                {metaAuthMethod === 'private_key' ? (
                                    <>
                                        <TextInput
                                            testID="member-secret-ssh-privatekey"
                                            value={secretPrivateKey}
                                            onChangeText={setSecretPrivateKey}
                                            multiline
                                            numberOfLines={4}
                                            autoCapitalize="none"
                                            autoCorrect={false}
                                            placeholder={isRotatingKey
                                                ? (zh ? '粘贴新 SSH 私钥（留空保持原私钥不变）' : 'New SSH private key (blank keeps current)')
                                                : (zh ? '粘贴完整 SSH 私钥（-----BEGIN OPENSSH PRIVATE KEY----- ...）' : 'Paste SSH private key PEM')}
                                            placeholderTextColor={colors.tertiary}
                                            style={[inputStyle, { minHeight: 74, textAlignVertical: 'top', ...Typography.mono() }]}
                                        />
                                        <TextInput
                                            value={secretPassphrase}
                                            onChangeText={setSecretPassphrase}
                                            secureTextEntry
                                            autoCapitalize="none"
                                            autoCorrect={false}
                                            placeholder={zh ? '私钥口令 Passphrase（若无请留空）' : 'Key passphrase (optional)'}
                                            placeholderTextColor={colors.tertiary}
                                            style={inputStyle}
                                        />
                                        <Text style={{ fontSize: 11, color: '#7C3AED' }}>
                                            {zh
                                                ? 'Agent 会自动写入成员独立目录 .ssh/config（权限 0600），可直接执行 ssh <别名>，吊销或清空时自动移除私钥。'
                                                : 'Agent auto-writes isolated 0600 key & .ssh/config entry and prunes it immediately on revoke.'}
                                        </Text>
                                    </>
                                ) : (
                                    <TextInput
                                        value={secretPassword}
                                        onChangeText={setSecretPassword}
                                        secureTextEntry
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                        placeholder={isRotatingKey ? (zh ? '新 SSH 密码（留空不变）' : 'New SSH password') : (zh ? 'SSH 登录密码（加密存储）' : 'SSH password')}
                                        placeholderTextColor={colors.tertiary}
                                        style={inputStyle}
                                    />
                                )}
                            </>
                        ) : secretType === 'account' ? (
                            <>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                    <TextInput
                                        value={metaService}
                                        onChangeText={setMetaService}
                                        placeholder={zh ? '平台/系统名（如 内部后台 / GitLab）' : 'Platform / Service'}
                                        placeholderTextColor={colors.tertiary}
                                        style={[inputStyle, { flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 0 }]}
                                    />
                                    <TextInput
                                        value={metaUsername}
                                        onChangeText={setMetaUsername}
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                        placeholder={zh ? '登录账号 / 邮箱' : 'Username / Email'}
                                        placeholderTextColor={colors.tertiary}
                                        style={[inputStyle, { flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 0 }]}
                                    />
                                </View>
                                <TextInput
                                    value={metaLoginUrl}
                                    onChangeText={setMetaLoginUrl}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    placeholder={zh ? '登录入口地址（可选，如 https://admin.example.com）' : 'Login URL (optional)'}
                                    placeholderTextColor={colors.tertiary}
                                    style={inputStyle}
                                />
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                    <TextInput
                                        testID="member-secret-account-password"
                                        value={secretPassword}
                                        onChangeText={setSecretPassword}
                                        secureTextEntry
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                        placeholder={isRotatingKey ? (zh ? '新密码（留空保持不变）' : 'New password') : (zh ? '登录密码（加密隐藏）' : 'Password (write-only)')}
                                        placeholderTextColor={colors.tertiary}
                                        style={[inputStyle, { flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 0 }]}
                                    />
                                    <TextInput
                                        value={secretTotp}
                                        onChangeText={setSecretTotp}
                                        secureTextEntry
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                        placeholder={zh ? '2FA / TOTP 密钥（可选）' : '2FA TOTP secret (optional)'}
                                        placeholderTextColor={colors.tertiary}
                                        style={[inputStyle, { flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 0 }]}
                                    />
                                </View>
                            </>
                        ) : secretType === 'database' ? (
                            <>
                                {/* DB Engine pills */}
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                                    {DB_TYPE_OPTIONS.map((db) => (
                                        <Pressable
                                            key={db.value}
                                            interaction="none"
                                            onPress={() => {
                                                setMetaDbType(db.value);
                                                if (!metaPort || DB_TYPE_OPTIONS.some((x) => x.defaultPort === metaPort)) {
                                                    setMetaPort(db.defaultPort);
                                                }
                                            }}
                                            style={{
                                                paddingHorizontal: 8,
                                                paddingVertical: 4,
                                                borderRadius: 7,
                                                borderWidth: 1,
                                                borderColor: metaDbType === db.value ? '#D97706' : theme.colors.divider,
                                                backgroundColor: metaDbType === db.value ? 'rgba(217,119,6,0.14)' : 'transparent',
                                            }}
                                        >
                                            <Text style={{ fontSize: 11.5, color: metaDbType === db.value ? uiTones(theme).warning.fg : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                {db.label}
                                            </Text>
                                        </Pressable>
                                    ))}
                                </View>

                                {/* Permission scope pills */}
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>{zh ? '授权级别：' : 'Scope:'}</Text>
                                    {DB_PERMISSION_OPTIONS.map((perm) => (
                                        <Pressable
                                            key={perm.value}
                                            interaction="none"
                                            testID={`member-secret-db-perm-${perm.value}`}
                                            onPress={() => setMetaDbPermission(perm.value)}
                                            style={{
                                                paddingHorizontal: 8,
                                                paddingVertical: 3.5,
                                                borderRadius: 7,
                                                borderWidth: 1,
                                                borderColor: metaDbPermission === perm.value ? uiTones(theme)[perm.tone].border : theme.colors.divider,
                                                backgroundColor: metaDbPermission === perm.value ? uiTones(theme)[perm.tone].bg : 'transparent',
                                            }}
                                        >
                                            <Text style={{ fontSize: 11.5, color: metaDbPermission === perm.value ? uiTones(theme)[perm.tone].fg : theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                                                {zh ? perm.labelZh : perm.labelEn}
                                            </Text>
                                        </Pressable>
                                    ))}
                                </View>

                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                    <TextInput
                                        value={metaHost}
                                        onChangeText={setMetaHost}
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                        placeholder={zh ? '数据库地址（如 10.0.1.20）' : 'DB Host'}
                                        placeholderTextColor={colors.tertiary}
                                        style={[inputStyle, { flexGrow: 2, flexShrink: 1, flexBasis: 170, minWidth: 0 }]}
                                    />
                                    <TextInput
                                        value={metaPort}
                                        onChangeText={setMetaPort}
                                        keyboardType="numeric"
                                        placeholder="3306"
                                        placeholderTextColor={colors.tertiary}
                                        style={[inputStyle, { flexGrow: 0.8, flexShrink: 1, flexBasis: 80, minWidth: 0 }]}
                                    />
                                </View>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                    <TextInput
                                        value={metaDatabase}
                                        onChangeText={setMetaDatabase}
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                        placeholder={zh ? '库名（如 orders_prod）' : 'Database name'}
                                        placeholderTextColor={colors.tertiary}
                                        style={[inputStyle, { flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 0 }]}
                                    />
                                    <TextInput
                                        value={metaUsername}
                                        onChangeText={setMetaUsername}
                                        autoCapitalize="none"
                                        autoCorrect={false}
                                        placeholder={zh ? '数据库账号（如 ro_analyst）' : 'DB Username'}
                                        placeholderTextColor={colors.tertiary}
                                        style={[inputStyle, { flexGrow: 1, flexShrink: 1, flexBasis: 150, minWidth: 0 }]}
                                    />
                                </View>
                                <TextInput
                                    testID="member-secret-db-password"
                                    value={secretPassword}
                                    onChangeText={setSecretPassword}
                                    secureTextEntry
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    placeholder={isRotatingKey ? (zh ? '新数据库密码（留空保持不变）' : 'New DB password') : (zh ? '数据库密码（加密存储，自动生成只读/读写 URI）' : 'DB Password')}
                                    placeholderTextColor={colors.tertiary}
                                    style={inputStyle}
                                />
                                <TextInput
                                    value={secretConnectionUri}
                                    onChangeText={setSecretConnectionUri}
                                    secureTextEntry
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    placeholder={zh ? '自定义完整连接串 URI（可选，留空自动按上方信息拼接）' : 'Custom connection URI (optional)'}
                                    placeholderTextColor={colors.tertiary}
                                    style={inputStyle}
                                />
                            </>
                        ) : (
                            <>
                                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                    <TextInput
                                        value={metaService}
                                        onChangeText={setMetaService}
                                        placeholder={zh ? '所属用途/系统（可选）' : 'System / Purpose (optional)'}
                                        placeholderTextColor={colors.tertiary}
                                        style={[inputStyle, { flexGrow: 1, flexShrink: 1, flexBasis: 160, minWidth: 0 }]}
                                    />
                                    {(['text', 'json', 'pem'] as const).map((fmt) => (
                                        <Pressable
                                            key={fmt}
                                            interaction="none"
                                            onPress={() => setMetaCustomFormat(fmt)}
                                            style={{
                                                paddingHorizontal: 8,
                                                paddingVertical: 6,
                                                borderRadius: 7,
                                                borderWidth: 1,
                                                borderColor: metaCustomFormat === fmt ? colors.brand : theme.colors.divider,
                                                backgroundColor: metaCustomFormat === fmt ? `${colors.brand}16` : 'transparent',
                                            }}
                                        >
                                            <Text style={{ fontSize: 11, color: metaCustomFormat === fmt ? colors.brand : theme.colors.textSecondary, ...Typography.mono('semiBold') }}>
                                                {fmt.toUpperCase()}
                                            </Text>
                                        </Pressable>
                                    ))}
                                </View>
                                <TextInput
                                    testID="member-secret-value-input"
                                    value={secretValue}
                                    onChangeText={setSecretValue}
                                    multiline={metaCustomFormat !== 'text'}
                                    secureTextEntry={metaCustomFormat === 'text'}
                                    numberOfLines={metaCustomFormat !== 'text' ? 4 : 1}
                                    autoCapitalize="none"
                                    autoCorrect={false}
                                    placeholder={isRotatingKey
                                        ? (zh ? '新密钥内容（留空保持不变）' : 'New secret content (blank keeps current)')
                                        : (zh ? '粘贴证书、JSON 服务凭证或任意密钥明文（加密保存）' : 'Paste certificate, JSON credential, or secret text')}
                                    placeholderTextColor={colors.tertiary}
                                    style={[inputStyle, metaCustomFormat !== 'text' ? { minHeight: 74, textAlignVertical: 'top', ...Typography.mono() } : undefined]}
                                />
                            </>
                        )}

                        <TextInput
                            value={secretDesc}
                            onChangeText={setSecretDesc}
                            placeholder={zh ? '用途备注（可选，例如：仅限查询订单报表 / 测试服跳板机）' : 'Description (optional)'}
                            placeholderTextColor={colors.tertiary}
                            style={inputStyle}
                        />

                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1, minWidth: 200 }}>
                                <Switch value={secretInjectEnv} onValueChange={setSecretInjectEnv} />
                                <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary, flexShrink: 1 }}>
                                    {secretType === 'database'
                                        ? (zh ? '注入会话环境变量（KEY_URI / KEY_HOST / KEY_PERMISSION）' : 'Inject env vars (KEY_URI / KEY_HOST)')
                                        : secretType === 'account'
                                            ? (zh ? '注入会话环境变量（KEY_USERNAME / KEY_PASSWORD）' : 'Inject env vars (KEY_USERNAME / KEY_PASSWORD)')
                                            : (zh ? '同时注入为会话环境变量（默认仅盲注模板引用）' : 'Also inject as session env var')}
                                </Text>
                            </View>
                            <Pressable
                                testID="member-secret-save-button"
                                disabled={savingSecret}
                                onPress={() => void handleSaveSecretSlot()}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    gap: 5,
                                    paddingHorizontal: 12,
                                    paddingVertical: 6.5,
                                    borderRadius: 8,
                                    backgroundColor: colors.brand,
                                    opacity: savingSecret ? 0.6 : 1,
                                }}
                            >
                                {savingSecret ? <ActivityIndicator size="small" color={colors.onBrand} /> : null}
                                <Text style={{ fontSize: 12, color: colors.onBrand, ...Typography.default('semiBold') }}>
                                    {isRotatingKey ? (zh ? '保存轮换' : 'Save Rotation') : (zh ? '加密保存凭据' : 'Save Secret')}
                                </Text>
                            </Pressable>
                        </View>
                    </View>
                </View>
            )}
        </View>
    );
});
