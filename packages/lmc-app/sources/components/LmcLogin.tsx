import { APP_NAME, APP_LOGO } from '@/brand';
import { Image } from 'expo-image';
import { Text } from '@/components/StyledText';
import React, { useEffect, useMemo, useState } from 'react';
import { View, TextInput, ActivityIndicator, ScrollView } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { useUnistyles } from 'react-native-unistyles';
import { useAuth } from '@/auth/AuthContext';
import { lmcCompleteSetup, lmcLogin, lmcSetupStatus } from '@/auth/lmcAuth';
import { t } from '@/text';
import { currentInvitation, clearInvitation } from '@/auth/invitation';
import { getServerUrl } from '@/sync/serverConfig';
import { translateLmcServerMessage } from '@/utils/lmc/serverErrorText';

const USERNAME_PATTERN = /^[\p{L}\p{N}_-]{3,64}$/u;

function consumeInitialSetupToken(): string {
    if (typeof window === 'undefined') return '';
    try {
        const url = new URL(window.location.href);
        const token = url.searchParams.get('setup')?.trim() || '';
        if (token) {
            url.searchParams.delete('setup');
            window.history.replaceState({}, '', url.pathname + url.search + url.hash);
        }
        return token;
    } catch {
        return '';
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
    const { theme } = useUnistyles(), auth = useAuth();
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [confirmPassword, setConfirmPassword] = useState('');
    const [showPassword, setShowPassword] = useState(false);
    const [setupToken, setSetupToken] = useState(consumeInitialSetupToken);
    const [setupMode, setSetupMode] = useState<{ needsSetup: boolean; tokenRequired: boolean }>({ needsSetup: false, tokenRequired: false });
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [invitation, setInvitation] = useState(currentInvitation);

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
    const trimmedUsername = username.trim();
    const usernameValid = USERNAME_PATTERN.test(trimmedUsername);
    const strength = useMemo(() => evaluatePasswordStrength(password), [password]);
    const passwordsMatch = password.length > 0 && password === confirmPassword;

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
    const strengthLabel = strength.score === 3
        ? t('lmc.login.passwordStrengthStrong')
        : strength.score === 2
            ? t('lmc.login.passwordStrengthFair')
            : t('lmc.login.passwordStrengthWeak');

    const CheckItem = ({ ok, label, optional }: { ok: boolean; label: string; optional?: boolean }) => (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            <Ionicons
                name={ok ? 'checkmark-circle' : (optional ? 'information-circle-outline' : 'ellipse-outline')}
                size={15}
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

    return <ScrollView
        style={{ flex: 1, backgroundColor: theme.colors.surface }}
        contentContainerStyle={{ flexGrow: 1, justifyContent: 'center', alignItems: 'center', padding: 24 }}
        keyboardShouldPersistTaps="handled"
    >
        <View style={{ width: '100%', maxWidth: 380 }}>
            <Image source={APP_LOGO} accessibilityLabel={APP_NAME} style={{ width: 56, height: 56, borderRadius: 14, marginBottom: 16 }} />
            <Text accessibilityRole="header" style={{ fontSize: 30, fontWeight: '700', color: theme.colors.text }}>{APP_NAME}</Text>
            {invitation && <Text style={{ fontSize: 16, marginTop: 12, color: theme.colors.text }}>{t('lmc.sharing.invitePrompt')}</Text>}
            <Text style={{ fontSize: 15, marginTop: 10, marginBottom: 16, color: theme.colors.textSecondary }}>
                {isFirstRunSetup ? t('lmc.login.setupSubtitle') : t('lmc.empty.loginSubtitle')}
            </Text>
            <TextInput
                accessibilityLabel={t('lmc.login.username')}
                placeholder={t('lmc.login.username')}
                placeholderTextColor={theme.colors.textSecondary}
                autoComplete="username"
                autoCapitalize="none"
                value={username}
                onChangeText={(v) => { setUsername(v); if (error) setError(''); }}
                style={input}
            />
            <View style={passwordRowStyle}>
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
                    style={{ padding: 8, borderRadius: 8 }}
                >
                    <Ionicons name={showPassword ? 'eye-off-outline' : 'eye-outline'} size={19} color={theme.colors.textSecondary} />
                </Pressable>
            </View>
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
                                <Text style={{ fontSize: 11.5, fontWeight: '600', color: strengthColor }}>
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
                            <Ionicons name="key-outline" size={13} color={theme.colors.textLink} />
                            <Text style={{ fontSize: 11.5, fontWeight: '600', color: theme.colors.textLink }}>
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
                    <Ionicons name="alert-circle-outline" size={16} color="#DC2626" />
                    <Text accessibilityRole="alert" style={{ color: '#DC2626', fontSize: 13, lineHeight: 18, flex: 1 }}>
                        {error}
                    </Text>
                </View>
            )}
            <Pressable
                interaction="control"
                accessibilityRole="button"
                accessibilityLabel={isFirstRunSetup ? t('lmc.login.createAdmin') : (invitation ? t('lmc.sharing.createAccountAndJoin') : t('lmc.login.signIn'))}
                disabled={submitDisabled}
                onPress={submit}
                style={{ marginTop: 20, borderRadius: 24, backgroundColor: theme.colors.text, padding: 15, alignItems: 'center', opacity: submitDisabled ? 0.5 : 1 }}
            >
                {busy ? <ActivityIndicator color={theme.colors.surface} /> : <Text style={{ color: theme.colors.surface, fontWeight: '600', fontSize: 16 }}>{isFirstRunSetup ? t('lmc.login.createAdmin') : (invitation ? t('lmc.sharing.createAccountAndJoin') : t('lmc.login.signIn'))}</Text>}
            </Pressable>
            <Text style={{ marginTop: 18, color: theme.colors.textSecondary, lineHeight: 21 }}>{t('lmc.empty.loginFooter')}</Text>
        </View>
    </ScrollView>;
}
