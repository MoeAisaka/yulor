import { APP_NAME } from '@/brand';
import { uiTones } from '@/components/ui/tokens';
import { YulorLogo } from '@/components/lmc/YulorLogo';
import { Text } from '@/components/StyledText';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Modal, Platform, View, TextInput, ScrollView, useWindowDimensions } from 'react-native';
import { YulorIcon } from '@/components/lmc/YulorIcon';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { BusySlot } from '@/components/ui/BusySlot';
import { useUnistyles } from 'react-native-unistyles';
import { useAuth } from '@/auth/AuthContext';
import { DEFAULT_LOGIN_METHODS, lmcCompleteSetup, lmcLogin, lmcSetupStatus, type LmcSetupStatus } from '@/auth/lmcAuth';
import { consumeDingtalkResult, dingtalkMessage, startDingtalkLogin } from '@/sync/apiDingtalk';
import { consumeOidcResult, currentOidcCopy, oidcMessage, startOidcLogin } from '@/sync/apiOidc';
import {
    ensureLanguageLoaded,
    getCurrentLanguage,
    getLanguageNativeName,
    SUPPORTED_LANGUAGES,
    SUPPORTED_LANGUAGE_CODES,
    t,
    type SupportedLanguage,
} from '@/text';
import { storage } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { currentInvitation, clearInvitation } from '@/auth/invitation';
import { rememberReturnPath } from '@/auth/returnPath';
import { getServerUrl } from '@/sync/serverConfig';
import { translateLmcServerMessage } from '@/utils/lmc/serverErrorText';

const USERNAME_PATTERN = /^[\p{L}\p{N}_-]{3,64}$/u;

function normalizeLangParam(raw: string | null): SupportedLanguage | null {
    if (!raw) return null;
    const trimmed = raw.trim();
    if (trimmed in SUPPORTED_LANGUAGES) return trimmed as SupportedLanguage;
    const lower = trimmed.toLowerCase();
    if (lower === 'zh' || lower === 'zh-cn' || lower === 'zh-hans') return 'zh-Hans';
    if (lower === 'zh-tw' || lower === 'zh-hant') return 'zh-TW';
    if (lower === 'zh-hk') return 'zh-HK';
    if (lower === 'zh-mo') return 'zh-MO';
    if (lower === 'zh-sg') return 'zh-SG';
    const base = lower.split('-')[0];
    if (base in SUPPORTED_LANGUAGES) return base as SupportedLanguage;
    return null;
}

function consumeInitialSetupParams(): { token: string; lang: SupportedLanguage | null } {
    if (typeof window === 'undefined') return { token: '', lang: null };
    try {
        const url = new URL(window.location.href);
        const token = url.searchParams.get('setup')?.trim() || '';
        const lang = normalizeLangParam(url.searchParams.get('lang'));
        let dirty = false;
        if (token) {
            url.searchParams.delete('setup');
            dirty = true;
        }
        if (url.searchParams.has('lang')) {
            url.searchParams.delete('lang');
            dirty = true;
        }
        if (dirty) {
            window.history.replaceState({}, '', url.pathname + url.search + url.hash);
        }
        return { token, lang };
    } catch {
        return { token: '', lang: null };
    }
}

function generateSuggestedPassword(length = 16): string {
    const groups = [
        'ABCDEFGHJKLMNPQRSTUVWXYZ',
        'abcdefghijkmnopqrstuvwxyz',
        '23456789',
        '!@#$%&*-_',
    ];
    const all = groups.join('');
    const randIndex = (max: number): number => {
        if (typeof globalThis.crypto?.getRandomValues === 'function') {
            const arr = new Uint32Array(1);
            globalThis.crypto.getRandomValues(arr);
            return arr[0] % max;
        }
        return Math.floor(Math.random() * max);
    };
    const chars: string[] = groups.map((g) => g[randIndex(g.length)]);
    while (chars.length < length) {
        chars.push(all[randIndex(all.length)]);
    }
    for (let i = chars.length - 1; i > 0; i--) {
        const j = randIndex(i + 1);
        [chars[i], chars[j]] = [chars[j], chars[i]];
    }
    return chars.join('');
}

