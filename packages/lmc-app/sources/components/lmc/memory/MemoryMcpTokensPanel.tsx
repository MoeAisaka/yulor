import * as React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { uiSpace } from '@/components/ui/tokens';
import { Modal } from '@/modal';
import {
    createPersonalMcpToken,
    createServiceMcpToken,
    isMemoryAborted,
    listMcpTokens,
    revokeMcpToken,
    type IssuedMcpToken,
    type MemoryMcpToken,
    type MemorySpace,
} from '@/sync/apiMemory';
import { getDateLocale, t } from '@/text';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { configSnippets, isReadOnlyToken, isServiceSpaceId, READ_ONLY_TOOLS, spaceLabel, tokenScopeText, tokenState, type ConfigSnippet } from './memoryModel';
import { Badge, Card, Chip, CodeBlock, copyText, ErrorNotice, Field, Input, MemoryAccessContext, MemoryButton, MText, Notice, ToggleRow, useAction, useMemoryTheme } from './memoryUi';

type Kind = MemoryMcpToken['tokenKind'];
/** Why no token can be made right now. The server lists and revokes them all the same. */
export type TokensPaused = 'external' | 'disabled' | 'unavailable' | null;
const EXPIRY_DAYS = [30, 90, 365, 0] as const;
const day = (iso: string) => new Date(iso).toLocaleDateString(getDateLocale(), { dateStyle: 'medium' });

/** The secret lives in this component's state alone and is gone with it. */
const IssuedToken = React.memo(function IssuedToken({ issued, onDone }: { issued: IssuedMcpToken; onDone: () => void }) {
    const snippets = React.useMemo(() => configSnippets(issued), [issued]);
    const [shown, setShown] = React.useState<ConfigSnippet['key']>(snippets[0].key);
    const snippet = snippets.find(({ key }) => key === shown) ?? snippets[0];
    return (
        <View testID="memory-token-issued" style={{ gap: uiSpace.md }}>
            <Notice tone="warning" icon="key-outline" title={t('lmc.memory.tokenOnceTitle')} body={t('lmc.memory.tokenOnceBody')} />
            <View style={{ gap: uiSpace.sm }}>
                <CodeBlock testID="memory-token-secret" text={issued.token} />
                <View style={{ flexDirection: 'row' }}><MemoryButton testID="memory-token-copy" kind="primary" icon="copy-outline" label={t('lmc.memory.copyToken')} onPress={() => void copyText(issued.token)} /></View>
            </View>
            <View style={{ gap: uiSpace.sm }}>
                <MText strong>{t('lmc.memory.configTitle')}</MText>
                <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                    {snippets.map(({ key, label }) => <Chip key={key} testID={`memory-snippet-${key}`} label={label} selected={key === snippet.key} onPress={() => setShown(key)} />)}
                </View>
                <MText size="caption" tone="sub">{snippet.file ? t('lmc.memory.configFile', { path: snippet.file }) : t('lmc.memory.configGeneric')}</MText>
                <CodeBlock testID="memory-snippet-text" text={snippet.text} />
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: uiSpace.sm }}>
                    <MemoryButton testID="memory-snippet-copy" icon="copy-outline" label={t('lmc.memory.copyConfig')} onPress={() => void copyText(snippet.text)} />
                    <MemoryButton testID="memory-token-done" icon="checkmark" label={t('lmc.memory.tokenDone')} onPress={onDone} />
                </View>
            </View>
        </View>
    );
});

