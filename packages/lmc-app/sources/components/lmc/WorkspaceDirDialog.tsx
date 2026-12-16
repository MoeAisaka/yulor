import * as React from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Platform, ScrollView, TextInput, View, useWindowDimensions } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcSurfaceBorder } from '@/components/lmc/elevation';
import { contrastTextColor, lmcColors } from '@/components/lmc/lmcColors';
import { Modal } from '@/modal';
import { useMachine } from '@/sync/storage';
import { machineSetDefaultWorkspaceDir } from '@/sync/ops';
import { sync } from '@/sync/sync';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { t } from '@/text';

function normalizeCompare(input?: string | null): string {
    return (input ?? '').trim().replace(/[\\/]+$/, '').toLowerCase();
}

export function WorkspaceDirDialog({ machineId, onClose }: { machineId: string; onClose?: () => void }) {
    const { theme } = useUnistyles();
    const { width, height } = useWindowDimensions();
    const insets = useSafeAreaInsets();
    const machine = useMachine(machineId);
    const currentPath = machine?.metadata?.defaultWorkspaceDir || machine?.metadata?.homeDir || '';
    const homeDir = machine?.metadata?.homeDir || '';
    const isHomeDir = Boolean(currentPath && homeDir && normalizeCompare(currentPath) === normalizeCompare(homeDir));

    const [targetPath, setTargetPath] = React.useState(currentPath);
    const [mode, setMode] = React.useState<'migrate' | 'new'>(isHomeDir ? 'new' : 'migrate');
    const [submitting, setSubmitting] = React.useState(false);
    const [error, setError] = React.useState('');

    React.useEffect(() => {
        if (isHomeDir && mode === 'migrate') {
            setMode('new');
        }
    }, [isHomeDir, mode]);

    const colors = lmcColors(theme);
    const brand = colors.brandInk;
    const muted = theme.dark ? 'rgba(255,255,255,0.06)' : '#F5F6F8';
    const online = !!machine?.active;
    const deviceName = machine ? machineDisplayName(machine, machine.id.slice(0, 8)) : machineId;
    const unchanged = normalizeCompare(targetPath) === normalizeCompare(currentPath);

    const handleSubmit = async () => {
        if (!online || submitting) return;
        const trimmed = targetPath.trim();
        if (!trimmed) {
            setError(t('localFeatures.workspaceDirNewPlaceholder'));
            return;
        }
        setSubmitting(true);
        setError('');
        try {
            const res = await machineSetDefaultWorkspaceDir(machineId, { path: trimmed, mode });
            if (!res.ok) {
                setError(res.error);
                return;
            }
            await sync.refreshMachines();
            onClose?.();
            const detail = res.warning
                ? `${res.path}\n\n${res.warning}`
                : res.mode === 'migrate' && res.migratedCount > 0
                    ? `${res.path}（已迁移 ${res.migratedCount} 项内容）`
                    : res.path;
            Modal.alert(t('localFeatures.workspaceDirSaved'), detail);
        } finally {
            setSubmitting(false);
        }
    };

    const optionCard = (
        key: 'migrate' | 'new',
        title: string,
        hint: string,
        icon: keyof typeof Ionicons.glyphMap,
        disabled = false,
    ) => {
        const selected = mode === key;
        return (
            <Pressable
                accessibilityRole="radio"
                accessibilityState={{ checked: selected, disabled }}
                disabled={disabled || submitting}
                onPress={() => { setMode(key); setError(''); }}
                style={({ pressed }) => ({
                    borderRadius: 12,
                    padding: 12,
                    borderWidth: 1.5,
                    borderColor: selected ? brand : theme.colors.divider,
                    backgroundColor: selected ? colors.brandSoft : muted,
                    opacity: disabled ? 0.5 : pressed ? 0.85 : 1,
                    flexDirection: 'row',
                    alignItems: 'flex-start',
                    gap: 10,
                })}
            >
                <Ionicons
                    name={selected ? 'radio-button-on' : 'radio-button-off'}
                    size={18}
                    color={selected ? brand : theme.colors.textSecondary}
                    style={{ marginTop: 2 }}
                />
                <View style={{ flex: 1, gap: 3 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                        <Ionicons name={icon} size={15} color={theme.colors.text} />
                        <Text style={{ color: theme.colors.text, fontSize: 14, ...Typography.default('semiBold') }}>
                            {title}
                        </Text>
                    </View>
                    <Text style={{ color: theme.colors.textSecondary, fontSize: 12.5, lineHeight: 18 }}>
                        {hint}
                    </Text>
                </View>
            </Pressable>
        );
    };

    return (
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} style={{ flex: 1, justifyContent: 'center', alignItems: 'center', padding: 16 }}>
            <View testID="workspace-dir-dialog" style={{ width: Math.min(520, Math.max(0, width - insets.left - insets.right - 32)), maxHeight: Math.max(0, height - insets.top - insets.bottom - 48), borderRadius: 20, backgroundColor: theme.colors.surface, ...lmcSurfaceBorder(theme), overflow: 'hidden' }}>
                <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 14 }}>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                        <View style={{ flex: 1 }}>
                            <Text style={{ color: theme.colors.text, fontSize: 18, lineHeight: 24, ...Typography.default('semiBold') }}>
                                {t('localFeatures.workspaceDirDialogTitle')}
                            </Text>
                            <Text style={{ color: theme.colors.textSecondary, fontSize: 12.5, marginTop: 2 }}>
                                {deviceName}
                            </Text>
                        </View>
                        <Pressable accessibilityRole="button" accessibilityLabel={t('localFeatures.loginClose')} onPress={onClose} style={{ borderRadius: 12, width: 40, height: 40, alignItems: 'center', justifyContent: 'center' }}>
                            <Ionicons name="close-outline" size={22} color={theme.colors.textSecondary} />
                        </Pressable>
                    </View>

                    <View style={{ backgroundColor: muted, borderRadius: 12, padding: 12, gap: 4 }}>
                        <Text style={{ color: theme.colors.textSecondary, fontSize: 12 }}>
                            {t('localFeatures.workspaceDirCurrent')}
                        </Text>
                        <Text selectable style={{ color: theme.colors.text, fontSize: 13, ...Typography.mono() }}>
                            {currentPath || '~'}
                        </Text>
                    </View>

                    <View style={{ gap: 6 }}>
                        <Text style={{ color: theme.colors.text, fontSize: 13.5, ...Typography.default('semiBold') }}>
                            {t('localFeatures.workspaceDirNewLabel')}
                        </Text>
                        <TextInput
                            testID="workspace-dir-input"
                            value={targetPath}
                            onChangeText={(value) => { setTargetPath(value); setError(''); }}
                            placeholder={t('localFeatures.workspaceDirNewPlaceholder')}
                            placeholderTextColor={theme.colors.textSecondary}
                            autoCapitalize="none"
                            autoCorrect={false}
                            editable={!submitting}
                            style={{
                                color: theme.colors.text,
                                fontSize: 13.5,
                                ...Typography.mono(),
                                minHeight: 44,
                                paddingHorizontal: 12,
                                paddingVertical: 10,
                                borderRadius: 12,
                                borderWidth: 1,
                                borderColor: theme.colors.divider,
                                backgroundColor: theme.colors.input.background,
                            }}
                        />
                    </View>

                    <View style={{ gap: 8 }}>
                        {optionCard(
                            'migrate',
                            t('localFeatures.workspaceDirModeMigrate'),
                            isHomeDir ? t('localFeatures.workspaceDirModeMigrateHomeHint') : t('localFeatures.workspaceDirModeMigrateHint'),
                            'swap-horizontal-outline',
                            isHomeDir,
                        )}
                        {optionCard(
                            'new',
                            t('localFeatures.workspaceDirModeNew'),
                            t('localFeatures.workspaceDirModeNewHint'),
                            'folder-open-outline',
                            false,
                        )}
                    </View>

                    {!!error && (
                        <View style={{ backgroundColor: theme.dark ? 'rgba(220,38,38,0.16)' : 'rgba(220,38,38,0.08)', borderRadius: 10, padding: 10 }}>
                            <Text style={{ color: theme.colors.status.error, fontSize: 13, lineHeight: 18 }}>
                                {error}
                            </Text>
                        </View>
                    )}

                    <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 10, paddingTop: 4 }}>
                        <Pressable
                            accessibilityRole="button"
                            disabled={submitting}
                            onPress={onClose}
                            style={({ pressed }) => ({
                                minHeight: 40,
                                paddingHorizontal: 16,
                                borderRadius: 10,
                                alignItems: 'center',
                                justifyContent: 'center',
                                backgroundColor: muted,
                                opacity: submitting ? 0.5 : pressed ? 0.8 : 1,
                            })}
                        >
                            <Text style={{ color: theme.colors.text, fontSize: 13.5, ...Typography.default('semiBold') }}>
                                {t('common.cancel')}
                            </Text>
                        </Pressable>
                        <Pressable
                            testID="workspace-dir-submit"
                            accessibilityRole="button"
                            disabled={!online || submitting || !targetPath.trim() || unchanged}
                            onPress={() => { void handleSubmit(); }}
                            style={({ pressed }) => ({
                                minHeight: 40,
                                paddingHorizontal: 18,
                                borderRadius: 10,
                                alignItems: 'center',
                                justifyContent: 'center',
                                flexDirection: 'row',
                                gap: 6,
                                backgroundColor: brand,
                                opacity: (!online || submitting || !targetPath.trim() || unchanged) ? 0.45 : pressed ? 0.84 : 1,
                            })}
                        >
                            {submitting && <ActivityIndicator size="small" color={contrastTextColor(brand)} />}
                            <Text style={{ color: contrastTextColor(brand), fontSize: 13.5, ...Typography.default('semiBold') }}>
                                {t('common.save')}
                            </Text>
                        </Pressable>
                    </View>
                </ScrollView>
            </View>
        </KeyboardAvoidingView>
    );
}

export function openWorkspaceDirDialog(machineId: string) {
    Modal.show({ component: WorkspaceDirDialog, props: { machineId }, blurBackdrop: true });
}