function evaluatePasswordStrength(password: string): {
    score: 0 | 1 | 2 | 3;
    hasVariety: boolean;
    lengthOk: boolean;
} {
    if (!password) return { score: 0, hasVariety: false, lengthOk: false };
    const lengthOk = password.length >= 12;
    const hasLower = /[a-z]/.test(password);
    const hasUpper = /[A-Z]/.test(password);
    const hasDigit = /\d/.test(password);
    const hasSymbol = /[^A-Za-z0-9]/.test(password);
    const classes = [hasLower, hasUpper, hasDigit, hasSymbol].filter(Boolean).length;
    const hasVariety = (hasLower || hasUpper) && (hasDigit || hasSymbol);
    if (!lengthOk) return { score: 1, hasVariety, lengthOk };
    if (classes >= 3 && password.length >= 14) return { score: 3, hasVariety, lengthOk };
    if (classes >= 2) return { score: 2, hasVariety, lengthOk };
    return { score: 1, hasVariety, lengthOk };
}

export function LmcLogin() {
    const mobileTarget = useWindowDimensions().width <= 600 ? 44 : undefined;
    const { theme } = useUnistyles(), auth = useAuth();
    const initialParams = useMemo(consumeInitialSetupParams, []);
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [setupToken, setSetupToken] = useState(initialParams.token);
    const [setupMode, setSetupMode] = useState<LmcSetupStatus>({ needsSetup: false, tokenRequired: false, loginMethods: DEFAULT_LOGIN_METHODS });
    const [passwordOpen, setPasswordOpen] = useState(false);
    const [dingtalkBusy, setDingtalkBusy] = useState(false);
    const [oidcBusy, setOidcBusy] = useState(false);
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [invitation, setInvitation] = useState(currentInvitation);
    const [selectedLang, setSelectedLang] = useState<SupportedLanguage>(() => initialParams.lang ?? getCurrentLanguage());
    const [explicitLangPicked, setExplicitLangPicked] = useState<boolean>(() => Boolean(initialParams.lang));
    const [langPickerOpen, setLangPickerOpen] = useState(false);
    const [, setLangTick] = useState(0);
    const langPickerRef = useRef<any>(null);
    const langTriggerRef = useRef<any>(null);

    useEffect(() => {
        if (!langPickerOpen || Platform.OS !== 'web' || typeof document === 'undefined') return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setLangPickerOpen(false);
                langTriggerRef.current?.focus?.();
            }
        };
        const isOutside = (target: EventTarget | null) => {
            const container = langPickerRef.current;
            return Boolean(container && typeof container.contains === 'function' && target instanceof Node && !container.contains(target));
        };
        const onPointerDown = (event: Event) => {
            if (isOutside(event.target)) setLangPickerOpen(false);
        };
        const onFocusIn = (event: FocusEvent) => {
            if (isOutside(event.target)) setLangPickerOpen(false);
        };
        document.addEventListener('keydown', onKeyDown);
        document.addEventListener('pointerdown', onPointerDown, true);
        document.addEventListener('focusin', onFocusIn, true);
        return () => {
            document.removeEventListener('keydown', onKeyDown);
            document.removeEventListener('pointerdown', onPointerDown, true);
            document.removeEventListener('focusin', onFocusIn, true);
        };
    }, [langPickerOpen]);

    const applyPreAuthLanguage = React.useCallback((next: SupportedLanguage, markExplicit: boolean) => {
        setSelectedLang(next);
        if (markExplicit) setExplicitLangPicked(true);
        setLangPickerOpen(false);
        storage.getState().applySettingsLocal({ preferredLanguage: next });
        void ensureLanguageLoaded(next).then(() => {
            setLangTick((v) => v + 1);
        });
    }, []);

    useEffect(() => {
        if (initialParams.lang) {
            applyPreAuthLanguage(initialParams.lang, true);
        }
    }, [initialParams.lang, applyPreAuthLanguage]);

    useEffect(() => {
        if (invitation || auth.isAuthenticated) return;
        let active = true;
        void lmcSetupStatus().then((status) => {
            if (active) setSetupMode(status);
        });
        return () => { active = false; };
    }, [invitation, auth.isAuthenticated]);

    const isFirstRunSetup = !invitation && setupMode.needsSetup;
    const isRegistration = Boolean(invitation || isFirstRunSetup);
    // Single sign-on (DingTalk and/or OpenID Connect) is the primary action whenever an admin has it on;
    // passwords become secondary.
    const dingtalkMode = !isRegistration && setupMode.loginMethods.dingtalk;
    const oidcProvider = !isRegistration ? setupMode.loginMethods.oidc : null;
    const ssoMode = dingtalkMode || oidcProvider !== null;
    const showPasswordForm = !ssoMode || passwordOpen;
    const trimmedUsername = username.trim();
    const usernameValid = USERNAME_PATTERN.test(trimmedUsername);
    const strength = useMemo(() => evaluatePasswordStrength(password), [password]);
    const passwordsMatch = password.length > 0 && password === confirmPassword;

    useEffect(() => {
        // The DingTalk callback lands back here with ?dingtalk=<result> when sign-in failed.
        const code = consumeDingtalkResult();
        if (code && code !== 'signed_in' && code !== 'bound') setError(dingtalkMessage(code));
        // The OpenID Connect callback uses its own marker.
        const oidcCode = consumeOidcResult();
        if (oidcCode && oidcCode !== 'signed_in' && oidcCode !== 'bound') setError(oidcMessage(oidcCode));
        // Whatever page was asked for opens once the person is in.
        rememberReturnPath();
    }, []);

    const signInWithOidc = async () => {
        if (oidcBusy) return;
        setError('');
        setOidcBusy(true);
        try {
            await startOidcLogin(); // leaves the page on success
        } catch (e) {
            setError(e instanceof Error ? e.message : currentOidcCopy().login.startFailed);
            setOidcBusy(false);
        }
    };

    const signInWithDingtalk = async () => {
        if (dingtalkBusy) return;
        setError('');
        setDingtalkBusy(true);
        try {
            await startDingtalkLogin(); // leaves the page on success
        } catch (e) {
            setError(e instanceof Error ? e.message : t('dingtalk.login.startFailed'));
            setDingtalkBusy(false);
        }
    };

    const handleSuggestPassword = () => {
        const next = generateSuggestedPassword(16);
        setPassword(next);
        setConfirmPassword(next);
        setShowPassword(true);
        setError('');
    };

    const submit = async () => {
        if (busy) return;
        setError('');
        if (isRegistration) {
            if (!usernameValid) {
                setError(t('lmc.login.usernameInvalid'));
                return;
            }
            if (password.length < 12) {
                setError(t('lmc.login.passwordMinLength'));
                return;
            }
            if (password !== confirmPassword) {
                setError(t('lmc.login.passwordMismatch'));
                return;
            }
        }
        setBusy(true);
        try {
            if (isFirstRunSetup) {
                const credentials = await lmcCompleteSetup(trimmedUsername, password, setupToken.trim() || undefined);
                await auth.login(credentials.token, credentials.secret);
                if (explicitLangPicked) {
                    sync.applySettings({ preferredLanguage: selectedLang });
                }
                return;
            }
            if (invitation) {
                const response = await fetch(getServerUrl() + '/v1/lmc/invitations/accept', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ token: invitation, username: trimmedUsername, password }),
                });
                const result = await response.json().catch(() => ({}));
                if (!response.ok) {
                    throw new Error(translateLmcServerMessage(result.error, result.code) || t('lmc.sharing.joinFailed'));
                }
                clearInvitation();
                setInvitation(null);
            }
            const credentials = await lmcLogin(trimmedUsername, password);
            await auth.login(credentials.token, credentials.secret);
            if (explicitLangPicked) {
                sync.applySettings({ preferredLanguage: selectedLang });
            }
        } catch (e) {
            setError(e instanceof Error ? (translateLmcServerMessage(e.message) || e.message) : t(isFirstRunSetup ? 'lmc.login.setupFailed' : 'lmc.login.failed'));
        } finally {
            setBusy(false);
        }
    };

    // Keep submit clickable during registration once the user has started filling fields so
    // clicking gives clear inline guidance instead of a silent disabled button.
    const submitDisabled = busy || !trimmedUsername || !password || (isFirstRunSetup && setupMode.tokenRequired && !setupToken.trim());
    const input = { borderWidth: 1, borderColor: theme.colors.divider, borderRadius: 12, padding: 14, fontSize: 16, color: theme.colors.text, marginTop: 12 } as const;
    const passwordRowStyle = {
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        borderRadius: 12,
        marginTop: 12,
        paddingRight: 8,
    };

    const strengthColor = strength.score === 3 ? '#16A34A' : strength.score === 2 ? '#D97706' : '#DC2626';
    const strengthTone = uiTones(theme)[strength.score === 3 ? 'success' : strength.score === 2 ? 'warning' : 'danger'];
    const strengthLabel = strength.score === 3
        ? t('lmc.login.passwordStrengthStrong')
        : strength.score === 2
            ? t('lmc.login.passwordStrengthFair')
            : t('lmc.login.passwordStrengthWeak');

    const CheckItem = ({ ok, label, optional }: { ok: boolean; label: string; optional?: boolean }) => (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            <YulorIcon
                name={ok ? 'check-circle' : (optional ? 'info' : 'clock')}
                size={14.5}
                color={ok ? '#16A34A' : theme.colors.textSecondary}
            />
            <Text style={{ fontSize: 12, lineHeight: 17, color: ok ? theme.colors.text : theme.colors.textSecondary, flex: 1 }}>
                {label}
            </Text>
        </View>
    );


    if (invitation && auth.isAuthenticated) return <View style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 24, gap: 20, backgroundColor: theme.colors.surface }}>
        <Text style={{ color: theme.colors.text, maxWidth: 360, lineHeight: 24 }}>{t('lmc.sharing.inviteAlreadySignedIn')}</Text>
        <Pressable interaction="control" accessibilityRole="button" onPress={() => void auth.logout().catch(e => setError(e.message))} style={{ borderRadius: 8, padding: 16 }}><Text style={{ color: theme.colors.textLink }}>{t('lmc.sharing.signOutAndAcceptInvite')}</Text></Pressable>
        {!!error && <Text accessibilityRole="alert" style={{ color: theme.colors.textDestructive }}>{error}</Text>}
    </View>;

    const renderLanguageMenuItems = () => (
        <ScrollView
            nestedScrollEnabled
            style={{ maxHeight: 286 }}
            contentContainerStyle={{ padding: 5, gap: 2 }}
            keyboardShouldPersistTaps="handled"
        >
            {SUPPORTED_LANGUAGE_CODES.map((code) => {
                const active = code === selectedLang;
                return (
                    <Pressable
                        key={code}
                        testID={`login-lang-${code}`}
                        interaction="control"
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        {...(Platform.OS === 'web' ? ({ 'aria-pressed': active } as any) : null)}
                        onPress={() => applyPreAuthLanguage(code, true)}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            justifyContent: 'space-between',
                            gap: 8,
                            paddingHorizontal: 10,
                            paddingVertical: 8,
                            borderRadius: 8,
                            backgroundColor: active
                                ? (theme.dark ? 'rgba(59,130,246,0.16)' : 'rgba(0,96,240,0.08)')
                                : (pressed ? theme.colors.surfacePressed : 'transparent'),
                        })}
                    >
                        <Text
                            numberOfLines={1}
                            style={{
                                flex: 1,
                                fontSize: 13,
                                lineHeight: 18,
                                fontWeight: active ? '600' : '400',
                                color: active ? theme.colors.textLink : theme.colors.text,
                            }}
                        >
                            {getLanguageNativeName(code)}
                        </Text>
                        {active && <YulorIcon name="check-circle" size={14} color={theme.colors.textLink} />}
                    </Pressable>
                );
            })}
        </ScrollView>
    );

    return <ScrollView
        style={{ flex: 1, backgroundColor: theme.colors.surface }}
        contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 24 }}
        keyboardShouldPersistTaps="handled"
    >
        <View style={{ width: '100%', maxWidth: 400 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginBottom: 16, position: 'relative', zIndex: langPickerOpen ? 40 : 1 }}>
                <YulorLogo size={52} borderRadius={14} accessibilityLabel={APP_NAME} />
                <View ref={langPickerRef} style={{ position: 'relative', zIndex: 40 }}>
                    <Pressable
                        ref={langTriggerRef}
                        testID="login-language-picker"
                        interaction="control"
                        accessibilityRole="button"
                        accessibilityLabel={t('settingsLanguage.currentLanguage')}
                        accessibilityState={{ expanded: langPickerOpen }}
                        {...(Platform.OS === 'web' ? ({ 'aria-expanded': langPickerOpen, 'aria-haspopup': 'menu' } as any) : null)}
                        onPress={() => setLangPickerOpen((prev) => !prev)}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 6,
                            minHeight: mobileTarget,
                            paddingHorizontal: 11,
                            paddingVertical: 7,
                            borderRadius: 999,
                            borderWidth: 1,
                            borderColor: langPickerOpen ? theme.colors.textLink : theme.colors.divider,
                            backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.surfaceHigh,
                        })}
                    >
                        <YulorIcon name="globe" size={14} color={theme.colors.textSecondary} />
                        <Text style={{ fontSize: 13, fontWeight: '600', color: theme.colors.text }}>
                            {getLanguageNativeName(selectedLang)}
                        </Text>
                        <View style={{ transform: [{ rotate: langPickerOpen ? '180deg' : '0deg' }] }}>
                            <YulorIcon name="chevron-down" size={13} color={theme.colors.textSecondary} />
                        </View>
                    </Pressable>
                    {langPickerOpen && Platform.OS === 'web' && (
                        <View
                            testID="login-language-menu"
                            style={{
                                position: 'absolute',
                                top: '100%',
                                right: 0,
                                marginTop: 6,
                                width: 212,
                                maxHeight: 288,
                                borderRadius: 12,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                backgroundColor: theme.colors.surface,
                                shadowColor: '#000',
                                shadowOpacity: theme.dark ? 0.36 : 0.12,
                                shadowRadius: 16,
                                shadowOffset: { width: 0, height: 8 },
                                elevation: 8,
                                overflow: 'hidden',
                                zIndex: 50,
                            }}
                        >
                            {renderLanguageMenuItems()}
                        </View>
                    )}
                    {Platform.OS !== 'web' && (
                        <Modal
                            visible={langPickerOpen}
                            transparent
                            animationType="fade"
                            onRequestClose={() => setLangPickerOpen(false)}
                        >
                            <Pressable
                                testID="login-language-backdrop"
                                interaction="none"
                                accessibilityRole="button"
                                accessibilityLabel={t('common.cancel')}
                                onPress={() => setLangPickerOpen(false)}
                                style={{
                                    flex: 1,
                                    justifyContent: 'center',
                                    alignItems: 'center',
                                    padding: 24,
                                    backgroundColor: 'rgba(0,0,0,0.32)',
                                }}
                            >
                                <View
                                    testID="login-language-menu"
                                    onStartShouldSetResponder={() => true}
                                    style={{
                                        width: '100%',
                                        maxWidth: 280,
                                        maxHeight: 320,
                                        borderRadius: 14,
                                        borderWidth: 1,
                                        borderColor: theme.colors.divider,
                                        backgroundColor: theme.colors.surface,
                                        overflow: 'hidden',
                                        elevation: 8,
                                    }}
                                >
                                    {renderLanguageMenuItems()}
                                </View>
                            </Pressable>
                        </Modal>
                    )}
                </View>
            </View>
            {isFirstRunSetup && (
                <View testID="first-run-stepper" style={{ gap: 6, marginBottom: 20 }}>
                    {[t('lmc.login.firstRunStepNow'), t('lmc.login.firstRunStepNext')].map((step, index) => {
                        const current = index === 0;
                        const color = current ? theme.colors.text : theme.colors.textSecondary;
                        return (
                            <View key={index} aria-current={current ? 'step' : undefined} style={{ flexDirection: 'row', gap: 8 }}>
                                <Text style={{ width: 14, fontSize: 13, lineHeight: 20, fontWeight: '600', color: current ? theme.colors.textLink : color }}>{index + 1}</Text>
                                <Text style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 20, color }}>{step}</Text>
                            </View>
                        );
                    })}
                </View>
            )}
            <Text accessibilityRole="header" style={{ fontSize: 30, fontWeight: '700', color: theme.colors.text }}>{APP_NAME}</Text>
            {invitation && <Text style={{ fontSize: 16, marginTop: 12, color: theme.colors.text }}>{t('lmc.sharing.invitePrompt')}</Text>}
            <Text style={{ fontSize: 15, marginTop: 10, marginBottom: 16, color: theme.colors.textSecondary }}>
                {isFirstRunSetup ? t('lmc.login.setupSubtitle') : t('lmc.empty.loginSubtitle')}
            </Text>
            {ssoMode && (
                <View testID={dingtalkMode ? 'dingtalk-login-block' : 'oidc-login-block'}>
                    {oidcProvider && (
                        <Pressable
                            testID="oidc-login-button"
                            interaction="control"
                            accessibilityRole="button"
                            accessibilityLabel={currentOidcCopy().login.signIn(oidcProvider.displayName)}
                            disabled={oidcBusy}
                            onPress={() => void signInWithOidc()}
                            style={{ borderRadius: 24, backgroundColor: theme.colors.text, padding: 15, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, opacity: oidcBusy ? 0.6 : 1 }}
                        >
                            <BusySlot busy={oidcBusy} color={theme.colors.surface} style={{ flexShrink: 1, minWidth: 0 }}><Text numberOfLines={2} style={{ color: theme.colors.surface, fontWeight: '600', fontSize: 16, textAlign: 'center', flexShrink: 1 }}>{currentOidcCopy().login.signIn(oidcProvider.displayName)}</Text></BusySlot>
                        </Pressable>
                    )}
                    {dingtalkMode && (
                        <Pressable
                            testID="dingtalk-login-button"
                            interaction="control"
                            accessibilityRole="button"
                            accessibilityLabel={t('dingtalk.login.signIn')}
                            disabled={dingtalkBusy}
                            onPress={() => void signInWithDingtalk()}
                            // Beside another provider the DingTalk button steps down to an outline so only one action is primary.
                            style={oidcProvider
                                ? { marginTop: 10, borderRadius: 24, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surfaceHigh, padding: 15, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, opacity: dingtalkBusy ? 0.6 : 1 }
                                : { borderRadius: 24, backgroundColor: theme.colors.text, padding: 15, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: 8, opacity: dingtalkBusy ? 0.6 : 1 }}
                        >
                            <BusySlot busy={dingtalkBusy} color={oidcProvider ? theme.colors.text : theme.colors.surface}><Text style={{ color: oidcProvider ? theme.colors.text : theme.colors.surface, fontWeight: '600', fontSize: 16 }}>{t('dingtalk.login.signIn')}</Text></BusySlot>
                        </Pressable>
                    )}
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginTop: 18 }}>
                        <View style={{ flex: 1, height: 1, backgroundColor: theme.colors.divider }} />
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>{oidcProvider ? currentOidcCopy().login.or : t('dingtalk.login.or')}</Text>
                        <View style={{ flex: 1, height: 1, backgroundColor: theme.colors.divider }} />
                    </View>
                    <Pressable
                        testID={dingtalkMode ? 'dingtalk-login-password-toggle' : 'oidc-login-password-toggle'}
                        interaction="control"
                        accessibilityRole="button"
                        accessibilityState={{ expanded: passwordOpen }}
                        onPress={() => { setPasswordOpen((v) => !v); setError(''); }}
                        style={{ minHeight: mobileTarget, marginTop: 10, paddingVertical: 10, paddingHorizontal: 12, borderRadius: 10, alignSelf: 'center', flexDirection: 'row', alignItems: 'center', gap: 6 }}
                    >
                        <YulorIcon name={passwordOpen ? 'arrow-up' : 'key'} size={14} color={theme.colors.textLink} />
                        <Text style={{ color: theme.colors.textLink, fontSize: 14, fontWeight: '600', textAlign: 'center' }}>
                            {passwordOpen
                                ? (oidcProvider ? currentOidcCopy().login.hidePassword : t('dingtalk.login.hidePassword'))
                                : (oidcProvider ? currentOidcCopy().login.usePassword : t('dingtalk.login.usePassword'))}
                        </Text>
                    </Pressable>
                    {passwordOpen && !setupMode.loginMethods.passwordForAll && (
                        <Text style={{ fontSize: 12, lineHeight: 18, color: theme.colors.textSecondary, marginTop: 4 }}>
                            {oidcProvider ? currentOidcCopy().login.passwordLimitedHint : t('dingtalk.login.passwordLimitedHint')}
                        </Text>
                    )}
                </View>
            )}
            {showPasswordForm && <TextInput
                accessibilityLabel={t('lmc.login.username')}
                placeholder={t('lmc.login.username')}
                placeholderTextColor={theme.colors.textSecondary}
                autoComplete="username"
                autoCapitalize="none"
                value={username}
                onChangeText={(v) => { setUsername(v); if (error) setError(''); }}
                style={input}
            />}
            {showPasswordForm && <View style={passwordRowStyle}>
                <TextInput
                    accessibilityLabel={t('lmc.login.password')}
                    placeholder={t('lmc.login.password')}
                    placeholderTextColor={theme.colors.textSecondary}
                    autoComplete={isRegistration ? 'new-password' : 'current-password'}
                    secureTextEntry={!showPassword}
                    value={password}
                    onChangeText={(v) => { setPassword(v); if (error) setError(''); }}
                    onSubmitEditing={isRegistration ? undefined : submit}
                    style={{ flex: 1, padding: 14, fontSize: 16, color: theme.colors.text }}
                />
                <Pressable
                    interaction="control"
                    accessibilityRole="button"
                    accessibilityLabel={showPassword ? t('lmc.login.hidePassword') : t('lmc.login.showPassword')}
                    onPress={() => setShowPassword((prev) => !prev)}
                    style={{ minWidth: mobileTarget, minHeight: mobileTarget, alignItems: 'center', justifyContent: 'center', padding: 8, borderRadius: 8 }}
                >
                    <YulorIcon name={showPassword ? 'eye-off' : 'eye'} size={18} color={theme.colors.textSecondary} />
                </Pressable>
            </View>}
            {isRegistration && (
                <View style={passwordRowStyle}>
                    <TextInput
                        accessibilityLabel={t('lmc.login.confirmPassword')}
                        placeholder={t('lmc.login.confirmPassword')}
                        placeholderTextColor={theme.colors.textSecondary}
                        autoComplete="new-password"
                        secureTextEntry={!showPassword}
                        value={confirmPassword}
                        onChangeText={(v) => { setConfirmPassword(v); if (error) setError(''); }}
                        onSubmitEditing={isFirstRunSetup && setupMode.tokenRequired ? undefined : submit}
                        style={{ flex: 1, padding: 14, fontSize: 16, color: theme.colors.text }}
                    />
                </View>
            )}
            {isRegistration && (
                <View style={{
                    marginTop: 12,
                    padding: 12,
                    borderRadius: 12,
                    backgroundColor: theme.colors.surfaceHighest,
                    borderWidth: 1,
                    borderColor: theme.colors.divider,
                    gap: 8,
                }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flex: 1 }}>
                            <View style={{ flexDirection: 'row', gap: 4, width: 72 }}>
                                {[1, 2, 3].map((step) => (
                                    <View
                                        key={step}
                                        style={{
                                            flex: 1,
                                            height: 4,
                                            borderRadius: 2,
                                            backgroundColor: strength.score >= step ? strengthColor : theme.colors.divider,
                                        }}
                                    />
                                ))}
                            </View>
                            {password.length > 0 && (
                                <Text style={{ fontSize: 12, fontWeight: '600', color: strengthTone.fg }}>
                                    {strengthLabel}
                                </Text>
                            )}
                        </View>
                        <Pressable
                            interaction="control"
                            accessibilityRole="button"
                            onPress={handleSuggestPassword}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 4,
                                paddingHorizontal: 8,
                                paddingVertical: 4,
                                borderRadius: 8,
                                backgroundColor: pressed ? theme.colors.surfacePressed : theme.colors.surface,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                            })}
                        >
                            <YulorIcon name="key" size={13} color={theme.colors.textLink} />
                            <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textLink }}>
                                {t('lmc.login.generateStrongPassword')}
                            </Text>
                        </Pressable>
                    </View>
                    <CheckItem ok={usernameValid} label={t('lmc.login.usernameRule')} />
                    <CheckItem ok={strength.lengthOk} label={t('lmc.login.passwordLengthRule', { count: password.length })} />
                    <CheckItem ok={strength.hasVariety} label={t('lmc.login.passwordVarietyRule')} optional />
                    <CheckItem ok={passwordsMatch} label={t('lmc.login.passwordMatchRule')} />
                </View>
            )}
            {isFirstRunSetup && setupMode.tokenRequired && (
                <>
                    <TextInput
                        accessibilityLabel={t('lmc.login.setupToken')}
                        placeholder={t('lmc.login.setupToken')}
                        placeholderTextColor={theme.colors.textSecondary}
                        autoCapitalize="none"
                        value={setupToken}
                        onChangeText={setSetupToken}
                        onSubmitEditing={submit}
                        style={input}
                    />
                    <Text style={{ fontSize: 12, marginTop: 6, color: theme.colors.textSecondary, lineHeight: 18 }}>{t('lmc.login.setupTokenHint')}</Text>
                </>
            )}
            {!!error && (
                <View style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 8,
                    marginTop: 12,
                    paddingHorizontal: 12,
                    paddingVertical: 10,
                    borderRadius: 10,
                    backgroundColor: 'rgba(220, 38, 38, 0.10)',
                    borderWidth: 1,
                    borderColor: 'rgba(220, 38, 38, 0.28)',
                }}>
                    <YulorIcon name="alert-circle" size={16} color="#DC2626" />
                    <Text accessibilityRole="alert" style={{ color: '#DC2626', fontSize: 13, lineHeight: 18, flex: 1 }}>
                        {error}
                    </Text>
                </View>
            )}
            {showPasswordForm && <Pressable
                interaction="control"
                accessibilityRole="button"
                accessibilityLabel={isFirstRunSetup ? t('lmc.login.createAdmin') : (invitation ? t('lmc.sharing.createAccountAndJoin') : t('lmc.login.signIn'))}
                disabled={submitDisabled}
                onPress={submit}
                // Under DingTalk the password button is the secondary (outlined) action.
                style={dingtalkMode
                    ? { marginTop: 20, borderRadius: 24, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: 'transparent', padding: 14, alignItems: 'center', opacity: submitDisabled ? 0.5 : 1 }
                    : { marginTop: 20, borderRadius: 24, backgroundColor: theme.colors.text, padding: 15, alignItems: 'center', opacity: submitDisabled ? 0.5 : 1 }}
            >
                <BusySlot busy={busy} color={dingtalkMode ? theme.colors.text : theme.colors.surface}><Text style={{ color: dingtalkMode ? theme.colors.text : theme.colors.surface, fontWeight: '600', fontSize: 16 }}>{isFirstRunSetup ? t('lmc.login.createAdmin') : (invitation ? t('lmc.sharing.createAccountAndJoin') : t('lmc.login.signIn'))}</Text></BusySlot>
            </Pressable>}
            <Text style={{ marginTop: 18, color: theme.colors.textSecondary, lineHeight: 21 }}>{t('lmc.empty.loginFooter')}</Text>
        </View>
    </ScrollView>;
}
