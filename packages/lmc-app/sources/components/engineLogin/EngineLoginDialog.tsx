import * as React from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, TextInput, View, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { QRCode } from '@/components/qr/QRCode';
import { lmcSurfaceBorder } from '@/components/lmc/elevation';
import { useMachine, useSession } from '@/sync/storage';
import { engineDisplayName, engineLoginError } from '@/sync/engineLogin';
import { useDeviceEngineLogin, useEngineLogin } from './useEngineLogin';
import {
    isEngineLoginUrl,
    loginIsTerminal,
    type EngineLoginError,
    type EngineLoginSnapshot,
    type LoginEngine,
} from 'lmc-wire';
import { t } from '@/text';
import { isSafeExternalUrl, openExternalUrl } from '@/utils/openExternalUrl';

type Action = 'start' | 'check' | 'submit' | 'cancel';
type PanelProps = {
    engine: LoginEngine;
    host: string;
    online: boolean;
    deviceMode?: boolean;
    flow: EngineLoginSnapshot | null;
    error?: EngineLoginError;
    busy?: boolean;
    onAction(action: Action, extra?: { id?: string; code?: string }): Promise<unknown> | void;
    onClose?(): void;
};

/** D21 presentation is shared by mobile and desktop, including exceptional states. */
export function EngineLoginPanel({ engine, host, online, deviceMode = false, flow, error, busy, onAction, onClose }: PanelProps) {
    const { theme } = useUnistyles();
    const { width, height } = useWindowDimensions();
    const desktop = width >= 720;
    const [code, setCode] = React.useState('');
    const [copiedLink, setCopiedLink] = React.useState(false);
    const [copiedCode, setCopiedCode] = React.useState(false);
    const [openedOfficial, setOpenedOfficial] = React.useState(false);
    const [linkError, setLinkError] = React.useState(false);
    const [now, setNow] = React.useState(Date.now());
    const codeInputRef = React.useRef<TextInput>(null);

    React.useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, []);
    React.useEffect(() => {
        setCode('');
        setCopiedLink(false);
        setCopiedCode(false);
        setOpenedOfficial(false);
        setLinkError(false);
    }, [flow?.id]);
    React.useEffect(() => { if (flow?.state !== 'waiting') setCode(''); }, [flow?.state]);

    const brand = '#0060F0';
    const cancelBg = theme.dark ? '#D9383A' : '#DC2626';
    const muted = theme.dark ? 'rgba(255,255,255,0.06)' : '#F5F6F8';
    const text = { color: theme.colors.text, fontSize: 14, lineHeight: 21, ...Typography.default() };
    const secondary = { ...text, color: theme.colors.textSecondary, fontSize: 13, lineHeight: 19 };
    const state = flow?.state ?? 'starting';
    const terminal = flow && loginIsTerminal(state);
    const recovering = state === 'recovering' || state === 'complete';
    const effectiveError = !online ? 'offline' : error ?? flow?.error;
    const url = flow?.authorizationUrl && isEngineLoginUrl(engine, flow.authorizationUrl) ? flow.authorizationUrl : undefined;
    const seconds = Math.max(0, Math.ceil(((flow?.expiresAt ?? now) - now) / 1000));
    const canAuthorize = online && !!url && !terminal && seconds > 0 && (state === 'waiting' || state === 'submitting');
    const isCodeFlow = engine === 'claude' || engine === 'agy';
    const engineName = engineDisplayName(engine);
    const title = recovering
        ? (state === 'complete' && !flow?.sessions.length
            ? `${engineName} · ${t('localFeatures.loginStatusReady')}`
            : t(state === 'complete' ? 'localFeatures.loginComplete' : 'localFeatures.loginRecovering'))
        : `${engineName} · ${t(deviceMode ? 'localFeatures.loginSignIn' : 'localFeatures.loginTitle')}`;

    const button = (label: string, onPress: () => void, tone: boolean | 'cancel' = false, disabled = false, testID?: string) => {
        const isPrimary = tone === true;
        const isCancel = tone === 'cancel';
        return (
            <Pressable
                testID={testID}
                accessibilityRole="button"
                accessibilityState={{ disabled }}
                disabled={disabled}
                onPress={onPress}
                style={({ pressed }) => ({
                    minHeight: 38,
                    paddingHorizontal: 16,
                    paddingVertical: 8,
                    borderRadius: 10,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: isCancel ? cancelBg : isPrimary ? brand : muted,
                    opacity: disabled ? 0.45 : pressed ? 0.84 : 1,
                })}
            >
                <Text
                    numberOfLines={1}
                    style={{
                        ...text,
                        fontSize: 13.5,
                        lineHeight: 18,
                        textAlign: 'center',
                        color: isCancel || isPrimary ? '#FFFFFF' : theme.colors.text,
                        ...Typography.default('semiBold'),
                        ...(Platform.OS === 'web' ? ({ whiteSpace: 'nowrap' } as any) : {}),
                    }}
                >
                    {label}
                </Text>
            </Pressable>
        );
    };

    const openOfficialPage = () => {
        if (canAuthorize && url) {
            if (!isSafeExternalUrl(url)) {
                setLinkError(true);
                return;
            }
            setLinkError(false);
            setOpenedOfficial(true);
            void openExternalUrl(url).catch(() => setLinkError(true));
        }
    };

    const pasteFromClipboard = async () => {
        try {
            const clip = (await Clipboard.getStringAsync()).trim();
            if (clip) {
                setCode(clip);
                codeInputRef.current?.focus();
            }
        } catch {
            // Clipboard permission denied — user can still paste manually.
        }
    };

    const submitCode = () => {
        const once = code.trim();
        if (!once || !flow) return;
        setCode('');
        void onAction('submit', { id: flow.id, code: once });
    };

    const waiting = ['checking', 'starting', 'submitting', 'verifying'].includes(state);
    const statusLabel = state === 'checking'
        ? t('localFeatures.loginAutoCheck')
        : state === 'starting'
            ? t('localFeatures.loginStarting')
            : state === 'submitting'
                ? t('localFeatures.loginSubmitting')
                : state === 'verifying'
                    ? t('localFeatures.loginVerifying')
                    : t('localFeatures.loginWaiting');
    const failures = flow?.sessions.filter(s => s.state === 'failed' || s.state === 'upgrade').length ?? 0;

    return (
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 16 }}>
            <View testID="engine-login-panel" style={{ width: Math.min(desktop ? 680 : 406, width - 32), maxHeight: height - 48, borderRadius: 20, backgroundColor: theme.colors.surface, ...lmcSurfaceBorder(theme), overflow: 'hidden' }}>
                <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: desktop ? 24 : 20, gap: 16 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <Text accessibilityRole="header" style={{ ...text, fontSize: 20, lineHeight: 28, flex: 1, ...Typography.default('semiBold') }}>{title}</Text>
                        <Pressable accessibilityRole="button" accessibilityLabel={t('localFeatures.loginClose')} onPress={onClose} style={{ borderRadius: 12, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}>
                            <Ionicons name="close-outline" size={24} color={theme.colors.textSecondary} />
                        </Pressable>
                    </View>
                    <View style={{ backgroundColor: muted, borderRadius: 12, padding: 12, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        <Ionicons name="laptop-outline" size={22} color={theme.colors.textSecondary} />
                        <View style={{ flex: 1 }}>
                            <Text style={text}>{host} · {engineName}</Text>
                            <Text style={secondary}>{t('localFeatures.loginDevice')} · {t(online ? 'localFeatures.onlineState' : 'localFeatures.offlineState')}</Text>
                        </View>
                        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: online ? '#288C60' : theme.colors.textSecondary }} />
                    </View>
                    {effectiveError && (
                        <View accessibilityLiveRegion="polite" testID="engine-login-error" style={{ backgroundColor: muted, borderRadius: 12, padding: 12 }}>
                            <Text style={text}>{engineLoginError(effectiveError)}</Text>
                        </View>
                    )}
                    {recovering ? (
                        <>
                            {state === 'complete' && !flow?.sessions.length ? (
                                <View style={{ backgroundColor: muted, borderRadius: 12, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                                    <Ionicons name="checkmark-circle" size={24} color="#288C60" />
                                    <Text style={{ ...text, flex: 1 }}>{t('localFeatures.loginDeviceReady')}</Text>
                                </View>
                            ) : (
                                <>
                                    <Text style={secondary}>{t('localFeatures.loginSafeHint')}</Text>
                                    {!flow?.sessions.length && state === 'recovering' && <ActivityIndicator color={brand} />}
                                    {(['restored', 'waiting', 'failed', 'upgrade'] as const).map(status => {
                                        const count = flow?.sessions.filter(s => s.state === status).length ?? 0;
                                        if (!count) return null;
                                        return (
                                            <View key={status} testID={`engine-login-${status}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingVertical: 6 }}>
                                                <Ionicons name={status === 'restored' ? 'checkmark-circle-outline' : status === 'waiting' ? 'time-outline' : 'alert-circle-outline'} size={22} color={status === 'restored' ? '#288C60' : theme.colors.textSecondary} />
                                                <Text style={{ ...text, flex: 1 }}>
                                                    {count} · {t(status === 'restored' ? 'localFeatures.loginRestored' : status === 'waiting' ? 'localFeatures.loginWaitTurn' : status === 'upgrade' ? 'localFeatures.engineAgentUpgrade' : 'localFeatures.loginFailedSession')}
                                                </Text>
                                            </View>
                                        );
                                    })}
                                    <Text style={secondary}>{t('localFeatures.loginNoResend')}</Text>
                                    {failures > 0 && state === 'complete' && button(t('localFeatures.loginRetryRecovery'), () => void onAction('check'), false, busy || !online)}
                                </>
                            )}
                            {button(t(deviceMode ? 'localFeatures.loginDone' : 'localFeatures.loginReturn'), () => onClose?.(), true)}
                        </>
                    ) : terminal ? (
                        <>
                            {button(t('localFeatures.loginRetry'), () => void onAction('start'), true, busy || !online || effectiveError === 'upgrade' || effectiveError === 'unsupported')}
                            {button(t('localFeatures.loginRecheck'), () => void onAction('check'), false, busy || !online)}
                            {!deviceMode && <Text style={secondary}>{t('localFeatures.loginNoResend')}</Text>}
                        </>
                    ) : (
                        <>
                            {canAuthorize && (
                                <View style={{ flexDirection: desktop ? 'row' : 'column', gap: 20 }}>
                                    {desktop && (
                                        <View style={{ alignItems: 'center', gap: 10, width: 192 }}>
                                            <View testID="engine-login-qr" style={{ padding: 8, backgroundColor: '#FFFFFF', borderRadius: 12 }}>
                                                <QRCode data={url!} size={176} errorCorrectionLevel="medium" />
                                            </View>
                                            <Text style={{ ...secondary, textAlign: 'center' }}>{t('localFeatures.loginQr')}</Text>
                                        </View>
                                    )}
                                    <View style={{ flex: 1, gap: 12, minWidth: 0 }}>
                                        <Text style={text}>
                                            {t(engine === 'codex'
                                                ? 'localFeatures.loginDeviceHint'
                                                : engine === 'agy'
                                                    ? 'localFeatures.loginAgyHint'
                                                    : 'localFeatures.loginOfficialHint')}
                                        </Text>
                                        {engine === 'claude' && <Text style={secondary}>{t('localFeatures.loginGoogleHint')}</Text>}

                                        {engine === 'codex' && flow?.userCode && (
                                            <View style={{ gap: 8 }}>
                                                <Text selectable testID="engine-login-device-code" style={{ ...text, fontSize: 24, letterSpacing: 3, textAlign: 'center', backgroundColor: muted, borderRadius: 12, padding: 12, ...Typography.default('semiBold') }}>
                                                    {flow.userCode}
                                                </Text>
                                                {button(
                                                    t(copiedCode ? 'localFeatures.loginCopied' : 'localFeatures.loginCopyDeviceCode'),
                                                    () => { void Clipboard.setStringAsync(flow.userCode!).then(() => setCopiedCode(true)).catch(() => {}); },
                                                    false,
                                                    false,
                                                    'engine-login-copy-code',
                                                )}
                                            </View>
                                        )}

                                        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap' }}>
                                            <View style={{ flex: 1, minWidth: 150 }}>
                                                {button(t('localFeatures.loginOpen'), openOfficialPage, !openedOfficial || !isCodeFlow, busy, 'engine-login-open')}
                                            </View>
                                            <View style={{ flexShrink: 0 }}>
                                                {button(
                                                    t(copiedLink ? 'localFeatures.loginCopied' : 'localFeatures.loginCopyLink'),
                                                    () => { void Clipboard.setStringAsync(url!).then(() => setCopiedLink(true)).catch(() => setLinkError(true)); },
                                                )}
                                            </View>
                                        </View>

                                        {isCodeFlow && (
                                            <View style={{ gap: 8, paddingTop: 4, borderTopWidth: 1, borderTopColor: theme.colors.divider }}>
                                                <Text style={{ ...secondary, ...Typography.default('semiBold'), color: theme.colors.text }}>
                                                    {t('localFeatures.loginCodeTitle')}
                                                </Text>
                                                <Text style={secondary}>{t('localFeatures.loginCodeHint')}</Text>
                                                <TextInput
                                                    ref={codeInputRef}
                                                    testID="engine-login-code"
                                                    accessibilityLabel={t(engine === 'agy' ? 'localFeatures.loginCodeOrUrlPlaceholder' : 'localFeatures.loginCodePlaceholder')}
                                                    placeholder={t(engine === 'agy' ? 'localFeatures.loginCodeOrUrlPlaceholder' : 'localFeatures.loginCodePlaceholder')}
                                                    placeholderTextColor={theme.colors.textSecondary}
                                                    value={code}
                                                    onChangeText={setCode}
                                                    autoCapitalize="none"
                                                    autoCorrect={false}
                                                    autoComplete="off"
                                                    secureTextEntry
                                                    editable={state === 'waiting' && !busy}
                                                    maxLength={4096}
                                                    onSubmitEditing={submitCode}
                                                    style={{ ...text, minHeight: 46, paddingHorizontal: 12, paddingVertical: 10, borderWidth: 1, borderColor: openedOfficial ? brand : theme.colors.divider, borderRadius: 12 }}
                                                />
                                                <View style={{ flexDirection: 'row', gap: 8 }}>
                                                    <View style={{ flexShrink: 0 }}>
                                                        {button(t('localFeatures.loginPasteClipboard'), () => { void pasteFromClipboard(); }, false, busy || state !== 'waiting', 'engine-login-paste')}
                                                    </View>
                                                    <View style={{ flex: 1 }}>
                                                        {button(t('localFeatures.loginSubmit'), submitCode, true, busy || state !== 'waiting' || !code.trim(), 'engine-login-submit')}
                                                    </View>
                                                </View>
                                            </View>
                                        )}

                                        {linkError && <Text style={secondary}>{t('localFeatures.loginCopyLink')} · {url ? new URL(url).host : ''}</Text>}
                                    </View>
                                </View>
                            )}
                            <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
                                {waiting && !effectiveError ? <ActivityIndicator size="small" color={brand} /> : <Ionicons name="time-outline" size={18} color={theme.colors.textSecondary} />}
                                <Text style={{ ...secondary, flex: 1 }}>{effectiveError && !flow ? t('localFeatures.loginHint') : statusLabel}</Text>
                            </View>
                            {flow && <Text style={secondary}>{t('localFeatures.loginLifetime')} · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')}</Text>}
                            <Text style={secondary}>{t('localFeatures.loginKeepRunning')}</Text>
                            {flow && button(t('localFeatures.loginCancel'), () => { setCode(''); void onAction('cancel', { id: flow.id }); }, 'cancel', busy || !online)}
                            {!flow && effectiveError && button(t('localFeatures.loginRecheck'), () => void onAction('check'), false, busy || !online || effectiveError === 'upgrade')}
                        </>
                    )}
                </ScrollView>
            </View>
        </KeyboardAvoidingView>
    );
}

type EngineLoginDialogProps =
    | { sessionId: string; machineId?: undefined; engine?: undefined; initialAction?: 'start' | 'check'; onCompleted?: () => void; onClose?: () => void }
    | { sessionId?: undefined; machineId: string; engine: LoginEngine; initialAction?: 'start' | 'check'; onCompleted?: () => void; onClose?: () => void };

function SessionEngineLoginDialog({ sessionId, initialAction = 'start', onCompleted, onClose }: { sessionId: string; initialAction?: 'start' | 'check'; onCompleted?: () => void; onClose?: () => void }) {
    const session = useSession(sessionId);
    const machine = useMachine(session?.metadata?.machineId ?? '');
    const login = useEngineLogin(sessionId);
    const completedRef = React.useRef(false);
    React.useEffect(() => { void login.request(initialAction); }, [sessionId, initialAction, login.request]);
    React.useEffect(() => {
        if (login.flow?.state === 'complete' && !completedRef.current) {
            completedRef.current = true;
            onCompleted?.();
        }
    }, [login.flow?.state, onCompleted]);
    const flavor = session?.metadata?.flavor;
    const engine: LoginEngine = flavor === 'codex' ? 'codex' : flavor === 'agy' ? 'agy' : 'claude';
    return (
        <EngineLoginPanel
            engine={engine}
            host={machine?.metadata?.displayName || session?.metadata?.host || ''}
            online={!!machine?.active}
            flow={login.flow}
            error={login.error}
            busy={login.busy}
            onAction={login.request}
            onClose={onClose}
        />
    );
}

function DeviceEngineLoginDialog({ machineId, engine, initialAction = 'start', onCompleted, onClose }: { machineId: string; engine: LoginEngine; initialAction?: 'start' | 'check'; onCompleted?: () => void; onClose?: () => void }) {
    const machine = useMachine(machineId);
    const login = useDeviceEngineLogin(machineId, engine);
    const completedRef = React.useRef(false);
    React.useEffect(() => { void login.request(initialAction); }, [machineId, engine, initialAction, login.request]);
    React.useEffect(() => {
        if (login.flow?.state === 'complete' && !completedRef.current) {
            completedRef.current = true;
            onCompleted?.();
        }
    }, [login.flow?.state, onCompleted]);
    return (
        <EngineLoginPanel
            engine={engine}
            host={machine?.metadata?.displayName || machine?.metadata?.host || ''}
            online={!!machine?.active}
            deviceMode
            flow={login.flow}
            error={login.error}
            busy={login.busy}
            onAction={login.request}
            onClose={onClose}
        />
    );
}

export function EngineLoginDialog(props: EngineLoginDialogProps) {
    if (props.machineId && props.engine) {
        return <DeviceEngineLoginDialog machineId={props.machineId} engine={props.engine} initialAction={props.initialAction} onCompleted={props.onCompleted} onClose={props.onClose} />;
    }
    return <SessionEngineLoginDialog sessionId={props.sessionId!} initialAction={props.initialAction} onCompleted={props.onCompleted} onClose={props.onClose} />;
}