const TokenRow = React.memo(function TokenRow({ token, first, spaces, admin, busy, onRevoke }: { token: MemoryMcpToken; first: boolean; spaces: readonly MemorySpace[]; admin: boolean; busy: boolean; onRevoke: () => void }) {
    const { theme } = useMemoryTheme();
    const now = Date.now();
    const state = tokenState(token, now);
    // Only a person's own space can be pinned, so it has its name even while the list of spaces is out of reach.
    const pinned: MemorySpace | null = token.pinnedSpaceId
        ? spaces.find(({ id }) => id === token.pinnedSpaceId) ?? { id: token.pinnedSpaceId, kind: 'personal', writable: true, explicit: token.pinnedSpaceId.split(':').length > 2 } : null;
    const times = [
        t('lmc.memory.tokenCreated', { time: day(token.createdAt) }),
        token.lastUsedAt ? t('lmc.memory.tokenUsed', { time: formatRelativeShort(Date.parse(token.lastUsedAt), now) }) : t('lmc.memory.tokenUnused'),
        token.expiresAt ? t('lmc.memory.tokenExpires', { time: day(token.expiresAt) }) : t('lmc.memory.tokenNoExpiry'),
    ];
    return (
        <View testID={`memory-token-${token.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: uiSpace.md, paddingVertical: 10, borderTopWidth: first ? 0 : 1, borderTopColor: theme.colors.divider }}>
            <View style={{ flex: 1, minWidth: 0, gap: 4, opacity: state === 'active' ? 1 : 0.65 }}>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    <MText strong lines={1} style={{ flexShrink: 1 }}>{token.name}</MText>
                    <Badge tone={state === 'active' ? 'success' : state === 'expired' ? 'warning' : 'neutral'} label={t(`lmc.memory.token_${state}` as const)} />
                    {isReadOnlyToken(token) ? <Badge icon="eye-outline" label={t('lmc.memory.readOnly')} /> : null}
                </View>
                <MText size="caption" mono tone="sub" lines={1}>{token.tokenPrefix}…</MText>
                {token.ownSpaceId ? <MText size="caption" tone="sub">{[t('lmc.memory.tokenOwn', { name: token.ownSpaceId }), token.readOnlySpaceIds?.length ? t('lmc.memory.tokenReads', { name: token.readOnlySpaceIds.join(', ') }) : null].filter(Boolean).join(' · ')}</MText> : null}
                {token.tokenKind === 'personal' ? <MText testID={`memory-token-scope-${token.id}`} size="caption" tone="sub">{tokenScopeText({ pinned: pinned && spaceLabel(pinned, spaces), readOnly: isReadOnlyToken(token), admin })}</MText> : null}
                <MText size="micro" tone="sub">{times.join(' · ')}</MText>
            </View>
            {state === 'revoked' ? null : <MemoryButton testID={`memory-token-revoke-${token.id}`} kind="danger" label={t('lmc.memory.revoke')} onPress={onRevoke} busy={busy} />}
        </View>
    );
});

const TokenSection = React.memo(function TokenSection({ kind, spaces, admin, paused }: { kind: Kind; spaces: readonly MemorySpace[]; admin: boolean; paused: TokensPaused }) {
    const { theme } = useMemoryTheme();
    const service = kind === 'service';
    const onAccess = React.useContext(MemoryAccessContext);
    const canIssue = paused === null;
    const [tokens, setTokens] = React.useState<MemoryMcpToken[] | null>(null);
    const [loadError, setLoadError] = React.useState<unknown>(null);
    const [attempt, setAttempt] = React.useState(0);
    const [creating, setCreating] = React.useState(false);
    const [issued, setIssued] = React.useState<IssuedMcpToken | null>(null);
    const [showOld, setShowOld] = React.useState(false);
    const [name, setName] = React.useState('');
    const [days, setDays] = React.useState<number>(90);
    const [readOnly, setReadOnly] = React.useState(false);
    const [pinned, setPinned] = React.useState<string | null>(null);
    const [ownSpace, setOwnSpace] = React.useState('openclaw');
    const [shared, setShared] = React.useState(true);
    const { busy, error, run, clearError } = useAction();

    React.useEffect(() => {
        const controller = new AbortController();
        setLoadError(null);
        listMcpTokens(kind, controller.signal).then(setTokens, (failure) => { if (!isMemoryAborted(failure)) { setLoadError(failure); onAccess(failure); } });
        return () => controller.abort();
    }, [kind, attempt, onAccess]);

    const now = Date.now();
    const active = tokens?.filter((token) => tokenState(token, now) === 'active') ?? [];
    const old = tokens?.filter((token) => tokenState(token, now) !== 'active') ?? [];
    const personalSpaces = spaces.filter((space) => space.kind === 'personal' && space.writable);
    const pinnedSpace = personalSpaces.find(({ id }) => id === pinned);
    const valid = Boolean(name.trim()) && (!service || isServiceSpaceId(ownSpace.trim()));
    const issue = () => {
        const common = { name: name.trim(), ...(days ? { expiresInDays: days } : {}), ...(readOnly ? { allowedTools: READ_ONLY_TOOLS } : {}) };
        void run('create', async (): Promise<IssuedMcpToken> => (service
            ? createServiceMcpToken({ ...common, ownSpaceId: ownSpace.trim(), readOnlySpaceIds: shared ? ['shared-all'] : [] })
            : createPersonalMcpToken({ ...common, ...(pinned ? { pinnedSpaceId: pinned } : {}) })), (next) => {
            setIssued(next);
            setCreating(false);
            setName('');
            setReadOnly(false);
            setPinned(null);
            setAttempt((count) => count + 1);
        });
    };
    const revoke = async (token: MemoryMcpToken) => {
        if (!await Modal.confirm(t('lmc.memory.revokeTitle'), t('lmc.memory.revokeBody', { name: token.name }), { cancelText: t('common.cancel'), confirmText: t('lmc.memory.revoke'), destructive: true })) return;
        void run(token.id, () => revokeMcpToken(token), () => {
            if (issued?.id === token.id) setIssued(null);
            setAttempt((count) => count + 1);
        });
    };
    const row = (token: MemoryMcpToken, index: number) => <TokenRow key={token.id} token={token} first={index === 0} spaces={spaces} admin={admin} busy={busy === token.id} onRevoke={() => void revoke(token)} />;

    return (
        <Card
            testID={`memory-tokens-${kind}`}
            icon={service ? 'hardware-chip-outline' : 'terminal-outline'}
            title={t(service ? 'lmc.memory.serviceTokens' : 'lmc.memory.personalTokens')}
            hint={t(service ? 'lmc.memory.serviceTokensHint' : 'lmc.memory.personalTokensHint')}
            right={canIssue && !creating && !issued ? <MemoryButton testID={`memory-token-new-${kind}`} kind="primary" icon="add" label={t(service ? 'lmc.memory.newServiceToken' : 'lmc.memory.newPersonalToken')} onPress={() => { clearError(); setCreating(true); }} /> : null}
        >
            {service ? <View style={{ flexDirection: 'row' }}><Badge icon="shield-checkmark-outline" tone="success" label={t('lmc.memory.serviceIsolation')} /></View> : null}
            {paused === 'external' || paused === 'disabled' ? <Notice testID={`memory-tokens-paused-${kind}`} icon="pause-circle-outline" body={t(paused === 'disabled' ? 'lmc.memory.tokensPausedDisabled' : 'lmc.memory.tokensPaused')} /> : null}
            {issued ? <IssuedToken issued={issued} onDone={() => setIssued(null)} /> : null}
            {creating && canIssue ? (
                <View testID={`memory-token-form-${kind}`} style={{ gap: uiSpace.md }}>
                    <Field label={t('lmc.memory.tokenName')}>
                        <Input testID="memory-token-name" label={t('lmc.memory.tokenName')} placeholder={service ? 'OpenClaw' : 'Claude Code'} maxLength={120} value={name} onChangeText={setName} />
                    </Field>
                    {service ? (
                        <>
                            <Field label={t('lmc.memory.serviceSpace')} hint={t('lmc.memory.serviceSpaceHint')} error={ownSpace.trim() && !isServiceSpaceId(ownSpace.trim()) ? t('lmc.memory.serviceSpaceInvalid') : null}>
                                <Input testID="memory-token-space" label={t('lmc.memory.serviceSpace')} mono maxLength={72} value={ownSpace} invalid={!isServiceSpaceId(ownSpace.trim())} onChangeText={setOwnSpace} />
                            </Field>
                            <ToggleRow testID="memory-token-shared" label={t('lmc.memory.serviceShared')} hint={t('lmc.memory.serviceSharedHint')} value={shared} onChange={setShared} />
                        </>
                    ) : (
                        <Field label={t('lmc.memory.tokenScope')}>
                            <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                <Chip testID="memory-token-scope-own" label={t('lmc.memory.tokenScopeMine')} selected={pinned === null} onPress={() => setPinned(null)} />
                                {personalSpaces.map((space) => <Chip key={space.id} testID={`memory-token-scope-${space.id}`} label={spaceLabel(space, spaces)} selected={pinned === space.id} onPress={() => setPinned(space.id)} />)}
                            </View>
                            <MText testID="memory-token-scope-text" size="caption" tone="sub">{tokenScopeText({ pinned: pinnedSpace ? spaceLabel(pinnedSpace, spaces) : pinned, readOnly, admin })}</MText>
                        </Field>
                    )}
                    <Field label={t('lmc.memory.tokenExpiry')}>
                        <View accessibilityRole="radiogroup" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                            {EXPIRY_DAYS.map((count) => <Chip key={count} label={count ? t('lmc.memory.expiryDays', { count }) : t('lmc.memory.tokenNoExpiry')} selected={days === count} onPress={() => setDays(count)} />)}
                        </View>
                    </Field>
                    <ToggleRow testID="memory-token-readonly" label={t('lmc.memory.tokenReadOnly')} hint={t('lmc.memory.tokenReadOnlyHint')} value={readOnly} onChange={setReadOnly} />
                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: uiSpace.sm }}>
                        <MemoryButton label={t('common.cancel')} onPress={() => setCreating(false)} disabled={busy !== null} />
                        <MemoryButton testID="memory-token-create" kind="primary" label={t('lmc.memory.generate')} onPress={issue} disabled={!valid} busy={busy === 'create'} />
                    </View>
                </View>
            ) : null}
            <ErrorNotice error={error} />
            <ErrorNotice error={loadError} onRetry={() => setAttempt((count) => count + 1)} />
            {tokens === null ? (loadError ? null : <ActivityIndicator color={theme.colors.textSecondary} />) : (
                <View>
                    {active.map(row)}
                    {active.length ? null : <MText size="caption" tone="sub">{t('lmc.memory.noTokens')}</MText>}
                    {old.length ? <View style={{ flexDirection: 'row', paddingTop: uiSpace.sm }}><MemoryButton icon={showOld ? 'chevron-up' : 'chevron-down'} label={t('lmc.memory.oldTokens', { count: old.length })} onPress={() => setShowOld((value) => !value)} /></View> : null}
                    {showOld ? old.map(row) : null}
                </View>
            )}
        </Card>
    );
});

/** Access for command-line agents and bots: who holds a token, and the configuration to paste for a new one. */
export const MemoryMcpTokensPanel = React.memo(function MemoryMcpTokensPanel({ spaces, paused, admin, canManageServices }: {
    spaces: readonly MemorySpace[];
    paused: TokensPaused;
    /** A full administrator's own token may write to shared spaces as well. */
    admin: boolean;
    canManageServices: boolean;
}) {
    return (
        <View testID="memory-tokens" style={{ gap: uiSpace.lg }}>
            <TokenSection kind="personal" spaces={spaces} admin={admin} paused={paused} />
            {canManageServices ? <TokenSection kind="service" spaces={spaces} admin={admin} paused={paused} /> : null}
        </View>
    );
});
