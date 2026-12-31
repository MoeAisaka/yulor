import { useSession } from '@/sync/storage';
import { Text } from '@/components/StyledText';
import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, ScrollView, StyleSheet, TextInput, View, Platform, useWindowDimensions, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import { InteractionTouchableOpacity as TouchableOpacity } from '@/components/InteractionPressable';
import { sessionAllow, sessionDeny, sessionSetAgentModes } from '@/sync/ops';
import { useUnistyles } from 'react-native-unistyles';
import { storage } from '@/sync/storage';
import { t } from '@/text';
import { useIsTablet } from '@/utils/responsive';
import { lmcColors } from '@/components/lmc/lmcColors';
import { currentMotion } from '@/hooks/usePaneMotion';

interface PermissionActionButtonProps {
    label: string;
    loading: boolean;
    disabled: boolean;
    onPress: () => void;
    activeOpacity: number;
    buttonStyle: StyleProp<ViewStyle>;
    contentStyle: StyleProp<ViewStyle>;
    textStyle: StyleProp<TextStyle>;
    ringStyle: StyleProp<ViewStyle>;
    ringColor: string;
    numberOfLines?: number;
    testID?: string;
}

const PermissionActionButton = React.memo(function PermissionActionButton({
    label,
    loading,
    disabled,
    onPress,
    activeOpacity,
    buttonStyle,
    contentStyle,
    textStyle,
    ringStyle,
    ringColor,
    numberOfLines = 1,
    testID,
}: PermissionActionButtonProps) {
    const pulse = useRef(new Animated.Value(0)).current;

    useEffect(() => {
        if (!loading) {
            pulse.stopAnimation();
            pulse.setValue(0);
            return;
        }

        const motion = currentMotion();
        if (motion === 'off') {
            // The ring still says it is busy; it only stops breathing.
            pulse.setValue(1);
            return;
        }
        const beat = motion === 'gentle' ? 1200 : 720;
        pulse.setValue(0);
        const animation = Animated.loop(
            Animated.sequence([
                Animated.timing(pulse, {
                    toValue: 1,
                    duration: beat,
                    easing: Easing.inOut(Easing.quad),
                    useNativeDriver: true,
                }),
                Animated.timing(pulse, {
                    toValue: 0,
                    duration: beat,
                    easing: Easing.inOut(Easing.quad),
                    useNativeDriver: true,
                }),
            ]),
        );
        animation.start();

        return () => {
            animation.stop();
        };
    }, [loading, pulse]);

    const ringOpacity = pulse.interpolate({
        inputRange: [0, 1],
        outputRange: [0.18, 0.52],
    });

    return (
        <TouchableOpacity
            testID={testID}
            style={buttonStyle}
            onPress={onPress}
            disabled={disabled}
            activeOpacity={activeOpacity}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled, busy: loading }}
        >
            <View style={contentStyle}>
                <Text style={textStyle} numberOfLines={numberOfLines} ellipsizeMode="tail">
                    {label}
                </Text>
            </View>
            {loading ? (
                <Animated.View
                    pointerEvents="none"
                    style={[
                        ringStyle,
                        {
                            borderColor: ringColor,
                            opacity: ringOpacity,
                        },
                    ]}
                />
            ) : null}
        </TouchableOpacity>
    );
});

interface PermissionFooterProps {
    permission: {
        id: string;
        status: "pending" | "approved" | "denied" | "canceled";
        reason?: string;
        mode?: string;
        allowedTools?: string[];
        decision?: 'approved' | 'approved_for_session' | 'denied' | 'abort';
    };
    sessionId: string;
    toolName: string;
    toolInput?: any;
    metadata?: any;
}

export const PermissionFooter: React.FC<PermissionFooterProps> = ({ permission, sessionId, toolName, toolInput, metadata }) => {
    const { theme } = useUnistyles();
    const isTablet = useIsTablet();
    const { height: windowHeight } = useWindowDimensions();
    const [loadingButton, setLoadingButton] = useState<'allow' | 'deny' | 'abort' | null>(null);
    const [loadingAllEdits, setLoadingAllEdits] = useState(false);
    const [loadingBypass, setLoadingBypass] = useState(false);
    const [loadingForSession, setLoadingForSession] = useState(false);
    // Optional note sent with Deny. Deny itself stays a single tap.
    const [noteOpen, setNoteOpen] = useState(false);
    const [denyNote, setDenyNote] = useState('');
    const accent = lmcColors(theme);
    
    const session = useSession(sessionId);
    const hasApproveGrant = !session?.shared || Boolean(session.accessActions?.includes('approve'));
    const canApprove = hasApproveGrant || session?.canApproveTools === true;
    // Without the wider grant the server takes a plain yes or no, so nothing else is offered.
    const onceOnly = permission.status === 'pending' && !hasApproveGrant;
    const canConfigure = !session?.shared || Boolean(session.accessActions?.includes('configure'));
    // An answer that also covers later steps takes the full approval right, whatever else the person may do.
    const canWiden = hasApproveGrant && canConfigure;

    // Check if this is a Codex session - check both metadata.flavor and tool name prefix
    const isCodex = metadata?.flavor === 'codex' || toolName.startsWith('Codex');

    const handleApprove = async () => {
        if (!canApprove || permission.status !== 'pending' || loadingButton !== null || loadingAllEdits || loadingBypass || loadingForSession) return;

        setLoadingButton('allow');
        try {
            await sessionAllow(sessionId, permission.id);
            // Plain plan approval switches the CLI's live SDK query to
            // 'default' — mirror that here, otherwise the next message's meta
            // still carries the stale 'plan' and pushes the SDK back into
            // plan mode, undoing the approval.
            if (canConfigure && (toolName === 'exit_plan_mode' || toolName === 'ExitPlanMode')) {
                sessionSetAgentModes(sessionId, { permissionMode: 'default' });
            }
        } catch (error) {
            console.error('Failed to approve permission:', error);
        } finally {
            setLoadingButton(null);
        }
    };

    const handleApproveAllEdits = async () => {
        if (!canWiden || permission.status !== 'pending' || loadingButton !== null || loadingAllEdits || loadingBypass || loadingForSession) return;

        setLoadingAllEdits(true);
        try {
            await sessionAllow(sessionId, permission.id, 'acceptEdits');
            // Update the session permission mode to 'acceptEdits' for future permissions
            sessionSetAgentModes(sessionId, { permissionMode: 'acceptEdits' });
        } catch (error) {
            console.error('Failed to approve all edits:', error);
        } finally {
            setLoadingAllEdits(false);
        }
    };

    const handleBypassPermissions = async () => {
        if (!canWiden || permission.status !== 'pending' || loadingButton !== null || loadingAllEdits || loadingBypass || loadingForSession) return;

        setLoadingBypass(true);
        try {
            await sessionAllow(sessionId, permission.id, 'bypassPermissions');
            sessionSetAgentModes(sessionId, { permissionMode: 'bypassPermissions' });
        } catch (error) {
            console.error('Failed to bypass permissions:', error);
        } finally {
            setLoadingBypass(false);
        }
    };

    const handleApproveForSession = async () => {
        if (!hasApproveGrant || permission.status !== 'pending' || loadingButton !== null || loadingAllEdits || loadingBypass || loadingForSession || !toolName) return;

        setLoadingForSession(true);
        try {
            // Special handling for Bash tool - include exact command
            let toolIdentifier = toolName;
            if (toolName === 'Bash' && toolInput?.command) {
                const command = toolInput.command;
                toolIdentifier = `Bash(${command})`;
            }
            
            await sessionAllow(sessionId, permission.id, undefined, [toolIdentifier]);
        } catch (error) {
            console.error('Failed to approve for session:', error);
        } finally {
            setLoadingForSession(false);
        }
    };

    const handleDeny = async () => {
        if (!canApprove || permission.status !== 'pending' || loadingButton !== null || loadingAllEdits || loadingBypass || loadingForSession) return;

        setLoadingButton('deny');
        try {
            await sessionDeny(sessionId, permission.id, undefined, undefined, undefined, noteOpen ? (denyNote.trim() || undefined) : undefined);
        } catch (error) {
            console.error('Failed to deny permission:', error);
        } finally {
            setLoadingButton(null);
        }
    };
    
    // Codex-specific handlers
    const handleCodexApprove = async () => {
        if (!canApprove || permission.status !== 'pending' || loadingButton !== null || loadingForSession) return;
        
        setLoadingButton('allow');
        try {
            await sessionAllow(sessionId, permission.id, undefined, undefined, 'approved');
        } catch (error) {
            console.error('Failed to approve permission:', error);
        } finally {
            setLoadingButton(null);
        }
    };
    
    const handleCodexApproveForSession = async () => {
        if (!hasApproveGrant || permission.status !== 'pending' || loadingButton !== null || loadingForSession) return;
        
        setLoadingForSession(true);
        try {
            await sessionAllow(sessionId, permission.id, undefined, undefined, 'approved_for_session');
        } catch (error) {
            console.error('Failed to approve for session:', error);
        } finally {
            setLoadingForSession(false);
        }
    };
    
    const handleCodexAbort = async () => {
        if (!canApprove || permission.status !== 'pending' || loadingButton !== null || loadingForSession) return;
        
        setLoadingButton('abort');
        try {
            await sessionDeny(sessionId, permission.id, undefined, undefined, 'abort');
        } catch (error) {
            console.error('Failed to abort permission:', error);
        } finally {
            setLoadingButton(null);
        }
    };

    const isApproved = permission.status === 'approved';
    const isDenied = permission.status === 'denied';
    const isPending = permission.status === 'pending';

    // Helper function to check if tool matches allowed pattern
    const isToolAllowed = (toolName: string, toolInput: any, allowedTools: string[] | undefined): boolean => {
        if (!allowedTools) return false;
        
        // Direct match for non-Bash tools
        if (allowedTools.includes(toolName)) return true;
        
        // For Bash, check exact command match
        if (toolName === 'Bash' && toolInput?.command) {
            const command = toolInput.command;
            return allowedTools.includes(`Bash(${command})`);
        }
        
        return false;
    };

    // Detect which button was used based on mode (for Claude) or decision (for Codex)
    const isApprovedViaAllow = isApproved && permission.mode !== 'acceptEdits' && permission.mode !== 'bypassPermissions' && !isToolAllowed(toolName, toolInput, permission.allowedTools);
    const isApprovedViaAllEdits = isApproved && permission.mode === 'acceptEdits';
    const isApprovedViaBypass = isApproved && permission.mode === 'bypassPermissions';
    const isApprovedForSession = isApproved && isToolAllowed(toolName, toolInput, permission.allowedTools);
    
    // Codex-specific status detection with fallback
    const isCodexApproved = isCodex && isApproved && (permission.decision === 'approved' || !permission.decision);
    const isCodexApprovedForSession = isCodex && isApproved && permission.decision === 'approved_for_session';
    const isCodexAborted = isCodex && isDenied && permission.decision === 'abort';

    // Neutral surface + hairline for every option; only the pending primary
    // answer carries the user's accent. No translucent Web variant.
    const styles = StyleSheet.create({
        reasonBanner: {
            paddingHorizontal: 10,
            paddingVertical: 6,
            borderRadius: 8,
            borderWidth: StyleSheet.hairlineWidth || 1,
            borderColor: theme.colors.divider,
            backgroundColor: theme.colors.surfaceHigh,
        },
        reasonText: {
            fontSize: 12,
            lineHeight: 16,
            color: theme.colors.textSecondary,
        },
        container: {
            paddingHorizontal: 6,
            paddingTop: 4,
            paddingBottom: 8,
            justifyContent: 'center',
            gap: 6,
        },
        optionsScroll: {
            maxHeight: Math.min(280, Math.round(windowHeight * 0.38)),
        },
        buttonContainer: {
            flexDirection: 'column',
            gap: 6,
            alignItems: isTablet ? 'flex-end' : 'stretch',
        },
        button: {
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: 10,
            backgroundColor: theme.colors.surface,
            alignItems: 'center',
            justifyContent: 'center',
            minHeight: 44,
            maxWidth: '100%',
            borderWidth: 1,
            borderColor: theme.colors.divider,
            flexShrink: 1,
            overflow: 'hidden',
            position: 'relative',
        },
        buttonPrimary: {
            backgroundColor: accent.brand,
            borderColor: accent.brand,
        },
        buttonSelected: {
            backgroundColor: theme.colors.surfaceHigh,
            borderColor: theme.colors.textSecondary,
            opacity: 1,
        },
        buttonInactive: {
            opacity: 0.5,
        },
        buttonContent: {
            flexDirection: 'row',
            alignItems: 'center',
            gap: 4,
            minHeight: 18,
            minWidth: 0,
        },
        buttonRing: {
            ...StyleSheet.absoluteFillObject,
            top: -1,
            right: -1,
            bottom: -1,
            left: -1,
            borderRadius: 11,
            borderWidth: 2,
        },
        buttonLoading: {
            opacity: 1,
        },
        buttonText: {
            fontSize: 14,
            lineHeight: 19,
            fontWeight: '500',
            color: theme.colors.text,
            textAlign: 'center',
        },
        buttonTextPrimary: {
            color: accent.onBrand,
            fontWeight: '600',
        },
        buttonTextSelected: {
            color: theme.colors.text,
            fontWeight: '600',
        },
        noteToggle: {
            alignSelf: isTablet ? 'flex-end' : 'flex-start',
            minHeight: 32,
            justifyContent: 'center',
            paddingHorizontal: 4,
            borderRadius: 8,
        },
        noteToggleText: {
            fontSize: 13,
            color: theme.colors.textSecondary,
        },
        noteInput: {
            minHeight: 44,
            maxHeight: 110,
            borderWidth: 1,
            borderColor: theme.colors.divider,
            borderRadius: 10,
            paddingHorizontal: 12,
            paddingVertical: 10,
            fontSize: 14,
            color: theme.colors.text,
            backgroundColor: theme.colors.surface,
            width: '100%',
            ...(Platform.OS === 'web' ? { outlineStyle: 'none' } as any : {}),
        },
    });

    const renderPermissionButton = ({
        label,
        loading,
        onPress,
        disabled,
        buttonStyle,
        textStyle,
        numberOfLines = 1,
        testID,
        primary = false,
    }: {
        label: string;
        loading: boolean;
        onPress: () => void;
        disabled: boolean;
        buttonStyle: StyleProp<ViewStyle>;
        textStyle: StyleProp<TextStyle>;
        numberOfLines?: number;
        testID?: string;
        primary?: boolean;
    }) => (
        <PermissionActionButton
            label={label}
            loading={loading && isPending}
            onPress={onPress}
            disabled={disabled}
            activeOpacity={isPending ? 0.7 : 1}
            buttonStyle={[
                buttonStyle,
                loading && isPending ? styles.buttonLoading : null,
            ]}
            contentStyle={styles.buttonContent}
            textStyle={textStyle}
            ringStyle={styles.buttonRing}
            ringColor={primary && isPending ? accent.brandInk : theme.colors.text}
            numberOfLines={numberOfLines}
            testID={testID}
        />
    );

    const pendingReason = isPending && typeof permission.reason === 'string' ? permission.reason.trim() : '';
    const reasonBanner = pendingReason ? (
        <View style={styles.reasonBanner} testID="permission-reason" accessibilityRole="text">
            <Text style={styles.reasonText} numberOfLines={4}>{pendingReason}</Text>
        </View>
    ) : null;

    if (isPending && !canApprove) {
        return (
            <View style={styles.container}>
                <Text style={{ fontSize: 13, color: theme.colors.textSecondary, paddingVertical: 4 }}>
                    {t('lmc.sharing.awaitingApprover')}
                </Text>
            </View>
        );
    }

    // Render Codex buttons if this is a Codex session
    if (isCodex) {
        return (
            <View style={styles.container}>
                {reasonBanner}
                <ScrollView
                    style={styles.optionsScroll}
                    contentContainerStyle={styles.buttonContainer}
                    nestedScrollEnabled
                    showsVerticalScrollIndicator={false}
                >
                    {renderPermissionButton({
                        label: t('common.yes'),
                        loading: loadingButton === 'allow',
                        onPress: handleCodexApprove,
                        disabled: !isPending || loadingButton !== null || loadingForSession,
                        primary: true,
                        testID: 'permission-codex-allow',
                        buttonStyle: [
                            styles.button,
                            isPending && styles.buttonPrimary,
                            isCodexApproved && styles.buttonSelected,
                            (isCodexAborted || isCodexApprovedForSession) && styles.buttonInactive
                        ],
                        textStyle: [
                            styles.buttonText,
                            isPending && styles.buttonTextPrimary,
                            isCodexApproved && styles.buttonTextSelected
                        ],
                    })}

                    {!onceOnly && renderPermissionButton({
                        label: t('codex.permissions.yesForSession'),
                        loading: loadingForSession,
                        onPress: handleCodexApproveForSession,
                        testID: 'permission-codex-allow-session',
                        disabled: !isPending || loadingButton !== null || loadingForSession,
                        buttonStyle: [
                            styles.button,
                            isCodexApprovedForSession && styles.buttonSelected,
                            (isCodexAborted || isCodexApproved) && styles.buttonInactive
                        ],
                        textStyle: [
                            styles.buttonText,
                            isCodexApprovedForSession && styles.buttonTextSelected
                        ],
                        numberOfLines: 2,
                    })}

                    {renderPermissionButton({
                        label: onceOnly ? t('common.no') : t('codex.permissions.stopAndExplain'),
                        loading: loadingButton === 'abort',
                        onPress: handleCodexAbort,
                        testID: 'permission-codex-abort',
                        disabled: !isPending || loadingButton !== null || loadingForSession,
                        buttonStyle: [
                            styles.button,
                            isCodexAborted && styles.buttonSelected,
                            (isCodexApproved || isCodexApprovedForSession) && styles.buttonInactive
                        ],
                        textStyle: [
                            styles.buttonText,
                            isCodexAborted && styles.buttonTextSelected
                        ],
                        numberOfLines: 2,
                    })}
                </ScrollView>
            </View>
        );
    }

    // Render Claude buttons (existing behavior)
    return (
        <View style={styles.container}>
            {reasonBanner}
            <ScrollView
                style={styles.optionsScroll}
                contentContainerStyle={styles.buttonContainer}
                nestedScrollEnabled
                showsVerticalScrollIndicator={false}
            >
                {renderPermissionButton({
                    label: t('common.yes'),
                    loading: loadingButton === 'allow',
                    onPress: handleApprove,
                    disabled: !isPending || loadingButton !== null || loadingAllEdits || loadingBypass || loadingForSession,
                    primary: true,
                    testID: 'permission-allow',
                    buttonStyle: [
                        styles.button,
                        isPending && styles.buttonPrimary,
                        isApprovedViaAllow && styles.buttonSelected,
                        (isDenied || isApprovedViaAllEdits || isApprovedViaBypass || isApprovedForSession) && styles.buttonInactive
                    ],
                    textStyle: [
                        styles.buttonText,
                        isPending && styles.buttonTextPrimary,
                        isApprovedViaAllow && styles.buttonTextSelected
                    ],
                })}

                {/* Allow All Edits button - only show for Edit and MultiEdit tools */}
                {(toolName === 'Edit' || toolName === 'MultiEdit' || toolName === 'Write' || toolName === 'NotebookEdit' || toolName === 'exit_plan_mode' || toolName === 'ExitPlanMode') && (!isPending || canWiden) && (
                    renderPermissionButton({
                        label: t('claude.permissions.yesAllowAllEdits'),
                        loading: loadingAllEdits,
                        onPress: handleApproveAllEdits,
                        testID: 'permission-allow-all-edits',
                        disabled: !isPending || !canWiden || loadingButton !== null || loadingAllEdits || loadingBypass || loadingForSession,
                        buttonStyle: [
                            styles.button,
                            isApprovedViaAllEdits && styles.buttonSelected,
                            (isDenied || isApprovedViaAllow || isApprovedViaBypass || isApprovedForSession) && styles.buttonInactive
                        ],
                        textStyle: [
                            styles.buttonText,
                            isApprovedViaAllEdits && styles.buttonTextSelected
                        ],
                        numberOfLines: 2,
                    })
                )}

                {/* Bypass all permissions (yolo mode) - only show for ExitPlanMode */}
                {(toolName === 'exit_plan_mode' || toolName === 'ExitPlanMode') && (!isPending || canWiden) && (
                    renderPermissionButton({
                        label: t('claude.permissions.yesAllowEverything'),
                        loading: loadingBypass,
                        onPress: handleBypassPermissions,
                        testID: 'permission-allow-everything',
                        disabled: !isPending || !canWiden || loadingButton !== null || loadingAllEdits || loadingBypass || loadingForSession,
                        buttonStyle: [
                            styles.button,
                            isApprovedViaBypass && styles.buttonSelected,
                            (isDenied || isApprovedViaAllow || isApprovedViaAllEdits || isApprovedForSession) && styles.buttonInactive
                        ],
                        textStyle: [
                            styles.buttonText,
                            isApprovedViaBypass && styles.buttonTextSelected
                        ],
                        numberOfLines: 2,
                    })
                )}

                {/* Allow for session button - only show for non-edit, non-exit-plan tools */}
                {!onceOnly && toolName && toolName !== 'Edit' && toolName !== 'MultiEdit' && toolName !== 'Write' && toolName !== 'NotebookEdit' && toolName !== 'exit_plan_mode' && toolName !== 'ExitPlanMode' && (
                    renderPermissionButton({
                        label: t('claude.permissions.yesForTool'),
                        loading: loadingForSession,
                        onPress: handleApproveForSession,
                        testID: 'permission-allow-tool',
                        disabled: !isPending || loadingButton !== null || loadingAllEdits || loadingBypass || loadingForSession,
                        buttonStyle: [
                            styles.button,
                            isApprovedForSession && styles.buttonSelected,
                            (isDenied || isApprovedViaAllow || isApprovedViaAllEdits || isApprovedViaBypass) && styles.buttonInactive
                        ],
                        textStyle: [
                            styles.buttonText,
                            isApprovedForSession && styles.buttonTextSelected
                        ],
                        numberOfLines: 2,
                    })
                )}

                {renderPermissionButton({
                    label: onceOnly ? t('common.no') : t('claude.permissions.noTellClaude'),
                    loading: loadingButton === 'deny',
                    onPress: handleDeny,
                    testID: 'permission-deny',
                    disabled: !isPending || loadingButton !== null || loadingAllEdits || loadingBypass || loadingForSession,
                    buttonStyle: [
                        styles.button,
                        isDenied && styles.buttonSelected,
                        (isApproved) && styles.buttonInactive
                    ],
                    textStyle: [
                        styles.buttonText,
                        isDenied && styles.buttonTextSelected
                    ],
                    numberOfLines: 2,
                })}
            </ScrollView>
            {isPending && hasApproveGrant && (
                <>
                    <TouchableOpacity
                        testID="permission-note-toggle"
                        accessibilityRole="button"
                        accessibilityLabel={t(noteOpen ? 'claude.permissions.hideNote' : 'claude.permissions.addNote')}
                        accessibilityState={{ expanded: noteOpen }}
                        onPress={() => setNoteOpen((open) => !open)}
                        hitSlop={6}
                        style={styles.noteToggle}
                    >
                        <Text style={styles.noteToggleText}>
                            {t(noteOpen ? 'claude.permissions.hideNote' : 'claude.permissions.addNote')}
                        </Text>
                    </TouchableOpacity>
                    {noteOpen && (
                        <TextInput
                            testID="permission-deny-note"
                            accessibilityLabel={t('claude.permissions.noteLabel')}
                            placeholder={t('claude.permissions.notePlaceholder')}
                            placeholderTextColor={theme.colors.textSecondary}
                            value={denyNote}
                            onChangeText={setDenyNote}
                            editable={loadingButton === null}
                            multiline
                            maxLength={2000}
                            style={styles.noteInput}
                        />
                    )}
                </>
            )}
        </View>
    );
};
