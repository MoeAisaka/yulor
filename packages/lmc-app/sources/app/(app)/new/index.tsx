import { getV21036Copy } from '@/utils/lmc/v21036Copy';
import { CreationPicker } from '@/components/lmc/CreationPicker';
import { OfflineNotice } from '@/components/OfflineNotice';
import { SlidingDeviceSegmentedControl } from '@/components/lmc/SlidingDeviceSegmentedControl';
import { ComposerModelPanel } from '@/components/lmc/ComposerModelPanel';
import { ComposerPlusSheet } from '@/components/lmc/ComposerPlusSheet';
import { ComposerPromptAssistant } from '@/components/lmc/ComposerPromptAssistant';
import { FloatingOverlay } from '@/components/FloatingOverlay';
import { ProviderIcon } from '@/components/ProviderIcon';
import { StopSlider } from '@/components/lmc/StopSlider';
import { creationPath, creationPermission } from '@/utils/lmc/newSessionDefaults';
import { Text } from '@/components/StyledText';
import { machineModelMetadata } from '@/sync/modelCatalogMetadata';
import { getAvailableModels, getCatalogDefaultEffort, supportsModelFastMode } from '@/components/modelModeOptions';
import { getPermissionModeShortLabel } from '@/utils/permissionModeLabels';
import { isFullAutonomyPermissionKey, permissionScale, permissionScaleIndex } from '@/sync/permissionScale';
import { hapticsLight } from '@/components/haptics';
import React from 'react';
import { View, Platform, Modal as RNModal, TouchableWithoutFeedback, Animated, TextInput, ScrollView, LayoutAnimation, ActivityIndicator, TextInputSelectionChangeEventData, NativeSyntheticEvent, Image as RNImage, Keyboard, useWindowDimensions } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { GlassView } from 'expo-glass-effect';
import { Ionicons, Octicons, MaterialCommunityIcons } from '@expo/vector-icons';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { Typography } from '@/constants/Typography';
import { layout } from '@/components/layout';
import {
    MultiTextInput,
    MULTI_TEXT_INPUT_LINE_HEIGHT,
    type KeyPressEvent,
} from '@/components/MultiTextInput';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { MainShellBackdrop } from '@/components/lmc/MainShellSkin';
import { useMainShellSkin, useShellSkinVars, useShellTheme } from '@/components/lmc/shellSkinContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { KeyboardAvoidingView, KeyboardStickyView } from 'react-native-keyboard-controller';
import Constants from 'expo-constants';
import { useHeaderHeight } from '@/utils/responsive';
import { getCurrentLanguage, t } from '@/text';
import { useAllMachines, useAllSessions, useSessions, useSetting, useSharedCluster, useSharedMachines, storage } from '@/sync/storage';
import { createClusterSession } from '@/sync/apiCluster';
import { useClusterOverview } from '@/hooks/useClusterOverview';
import {
    CLUSTER_AUTO_MACHINE_ID,
    CLUSTER_MIN_AGENT_VERSION,
    buildClusterMachine,
    clusterEngines,
    resolveClusterAgentVersion,
    resolveClusterSelection,
    resolveClusterSummary,
} from '@/utils/lmc/clusterNewSession';
import { getV290Copy } from '@/utils/lmc/v290Copy';
import { createSharedDeviceSession } from '@/sync/apiAccounts';
import { evaluateMachineConcurrency, parseConcurrencyLimitError } from '@/utils/lmc/sessionConcurrency';
import { openConcurrencyLimitDialog } from '@/components/lmc/ConcurrencyLimitDialog';
import {
    SHARED_ENGINE_LABELS,
    SHARED_MACHINE_ENGINES,
    formatAllowedMachineEnginesSummary,
} from '@/utils/lmc/machineEngineGrants';
import type { Machine } from '@/sync/storageTypes';
import { lmcElevation, lmcSurfaceBorder } from '@/components/lmc/elevation';
import type { NewSessionAgentType } from '@/sync/persistence';
import { sync } from '@/sync/sync';
import { isMachineOnline } from '@/utils/machineUtils';
import { machineSpawnNewSession, sessionSetAgentModes } from '@/sync/ops';
import { createWorktree } from '@/utils/worktree';
import { useNewSessionWorktrees } from '@/hooks/useNewSessionWorktrees';
import { resolveAbsolutePath } from '@/utils/pathUtils';
import { formatPathRelativeToHome, formatLastSeen } from '@/utils/sessionUtils';
import { useNavigateToSession } from '@/hooks/useNavigateToSession';
import { useNewSessionDraft } from '@/hooks/useNewSessionDraft';
import { useImagePicker } from '@/hooks/useImagePicker';
import { useComposerFileTransfer } from '@/hooks/useComposerFileTransfer';
import { useClipboardImage } from '@/hooks/useClipboardImage';
import { AgentInputAttachmentStrip } from '@/components/AgentInputAttachmentStrip';
import { useShallow } from 'zustand/react/shallow';
import type { MultiTextInputHandle } from '@/components/MultiTextInput';
import { Modal } from '@/modal';
import { BoundLanWorkspacePill } from '@/components/lmc/BoundLanWorkspacePicker';
import { setSessionBoundLanWorkspaceWhenReady } from '@/sync/boundLanWorkspace';
import { pinnedProjectToBoundLanWorkspace } from '@/sync/pinnedProjects';
import { assignSessionToPinnedProject } from '@/components/lmc/pinnedProjectActions';
import type { BoundLanWorkspace } from '@/sync/storageTypes';
import type { Session } from '@/sync/storageTypes';
import { collectSessionPlaces, collectSessionWorkspaces } from '@/sync/agentSessionPlaces';
import {
    collectMachineChoices,
    findMachineChoice,
    machineChoiceAgentAvailable,
    resolveAgentMachine,
    resolveChoiceAgent,
    resolveWorktreeCreationMachine,
} from '@/sync/machineChoices';
import {
    preserveCodexEffortSelection,
    assertModelEffort,
    UnsupportedCodexEffortError,
    filterPermissionModesForCli,
    getHardcodedPermissionModes,
    getEffortLevelsForModel,
    getSupportsWorktree,
    includeConfiguredModel,
    type PermissionMode,
    type ModelMode,
    type EffortLevel,
} from '@/components/modelModeOptions';
import { supportsAntigravityProtocol, ANTIGRAVITY_UPGRADE_MESSAGE } from '@/sync/antigravityCompatibility';
import { isRunningOnMac } from '@/utils/platform';
import { getNewSessionSidebarLayout } from '@/utils/newSessionSidebarLayout';
import { useAccountQuota } from '@/sync/useAccountQuota';
import { refreshAdminSharingOverviewIfStale, useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { filterEffortsByPolicy, filterEnginesForInteractive, filterModelsByPolicy, isEffortAllowedByPolicy, isFastModeAllowedByPolicy } from '@/utils/lmc/memberModelPolicy';
import { filterAgentsBySignIn, useDeviceEngineStatuses } from '@/sync/deviceEngineReadiness';
import { formatMachineQuotaHint, type QuotaProviderEngine } from '@/sync/quotaDisplay';
import { getAgentPickerItems, getModePickerItems } from '@/utils/newSessionPickerItems';
import {
    NEW_SESSION_PICKER_LAYERS,
    cancelPendingPickerOpenState,
    resolvePickerToggleAction,
} from '@/utils/newSessionPickerInteraction';
import { getCodeAgentDefaults, resolveAgentDefaultConfig } from '@/sync/agentDefaults';
import { delay } from '@/utils/time';
import {
    buildRigSpawnConfiguration,
    getRigMachineSessionCreation,
    resolveRigPendingRetryDelayMs,
} from '@/sync/rigSessionCreation';
import {
    buildSpawnRequestSignature,
    completeSpawnRequest,
    resolveSpawnRequestId,
} from '@/sync/spawnRequestId';
import { resolvePermissionStyle, resolveSelectedOption } from '@/utils/newSessionModeSelection';
import { resolveHappyAgentSpawnTarget } from '@/sync/happyAgentSpawn';
import { MobileGlassSurface } from '@/components/MobileGlass';
import { getNativeGlassInteractivity } from '@/components/glassInteractionPolicy';
import { BubblePressable } from '@/components/BubblePressable';
import { Header } from '@/components/navigation/Header';
import { MOBILE_GLASS_HEADER_HEIGHT } from '@/components/navigation/headerMetrics';
import {
    AnimatedClickAwayBackdrop,
    AnimatedPopup,
    LocalBlurHalo,
} from '@/components/AnimatedOverlay';

// Agent icon assets
const agentIcons = {
    rig: require('@/assets/images/logo-black.png'),
    claude: require('@/assets/images/icon-claude.png'),
    codex: require('@/assets/images/icon-gpt.png'),
    openclaw: require('@/assets/images/icon-openclaw.png'),
    gemini: require('@/assets/images/icon-gemini.png'),
    agy: require('@/assets/images/icon-agy.png'),
};

type AgentKey = NewSessionAgentType;
// Lowercased to match this screen's type, but the same names and pick order as
// the Home composer's harness picker. Retired harnesses are absent from both.
const ALL_AGENTS: { key: AgentKey; label: string }[] = [
    { key: 'claude', label: 'Claude Code' },
    { key: 'codex', label: 'Codex' },
    { key: 'agy', label: 'Antigravity' },
    { key: 'rig', label: 'happy' },
];

type PickerItem = { key: string; label: string; subtitle?: string; dimmed?: boolean };

type PickerType = 'machine' | 'agent' | 'model' | 'effort' | 'permission' | 'settings';

const NATIVE_PICKER_TOP: Record<PickerType, number> = {
    machine: 48,
    agent: 144,
    model: 144,
    effort: 144,
    permission: 192,
    settings: 144,
};
const NATIVE_PICKER_ESTIMATED_HEIGHT = 264;
const MAX_RIG_PENDING_RESULTS = 3;
const NATIVE_COMPOSER_RESERVED_HEIGHT = 98;
/** The column the new-session greeting and composer stand in on a desktop. */
const HERO_WIDTH = 720;

function findPreferredModeIndex<T extends { key: string }>(
    options: T[],
    preferredKeys: Array<string | null | undefined>,
): number {
    for (const key of preferredKeys) {
        if (!key) continue;
        const index = options.findIndex((option) => option.key === key);
        if (index >= 0) {
            return index;
        }
    }
    return 0;
}

const COMPOSER_INPUT_VERTICAL_PADDING = Platform.OS === 'web' ? 10 : 8;
// Taller composer on web/desktop where vertical space is plentiful; keep the
// compact cap on native mobile so the input doesn't dominate the screen.
const COMPOSER_INPUT_MAX_HEIGHT = Platform.OS === 'web' ? 480 : 240;
// The compact (native mobile) composer grows to the same cap as the in-session
// composer — see AgentInput's `maxHeight` — instead of a single fixed line.
const COMPACT_COMPOSER_INPUT_MAX_HEIGHT = 120;
const COMPOSER_SEND_BUTTON_SIZE = 32;
const WORKTREE_PATH_DEBOUNCE_MS = 300;

function trimPathInput(path: string | null | undefined): string {
    return path?.trim() ?? '';
}

function trimTrailingPathSeparator(path: string): string {
    if (path === '/' || /^[A-Za-z]:[\\/]?$/.test(path)) {
        return path;
    }
    return path.replace(/[\\/]+$/, '');
}

function normalizePathForComparison(path: string | null | undefined, homeDir?: string): string | null {
    const trimmed = trimPathInput(path);
    if (!trimmed) {
        return null;
    }
    return trimTrailingPathSeparator(resolveAbsolutePath(trimmed, homeDir));
}

// Bottom sheet modal — native formSheet on iOS, slide-up sheet on Android
function BottomSheet({
    visible,
    onClose,
    children,
}: {
    visible: boolean;
    onClose: () => void;
    children: React.ReactNode;
}) {
    const { theme } = useUnistyles();
    const safeArea = useSafeAreaInsets();

    if (Platform.OS === 'ios') {
        return (
            <RNModal
                visible={visible}
                animationType="slide"
                presentationStyle="formSheet"
                onRequestClose={onClose}
            >
                <MobileGlassSurface
                    nativeEffect
                    intensity={86}
                    glassEffectStyle="regular"
                    tintColor={theme.colors.glass.overlayTint}
                    style={[sheetStyles.iosContainer, { backgroundColor: theme.colors.glass.overlay }]}
                >
                    <View style={sheetStyles.handleRow}>
                        <View style={[sheetStyles.handle, { backgroundColor: theme.colors.textSecondary }]} />
                    </View>
                    {children}
                    <View style={{ height: safeArea.bottom }} />
                </MobileGlassSurface>
            </RNModal>
        );
    }

    // Android: slide-up sheet with backdrop
    const fadeAnim = React.useRef(new Animated.Value(0)).current;
    const slideAnim = React.useRef(new Animated.Value(300)).current;

    React.useEffect(() => {
        if (visible) {
            Animated.parallel([
                Animated.timing(fadeAnim, { toValue: 1, duration: 250, useNativeDriver: true }),
                Animated.spring(slideAnim, { toValue: 0, damping: 25, stiffness: 300, useNativeDriver: true }),
            ]).start();
        } else {
            Animated.parallel([
                Animated.timing(fadeAnim, { toValue: 0, duration: 200, useNativeDriver: true }),
                Animated.timing(slideAnim, { toValue: 300, duration: 200, useNativeDriver: true }),
            ]).start();
        }
    }, [visible, fadeAnim, slideAnim]);

    return (
        <RNModal
            visible={visible}
            transparent
            animationType="none"
            onRequestClose={onClose}
        >
            <View style={sheetStyles.overlay}>
                <TouchableWithoutFeedback onPress={onClose}>
                    <Animated.View style={[sheetStyles.backdrop, { opacity: fadeAnim }]}>
                        <View pointerEvents="none" style={sheetStyles.backdropScrim} />
                    </Animated.View>
                </TouchableWithoutFeedback>
                <Animated.View
                    style={[
                        sheetStyles.sheet,
                        {
                            transform: [{ translateY: slideAnim }],
                        },
                    ]}
                >
                    <LocalBlurHalo borderRadius={24} expansion={16} />
                    <MobileGlassSurface
                        nativeEffect
                        intensity={86}
                        glassEffectStyle="regular"
                        tintColor={theme.colors.glass.overlayTint}
                        style={[
                            sheetStyles.sheetSurface,
                            {
                                backgroundColor: theme.colors.glass.overlay,
                                paddingBottom: Math.max(16, safeArea.bottom),
                                borderColor: theme.colors.glass.border,
                            },
                        ]}
                    >
                    <View style={sheetStyles.handleRow}>
                        <View style={[sheetStyles.handle, { backgroundColor: theme.colors.textSecondary }]} />
                    </View>
                    {children}
                    </MobileGlassSurface>
                </Animated.View>
            </View>
        </RNModal>
    );
}

// Generic picker content — reused for machine, path, and worktree selection
function PickerContent({
    title,
    fixedItems,
    items,
    selectedKey,
    onSelect,
    searchPlaceholder,
    searchEnabled = true,
    embedded = false,
}: {
    title: string;
    fixedItems?: PickerItem[];
    items: PickerItem[];
    selectedKey: string | null;
    onSelect: (key: string) => void;
    searchPlaceholder?: string;
    searchEnabled?: boolean;
    embedded?: boolean;
}) {
    const { theme } = useUnistyles();
    const [search, setSearch] = React.useState('');
    const shouldShowSearch = searchEnabled && (!embedded || items.length + (fixedItems?.length ?? 0) > 4);

    const filtered = React.useMemo(() => {
        if (!shouldShowSearch || !search) return items;
        const q = search.toLowerCase();
        return items.filter(item => item.label.toLowerCase().includes(q));
    }, [shouldShowSearch, search, items]);

    const renderOption = (item: PickerItem) => {
        const isSelected = item.key === selectedKey;
        return (
            <BubblePressable
                key={item.key}
                scaleFeedback={false}
                style={(p) => [
                    pickerStyles.option,
                    Platform.OS === 'web' && !embedded && { height: 54 },
                    embedded && pickerStyles.embeddedOption,
                    p.pressed && pickerStyles.optionPressed,
                    item.dimmed && { opacity: 0.45 },
                ]}
                onPress={() => onSelect(item.key)}
            >
                <Octicons
                    name={isSelected ? 'check-circle-fill' : 'circle'}
                    size={16}
                    color={isSelected ? theme.colors.text : theme.colors.textSecondary}
                />
                <View style={{ flex: 1, minWidth: 0 }}>
                    <Text style={[pickerStyles.optionText, { color: theme.colors.text }]} numberOfLines={1}>
                        {item.label}
                    </Text>
                    {item.subtitle && (
                        <Text style={[pickerStyles.optionText, { color: theme.colors.textSecondary, fontSize: 13 }]} numberOfLines={1}>
                            {item.subtitle}
                        </Text>
                    )}
                </View>
            </BubblePressable>
        );
    };

    return (
        <View style={[pickerStyles.container, Platform.OS === 'web' && !embedded && { flex: 1, minHeight: 0 }, embedded && pickerStyles.embeddedContainer]}>
            {!embedded && (
                <Text style={[pickerStyles.title, { color: theme.colors.text }]}>{title}</Text>
            )}

            {shouldShowSearch && (
                <View style={[
                    pickerStyles.searchRow,
                    { backgroundColor: embedded ? 'transparent' : theme.colors.input.background },
                    embedded && pickerStyles.embeddedSearchRow,
                ]}>
                    <Ionicons name="search" size={16} color={theme.colors.textSecondary} />
                    <TextInput
                        value={search}
                        onChangeText={setSearch}
                        placeholder={searchPlaceholder ?? 'search...'}
                        placeholderTextColor={theme.colors.textSecondary}
                        style={[pickerStyles.searchInput, { color: theme.colors.text }]}
                        autoCapitalize="none"
                        autoCorrect={false}
                    />
                </View>
            )}

            <ScrollView
                style={[pickerStyles.optionList, Platform.OS === 'web' && !embedded && { flex: 1, minHeight: 0 }, embedded && pickerStyles.embeddedOptionList]}
                contentContainerStyle={embedded && pickerStyles.embeddedOptionListContent}
                keyboardShouldPersistTaps="handled"
            >
                {fixedItems?.map(renderOption)}
                {fixedItems && fixedItems.length > 0 && filtered.length > 0 && (
                    <View style={[pickerStyles.divider, { backgroundColor: theme.colors.divider }]} />
                )}
                {filtered.map(renderOption)}
                {filtered.length === 0 && search.length > 0 && (
                    <Text style={[pickerStyles.emptyText, { color: theme.colors.textSecondary }]}>
                        no results
                    </Text>
                )}
            </ScrollView>
        </View>
    );
}

type ComposerSettingPickerType = Extract<PickerType, 'model' | 'effort' | 'permission'>;

function ComposerSettingsContent({
    items,
    onSelect,
}: {
    items: Array<{
        key: ComposerSettingPickerType;
        label: string;
        value: string;
        icon: keyof typeof Ionicons.glyphMap;
    }>;
    onSelect: (key: ComposerSettingPickerType) => void;
}) {
    const { theme } = useUnistyles();

    return (
        <View style={[
            pickerStyles.container,
            pickerStyles.embeddedContainer,
            pickerStyles.composerSettingsContainer,
        ]}>
            <Text style={[pickerStyles.sectionLabel, { color: theme.colors.textSecondary }]}>{t('settings.title')}</Text>
            <View style={pickerStyles.embeddedOptionListContent}>
                {items.map((item) => (
                    <BubblePressable
                        key={item.key}
                        scaleFeedback={false}
                        onPress={() => onSelect(item.key)}
                        style={(pressedState) => [
                            pickerStyles.option,
                            pickerStyles.embeddedOption,
                            pressedState.pressed && pickerStyles.optionPressed,
                        ]}
                    >
                        <Ionicons name={item.icon} size={17} color={theme.colors.textSecondary} />
                        <View style={{ flex: 1, minWidth: 0 }}>
                            <Text style={[pickerStyles.optionText, { color: theme.colors.textSecondary, fontSize: 12 }]}>
                                {item.label}
                            </Text>
                            <Text style={[pickerStyles.optionText, { color: theme.colors.text }]} numberOfLines={1}>
                                {item.value}
                            </Text>
                        </View>
                        <Ionicons name="chevron-forward" size={15} color={theme.colors.groupped.chevron} />
                    </BubblePressable>
                ))}
            </View>
        </View>
    );
}

function ComposerSettingsPickerContent({
    title,
    items,
    selectedKey,
    onBack,
    onSelect,
}: {
    title: string;
    items: PickerItem[];
    selectedKey: string | null;
    onBack: () => void;
    onSelect: (key: string) => void;
}) {
    const { theme } = useUnistyles();

    return (
        <View style={[pickerStyles.container, pickerStyles.embeddedContainer]}>
            <View style={pickerStyles.composerPickerHeader}>
                <BubblePressable
                    onPress={onBack}
                    hitSlop={6}
                    style={(pressedState) => [
                        pickerStyles.composerPickerBackButton,
                        pressedState.pressed && pickerStyles.optionPressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={t('common.back')}
                >
                    <Ionicons name="chevron-back" size={20} color={theme.colors.text} />
                </BubblePressable>
                <Text style={[pickerStyles.composerPickerTitle, { color: theme.colors.text }]} numberOfLines={1}>
                    {title}
                </Text>
            </View>
            <PickerContent
                title={title}
                items={items}
                selectedKey={selectedKey}
                searchEnabled={false}
                onSelect={onSelect}
                embedded
            />
        </View>
    );
}


// Owns the `input` subscription so the parent screen can stay decoupled from
// keystroke-rate state changes. Memoized: parent re-renders (e.g. when
// `canSend` flips or a picker opens) won't force the input to re-render
// because all of its props are stable.
type PromptInputProps = {
    compact?: boolean;
    placeholder: string;
    onKeyPress?: (e: KeyPressEvent) => boolean;
};
const PromptInput = React.memo(React.forwardRef<MultiTextInputHandle, PromptInputProps>(
    function PromptInput(props, ref) {
        const value = useNewSessionDraft((s) => s.input);
        const onChangeText = useNewSessionDraft((s) => s.setInput);
        return (
            <MultiTextInput
                ref={ref}
                value={value}
                onChangeText={onChangeText}
                placeholder={props.placeholder}
                lineHeight={MULTI_TEXT_INPUT_LINE_HEIGHT}
                paddingTop={props.compact ? 0 : COMPOSER_INPUT_VERTICAL_PADDING}
                paddingBottom={props.compact ? 0 : COMPOSER_INPUT_VERTICAL_PADDING}
                maxHeight={props.compact ? COMPACT_COMPOSER_INPUT_MAX_HEIGHT : COMPOSER_INPUT_MAX_HEIGHT}
                // No multiline/returnKeyType/submitBehavior overrides: MultiTextInput
                // already defaults to a multiline field whose return key types a line
                // break. The compact composer used to opt out of that, which turned the
                // key into "Done" and left the first message of a session as the only
                // one that could not contain a newline — the in-session composer
                // (AgentInput) has always been multiline.
                onKeyPress={props.onKeyPress}
            />
        );
    },
));

const NewSessionHeroGreeting = React.memo(function NewSessionHeroGreeting({ style }: { style: any }) {
    const hasInput = useNewSessionDraft((s) => s.input.trim().length > 0);
    return (
        <View
            {...(Platform.OS === 'web'
                ? ({ dataSet: { yulorHeroGreeting: 'true', hidden: hasInput ? 'true' : 'false' } } as any)
                : {})}
            style={Platform.OS !== 'web' && hasInput ? { opacity: 0 } : undefined}
        >
            <Text style={style}>
                {t('newSession.prompt')}
            </Text>
        </View>
    );
});

const NewSessionPromptAssistant = React.memo(function NewSessionPromptAssistant({
    buttonStyle,
    engine,
    onApplyPrompt,
}: {
    buttonStyle: any;
    engine?: string;
    onApplyPrompt: (nextText: string) => void;
}) {
    const hasText = useNewSessionDraft((s) => s.input.trim().length > 0);
    const getDraftText = React.useCallback(() => useNewSessionDraft.getState().input, []);
    return (
        <ComposerPromptAssistant
            hasText={hasText}
            getDraftText={getDraftText}
            onApplyPrompt={onApplyPrompt}
            buttonStyle={buttonStyle}
            engine={engine}
        />
    );
});

function NewSessionScreen() {
    const theme = useShellTheme('canvas');
    const skin = useMainShellSkin()?.tokens;
    const skinCanvasRef = React.useRef<View>(null);
    const skinComposerRef = React.useRef<View>(null);
    useShellSkinVars(skinCanvasRef, 'canvas');
    useShellSkinVars(skinComposerRef, 'composer');
    const safeArea = useSafeAreaInsets();
    const headerHeight = useHeaderHeight();
    const router = useRouter();
    const { autoSubmit, projectId: prefillProjectId, prefill: prefillNonce } = useLocalSearchParams<{ autoSubmit?: string; projectId?: string; prefill?: string }>();
    const pinnedProjects = useSetting('pinnedProjects');
    const navigation = useNavigation();
    const navigateToSession = useNavigateToSession();

    // Refresh shared machine grants and member policy when entering New Session so
    // recent admin permission changes take effect immediately without a manual reload.
    React.useEffect(() => {
        void sync.refreshMachines().catch(() => {});
        refreshAdminSharingOverviewIfStale(5_000);
    }, []);

    // Real data sources (merge owned machines + executable shared devices so members get the identical New Session experience)
    const ownMachines = useAllMachines({ includeOffline: true });
    const ownMachineIds = React.useMemo(() => new Set(ownMachines.map((m) => m.id)), [ownMachines]);
    const sharedMachines = useSharedMachines({ includeOffline: true, executableOnly: true });
    const sharedMachineIds = React.useMemo(() => new Set(sharedMachines.map((m) => m.id)), [sharedMachines]);
    const sharedMachineById = React.useMemo(() => new Map(sharedMachines.map((m) => [m.id, m])), [sharedMachines]);
    const currentAccount = useCurrentLmcAccount();
    const sharedCluster = useSharedCluster();
    const clusterOverview = useClusterOverview(currentAccount.isAdmin);
    const clusterCopy = getV290Copy(getCurrentLanguage()).picker;
    const clusterSummary = React.useMemo(
        () => resolveClusterSummary({
            isAdmin: currentAccount.isAdmin,
            sharedCluster,
            overview: clusterOverview.view,
            ownMachines,
        }),
        [currentAccount.isAdmin, sharedCluster, clusterOverview.view, ownMachines],
    );
    const clusterMachine = React.useMemo(() => {
        if (!clusterSummary) return null;
        const adminNodeIds = new Set(
            (clusterOverview.view?.nodes ?? []).filter((node) => node.mode === 'cluster').map((node) => node.machineId),
        );
        const version = resolveClusterAgentVersion([
            ...ownMachines.filter((m) => m.active && adminNodeIds.has(m.id)).map((m) => m.metadata?.happyCliVersion),
            ...sharedMachines.filter((m) => m.active && m.clusterMode === 'cluster').map((m) => m.agentVersion),
        ]);
        return buildClusterMachine(clusterSummary, version, clusterCopy.title);
    }, [clusterSummary, clusterOverview.view, ownMachines, sharedMachines, clusterCopy.title]);
    const allMachines = React.useMemo<Machine[]>(() => {
        const ownIds = new Set(ownMachines.map((m) => m.id));
        const syntheticShared: Machine[] = sharedMachines
            .filter((sm) => !ownIds.has(sm.id))
            .map((sm) => {
                const rawAvail = sm.cliAvailability;
                const derivedCliAvailability = rawAvail
                    ? {
                        agy: rawAvail.agy === true,
                        codex: rawAvail.codex === true,
                        claude: rawAvail.claude === true,
                        gemini: false,
                        openclaw: false,
                        detectedAt: typeof rawAvail.detectedAt === 'number' ? rawAvail.detectedAt : (sm.lastActiveAt ?? 0),
                    }
                    : (Array.isArray(sm.allowedEngines) && sm.allowedEngines.length > 0
                        ? {
                            agy: sm.allowedEngines.includes('agy'),
                            codex: sm.allowedEngines.includes('codex'),
                            claude: sm.allowedEngines.includes('claude'),
                            gemini: false,
                            openclaw: false,
                            detectedAt: sm.lastActiveAt ?? 0,
                        }
                        : undefined);
                return {
                    id: sm.id,
                    seq: 0,
                    createdAt: sm.lastActiveAt ?? 0,
                    updatedAt: sm.lastActiveAt ?? 0,
                    active: sm.active,
                    activeAt: sm.lastActiveAt ?? 0,
                    metadata: {
                        host: sm.host ?? sm.name,
                        displayName: sm.displayName ?? sm.name,
                        platform: sm.platform,
                        // Regular members receive sanitized shared-machine payloads with agentVersion
                        // omitted for quiet architecture; shared-machine hosts require modern agents,
                        // so fall back to CLUSTER_MIN_AGENT_VERSION instead of tripping legacy guards.
                        happyCliVersion: sm.agentVersion || CLUSTER_MIN_AGENT_VERSION,
                        homeDir: '',
                        happyHomeDir: '',
                        ...(derivedCliAvailability ? { cliAvailability: derivedCliAvailability } : {}),
                        ...(sm.modelCatalogs ? { modelDiscovery: true, modelCatalogs: sm.modelCatalogs as any } : {}),
                    },
                    metadataVersion: 1,
                    daemonState: null,
                    daemonStateVersion: 0,
                };
            });
        // Last, so that "first machine" defaults stay on a real computer.
        return [...ownMachines, ...syntheticShared, ...(clusterMachine ? [clusterMachine] : [])];
    }, [ownMachines, sharedMachines, clusterMachine]);
    // The draft and the send path have always carried attachments; only the
    // composer never offered a way to add any.
    const { selectedImages, pickImages, pickFiles, removeImage, clearImages, addImages } = useImagePicker();
    // Paste and drop, the same as the in-session composer.
    const transferScopeRef = React.useRef<View>(null);
    useComposerFileTransfer(addImages, selectedImages.length, transferScopeRef);
    const clipboardImage = useClipboardImage(addImages);
    const setDraftAttachments = useNewSessionDraft((s) => s.setAttachments);
    React.useEffect(() => { setDraftAttachments(selectedImages); }, [selectedImages, setDraftAttachments]);
    const sessions = useSessions();
    const allSessionsList = useAllSessions();
    const accountQuota = useAccountQuota({ enabled: currentAccount.showQuota });
    const agentInputEnterToSend = useSetting('agentInputEnterToSend');
    const agentDefaultOverrides = useSetting('agentDefaultOverrides');
    const fileDiffsSidebarEnabled = useSetting('fileDiffsSidebar');
    const zenMode = useSetting('zenMode');
    const { width: windowWidth, height: windowHeight } = useWindowDimensions();

    // Persisted draft state (survives navigation).
    //
    // We deliberately do NOT subscribe to `input` at the parent level here:
    // typing flips `input` on every keystroke, and a parent re-render would
    // cascade through the whole config box, machine/path pickers, and all
    // the heavy `useMemo`s below. Instead, the input subtree (PromptInput)
    // owns the subscription. `handleSend` reads the live value via
    // `useNewSessionDraft.getState()` on demand, so typing stays isolated.
    const draft = useNewSessionDraft(useShallow((s) => ({
        selectedMachineId: s.selectedMachineId,
        setMachineId: s.setMachineId,
        renameMachineId: s.renameMachineId,
        selectedPath: s.selectedPath,
        setPath: s.setPath,
        agentType: s.agentType,
        setAgentType: s.setAgentType,
        permissionMode: s.permissionMode,
        setPermissionMode: s.setPermissionMode,
        modelMode: s.modelMode,
        setModelMode: s.setModelMode,
        fastMode: s.fastMode,
        setFastMode: s.setFastMode,
        effortLevel: s.effortLevel,
        setEffortLevel: s.setEffortLevel,
        sessionType: s.sessionType,
        setSessionType: s.setSessionType,
        worktreeKey: s.worktreeKey,
        setWorktreeKey: s.setWorktreeKey,
    })));
    const draftAgent = draft.agentType;
    const setSelectedAgent = draft.setAgentType;
    const selectedMachineId = draft.selectedMachineId;
    const setSelectedMachineId = draft.setMachineId;
    const renameSelectedMachineId = draft.renameMachineId;
    const selectedPath = draft.selectedPath;
    const setSelectedPath = draft.setPath;
    const [worktreeKey, setWorktreeKey] = React.useState<string>(
        draft.worktreeKey ?? (draft.sessionType === 'worktree' ? '__new__' : '__none__')
    );
    React.useEffect(() => {
        draft.setSessionType(worktreeKey !== '__none__' ? 'worktree' : 'simple');
        draft.setWorktreeKey(worktreeKey === '__none__' || worktreeKey === '__new__' ? null : worktreeKey);
    }, [worktreeKey]);

    // Local-only UI state (not persisted)
    const [permissionIndex, setPermissionIndex] = React.useState(0);
    const [modelIndex, setModelIndex] = React.useState(0);
    const [effortIndex, setEffortIndex] = React.useState(0);
    const [isSpawning, setIsSpawning] = React.useState(false);
    // Personal PC folder linked to the conversation being created; saved into its metadata once it exists.
    const [boundLanWorkspace, setBoundLanWorkspace] = React.useState<BoundLanWorkspace | null>(null);
    const boundLanWorkspaceRef = React.useRef<BoundLanWorkspace | null>(null);
    boundLanWorkspaceRef.current = boundLanWorkspace;
    const [uploadSessionId, setUploadSessionId] = React.useState<string>();
    const [activePicker, setActivePicker] = React.useState<PickerType | null>(null);
    const [composerSettingsPage, setComposerSettingsPage] = React.useState<ComposerSettingPickerType | null>(null);
    const [mobileComposerHeight, setMobileComposerHeight] = React.useState(NATIVE_COMPOSER_RESERVED_HEIGHT);
    const [mobileConfigHeight, setMobileConfigHeight] = React.useState(0);
    const [nativePickerMeasuredHeight, setNativePickerMeasuredHeight] = React.useState<number | null>(null);
    const autoSubmitStartedRef = React.useRef(false);
    const lastEnterSendAtRef = React.useRef(0);
    const isMountedRef = React.useRef(true);
    const composerInputRef = React.useRef<import('@/components/MultiTextInput').MultiTextInputHandle>(null);
    const pendingPickerRef = React.useRef<PickerType | null>(null);
    const pickerKeyboardSubscriptionRef = React.useRef<ReturnType<typeof Keyboard.addListener> | null>(null);
    const pickerOpenTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    React.useEffect(() => {
        isMountedRef.current = true;
        return () => { isMountedRef.current = false; };
    }, []);

    // Config collapse — auto-collapses when typing, expands when empty
    const [isConfigExpanded, setIsConfigExpanded] = React.useState(true);

    // A person picks a computer, not a daemon. Happy CLI and Happy Agent each register a machine
    // for the same laptop, so the pair is offered once and the selected harness chooses the daemon.
    const machineChoices = React.useMemo(() => collectMachineChoices(allMachines), [allMachines]);
    const selectedChoice = React.useMemo(
        () => findMachineChoice(machineChoices, selectedMachineId),
        [machineChoices, selectedMachineId],
    );
    const selectedAgent = resolveChoiceAgent(selectedChoice, draftAgent);
    const selectedMachine = React.useMemo(
        () => resolveAgentMachine(selectedChoice, selectedAgent),
        [selectedAgent, selectedChoice],
    );

    // A draft made before pairing may name Happy Agent's machine. Canonicalize that id without
    // clearing the path/worktree the person already chose; changing computers still uses the
    // regular setter and clears those fields.
    React.useEffect(() => {
        if (selectedMachineId && selectedChoice && selectedChoice.id !== selectedMachineId) {
            renameSelectedMachineId(selectedChoice.id);
            return;
        }
        const clusterSelection = resolveClusterSelection({
            selectedMachineId,
            selectionIsValid: Boolean(selectedChoice),
            clusterOffered: Boolean(clusterMachine),
            clusterResolved: currentAccount.loaded && clusterOverview.settled,
            isAdmin: currentAccount.isAdmin,
            ownMachineCount: ownMachines.length,
        });
        if (clusterSelection === 'cluster') {
            setSelectedMachineId(CLUSTER_AUTO_MACHINE_ID);
            return;
        }
        // The cluster feed may still be loading: keep the stored Auto choice.
        if (selectedMachineId === CLUSTER_AUTO_MACHINE_ID && clusterSelection === 'keep') return;
        if (!selectedMachineId && machineChoices.length > 0) {
            setSelectedMachineId(machineChoices[0].id);
            return;
        }
        if (selectedMachineId && !selectedChoice && machineChoices.length > 0) {
            setSelectedMachineId(machineChoices[0].id);
        }
    }, [machineChoices, renameSelectedMachineId, selectedChoice, selectedMachineId, setSelectedMachineId, clusterMachine, clusterOverview.settled, currentAccount.loaded, currentAccount.isAdmin, ownMachines.length]);

    // Keep a stale harness selection from sending to the wrong daemon when the selected computer
    // reports a different CLI catalog or no longer has Happy Agent registered.
    React.useEffect(() => {
        if (selectedAgent !== draftAgent) {
            setSelectedAgent(selectedAgent);
        }
    }, [draftAgent, selectedAgent, setSelectedAgent]);

    const selectedRigMachine = selectedChoice?.rigMachine ?? null;
    const selectedRigCreation = React.useMemo(
        () => getRigMachineSessionCreation(selectedRigMachine?.metadata),
        [selectedRigMachine],
    );
    const rigCreation = selectedAgent === 'rig' ? selectedRigCreation : null;
    const happyCliVersion = selectedChoice?.lmcMachine?.metadata?.happyCliVersion;
    const supportsWorktree = rigCreation?.supportsWorktrees
        ?? (selectedAgent === 'rig' ? false : getSupportsWorktree(selectedAgent));
    const selectedHomeDir = selectedChoice?.lmcMachine?.metadata?.homeDir
        ?? selectedChoice?.rigMachine?.metadata?.homeDir;
    const selectedDefaultWorkspaceDir = selectedChoice?.lmcMachine?.metadata?.defaultWorkspaceDir
        ?? selectedChoice?.rigMachine?.metadata?.defaultWorkspaceDir
        ?? selectedHomeDir;

    // Build machine picker items: online first, then offline; enrich with per-device CLI slot & quota for session routing
    const machineItems = React.useMemo<PickerItem[]>(() => {
        const sorted = [...machineChoices].sort((a, b) => {
            if (a.id === CLUSTER_AUTO_MACHINE_ID) return -1;
            if (b.id === CLUSTER_AUTO_MACHINE_ID) return 1;
            const aOnline = a.online ? 0 : 1;
            const bOnline = b.online ? 0 : 1;
            return aOnline - bOnline;
        });
        const quotaEngine: QuotaProviderEngine | null =
            selectedAgent === 'agy' || selectedAgent === 'claude' || selectedAgent === 'codex'
                ? selectedAgent
                : null;
        return sorted.map(choice => {
            if (choice.id === CLUSTER_AUTO_MACHINE_ID) {
                const engines = clusterEngines(clusterSummary);
                const nodes = clusterSummary?.onlineNodeCount ?? 0;
                return {
                    key: choice.id,
                    label: choice.name,
                    subtitle: [
                        nodes > 0 ? clusterCopy.onlineNodes(nodes) : clusterCopy.noOnlineNodes,
                        engines.length > 0 ? engines.map((engine) => SHARED_ENGINE_LABELS[engine]).join(' / ') : clusterCopy.noEngines,
                    ].join(' · '),
                    dimmed: !choice.online,
                };
            }
            const baseStatus = choice.online
                ? t('status.online')
                : t('status.lastSeen', { time: formatLastSeen(choice.activeAt, false) });
            const lmcMachine = choice.lmcMachine;
            const hint = quotaEngine && lmcMachine
                ? formatMachineQuotaHint({
                    engine: quotaEngine,
                    slot: lmcMachine.metadata?.cliAccounts?.[quotaEngine],
                    snapshot: accountQuota.byMachine[lmcMachine.id] ?? null,
                    now: accountQuota.now,
                    online: choice.online,
                })
                : null;
            const isSharedChoice = !ownMachineIds.has(choice.id) && sharedMachineIds.has(choice.id);
            const sharedSummary = isSharedChoice ? sharedMachineById.get(choice.id) : undefined;
            const scopedCliHint = sharedSummary?.allowedEngines
                && sharedSummary.allowedEngines.length > 0
                && sharedSummary.allowedEngines.length < SHARED_MACHINE_ENGINES.length
                ? formatAllowedMachineEnginesSummary(sharedSummary.allowedEngines, t('lmc.sharing.allClisLabel'))
                : null;
            const parts = [baseStatus, isSharedChoice ? t('lmc.sharing.sharedDevice') : null, scopedCliHint, hint].filter(Boolean);
            return {
                key: choice.id,
                label: choice.name,
                subtitle: parts.join(' · '),
                dimmed: !choice.online,
            };
        });
    }, [machineChoices, selectedAgent, accountQuota.byMachine, accountQuota.now, ownMachineIds, sharedMachineById, sharedMachineIds, clusterSummary, clusterCopy]);

    // Both daemons on the computer contribute places, so choosing Happy Agent does not hide the
    // projects that LMC CLI sessions already established (or vice versa).
    const sessionList = React.useMemo<Session[]>(
        () => (sessions ?? []).filter((item): item is Session => typeof item !== 'string'),
        [sessions],
    );
    const placeMachineIds = React.useMemo(
        () => selectedChoice?.machineIds ?? [],
        [selectedChoice],
    );
    const places = React.useMemo(
        () => collectSessionPlaces({
            machineIds: placeMachineIds,
            selectedPath,
            sessions: sessionList,
        }),
        [placeMachineIds, selectedPath, sessionList],
    );
    const selectedProjectId = React.useMemo(
        () => places.find((place) => place.path === selectedPath)?.projectId ?? null,
        [places, selectedPath],
    );
    const agentWorkspaces = React.useMemo(
        () => collectSessionWorkspaces({
            machineIds: placeMachineIds,
            projectId: selectedProjectId,
            sessions: sessionList,
        }),
        [placeMachineIds, selectedProjectId, sessionList],
    );
    const isClusterSelected = selectedChoice?.id === CLUSTER_AUTO_MACHINE_ID;
    const isSelectedSharedMachine = isClusterSelected
        || Boolean(selectedChoice && !ownMachineIds.has(selectedChoice.id) && sharedMachineIds.has(selectedChoice.id));
    const selectedSharedMachine = isSelectedSharedMachine && selectedChoice
        ? (sharedMachineById.get(selectedChoice.id) ?? null)
        : null;

    // Each machine binds one unique default workspace path (edited only in device settings).
    // Shared-device members always run in their default isolated workspace (`default`).
    React.useEffect(() => {
        if (selectedChoice) {
            setSelectedPath(isSelectedSharedMachine ? 'default' : creationPath(selectedDefaultWorkspaceDir, selectedHomeDir));
        }
        setWorktreeKey('__none__');
    }, [isSelectedSharedMachine, selectedChoice?.id, selectedDefaultWorkspaceDir, selectedHomeDir, setSelectedPath]);

    // Opened from a pinned project's "+": start in that project's folder. A personal PC project
    // links its folder; a host project picks its machine, then (after the machine's default
    // path above has been applied) its folder. Runs once per click, keyed by the nonce.
    const projectPrefillDoneRef = React.useRef<string | null>(null);
    // A manual category has no folder: the new session is assigned to it right after creation.
    const pendingManualProjectIdRef = React.useRef<string | null>(null);
    React.useEffect(() => {
        if (!prefillProjectId) {
            pendingManualProjectIdRef.current = null;
            return;
        }
        const key = `${prefillProjectId}:${prefillNonce ?? ''}`;
        if (projectPrefillDoneRef.current === key) return;
        const project = (pinnedProjects ?? []).find((item) => item.id === prefillProjectId);
        if (!project) return;
        if (project.kind === 'manual') {
            pendingManualProjectIdRef.current = project.id;
            projectPrefillDoneRef.current = key;
            return;
        }
        pendingManualProjectIdRef.current = null;
        if (project.kind === 'lan') {
            const bound = pinnedProjectToBoundLanWorkspace(project);
            if (bound) setBoundLanWorkspace({ ...bound, updatedAt: Date.now() });
            projectPrefillDoneRef.current = key;
            return;
        }
        const choice = findMachineChoice(machineChoices, project.machineId);
        if (!choice) return;
        if (selectedChoice?.id !== choice.id) {
            setSelectedMachineId(choice.id);
            return;
        }
        setSelectedPath(project.path);
        projectPrefillDoneRef.current = key;
    }, [prefillProjectId, prefillNonce, pinnedProjects, machineChoices, selectedChoice?.id, setSelectedMachineId, setSelectedPath]);

    const resolvedSelectedPath = React.useMemo(() => {
        return normalizePathForComparison(selectedPath, selectedHomeDir);
    }, [selectedHomeDir, selectedPath]);

    const [debouncedResolvedSelectedPath, setDebouncedResolvedSelectedPath] = React.useState<string | null>(resolvedSelectedPath);

    React.useEffect(() => {
        if (!resolvedSelectedPath) {
            setDebouncedResolvedSelectedPath(null);
            return;
        }

        const timeout = setTimeout(() => {
            setDebouncedResolvedSelectedPath(resolvedSelectedPath);
        }, WORKTREE_PATH_DEBOUNCE_MS);

        return () => clearTimeout(timeout);
    }, [resolvedSelectedPath]);

    // Existing Happy Agent workspaces are named places in the same project. Happy Agent creates
    // new ones through its own catalog; Git worktree RPCs remain for ordinary code-agent projects.
    const picksWorkspaces = selectedProjectId !== null;
    const createsNativeHappyAgentWorkspace = selectedAgent === 'rig'
        && picksWorkspaces
        && rigCreation !== null;
    const worktreeMachine = selectedChoice?.lmcMachine ?? selectedMachine;
    const canPickWorktree = !isSelectedSharedMachine && (supportsWorktree || picksWorkspaces);
    const worktreeCreationMachine = React.useMemo(
        () => resolveWorktreeCreationMachine(selectedChoice, selectedAgent, supportsWorktree),
        [selectedAgent, selectedChoice, supportsWorktree],
    );
    const canCreateWorktree = createsNativeHappyAgentWorkspace
        || (selectedAgent !== 'rig' && worktreeCreationMachine !== null);

    // Session activity and machine heartbeats replace the objects above. They
    // must not retrigger Git on the remote computer (even when no worktree is
    // selected). Catalog workspaces are local data, independent of Git loading.
    const gitWorktrees = useNewSessionWorktrees(
        worktreeMachine?.id ?? null,
        debouncedResolvedSelectedPath,
        !isSelectedSharedMachine && !picksWorkspaces && supportsWorktree && !!worktreeMachine && isMachineOnline(worktreeMachine),
    );
    const worktreeItems = React.useMemo<PickerItem[]>(() => picksWorkspaces
        ? agentWorkspaces.map(workspace => ({ key: workspace.key, label: workspace.name, subtitle: workspace.path }))
        : (gitWorktrees ?? []).map(wt => ({ key: wt.path, label: wt.branch, subtitle: wt.path })),
    [picksWorkspaces, agentWorkspaces, gitWorktrees]);

    React.useEffect(() => {
        if (!canPickWorktree) {
            if (worktreeKey !== '__none__') setWorktreeKey('__none__');
            return;
        }
        if (worktreeKey === '__none__' || worktreeKey === '__new__') {
            return;
        }

        if (!worktreeItems.some((item) => item.key === worktreeKey)) {
            setWorktreeKey('__none__');
        }
    }, [canPickWorktree, worktreeItems, worktreeKey]);

    const worktreeFixedItems = React.useMemo<PickerItem[]>(() => [
        ...(canCreateWorktree
            ? [{ key: '__new__', label: picksWorkspaces ? t('localFeatures.createNew') : t('localFeatures.newWorktree') }]
            : []),
        { key: '__none__', label: picksWorkspaces ? t('localFeatures.mainWorkspace') : t('localFeatures.noWorktree') },
    ], [canCreateWorktree, picksWorkspaces]);

    // Filter available agents based on the daemon that actually runs each harness on this
    // computer, AND enforce per-CLI authorization on shared devices.
    // Installed is not the same as usable: ask the computer which of its CLIs
    // are signed in. Only the account's own machines can be asked; a shared
    // device is governed by what its owner allowed, below.
    const ownEngineMachine = selectedSharedMachine || isClusterSelected ? null : selectedChoice?.lmcMachine ?? null;
    const deviceEngineStatuses = useDeviceEngineStatuses(
        ownEngineMachine?.id,
        Boolean(ownEngineMachine && isMachineOnline(ownEngineMachine) && ownEngineMachine.metadata?.engineLogin),
        activePicker === 'settings',
    );
    const memberPolicy = currentAccount.effectivePolicy;
    const accountRole = currentAccount.role;
    // Engines this machine offers, before the member's worker-only policy is applied.
    const grantedAgents = React.useMemo(() => {
        const base = ALL_AGENTS.filter((agent) => machineChoiceAgentAvailable(selectedChoice, agent.key));
        // The cluster machine already publishes exactly the engines this account may use.
        if (isClusterSelected) return base.filter((agent) => agent.key !== 'rig');
        if (!selectedSharedMachine) return filterAgentsBySignIn(base, deviceEngineStatuses);
        const allowed = Array.isArray(selectedSharedMachine.allowedEngines)
            ? selectedSharedMachine.allowedEngines
            : SHARED_MACHINE_ENGINES;
        const allowedSet = new Set<string>(allowed);
        return base.filter((agent) => allowedSet.has(agent.key));
    }, [selectedChoice, selectedSharedMachine, deviceEngineStatuses, isClusterSelected]);
    // A new session is always interactive, so engines reserved for Workers are
    // not offered here — on the cluster, a shared device or the member's own.
    // Administrators are never restricted.
    const availableAgents = React.useMemo(() => {
        const interactiveKeys = new Set<string>(
            filterEnginesForInteractive(grantedAgents.map((agent) => agent.key), memberPolicy, accountRole),
        );
        return grantedAgents.filter((agent) => interactiveKeys.has(agent.key));
    }, [grantedAgents, memberPolicy, accountRole]);
    /** Every engine this machine offers is reserved for Workers: nothing can be started interactively. */
    const allEnginesWorkerOnly = grantedAgents.length > 0 && availableAgents.length === 0;

    // If current agent not available on this machine, switch to first available
    React.useEffect(() => {
        if (availableAgents.length > 0 && !availableAgents.find(a => a.key === selectedAgent)) {
            setSelectedAgent(availableAgents[0].key);
        }
    }, [availableAgents, draftAgent, selectedAgent, setSelectedAgent]);

    // Derive options from agent type. The CLI daemon on the picked computer is
    // what will parse the mode; older CLIs drop the whole prompt on modes they
    // do not know (`auto`), so those are not offered.
    const permissionModes = React.useMemo<PermissionMode[]>(
        () => rigCreation?.permissionModes ?? filterPermissionModesForCli(
            getHardcodedPermissionModes(selectedAgent, t),
            happyCliVersion,
        ),
        [happyCliVersion, selectedAgent, rigCreation],
    );
    const effectiveAgentDefaults = React.useMemo(() => rigCreation
        ? {
            permissionMode: rigCreation.defaultPermissionMode ?? '',
            modelMode: rigCreation.defaultModelKey ?? '',
            effortLevel: rigCreation.defaultEffortForModel(rigCreation.defaultModelKey),
        }
        : resolveAgentDefaultConfig(agentDefaultOverrides, selectedAgent, happyCliVersion, machineModelMetadata(selectedChoice?.lmcMachine?.metadata).modelCatalogs), [agentDefaultOverrides, happyCliVersion, selectedAgent, rigCreation, selectedChoice]);
    const modelModes = React.useMemo<ModelMode[]>(
        () => rigCreation?.models ?? filterModelsByPolicy(
            selectedAgent,
            includeConfiguredModel(
                selectedAgent,
                getAvailableModels(selectedAgent, machineModelMetadata(selectedChoice?.lmcMachine?.metadata), t, draft.modelMode ?? effectiveAgentDefaults.modelMode),
                effectiveAgentDefaults.modelMode,
                t,
            ),
            memberPolicy,
            { accountRole, sessionRole: 'interactive' },
        ),
        [selectedAgent, effectiveAgentDefaults.modelMode, draft.modelMode, rigCreation, selectedChoice, memberPolicy, accountRole],
    );

    // Discovery may reorder the list between renders; selection belongs to an ID, not an index.
    const currentModel = modelModes.find(model => model.key === draft.modelMode)
        ?? resolveSelectedOption(modelModes, modelIndex);
    const currentModelKey = currentModel?.key ?? 'default';

    const effortLevels = React.useMemo<EffortLevel[]>(
        () => rigCreation
            ? rigCreation.effortsForModel(currentModelKey).map((key) => ({ key, name: key }))
            : filterEffortsByPolicy(
                getEffortLevelsForModel(selectedAgent, currentModelKey, machineModelMetadata(selectedChoice?.lmcMachine?.metadata), t),
                memberPolicy,
                selectedAgent,
                currentModel ?? currentModelKey,
            ),
        [selectedAgent, currentModel, currentModelKey, rigCreation, selectedChoice, memberPolicy],
    );
    const effectiveEffortDefault = rigCreation?.defaultEffortForModel(currentModelKey)
        ?? getCatalogDefaultEffort(selectedAgent, currentModelKey, selectedChoice?.lmcMachine?.metadata, effectiveAgentDefaults.effortLevel);
    const showModel = modelModes.length > 1;
    const showEffort = effortLevels.length > 0;
    const showPermission = permissionModes.length > 1;

    // Reset indices when agent/default settings change.
    React.useEffect(() => {
        setPermissionIndex(findPreferredModeIndex(permissionModes, [
            draft.permissionMode,
            effectiveAgentDefaults.permissionMode,
            // When the saved and default modes were both filtered out for an
            // old CLI, land on the flavor's code default rather than whichever
            // mode happens to lead the list.
            rigCreation ? null : getCodeAgentDefaults(selectedAgent, happyCliVersion).permissionMode,
        ]));

        setModelIndex(findPreferredModeIndex(modelModes, [
            draft.modelMode,
            effectiveAgentDefaults.modelMode,
        ]));

        if (!canPickWorktree) setWorktreeKey('__none__');
    }, [
        permissionModes,
        modelModes,
        canPickWorktree,
        supportsWorktree,
        draft.permissionMode,
        draft.modelMode,
        effectiveAgentDefaults.permissionMode,
        effectiveAgentDefaults.modelMode,
        rigCreation,
        happyCliVersion,
        selectedAgent,
    ]);

    // Reset effort when model changes
    React.useEffect(() => {
        if (effortLevels.length === 0) {
            setEffortIndex(0);
            return;
        }
        setEffortIndex(findPreferredModeIndex(effortLevels, [
            draft.effortLevel,
            effectiveEffortDefault,
        ]));
    }, [draft.effortLevel, effectiveEffortDefault, currentModelKey, effortLevels]);

    // The reference keeps the context controls visible while the keyboard is
    // open. Preserve that on mobile and let users collapse them explicitly.
    const isDesktop = Platform.OS === 'web' || isRunningOnMac();


    const cancelPendingPickerOpen = React.useCallback(() => {
        cancelPendingPickerOpenState({
            pendingPickerRef,
            subscriptionRef: pickerKeyboardSubscriptionRef,
            timerRef: pickerOpenTimerRef,
        });
    }, []);

    const closePicker = React.useCallback(() => {
        cancelPendingPickerOpen();
        setActivePicker(null);
    }, [cancelPendingPickerOpen]);

    const toggleConfig = React.useCallback(() => {
        LayoutAnimation.configureNext(LayoutAnimation.Presets.easeInEaseOut);
        closePicker();
        setIsConfigExpanded(v => !v);
    }, [closePicker]);

    React.useEffect(() => cancelPendingPickerOpen, [cancelPendingPickerOpen]);

    React.useEffect(() => {
        setNativePickerMeasuredHeight(null);
    }, [activePicker, composerSettingsPage]);

    const togglePicker = React.useCallback((type: PickerType) => {
        const action = resolvePickerToggleAction({
            activePicker,
            pendingPicker: pendingPickerRef.current,
            requestedPicker: type,
        });
        if (action === 'keep-pending') {
            return;
        }
        if (action === 'close-active') {
            closePicker();
            return;
        }

        closePicker();
        if (isDesktop || !Keyboard.isVisible()) {
            setActivePicker(type);
            return;
        }

        pendingPickerRef.current = type;
        const finishOpening = () => {
            const nextPicker = pendingPickerRef.current;
            cancelPendingPickerOpen();
            if (nextPicker) {
                setActivePicker(nextPicker);
            }
        };
        pickerKeyboardSubscriptionRef.current = Keyboard.addListener('keyboardDidHide', finishOpening);
        pickerOpenTimerRef.current = setTimeout(finishOpening, 420);
        composerInputRef.current?.blur();
        Keyboard.dismiss();
    }, [activePicker, cancelPendingPickerOpen, closePicker, isDesktop, isSelectedSharedMachine]);

    const isOffline = selectedMachine ? !isMachineOnline(selectedMachine) : false;
    const agent = availableAgents.find(a => a.key === selectedAgent)
        ?? ALL_AGENTS.find((candidate) => candidate.key === selectedAgent)
        ?? ALL_AGENTS[0];
    // A Rig machine can publish an empty catalog, so every current pick is
    // nullable — the composer hides the picker instead of rendering a pick.
    const currentPermission = creationPermission(permissionModes) ?? resolveSelectedOption(permissionModes, permissionIndex);
    const rawDesiredEffort = draft.effortLevel ?? effectiveEffortDefault;
    const policySafeDesiredEffort = isEffortAllowedByPolicy(rawDesiredEffort, memberPolicy, selectedAgent, currentModel ?? currentModelKey)
        ? rawDesiredEffort
        : null;
    const currentEffort = preserveCodexEffortSelection(selectedAgent, policySafeDesiredEffort, resolveSelectedOption(effortLevels, effortIndex));
    const permissionStyle = resolvePermissionStyle(currentPermission);
    const creationPermissionScale = React.useMemo(
        () => permissionScale(selectedAgent, permissionModes),
        [selectedAgent, permissionModes],
    );
    const creationPermissionScaleIndex = creationPermissionScale
        ? permissionScaleIndex(creationPermissionScale, currentPermission?.key)
        : -1;
    const creationFastSupported = React.useMemo(
        () => !rigCreation && isFastModeAllowedByPolicy(memberPolicy) && supportsModelFastMode(
            selectedAgent,
            currentModelKey,
            machineModelMetadata(selectedChoice?.lmcMachine?.metadata),
        ),
        [rigCreation, selectedAgent, currentModelKey, selectedChoice, memberPolicy],
    );
    const creationFastActive = Boolean(draft.fastMode) && creationFastSupported;
    const selectPermissionByKey = React.useCallback((modeKey: string) => {
        const next = permissionModes.findIndex((mode) => mode.key === modeKey);
        if (next >= 0) {
            setPermissionIndex(next);
            draft.setPermissionMode(permissionModes[next]?.key ?? 'default');
        }
    }, [draft.setPermissionMode, permissionModes]);
    const composerSettingsItems = React.useMemo(() => {
        const items: Array<{
            key: ComposerSettingPickerType;
            label: string;
            value: string;
            icon: keyof typeof Ionicons.glyphMap;
        }> = [];

        if (showPermission && currentPermission) {
            items.push({
                key: 'permission',
                label: selectedAgent === 'codex'
                    ? t('agentInput.codexPermissionMode.title')
                    : t('agentInput.permissionMode.title'),
                value: currentPermission.name,
                icon: permissionStyle?.icon ?? 'shield-outline',
            });
        }
        if (showModel && currentModel) {
            items.push({
                key: 'model',
                label: t('agentInput.model.title'),
                value: currentModel.name,
                icon: 'cube-outline',
            });
        }
        if (showEffort && currentEffort) {
            items.push({
                key: 'effort',
                label: t('agentInput.effort.title'),
                value: currentEffort.name,
                icon: 'speedometer-outline',
            });
        }

        return items;
    }, [currentEffort, currentModel, currentPermission, permissionStyle?.icon, selectedAgent, showEffort, showModel, showPermission]);

    // Display values
    const machineName = selectedChoice?.name ?? 'Select machine';
    const selectedMachineKey = selectedChoice?.id ?? selectedMachineId;

    // Picker data derived from active picker type
    const pickerData = React.useMemo(() => {
        switch (activePicker) {
            case 'machine':
                return { title: t('localFeatures.machines'), items: machineItems, selectedKey: selectedMachineKey, searchPlaceholder: t('localFeatures.searchMachine') };
            case 'agent':
                return { title: t('localFeatures.agents'), items: getAgentPickerItems(availableAgents), selectedKey: selectedAgent, searchPlaceholder: t('localFeatures.searchAgent') };
            case 'model':
                return { title: t('localFeatures.model'), items: getModePickerItems(modelModes), selectedKey: currentModelKey, searchPlaceholder: t('localFeatures.searchModel') };
            case 'effort':
                return { title: t('localFeatures.effort'), items: getModePickerItems(effortLevels), selectedKey: currentEffort?.key ?? null, searchPlaceholder: t('localFeatures.searchEffort') };
            case 'permission':
                return { title: t('localFeatures.permission'), items: getModePickerItems(permissionModes), selectedKey: currentPermission?.key ?? null, searchPlaceholder: t('localFeatures.searchPermission') };
            default:
                return null;
        }
    }, [
        activePicker,
        availableAgents,
        currentEffort?.key,
        currentModelKey,
        currentPermission?.key,
        effortLevels,
        machineItems,
        selectedMachineKey,
        modelModes,
        permissionModes,
        selectedAgent,
        selectedMachineId,
    ]);

    const composerSettingsPickerData = React.useMemo(() => {
        switch (composerSettingsPage) {
            case 'model':
                return {
                    title: t('agentInput.model.title'),
                    items: getModePickerItems(modelModes),
                    selectedKey: currentModelKey,
                };
            case 'effort':
                return {
                    title: t('agentInput.effort.title'),
                    items: getModePickerItems(effortLevels),
                    selectedKey: currentEffort?.key ?? null,
                };
            case 'permission':
                return {
                    title: selectedAgent === 'codex'
                        ? t('agentInput.codexPermissionMode.title')
                        : t('agentInput.permissionMode.title'),
                    items: getModePickerItems(permissionModes),
                    selectedKey: currentPermission?.key ?? null,
                };
            default:
                return null;
        }
    }, [composerSettingsPage, currentEffort?.key, currentModelKey, currentPermission?.key, effortLevels, modelModes, permissionModes, selectedAgent]);

    const handlePickerSelect = React.useCallback((key: string) => {
        switch (activePicker) {
            case 'machine':
                setSelectedMachineId(key);
                break;
            case 'agent':
                if (availableAgents.some((candidate) => candidate.key === key)) {
                    setSelectedAgent(key as NewSessionAgentType);
                    if (key === 'agy') draft.setEffortLevel(agentDefaultOverrides?.agy?.effortLevel ?? null);
                }
                break;
            case 'model': {
                const next = modelModes.findIndex((mode) => mode.key === key);
                if (next >= 0) {
                    setModelIndex(next);
                    draft.setModelMode(modelModes[next]?.key ?? 'default');
                    if (selectedAgent === 'agy' || (!rigCreation && getEffortLevelsForModel(selectedAgent, key, machineModelMetadata(selectedChoice?.lmcMachine?.metadata), t).length === 0)) draft.setEffortLevel(null);
                }
                break;
            }
            case 'effort': {
                const next = effortLevels.findIndex((level) => level.key === key);
                if (next >= 0) {
                    setEffortIndex(next);
                    draft.setEffortLevel(effortLevels[next]?.key ?? key);
                }
                break;
            }
            case 'permission': {
                const next = permissionModes.findIndex((mode) => mode.key === key);
                if (next >= 0) {
                    setPermissionIndex(next);
                    draft.setPermissionMode(permissionModes[next]?.key ?? 'default');
                }
                break;
            }
        }
        closePicker();
    }, [
        activePicker,
        availableAgents,
        closePicker,
        draft.setEffortLevel,
        draft.setModelMode,
        draft.setPermissionMode,
        effortLevels,
        rigCreation,
        selectedAgent,
        selectedChoice,
        modelModes,
        permissionModes,
        setSelectedAgent,
        setSelectedMachineId,
        setWorktreeKey,
    ]);

    const handleComposerSettingsPickerSelect = React.useCallback((key: string) => {
        switch (composerSettingsPage) {
            case 'model': {
                const next = modelModes.findIndex((mode) => mode.key === key);
                if (next >= 0) {
                    setModelIndex(next);
                    draft.setModelMode(modelModes[next]?.key ?? 'default');
                    if (selectedAgent === 'agy' || (!rigCreation && getEffortLevelsForModel(selectedAgent, key, machineModelMetadata(selectedChoice?.lmcMachine?.metadata), t).length === 0)) draft.setEffortLevel(null);
                }
                break;
            }
            case 'effort': {
                const next = effortLevels.findIndex((level) => level.key === key);
                if (next >= 0) {
                    setEffortIndex(next);
                    draft.setEffortLevel(effortLevels[next]?.key ?? key);
                }
                break;
            }
            case 'permission': {
                const next = permissionModes.findIndex((mode) => mode.key === key);
                if (next >= 0) {
                    setPermissionIndex(next);
                    draft.setPermissionMode(permissionModes[next]?.key ?? 'default');
                }
                break;
            }
        }
        setNativePickerMeasuredHeight(null);
        setComposerSettingsPage(null);
    }, [rigCreation, selectedAgent, selectedChoice, composerSettingsPage, draft.setEffortLevel, draft.setModelMode, draft.setPermissionMode, effortLevels, modelModes, permissionModes]);

    // Spawn session handler
    const handleSend = React.useCallback(async (
        approvedNewDirectoryCreation: boolean = false,
    ) => {
        const choice = findMachineChoice(collectMachineChoices(allMachines), selectedMachineId);
        if (!choice) {
            Modal.alert(t('common.error'), getV21036Copy().errors.selectDevice);
            return;
        }
        // Resolve again at the moment of use: the draft can outlive a daemon restart, a machine
        // pairing update, or a change in the CLI catalog.
        const agentType = resolveChoiceAgent(choice, selectedAgent);
        if (agentType === 'agy' && !supportsAntigravityProtocol(choice.lmcMachine?.metadata?.happyCliVersion)) {
            Modal.alert(t('common.error'), ANTIGRAVITY_UPGRADE_MESSAGE);
            return;
        }
        try {
            assertModelEffort(agentType, currentModelKey, currentEffort?.key, selectedChoice?.lmcMachine?.metadata?.modelCatalogs);
        } catch (error) {
            if (error instanceof UnsupportedCodexEffortError) {
                Modal.alert(t('common.error'), error.localizedMessage(t));
                return;
            }
            throw error;
        }
        const machine = resolveAgentMachine(choice, agentType);
        if (!machine) {
            Modal.alert(
                t('common.error'),
                agentType === 'rig'
                    ? getV21036Copy().errors.agentNotRunning
                    : getV21036Copy().errors.cliNotConnected,
            );
            return;
        }
        const isClusterTarget = machine.id === CLUSTER_AUTO_MACHINE_ID;
        if (!isMachineOnline(machine)) {
            Modal.alert(t('common.error'), isClusterTarget ? clusterCopy.offlineTitle : getV21036Copy().errors.deviceOffline);
            return;
        }
        const spawnRigCreation = agentType === 'rig'
            ? getRigMachineSessionCreation(machine.metadata)
            : null;
        if (agentType === 'rig' && !spawnRigCreation) {
            Modal.alert(t('common.error'), getV21036Copy().errors.cannotStartAgent);
            return;
        }
        const agentSupportsWorktree = spawnRigCreation?.supportsWorktrees
            ?? (agentType === 'rig' ? false : getSupportsWorktree(agentType));
        const requestedWorktree = '__none__' as string;
        let happyAgentTarget: ReturnType<typeof resolveHappyAgentSpawnTarget>;
        try {
            happyAgentTarget = spawnRigCreation
                ? resolveHappyAgentSpawnTarget({
                    projectId: selectedProjectId,
                    workspaceSelection: requestedWorktree,
                    workspaces: agentWorkspaces,
                })
                : null;
        } catch (error) {
            Modal.alert(
                t('common.error'),
                error instanceof Error ? error.message : getV21036Copy().errors.workspaceUnavailable,
            );
            return;
        }
        const creationMachine = happyAgentTarget
            ? null
            : resolveWorktreeCreationMachine(
                choice,
                agentType,
                agentSupportsWorktree,
            );
        const canCreateSelectedWorktree = happyAgentTarget?.kind === 'newWorkspace'
            || creationMachine !== null;
        const worktreeSelection = !canCreateSelectedWorktree && requestedWorktree === '__new__'
            ? '__none__'
            : requestedWorktree;

        const isSharedTarget = !ownMachineIds.has(machine.id) && sharedMachineIds.has(machine.id);
        const targetMachineDisplayName = machine.metadata?.displayName
            || machine.metadata?.host
            || sharedMachineById.get(machine.id)?.name
            || undefined;

        // The server picks a cluster node with free slots, so there is nothing to preflight.
        if (!spawnRigCreation && !isClusterTarget) {
            const liveSessions = Object.values(storage.getState().sessions);
            const preflightConcurrency = evaluateMachineConcurrency({
                machineId: machine.id,
                sessions: liveSessions,
                isSharedMachine: isSharedTarget,
                machineMetadata: isSharedTarget ? null : (machine.metadata ?? null),
                sharedMachine: isSharedTarget ? (sharedMachineById.get(machine.id) ?? null) : null,
            });
            if (preflightConcurrency.atLimit) {
                openConcurrencyLimitDialog({
                    machineId: machine.id,
                    machineName: targetMachineDisplayName,
                    isSharedMachine: isSharedTarget,
                    actionKind: 'create',
                    onContinue: () => { void handleSend(approvedNewDirectoryCreation); },
                });
                return;
            }
        }

        setIsSpawning(true);
        try {
            const pathToUse = creationPath(machine.metadata?.defaultWorkspaceDir, machine.metadata?.homeDir);
            const autoApproveDefaultDir = approvedNewDirectoryCreation || Boolean(machine.metadata?.defaultWorkspaceDir);
            const absolutePath = resolveAbsolutePath(pathToUse, machine.metadata?.homeDir);
            const permissionKey = currentPermission?.key ?? null;
            // Same key for every retry of this request (directory approval,
            // pending polling, or the user pressing Start again) so Rig dedupes
            // instead of spawning a second session. Built from what the user
            // picked, not from the resolved worktree path, so retrying a "new
            // worktree" spawn still lands on the session Rig already created.
            const clientRequestId = resolveSpawnRequestId(buildSpawnRequestSignature({
                machineId: machine.id,
                agent: agentType,
                directory: pathToUse,
                worktree: worktreeSelection,
                modelKey: currentModelKey,
                permissionMode: permissionKey,
                effort: currentEffort?.key ?? null,
            }));

            // Handle worktree selection
            let spawnDirectory = absolutePath;
            if (worktreeSelection === '__new__' && !happyAgentTarget) {
                if (!creationMachine) {
                    Modal.alert(t('common.error'), picksWorkspaces
                        ? getV21036Copy().errors.cannotCreateWorkspace
                        : getV21036Copy().errors.cannotCreateWorktree);
                    return;
                }
                const worktreeResult = await createWorktree(creationMachine.id, absolutePath);
                if (!worktreeResult.success) {
                    Modal.alert(t('common.error'), worktreeResult.error || getV21036Copy().errors.worktreeFailed);
                    return;
                }
                spawnDirectory = worktreeResult.worktreePath;
            } else if (worktreeSelection !== '__none__' && worktreeSelection !== '__new__') {
                // Existing worktree — use its path directly
                spawnDirectory = worktreeSelection;
            }

            let result: Awaited<ReturnType<typeof machineSpawnNewSession>>;
            if (isClusterTarget) {
                if (
                    (agentType !== 'claude' && agentType !== 'codex' && agentType !== 'agy')
                    || !clusterEngines(clusterSummary).includes(agentType)
                ) {
                    Modal.alert(t('common.error'), t('lmc.sharing.cliForbidden'));
                    return;
                }
                const created = await createClusterSession({
                    requestId: clientRequestId,
                    engine: agentType,
                    project: 'default',
                    modelMode: currentModelKey !== 'default' ? currentModelKey : undefined,
                    effortLevel: currentEffort?.key,
                    permissionMode: permissionKey && (agentType === 'codex' || permissionKey !== 'default') ? permissionKey : undefined,
                    ...(creationFastActive ? { fastMode: true } : {}),
                });
                result = { type: 'success', sessionId: created.sessionId };
            } else if (isSharedTarget) {
                if (agentType !== 'claude' && agentType !== 'codex' && agentType !== 'agy') {
                    Modal.alert(t('common.error'), t('lmc.sharing.cliForbidden'));
                    return;
                }
                const sharedEngine: 'claude' | 'codex' | 'agy' = agentType;
                const targetShared = sharedMachineById.get(machine.id);
                if (Array.isArray(targetShared?.allowedEngines) && !targetShared.allowedEngines.includes(sharedEngine)) {
                    Modal.alert(t('common.error'), t('lmc.sharing.cliForbidden'));
                    return;
                }
                const created = await createSharedDeviceSession(machine.id, {
                    requestId: clientRequestId,
                    engine: sharedEngine,
                    project: 'default',
                    modelMode: currentModelKey !== 'default' ? currentModelKey : undefined,
                    effortLevel: currentEffort?.key,
                    permissionMode: permissionKey && (sharedEngine === 'codex' || permissionKey !== 'default') ? permissionKey : undefined,
                    ...(creationFastActive ? { fastMode: true } : {}),
                });
                result = { type: 'success', sessionId: created.sessionId };
            } else {
                const spawnOptions = spawnRigCreation
                    ? {
                        machineId: machine.id,
                        ...buildRigSpawnConfiguration(machine.metadata, {
                            directory: spawnDirectory,
                            clientRequestId,
                            approvedNewDirectoryCreation: autoApproveDefaultDir,
                            modelKey: currentModelKey,
                            permissionMode: permissionKey,
                            effort: currentEffort?.key,
                        }),
                        ...(happyAgentTarget ? { happyAgentTarget } : {}),
                    }
                    : {
                        machineId: machine.id,
                        directory: spawnDirectory,
                        approvedNewDirectoryCreation: autoApproveDefaultDir,
                        agent: agentType,
                        // For codex, 'default' is a concrete ask-first mode (the codex
                        // launch default is yolo) — it must be forwarded. For other
                        // agents 'default' is the ambient no-override value.
                        permissionMode: permissionKey && (agentType === 'codex' || permissionKey !== 'default')
                            ? permissionKey
                            : undefined,
                        modelMode: currentModelKey !== 'default' ? currentModelKey : undefined,
                        effortLevel: currentEffort?.key,
                        ...(creationFastActive ? { fastMode: true } : {}),
                    };
                result = await machineSpawnNewSession(spawnOptions);
                let pendingResults = 0;
                while (result.type === 'pending' && pendingResults < MAX_RIG_PENDING_RESULTS) {
                    pendingResults += 1;
                    await delay(resolveRigPendingRetryDelayMs(
                        result.retryAfterMs,
                        spawnRigCreation?.pendingRetryAfterMs,
                    ));
                    if (!isMountedRef.current) return;
                    result = await machineSpawnNewSession(spawnOptions);
                }
            }
            if (!isMountedRef.current) return;

            switch (result.type) {
                case 'success':
                    // The idempotency key did its job; the next Start is a new session.
                    completeSpawnRequest();
                    // Opened from a manual category's "+": the session lands in that category.
                    if (pendingManualProjectIdRef.current) {
                        assignSessionToPinnedProject(result.sessionId, pendingManualProjectIdRef.current);
                        pendingManualProjectIdRef.current = null;
                    }
                    await sync.refreshSessions();

                    const currentEffortKey = currentEffort?.key ?? null;
                    // Pin the actual launch selection to this session. A
                    // later settings/default change must not silently rewrite
                    // an existing session's permission, model, or effort.
                    if (!spawnRigCreation) {
                        sessionSetAgentModes(result.sessionId, {
                            permissionMode: permissionKey,
                            modelMode: currentModelKey,
                            effortLevel: currentEffortKey,
                            ...(creationFastActive ? { fastMode: true } : {}),
                        });
                    }

                    // Pull live prompt and clear it. We read via getState() so this
                    // callback doesn't have to subscribe to `input` (which would
                    // re-render the screen on every keystroke).
                    const draftState = useNewSessionDraft.getState();
                    const trimmedPrompt = draftState.input.trim();
                    const attachments = draftState.attachments;
                    draftState.setInput('');
                    draftState.setAttachments([]);
                    clearImages();

                    // Link the chosen personal PC folder before the first turn, so the agent starts in it.
                    const boundFolder = boundLanWorkspaceRef.current;
                    if (boundFolder) {
                        const createdSessionId = result.sessionId;
                        const linked = await setSessionBoundLanWorkspaceWhenReady(createdSessionId, boundFolder, 8_000);
                        if (!linked) void setSessionBoundLanWorkspaceWhenReady(createdSessionId, boundFolder);
                    }

                    // Send initial message if provided
                    if (trimmedPrompt || attachments.length > 0) {
                        if (attachments.length) setUploadSessionId(result.sessionId);
                        await sync.sendMessage(result.sessionId, trimmedPrompt, { source: 'new_session', attachments });
                    }

                    router.back();
                    navigateToSession(result.sessionId);
                    break;
                case 'requestToApproveDirectoryCreation': {
                    const approved = await Modal.confirm(
                        getV21036Copy().errors.createDirectoryTitle,
                        getV21036Copy().errors.createDirectoryBody(result.directory),
                        { cancelText: t('common.cancel'), confirmText: t('common.create') },
                    );
                    if (approved) {
                        // The request is unchanged, so the retry resolves to the
                        // same clientRequestId.
                        await handleSend(true);
                    }
                    break;
                }
                case 'error': {
                    const limitHit = parseConcurrencyLimitError(result.errorMessage, result.errorCode, result.rawErrorMessage, result.concurrency);
                    if (limitHit) {
                        openConcurrencyLimitDialog({
                            machineId: machine.id,
                            machineName: targetMachineDisplayName,
                            isSharedMachine: isSharedTarget,
                            limitError: limitHit,
                            actionKind: 'create',
                            onContinue: () => { void handleSend(approvedNewDirectoryCreation); },
                        });
                    } else {
                        Modal.alert(t('common.error'), result.errorMessage);
                    }
                    break;
                }
                case 'pending':
                    Modal.alert(
                        t('common.error'),
                        getV21036Copy().errors.createdSyncing,
                    );
                    break;
            }
        } catch (error) {
            const errorMessage = error instanceof Error
                ? error.message
                : getV21036Copy().errors.startFailed;
            const errorCode = (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string')
                ? (error as { code: string }).code
                : undefined;
            const rawError = (error && typeof error === 'object' && 'rawError' in error && typeof (error as { rawError?: unknown }).rawError === 'string')
                ? (error as { rawError: string }).rawError
                : undefined;
            const structuredConcurrency = (error && typeof error === 'object' && 'concurrency' in error && (error as { concurrency?: unknown }).concurrency && typeof (error as { concurrency?: unknown }).concurrency === 'object')
                ? (error as { concurrency: { scope?: 'account' | 'owner' | 'machine'; current?: number; limit?: number } }).concurrency
                : undefined;
            const limitHit = parseConcurrencyLimitError(errorMessage, errorCode, rawError, structuredConcurrency);
            // The limit dialog manages one device; a cluster refusal is only reported.
            if (limitHit && !isClusterTarget) {
                openConcurrencyLimitDialog({
                    machineId: machine.id,
                    machineName: targetMachineDisplayName,
                    isSharedMachine: isSharedTarget,
                    limitError: limitHit,
                    actionKind: 'create',
                    onContinue: () => { void handleSend(approvedNewDirectoryCreation); },
                });
            } else {
                Modal.alert(t('common.error'), errorMessage);
            }
        } finally {
            if (isMountedRef.current) {
                setUploadSessionId(undefined);
                setIsSpawning(false);
            }
        }
    }, [agentWorkspaces, clearImages, allMachines, ownMachineIds, sharedMachineById, sharedMachineIds, selectedChoice, canPickWorktree, creationFastActive, currentEffort?.key, currentModelKey, currentPermission?.key, effectiveAgentDefaults.effortLevel, effectiveAgentDefaults.modelMode, effectiveAgentDefaults.permissionMode, navigateToSession, picksWorkspaces, router, selectedAgent, selectedMachineId, selectedPath, selectedProjectId, worktreeKey, clusterSummary, clusterCopy]);

    const canSend = selectedMachineId && selectedMachine && isMachineOnline(selectedMachine) && !isSpawning
        && (!isClusterSelected || availableAgents.length > 0)
        && !allEnginesWorkerOnly;
    React.useEffect(() => {
        if (
            autoSubmit !== '1'
            || autoSubmitStartedRef.current
            || !canSend
            || (
                !useNewSessionDraft.getState().input.trim()
                && useNewSessionDraft.getState().attachments.length === 0
            )
        ) {
            return;
        }
        const timeout = setTimeout(() => {
            if (autoSubmitStartedRef.current) return;
            autoSubmitStartedRef.current = true;
            void handleSend();
        }, 180);
        return () => clearTimeout(timeout);
    }, [autoSubmit, canSend, handleSend]);

    const sidebarLayout = getNewSessionSidebarLayout({
        platform: Platform.OS,
        isMac: isRunningOnMac(),
        fileDiffsSidebarEnabled,
        zenMode,
        windowWidth,
    });
    const isNativeMobile = !isDesktop;
    React.useLayoutEffect(() => {
        navigation.setOptions({ headerShown: !sidebarLayout.showSidebar && !isNativeMobile });
        return () => navigation.setOptions({ headerShown: true });
    }, [isNativeMobile, navigation, sidebarLayout.showSidebar]);

    // Handle Enter / Ctrl+Enter / Cmd+Enter to send on web with anti-repeat & cooldown
    const handleKeyPress = React.useCallback((event: KeyPressEvent): boolean => {
        if (Platform.OS === 'web' && event.key === 'Enter' && !event.shiftKey) {
            const wantsSend = agentInputEnterToSend
                ? true
                : Boolean(event.ctrlKey || event.metaKey);
            if (wantsSend) {
                if (event.repeat) return true;
                const now = Date.now();
                if (now - lastEnterSendAtRef.current < 450) return true;
                if (canSend) {
                    lastEnterSendAtRef.current = now;
                    handleSend();
                    return true;
                }
            }
        }
        return false;
    }, [agentInputEnterToSend, canSend, handleSend]);

    // Auto-focus the text input when the composer mounts
    React.useEffect(() => {
        if (isNativeMobile) {
            return;
        }
        const timeout = setTimeout(() => {
            composerInputRef.current?.focus();
        }, 100);
        return () => clearTimeout(timeout);
    }, [isNativeMobile]);

    const renderActivePickerPopover = React.useCallback((type: PickerType) => {
        if (Platform.OS !== 'web' || activePicker !== type) {
            return null;
        }

        const renderPermissionSliderPopover = (withBack?: () => void) => (
            creationPermissionScale && creationPermissionScaleIndex >= 0 ? (
                <View style={{ paddingHorizontal: 10, paddingVertical: 10 }}>
                    {withBack && (
                        <Pressable
                            accessibilityRole="button"
                            onPress={withBack}
                            style={({ pressed }) => [
                                { flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 6, paddingVertical: 6, borderRadius: 8 },
                                pressed && { backgroundColor: theme.colors.surfacePressed },
                            ]}
                        >
                            <Ionicons name="chevron-back" size={15} color={theme.colors.textSecondary} />
                            <Text style={{ fontSize: 13, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                {t('settings.title')}
                            </Text>
                        </Pressable>
                    )}
                    <StopSlider
                        title={t('agentInput.permissionMode.panelTitle')}
                        valueLabel={currentPermission?.name ?? ''}
                        description={currentPermission?.description}
                        stepLabels={creationPermissionScale.map((mode) => getPermissionModeShortLabel(mode) ?? mode.name)}
                        tone="permission"
                        cautionAtEnd={isFullAutonomyPermissionKey(creationPermissionScale[creationPermissionScale.length - 1]?.key)}
                        count={creationPermissionScale.length}
                        index={creationPermissionScaleIndex}
                        onChange={(idx) => {
                            const picked = creationPermissionScale[idx];
                            if (!picked) return;
                            hapticsLight();
                            selectPermissionByKey(picked.key);
                        }}
                    />
                </View>
            ) : null
        );

        const content = type === 'settings' ? (
            composerSettingsPage === 'permission' && creationPermissionScale && creationPermissionScaleIndex >= 0 ? (
                renderPermissionSliderPopover(() => setComposerSettingsPage(null))
            ) : composerSettingsPage && composerSettingsPickerData ? (
                <ComposerSettingsPickerContent
                    {...composerSettingsPickerData}
                    onBack={() => setComposerSettingsPage(null)}
                    onSelect={handleComposerSettingsPickerSelect}
                />
            ) : (
                <ComposerSettingsContent
                    items={composerSettingsItems}
                    onSelect={(page) => setComposerSettingsPage(page)}
                />
            )
        ) : type === 'permission' && creationPermissionScale && creationPermissionScaleIndex >= 0 ? (
            renderPermissionSliderPopover()
        ) : pickerData ? (
            <PickerContent
                {...pickerData}
                onSelect={handlePickerSelect}
            />
        ) : null;

        return (
            <View style={[styles.popover, { backgroundColor: theme.colors.surface, height: '100%', maxHeight: '100%', flexShrink: 1 }, lmcElevation(theme, 3)]}>
                {content}
            </View>
        );
    }, [
        activePicker,
        composerSettingsItems,
        composerSettingsPage,
        composerSettingsPickerData,
        creationPermissionScale,
        creationPermissionScaleIndex,
        currentPermission?.description,
        currentPermission?.name,
        handleComposerSettingsPickerSelect,
        handlePickerSelect,
        pickerData,
        selectPermissionByKey,
        theme,
    ]);

    const nativePickerContent = activePicker === 'settings' ? (
        composerSettingsPage && composerSettingsPickerData ? (
            <ComposerSettingsPickerContent
                {...composerSettingsPickerData}
                onBack={() => {
                    setNativePickerMeasuredHeight(null);
                    setComposerSettingsPage(null);
                }}
                onSelect={handleComposerSettingsPickerSelect}
            />
        ) : (
            <ComposerSettingsContent
                items={composerSettingsItems}
                onSelect={(page) => {
                    setNativePickerMeasuredHeight(null);
                    setComposerSettingsPage(page);
                }}
            />
        )
    ) : pickerData ? (
        <PickerContent
            {...pickerData}
            onSelect={handlePickerSelect}
            embedded
        />
    ) : null;

    const nativeComposerPickerEstimatedHeight = React.useMemo(() => {
        if (activePicker === 'settings' && composerSettingsPage && composerSettingsPickerData) {
            const optionCount = composerSettingsPickerData.items.length;
            return Math.min(
                NATIVE_PICKER_ESTIMATED_HEIGHT,
                66 + optionCount * 40,
            );
        }
        if (activePicker === 'settings') {
            return Math.min(
                NATIVE_PICKER_ESTIMATED_HEIGHT,
                48 + composerSettingsItems.length * 46,
            );
        }
        if (
            activePicker === 'agent'
            || activePicker === 'model'
            || activePicker === 'effort'
            || activePicker === 'permission'
        ) {
            const optionCount = pickerData?.items.length ?? 0;
            const searchHeight = optionCount > 4 ? 44 : 0;
            return Math.min(
                NATIVE_PICKER_ESTIMATED_HEIGHT,
                24 + optionCount * 40 + searchHeight,
            );
        }
        return NATIVE_PICKER_ESTIMATED_HEIGHT;
    }, [activePicker, composerSettingsItems.length, composerSettingsPage, composerSettingsPickerData, pickerData]);

    const nativePickerTop = React.useMemo(() => {
        if (!activePicker) {
            return 0;
        }
        const headerBottom = safeArea.top + MOBILE_GLASS_HEADER_HEIGHT;
        const composerTop = windowHeight - safeArea.bottom - mobileComposerHeight;
        if (
            activePicker === 'settings'
            || activePicker === 'agent'
            || activePicker === 'model'
            || activePicker === 'effort'
            || activePicker === 'permission'
        ) {
            const pickerHeight = nativePickerMeasuredHeight ?? nativeComposerPickerEstimatedHeight;
            return Math.max(headerBottom + 12, composerTop - pickerHeight - 10);
        }
        if (mobileConfigHeight > 0) {
            const pickerHeight = nativePickerMeasuredHeight ?? NATIVE_PICKER_ESTIMATED_HEIGHT;
            const configTop = composerTop - 12 - mobileConfigHeight;
            const rowTop = configTop + NATIVE_PICKER_TOP[activePicker] - 48;
            return Math.max(headerBottom + 12, rowTop - pickerHeight - 8);
        }
        const anchorY = headerBottom + 20 + NATIVE_PICKER_TOP[activePicker];
        const belowTop = anchorY + 8;
        if (belowTop + NATIVE_PICKER_ESTIMATED_HEIGHT <= composerTop - 12) {
            return belowTop;
        }
        return Math.max(
            headerBottom + 12,
            anchorY - NATIVE_PICKER_ESTIMATED_HEIGHT - 8,
        );
    }, [activePicker, mobileComposerHeight, mobileConfigHeight, nativeComposerPickerEstimatedHeight, nativePickerMeasuredHeight, safeArea.bottom, safeArea.top, windowHeight]);

    const renderTargetPill = (options: {
        key: PickerType;
        label: string;
        icon: React.ReactNode;
        disabled?: boolean;
        locked?: boolean;
    }) => (
        <BubblePressable
            key={options.key}
            scaleFeedback={false}
            disabled={options.disabled || options.locked}
            onPress={() => togglePicker(options.key)}
            style={(p) => [
                styles.targetPill,
                activePicker === options.key && styles.targetPillActive,
                p.pressed && styles.configRowPressed,
                options.disabled && { opacity: 0.4 },
            ]}
            accessibilityRole="button"
        >
            {options.icon}
            <Text style={styles.targetPillText} numberOfLines={1}>{options.label}</Text>
            {!options.locked && <Ionicons name="chevron-down" size={12} color={theme.colors.textSecondary} />}
        </BubblePressable>
    );

    const targetRow = (options: {
        key: PickerType;
        label: string;
        value: string;
        icon: React.ReactNode;
        disabled?: boolean;
    }) => (
        <BubblePressable
            key={options.key}
            scaleFeedback={false}
            disabled={options.disabled}
            onPress={() => {
                if (options.key === 'settings' && activePicker !== 'settings') setComposerSettingsPage(null);
                togglePicker(options.key);
            }}
            style={(p) => [
                styles.targetRow,
                activePicker === options.key && styles.targetRowActive,
                p.pressed && styles.configRowPressed,
                options.disabled && { opacity: 0.4 },
            ]}
            accessibilityRole="button"
        >
            {options.icon}
            <View style={{ flex: 1, minWidth: 0 }}>
                <Text style={styles.targetRowLabel}>{options.label}</Text>
                <Text style={styles.targetRowValue} numberOfLines={1}>{options.value}</Text>
            </View>
            {!options.disabled && <Ionicons name="chevron-down" size={15} color={theme.colors.groupped.chevron} />}
        </BubblePressable>
    );

    const composerAreaRef = React.useRef<View>(null);
    const pickerAnchors = React.useRef<Record<string, View | null>>({});

    // Stable order for the top device capsule: online machines first, then offline.
    const sortedMachineChoices = React.useMemo(() => {
        const rank = (choice: (typeof machineChoices)[number]) =>
            choice.id === CLUSTER_AUTO_MACHINE_ID ? -1 : choice.online ? 0 : 1;
        return [...machineChoices].sort((a, b) => rank(a) - rank(b));
    }, [machineChoices]);

    const engineTabLabel = React.useCallback((key: AgentKey, fallback: string) => {
        if (key === 'claude') return 'Claude';
        if (key === 'codex') return 'Codex';
        if (key === 'agy') return 'Antigravity';
        if (key === 'rig') return 'Happy';
        return fallback;
    }, []);

    const creationEngineTabs = React.useMemo(() => (
        availableAgents.map((candidate) => ({
            key: candidate.key,
            label: engineTabLabel(candidate.key, candidate.label),
            active: candidate.key === selectedAgent,
            onSelect: () => {
                setSelectedAgent(candidate.key);
                if (candidate.key === 'agy') {
                    draft.setEffortLevel(agentDefaultOverrides?.agy?.effortLevel ?? null);
                }
            },
        }))
    ), [agentDefaultOverrides?.agy?.effortLevel, availableAgents, draft.setEffortLevel, engineTabLabel, selectedAgent, setSelectedAgent]);

    const handleCreationModelChange = React.useCallback((model: ModelMode) => {
        const next = modelModes.findIndex((mode) => mode.key === model.key);
        if (next >= 0) {
            setModelIndex(next);
            draft.setModelMode(modelModes[next]?.key ?? 'default');
            if (
                selectedAgent === 'agy'
                || (!rigCreation && getEffortLevelsForModel(selectedAgent, model.key, machineModelMetadata(selectedChoice?.lmcMachine?.metadata), t).length === 0)
            ) {
                draft.setEffortLevel(null);
            }
        }
    }, [draft.setEffortLevel, draft.setModelMode, modelModes, rigCreation, selectedAgent, selectedChoice]);

    const handleCreationEffortChange = React.useCallback((level: EffortLevel) => {
        const next = effortLevels.findIndex((item) => item.key === level.key);
        if (next >= 0) {
            setEffortIndex(next);
            draft.setEffortLevel(effortLevels[next]?.key ?? level.key);
        }
    }, [draft.setEffortLevel, effortLevels]);

    const handleCreationPermissionChange = React.useCallback((mode: PermissionMode) => {
        selectPermissionByKey(mode.key);
    }, [selectPermissionByKey]);

    const canOpenModelPanel = !isOffline && (
        availableAgents.length > 1
        || showModel
        || creationFastSupported
        || effortLevels.length > 1
        || permissionModes.length > 0
    );

    const modelChipText = React.useMemo(() => {
        const parts: Array<string | null> = [
            currentModel && currentModel.key !== 'default' ? currentModel.name : agent.label,
            showEffort && currentEffort?.name ? currentEffort.name : null,
            showPermission && currentPermission ? (getPermissionModeShortLabel(currentPermission) ?? currentPermission.name) : null,
        ];
        return parts.filter(Boolean).join(' · ');
    }, [agent.label, currentEffort?.name, currentModel, currentPermission, showEffort, showPermission]);

    const modelChipIcon = React.useMemo(() => (
        <ProviderIcon kind={currentModel?.providerKind ?? selectedAgent} size={14} />
    ), [currentModel?.providerKind, selectedAgent]);

    const unifiedModelPanelNode = (
        <ComposerModelPanel
            flavor={selectedAgent}
            metadata={null}
            engineTabs={creationEngineTabs.length > 1 ? creationEngineTabs : undefined}
            modelMode={currentModel ?? null}
            availableModels={modelModes}
            onModelModeChange={showModel ? handleCreationModelChange : undefined}
            fastMode={creationFastActive}
            fastModeSupported={creationFastSupported}
            onFastModeChange={isFastModeAllowedByPolicy(memberPolicy) && (selectedAgent === 'claude' || selectedAgent === 'codex') ? (enabled) => draft.setFastMode(enabled) : undefined}
            effortLevel={currentEffort ?? null}
            availableEffortLevels={effortLevels}
            onEffortLevelChange={effortLevels.length > 1 ? handleCreationEffortChange : undefined}
            permissionMode={currentPermission ?? null}
            availableModes={permissionModes}
            onPermissionModeChange={permissionModes.length > 0 ? handleCreationPermissionChange : undefined}
            onClose={closePicker}
        />
    );

    // Top device capsule: single non-interactive badge when only one device is authorized,
    // animated sliding segmented capsule track when multiple devices are available.
    const handleSelectDevice = React.useCallback((machineId: string) => {
        hapticsLight();
        closePicker();
        setSelectedMachineId(machineId);
    }, [closePicker, setSelectedMachineId]);

    const deviceCapsuleOptions = React.useMemo(
        () => sortedMachineChoices.map((choice) => {
            const isSharedChoice = !ownMachineIds.has(choice.id) && sharedMachineIds.has(choice.id);
            return {
                id: choice.id,
                name: choice.id === CLUSTER_AUTO_MACHINE_ID ? clusterCopy.shortTitle : choice.name,
                online: choice.online,
                accessibilityLabel: `${choice.name}${isSharedChoice ? ` · ${t('lmc.sharing.sharedDevice')}` : ''}`,
            };
        }),
        [ownMachineIds, sharedMachineIds, sortedMachineChoices, clusterCopy],
    );

    const deviceCapsuleNode = React.useMemo(() => {
        if (deviceCapsuleOptions.length === 0) return null;
        return (
            <SlidingDeviceSegmentedControl
                options={deviceCapsuleOptions}
                selectedId={selectedMachineKey}
                onSelect={handleSelectDevice}
            />
        );
    }, [deviceCapsuleOptions, handleSelectDevice, selectedMachineKey]);

    const isSelectedMachineShared = Boolean(
        selectedMachine && !ownMachineIds.has(selectedMachine.id) && sharedMachineIds.has(selectedMachine.id),
    );
    const selectedMachineConcurrency = React.useMemo(() => {
        if (!selectedMachine || selectedAgent === 'rig' || selectedMachine.id === CLUSTER_AUTO_MACHINE_ID) return null;
        return evaluateMachineConcurrency({
            machineId: selectedMachine.id,
            sessions: allSessionsList,
            isSharedMachine: isSelectedMachineShared,
            machineMetadata: isSelectedMachineShared ? null : (selectedMachine.metadata ?? null),
            sharedMachine: isSelectedMachineShared ? (sharedMachineById.get(selectedMachine.id) ?? null) : null,
        });
    }, [allSessionsList, isSelectedMachineShared, selectedAgent, selectedMachine, sharedMachineById]);

    const concurrencyBannerNode = !isOffline && selectedMachine && selectedMachineConcurrency?.atLimit ? (
        <View style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            paddingHorizontal: 13,
            paddingVertical: 10,
            marginTop: 10,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: theme.dark ? 'rgba(251, 191, 36, 0.36)' : 'rgba(217, 119, 6, 0.28)',
            backgroundColor: theme.dark ? 'rgba(245, 158, 11, 0.14)' : 'rgba(217, 119, 6, 0.08)',
        }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flex: 1, minWidth: 0 }}>
                <Ionicons name="alert-circle-outline" size={16} color={theme.dark ? '#FBBF24' : '#D97706'} />
                <Text style={{ flex: 1, fontSize: 12.5, lineHeight: 18, color: theme.colors.text, ...Typography.default() }}>
                    {t('lmc.concurrency.bannerAtLimit', {
                        current: selectedMachineConcurrency.activeCount,
                        limit: selectedMachineConcurrency.limit,
                    })}
                </Text>
            </View>
            <Pressable
                accessibilityRole="button"
                onPress={() => openConcurrencyLimitDialog({
                    machineId: selectedMachine.id,
                    machineName: selectedMachine.metadata?.displayName || selectedMachine.metadata?.host || sharedMachineById.get(selectedMachine.id)?.name || undefined,
                    isSharedMachine: isSelectedMachineShared,
                    actionKind: 'create',
                })}
                style={({ pressed }) => ({
                    paddingHorizontal: 10,
                    paddingVertical: 6,
                    borderRadius: 8,
                    borderWidth: 1,
                    borderColor: theme.dark ? 'rgba(251, 191, 36, 0.45)' : 'rgba(217, 119, 6, 0.38)',
                    backgroundColor: theme.dark ? 'rgba(251, 191, 36, 0.16)' : 'rgba(217, 119, 6, 0.12)',
                    opacity: pressed ? 0.72 : 1,
                })}
            >
                <Text style={{ fontSize: 12, color: theme.dark ? '#FDE68A' : '#B45309', ...Typography.default('semiBold') }}>
                    {t('lmc.concurrency.openArchiveGuide')}
                </Text>
            </Pressable>
        </View>
    ) : null;

    const offlineTitle = isClusterSelected ? clusterCopy.offlineTitle : t('newSession.machineOffline');
    const offlineHint = isClusterSelected
        ? clusterCopy.offlineHint
        : `${t('machine.offlineHelp')}\n${t('newSession.switchMachinesHint')}`;

    // One notice for every layout: the device row, the collapsed row and the hero all show this node.
    const offlineNotice = isOffline ? <OfflineNotice title={offlineTitle} hint={offlineHint} /> : null;

    const configContent = (
        <>
            <View style={[
                styles.configBox,
                activePicker && styles.configBoxWithPopover,
                sidebarLayout.showSidebar && styles.sidebarConfigBox,
                isNativeMobile && styles.mobileConfigBox,
            ]}>
                {sidebarLayout.showSidebar || isConfigExpanded ? (
                    <>
                        <View style={styles.configRowWithToggle}>
                            <BubblePressable
                                scaleFeedback={false}
                                style={(p) => [
                                    styles.configRow,
                                    { flex: 1 },
                                    p.pressed && styles.configRowPressed,
                                ]}
                                onPress={() => togglePicker('machine')}
                            >
                                <Ionicons name="desktop-outline" size={15} color={theme.colors.textSecondary} />
                                <Text style={[styles.configLabel, styles.configValueText]} numberOfLines={1}>
                                    {machineName}
                                </Text>
                                <Ionicons name="chevron-down" size={13} color={theme.colors.textSecondary} />
                            </BubblePressable>
                            {!sidebarLayout.showSidebar && !isNativeMobile && (
                                <BubblePressable
                                    onPress={toggleConfig}
                                    hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                                    style={(p) => [{ borderRadius: 10 }, styles.collapseToggle, p.pressed && styles.configRowPressed]}
                                >
                                    <Ionicons name="chevron-up" size={16} color={theme.colors.textSecondary} />
                                </BubblePressable>
                            )}
                        </View>
                        {renderActivePickerPopover('machine')}

                        {offlineNotice}

                        <View style={{ opacity: isOffline ? 0.4 : 1 }} pointerEvents={isOffline ? 'none' : 'auto'}>
                            {!isNativeMobile && (
                                <>
                                    <View style={styles.configRow}>
                                        <BubblePressable
                                            scaleFeedback={false}
                                            onPress={() => togglePicker('agent')}
                                            style={(p) => [{ borderRadius: 8 }, styles.configInlineField, p.pressed && styles.configRowPressed]}
                                        >
                                            <RNImage
                                                source={agentIcons[agent.key]}
                                                style={[styles.agentIcon, { tintColor: theme.colors.textSecondary }]}
                                                resizeMode="contain"
                                            />
                                            <Text style={[styles.configLabel, styles.configInlineText]} numberOfLines={1}>
                                                {agent.label}
                                            </Text>
                                            <Ionicons name="chevron-down" size={12} color={theme.colors.textSecondary} />
                                        </BubblePressable>

                                        {showModel && (
                                            <>
                                                <Text style={[styles.configLabel, { color: theme.colors.textSecondary }]}>·</Text>
                                                <BubblePressable scaleFeedback={false} onPress={() => togglePicker('model')} style={(p) => [{ borderRadius: 8 }, styles.configInlineField, p.pressed && styles.configRowPressed]}>
                                                    <Text style={[styles.configLabel, styles.configInlineText, { color: theme.colors.textSecondary }]} numberOfLines={1}>
                                                        {currentModel?.name}
                                                    </Text>
                                                    <Ionicons name="chevron-down" size={12} color={theme.colors.textSecondary} />
                                                </BubblePressable>
                                            </>
                                        )}

                                        {showEffort && (
                                            <>
                                                <Text style={[styles.configLabel, { color: theme.colors.textSecondary }]}>·</Text>
                                                <BubblePressable scaleFeedback={false} onPress={() => togglePicker('effort')} style={(p) => [{ borderRadius: 8 }, styles.configInlineField, p.pressed && styles.configRowPressed]}>
                                                    <Text style={[styles.configLabel, styles.configInlineText, { color: theme.colors.textSecondary }]} numberOfLines={1}>
                                                        {currentEffort?.name}
                                                    </Text>
                                                    <Ionicons name="chevron-down" size={12} color={theme.colors.textSecondary} />
                                                </BubblePressable>
                                            </>
                                        )}
                                    </View>
                                    {renderActivePickerPopover('agent')}
                                    {renderActivePickerPopover('model')}
                                    {renderActivePickerPopover('effort')}

                                    {showPermission && creationPermissionScale && creationPermissionScaleIndex >= 0 ? (
                                        <View style={{ paddingHorizontal: 10, paddingVertical: 6 }}>
                                            <StopSlider
                                                compact
                                                leadingIcon={<Ionicons name={permissionStyle?.icon ?? 'shield-outline'} size={15} color={theme.colors.textSecondary} />}
                                                title={t('agentInput.permissionMode.panelTitle')}
                                                valueLabel={currentPermission?.name ?? ''}
                                                description={currentPermission?.description}
                                                stepLabels={creationPermissionScale.map((mode) => getPermissionModeShortLabel(mode) ?? mode.name)}
                                                tone="permission"
                                                cautionAtEnd={isFullAutonomyPermissionKey(creationPermissionScale[creationPermissionScale.length - 1]?.key)}
                                                count={creationPermissionScale.length}
                                                index={creationPermissionScaleIndex}
                                                onChange={(idx) => {
                                                    const picked = creationPermissionScale[idx];
                                                    if (!picked) return;
                                                    hapticsLight();
                                                    selectPermissionByKey(picked.key);
                                                }}
                                            />
                                        </View>
                                    ) : showPermission ? (
                                        <BubblePressable
                                            scaleFeedback={false}
                                            style={(p) => [styles.configRow, p.pressed && styles.configRowPressed]}
                                            onPress={() => togglePicker('permission')}
                                        >
                                            <Ionicons
                                                name={permissionStyle?.icon ?? 'shield-outline'}
                                                size={15}
                                                color={theme.colors.textSecondary}
                                            />
                                            <Text style={[styles.configLabel, styles.configValueText]} numberOfLines={1}>
                                                {currentPermission?.name}
                                            </Text>
                                            <Ionicons name="chevron-down" size={13} color={theme.colors.textSecondary} />
                                        </BubblePressable>
                                    ) : null}
                                    {renderActivePickerPopover('permission')}
                                </>
                            )}
                        </View>
                    </>
                ) : (
                    <>
                        <View style={styles.configRowWithToggle}>
                            <BubblePressable
                                scaleFeedback={false}
                                style={(p) => [styles.collapsedRow, { flex: 1 }, p.pressed && styles.configRowPressed]}
                                onPress={() => togglePicker('machine')}
                            >
                                <Ionicons
                                    name="desktop-outline"
                                    size={15}
                                    color={isOffline ? theme.colors.status.disconnected : theme.colors.textSecondary}
                                />
                                <Text style={[styles.configLabel, { flex: 1 }]} numberOfLines={1}>
                                    {machineName}
                                </Text>
                            </BubblePressable>
                            <BubblePressable
                                onPress={toggleConfig}
                                hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
                                style={(p) => [{ borderRadius: 10 }, styles.collapseToggle, p.pressed && styles.configRowPressed]}
                            >
                                <Ionicons name="chevron-down" size={16} color={theme.colors.textSecondary} />
                            </BubblePressable>
                        </View>

                        {/* The device is the named row above; repeating its icon here opened the same menu twice. */}
                        {!isNativeMobile && (
                            <View style={styles.collapsedIconsRow}>
                                <BubblePressable
                                    onPress={() => togglePicker('agent')}
                                    hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                                    style={(p) => [styles.collapsedIconButton, p.pressed && styles.configRowPressed]}
                                >
                                    <RNImage
                                        source={agentIcons[agent.key]}
                                        style={[styles.collapsedAgentIcon, { tintColor: theme.colors.textSecondary }]}
                                        resizeMode="contain"
                                    />
                                </BubblePressable>

                                {showPermission && (
                                    <BubblePressable
                                        onPress={() => togglePicker('permission')}
                                        hitSlop={{ top: 4, bottom: 4, left: 4, right: 4 }}
                                        style={(p) => [styles.collapsedIconButton, p.pressed && styles.configRowPressed]}
                                    >
                                        <Ionicons
                                            name={permissionStyle?.icon ?? 'shield-outline'}
                                            size={14}
                                            color={permissionStyle?.color ?? theme.colors.textSecondary}
                                        />
                                    </BubblePressable>
                                )}
                            </View>
                        )}
                        {renderActivePickerPopover('machine')}
                        {!isNativeMobile && renderActivePickerPopover('agent')}
                        {!isNativeMobile && renderActivePickerPopover('permission')}

                        {offlineNotice}
                    </>
                )}
            </View>
        </>
    );

    const composerPlaceholder = allEnginesWorkerOnly
        ? t('newSession.workerOnlyPlaceholder')
        : t('newSession.askAgent', { name: selectedAgent === 'codex' ? 'Codex' : agent.label });
    const sendButtonIconColor = skin ? (canSend || isSpawning ? skin.accentText : skin.canvasTextMuted) : isNativeMobile
        ? theme.colors.text
        : theme.dark ? (canSend || isSpawning ? '#111111' : theme.colors.textSecondary) : theme.colors.button.primary.tint;
    const sendButtonNode = (
        <MobileGlassSurface
            enabled={isNativeMobile}
            interactive={!!canSend}
            style={[
                styles.sendButton,
                isSpawning ? styles.sendButtonActive :
                    canSend ? styles.sendButtonActive : styles.sendButtonInactive,
                skin && (canSend || isSpawning) && { backgroundColor: skin.accent },
                isNativeMobile && styles.mobileSendButton,
                isNativeMobile && canSend && styles.mobileSendButtonActive,
                isNativeMobile && !canSend && styles.mobileSendButtonInactive,
            ]}
        >
            <Pressable
                style={(pressedState) => [{ borderRadius: 999 },
                    styles.sendButtonInner,
                    pressedState.pressed && styles.sendButtonInnerPressed,
                ]}
                hitSlop={{ top: 5, bottom: 5, left: 5, right: 5 }}
                disabled={!canSend}
                onPress={() => handleSend()}
                accessibilityRole="button"
                accessibilityLabel={t('lmc.sharing.send')}
            >
                {isSpawning ? (
                    <ActivityIndicator size="small" color={sendButtonIconColor} />
                ) : (
                    <Octicons
                        name="arrow-up"
                        size={isNativeMobile ? 18 : 16}
                        color={sendButtonIconColor}
                        // The color has to travel in `style`, not just the `color`
                        // prop: @expo/vector-icons builds `[styleDefaults, style, ...]`
                        // (create-icon-set.js), so a `style` entry always wins over
                        // `color`. With styles.sendButtonIcon here — it hardcodes the
                        // primary tint (white) — the computed color was discarded and
                        // the arrow painted white on the near-white glass composer.
                        style={{
                            color: sendButtonIconColor,
                            marginTop: Platform.OS === 'web' ? 2 : 0,
                        }}
                    />
                )}
            </Pressable>
        </MobileGlassSurface>
    );

    const composerNode = (
        <MobileGlassSurface
            {...(Platform.OS === 'web' ? { dataSet: { lmcSurface: 'panel', 'yulor-focus-within': 'composer' } } : {})}
            enabled={isNativeMobile}
            nativeEffect={isNativeMobile}
            intensity={88}
            onLayout={isNativeMobile
                ? (event) => setMobileComposerHeight(event.nativeEvent.layout.height)
                : undefined}
            style={[styles.inputBox, isNativeMobile && styles.mobileInputBox, skin && { backgroundColor: skin.composerBg, borderColor: skin.composerBorder }]}
        >
            <AgentInputAttachmentStrip sessionId={uploadSessionId} images={selectedImages} onRemove={removeImage} />
            <BoundLanWorkspacePill
                testID="new-session-bound-lan-pill"
                value={boundLanWorkspace}
                machineId={isClusterSelected ? null : selectedMachineId}
                onChange={setBoundLanWorkspace}
                containerStyle={{ flexDirection: 'row', paddingHorizontal: 12, paddingTop: 10 }}
            />
            <View style={[styles.inputField, isNativeMobile && styles.mobileInputField]}>
                <PromptInput
                    ref={composerInputRef}
                    compact={isNativeMobile}
                    placeholder={composerPlaceholder}
                    onKeyPress={handleKeyPress}
                />
            </View>
            <View style={[
                styles.actionButtonsContainer,
                isNativeMobile && styles.mobileActionButtonsContainer,
            ]}>
                {!isNativeMobile && (
                    <View style={styles.actionButtonsLeft}>
                        <ComposerPlusSheet
                            hasSelectedImages={selectedImages.length > 0}
                            onPickImages={() => { void pickImages(); }}
                            onPickFiles={() => { void pickFiles(); }}
                            clipboardAvailable={clipboardImage.available}
                            onPasteImage={() => { void clipboardImage.paste(); }}
                            onInsertWorkflowCommand={(cmd) => {
                                const current = useNewSessionDraft.getState().input;
                                const next = current.trim().length === 0 ? cmd : `${current.trimEnd()} ${cmd}`;
                                useNewSessionDraft.getState().setInput(next);
                                composerInputRef.current?.focus();
                            }}
                            buttonStyle={styles.lmcIconButton}
                        />
                        <View ref={(node) => { pickerAnchors.current['settings'] = node; }} style={{ flexShrink: 1, minWidth: 0 }}>
                            <Pressable
                                testID="new-session-model-chip"
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.common.modelAndPermissions')}
                                disabled={!canOpenModelPanel}
                                onPress={() => togglePicker('settings')}
                                hitSlop={{ top: 5, bottom: 10, left: 0, right: 0 }}
                                style={(pressedState) => [
                                    styles.lmcChip,
                                    activePicker === 'settings' && styles.lmcChipActive,
                                    { opacity: !canOpenModelPanel ? 0.55 : (pressedState.pressed ? 0.7 : 1) },
                                ]}
                            >
                                {modelChipIcon}
                                <Text numberOfLines={1} style={styles.lmcChipText}>
                                    {modelChipText}
                                </Text>
                                {creationFastActive && (
                                    <Ionicons
                                        name="flash"
                                        size={12.5}
                                        color={theme.dark ? '#FBBF24' : '#D97706'}
                                    />
                                )}
                                {canOpenModelPanel && (
                                    <Ionicons
                                        name={activePicker === 'settings' ? 'chevron-up' : 'chevron-down'}
                                        size={13}
                                        color={theme.colors.textSecondary}
                                    />
                                )}
                            </Pressable>
                        </View>
                    </View>
                )}
                {isNativeMobile && (
                    <View style={styles.mobileComposerLeftControls}>
                        <BubblePressable
                            onPress={() => { void pickFiles(); }}
                            hitSlop={6}
                            style={(pressedState) => [
                                styles.composerActionButton,
                                pressedState.pressed && styles.configRowPressed,
                            ]}
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.common.addFileOrImage')}
                        >
                            <Ionicons name="add" size={21} color={theme.colors.textSecondary} />
                        </BubblePressable>
                        {clipboardImage.available && (
                            <BubblePressable
                                onPress={() => { void clipboardImage.paste(); }}
                                hitSlop={6}
                                style={(pressedState) => [
                                    styles.composerActionButton,
                                    pressedState.pressed && styles.configRowPressed,
                                ]}
                                accessibilityRole="button"
                                accessibilityLabel={t('lmc.common.pasteImage')}
                            >
                                <Ionicons name="clipboard-outline" size={18} color={theme.colors.textSecondary} />
                            </BubblePressable>
                        )}
                        <BubblePressable
                            scaleFeedback={false}
                            disabled={!canOpenModelPanel}
                            onPress={() => togglePicker('settings')}
                            style={(pressedState) => [
                                styles.composerAgentButton,
                                activePicker === 'settings' && styles.composerControlActive,
                                pressedState.pressed && styles.configRowPressed,
                                !canOpenModelPanel && { opacity: 0.55 },
                            ]}
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.common.modelAndPermissions')}
                        >
                            {modelChipIcon}
                            <Text style={styles.composerAgentLabel} numberOfLines={1}>
                                {modelChipText}
                            </Text>
                            {creationFastActive && (
                                <Ionicons
                                    name="flash"
                                    size={12}
                                    color={theme.dark ? '#FBBF24' : '#D97706'}
                                />
                            )}
                            {canOpenModelPanel && <Ionicons name="chevron-down" size={12} color={theme.colors.textSecondary} />}
                        </BubblePressable>
                    </View>
                )}
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 0 }}>
                    {!isNativeMobile && (
                        <NewSessionPromptAssistant
                            buttonStyle={styles.lmcIconButton}
                            engine={selectedAgent}
                            onApplyPrompt={(nextText) => {
                                useNewSessionDraft.getState().setInput(nextText);
                                composerInputRef.current?.focus();
                            }}
                        />
                    )}
                    {sendButtonNode}
                </View>
            </View>
        </MobileGlassSurface>
    );


    return (
        <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            keyboardVerticalOffset={Platform.OS === 'ios' && !sidebarLayout.showSidebar && !isNativeMobile ? Constants.statusBarHeight + headerHeight : 0}
            style={[
                styles.container,
                isNativeMobile && { backgroundColor: 'transparent' },
            ]}
        >
            {/* Marks this screen for paste and drop ownership; see useComposerFileTransfer. */}
            <View ref={transferScopeRef} style={{ display: 'none' }} />
            {isNativeMobile && (
                <Header
                    title={<Text style={styles.mobileHeaderTitle}>{t('newSession.title')}</Text>}
                    headerLeft={() => (
                        <Pressable
                            onPress={() => router.back()}
                            style={styles.mobileHeaderBackButton}
                            hitSlop={8}
                            accessibilityRole="button"
                            accessibilityLabel={t('common.back')}
                        >
                            <Ionicons name="chevron-back" size={24} color={theme.colors.text} />
                        </Pressable>
                    )}
                    headerLeftGlass
                    headerShadowVisible={false}
                    headerTransparent
                />
            )}

            {isDesktop ? (
                <View ref={skinCanvasRef} style={styles.desktopShell}>
                    <MainShellBackdrop contentWidth={HERO_WIDTH} bottomInset={8} />
                    {Platform.OS === 'web' && !skin && (
                        <View
                            pointerEvents="none"
                            {...({ dataSet: { yulorAmbientMist: 'true' } } as any)}
                            style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
                        />
                    )}
                    {deviceCapsuleNode && (
                        <View style={styles.desktopDeviceBar} {...(Platform.OS === 'web' ? { dataSet: { lmcPaneAnchor: 'center' } } : {})}>
                            {deviceCapsuleNode}
                        </View>
                    )}
                    <ScrollView
                        style={styles.heroScroll}
                        contentContainerStyle={[
                            styles.heroScrollContent,
                            !sidebarLayout.showSidebar && styles.heroScrollContentNarrow,
                        ]}
                        keyboardShouldPersistTaps="handled"
                    >
                        <View style={styles.heroCluster} {...(Platform.OS === 'web' ? { dataSet: { lmcPaneAnchor: 'center' } } : {})}>
                            <NewSessionHeroGreeting style={styles.desktopPromptTitle} />
                            <View ref={composerAreaRef} style={{ width: '100%' }}>
                                <View ref={skinComposerRef}>{composerNode}</View>
                            </View>
                            {offlineNotice}
                            {concurrencyBannerNode}
                        </View>
                    </ScrollView>
                    {Platform.OS === 'web' && (
                        <CreationPicker
                            open={activePicker === 'settings'}
                            anchor={pickerAnchors.current['settings']}
                            area={composerAreaRef}
                            align="left"
                            width={348}
                            maxHeight={Math.min(480, Math.max(160, windowHeight - 48))}
                            onClose={closePicker}
                        >
                            <FloatingOverlay maxHeight={Math.min(480, Math.max(160, windowHeight - 48))}>
                                {unifiedModelPanelNode}
                            </FloatingOverlay>
                        </CreationPicker>
                    )}
                </View>
            ) : (
                <View ref={skinCanvasRef} style={styles.inner}>
                    <MainShellBackdrop contentWidth={layout.maxWidth} topInset={8} bottomInset={140} />
                    {activePicker && (
                        <AnimatedClickAwayBackdrop
                            exitImmediately
                            onPress={closePicker}
                            style={styles.nativePickerBackdrop}
                        />
                    )}
                    <ScrollView
                        style={styles.mobileConfigScroll}
                        contentContainerStyle={styles.mobileConfigScrollContent}
                        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
                        keyboardShouldPersistTaps="handled"
                        onScrollBeginDrag={() => {
                            Keyboard.dismiss();
                            closePicker();
                        }}
                        showsVerticalScrollIndicator={false}
                    >
                        <Pressable interaction="none"
                            onPress={() => {
                                Keyboard.dismiss();
                                closePicker();
                            }}
                            style={styles.mobileKeyboardDismissArea}
                        >
                            {deviceCapsuleNode && (
                                <View style={styles.mobileDeviceBar}>
                                    {deviceCapsuleNode}
                                </View>
                            )}
                            <View
                                onLayout={(event) => {
                                    const nextHeight = Math.round(event.nativeEvent.layout.height);
                                    setMobileConfigHeight((currentHeight) => (
                                        currentHeight === nextHeight ? currentHeight : nextHeight
                                    ));
                                }}
                                style={[styles.inlineConfigWrap, styles.mobileInlineConfigWrap]}
                            >
                                {offlineNotice}
                                {concurrencyBannerNode}
                                </View>
                        </Pressable>
                    </ScrollView>
                    <View ref={skinComposerRef} style={[styles.inlineComposerWrap, styles.mobileComposerShadow]}>
                        {composerNode}
                    </View>

                    <View style={{ height: Math.max(12, safeArea.bottom) }} />
                </View>
            )}

            {isNativeMobile && activePicker && (activePicker === 'settings' || nativePickerContent) && (
                <KeyboardStickyView
                    enabled={false}
                    style={[
                        styles.nativePickerViewportPopover,
                        { top: nativePickerTop },
                    ]}
                >
                    <AnimatedPopup exitImmediately>
                        <LocalBlurHalo borderRadius={24} />
                        <MobileGlassSurface
                            nativeEffect
                            intensity={88}
                            glassEffectStyle="regular"
                            tintColor={theme.colors.glass.overlayTint}
                            onLayout={(event) => {
                                const nextHeight = Math.round(event.nativeEvent.layout.height);
                                setNativePickerMeasuredHeight((currentHeight) => (
                                    currentHeight === nextHeight ? currentHeight : nextHeight
                                ));
                            }}
                            style={[
                                styles.popover,
                                styles.nativePopoverSurface,
                                activePicker === 'settings' && { maxHeight: 380, paddingHorizontal: 4, paddingVertical: 8 },
                                {
                                    backgroundColor: Platform.OS === 'ios'
                                        ? theme.colors.glass.overlay
                                        : theme.colors.glass.backgroundStrong,
                                },
                            ]}
                        >
                            {activePicker === 'settings' ? (
                                <ScrollView style={{ maxHeight: 360 }} keyboardShouldPersistTaps="handled">
                                    {unifiedModelPanelNode}
                                </ScrollView>
                            ) : nativePickerContent}
                        </MobileGlassSurface>
                    </AnimatedPopup>
                </KeyboardStickyView>
            )}

            {/* Native: picker bottom sheet */}
            {Platform.OS !== 'web' && !isNativeMobile && (
                <BottomSheet
                    visible={!!activePicker}
                    onClose={closePicker}
                >
                    {activePicker === 'settings' ? (
                        <ScrollView style={{ maxHeight: 420 }} keyboardShouldPersistTaps="handled">
                            {unifiedModelPanelNode}
                        </ScrollView>
                    ) : pickerData ? (
                        <PickerContent {...pickerData} onSelect={handlePickerSelect} />
                    ) : null}
                </BottomSheet>
            )}
        </KeyboardAvoidingView>
    );
}

const styles = StyleSheet.create((theme) => ({
    container: {
        flex: 1,
        backgroundColor: Platform.select({ web: theme.colors.header.background, default: 'transparent' }),
    },
    inner: {
        flex: 1,
    },
    desktopShell: {
        flex: 1,
        flexDirection: 'column',
        position: 'relative',
    },
    desktopDeviceBar: {
        width: '100%',
        alignItems: 'center',
        justifyContent: 'center',
        paddingTop: 18,
        paddingBottom: 6,
        paddingHorizontal: 16,
        zIndex: 2,
    },
    mobileDeviceBar: {
        width: '100%',
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 16,
        marginBottom: 14,
    },
    deviceSingleCapsule: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        height: 34,
        maxWidth: '100%',
        paddingHorizontal: 14,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.09)',
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.055)' : theme.colors.surface,
        ...Platform.select({
            web: { userSelect: 'none' } as any,
            default: {},
        }),
    },
    deviceSegmentedTrack: {
        maxWidth: '100%',
        borderRadius: 999,
        padding: 3,
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.08)',
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(15, 23, 42, 0.045)',
    },
    deviceSegmentedContent: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
    },
    deviceSegment: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        height: 30,
        paddingHorizontal: 14,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: 'transparent',
        ...Platform.select({
            web: { cursor: 'pointer', userSelect: 'none' } as any,
            default: {},
        }),
    },
    deviceSegmentActive: {
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.12)' : theme.colors.surface,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.10)' : 'rgba(15, 23, 42, 0.07)',
        ...Platform.select({
            web: {
                boxShadow: theme.dark
                    ? '0 1px 4px rgba(0, 0, 0, 0.28)'
                    : '0 1px 3px rgba(15, 23, 42, 0.10)',
            } as any,
            default: {
                shadowColor: '#000',
                shadowOpacity: theme.dark ? 0.24 : 0.08,
                shadowRadius: 3,
                shadowOffset: { width: 0, height: 1 },
                elevation: 1,
            },
        }),
    },
    deviceDot: {
        width: 6,
        height: 6,
        borderRadius: 3,
        flexShrink: 0,
    },
    deviceSegmentText: {
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
    deviceSegmentTextActive: {
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    desktopMain: {
        flex: 1,
        minWidth: 0,
    },
    heroScroll: {
        flex: 1,
    },
    heroScrollContent: {
        flexGrow: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 24,
        paddingTop: 24,
        paddingBottom: 64,
    },
    heroScrollContentNarrow: {
        paddingHorizontal: 16,
        justifyContent: 'center',
        paddingTop: 16,
        paddingBottom: 40,
    },
    heroCluster: {
        width: '100%',
        maxWidth: HERO_WIDTH,
        gap: 24,
    },
    targetArea: {
        gap: 10,
    },
    targetRowGroup: {
        gap: 8,
    },
    creationPermissionCard: {
        paddingHorizontal: 14,
        paddingVertical: 10,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.colors.surface,
    },
    creationFastPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.divider,
        backgroundColor: theme.colors.surfaceHighest,
        ...Platform.select({
            web: { cursor: 'pointer', userSelect: 'none' } as any,
            default: {},
        }),
    },
    creationFastPillText: {
        fontSize: 11,
        lineHeight: 15,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
    targetRow: {
        height: 58,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.colors.surface,
    },
    targetRowActive: {
        borderColor: theme.colors.radio.active,
    },
    targetRowLabel: {
        fontSize: 11,
        lineHeight: 15,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    targetRowValue: {
        fontSize: 14,
        lineHeight: 19,
        color: theme.colors.text,
        ...Typography.default(),
    },
    targetPillRow: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 8,
    },
    targetPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        maxWidth: '100%',
        minWidth: 0,
        paddingLeft: 10,
        paddingRight: 8,
        paddingVertical: 6,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        backgroundColor: theme.colors.surface,
    },
    targetPillActive: {
        borderColor: theme.colors.radio.active,
    },
    targetPillText: {
        flexShrink: 1,
        minWidth: 0,
        fontSize: 13,
        color: theme.colors.text,
        ...Typography.default(),
    },
    targetPillIcon: {
        width: 14,
        height: 14,
    },
    targetPopover: {
        // The picker keeps the pill row's left edge instead of stretching the
        // hero: a full-width list under four short pills read as a dialog.
        maxWidth: 420,
        width: '100%',
    },
    recentArea: {
        gap: 8,
        paddingTop: 4,
    },
    recentTitle: {
        fontSize: 12,
        color: theme.colors.textSecondary,
        ...Typography.default('semiBold'),
    },
    recentGrid: {
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 10,
    },
    recentCard: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minWidth: 220,
        flexGrow: 1,
        flexBasis: '46%',
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 14,
        backgroundColor: theme.colors.surface,
        ...lmcSurfaceBorder(theme),
    },
    recentCardTitle: {
        fontSize: 14,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    recentCardMeta: {
        fontSize: 11,
        marginTop: 1,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    centeredComposerWrap: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 12,
    },
    desktopPromptCluster: {
        width: '100%',
        alignItems: 'center',
        gap: 32,
        transform: [{ translateY: -28 }],
    },
    desktopPromptTitle: {
        fontSize: 26,
        lineHeight: 34,
        letterSpacing: -0.4,
        textAlign: 'center',
        color: theme.colors.text,
        ...Typography.default('semiBold'),
        ...Platform.select({ web: { userSelect: 'none' } as any, default: {} }),
    },
    composerWidthWrap: {
        maxWidth: layout.maxWidth,
        width: '100%',
    },
    rightSidebar: {
        flexShrink: 0,
        alignSelf: 'stretch',
        backgroundColor: theme.colors.groupped.background,
        borderLeftWidth: StyleSheet.hairlineWidth,
        borderLeftColor: theme.colors.divider,
        zIndex: 2,
    },
    rightSidebarScroll: {
        flex: 1,
    },
    rightSidebarContent: {
        paddingHorizontal: 12,
        paddingTop: 12,
        paddingBottom: 16,
        gap: 8,
    },
    inlineConfigWrap: {
        maxWidth: layout.maxWidth,
        width: '100%',
        alignSelf: 'center',
        paddingHorizontal: 12,
        gap: 8,
        paddingTop: 12,
    },
    mobileInlineConfigWrap: {
        paddingHorizontal: 20,
        paddingTop: 0,
        paddingBottom: 8,
        zIndex: NEW_SESSION_PICKER_LAYERS.config,
    },
    mobileConfigScroll: {
        flex: 1,
        zIndex: NEW_SESSION_PICKER_LAYERS.config,
    },
    mobileConfigScrollContent: {
        flexGrow: 1,
        justifyContent: 'flex-end',
        paddingBottom: 12,
    },
    mobileKeyboardDismissArea: {
        flexGrow: 1,
        justifyContent: 'flex-end',
        paddingTop: 96,
    },
    inlineComposerWrap: {
        maxWidth: layout.maxWidth,
        width: '100%',
        alignSelf: 'center',
        paddingHorizontal: 12,
        gap: 8,
    },
    mobileComposerShadow: {
        paddingHorizontal: 12,
        shadowColor: theme.colors.glass.shadow,
        shadowOffset: { width: 0, height: 10 },
        shadowOpacity: 1,
        shadowRadius: 24,
        elevation: 8,
        zIndex: NEW_SESSION_PICKER_LAYERS.composer,
    },
    mobileHeaderTitle: {
        fontSize: 16,
        lineHeight: 20,
        fontWeight: '600',
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    mobileHeaderBackButton: {
        width: '100%',
        height: '100%',
        alignItems: 'center',
        justifyContent: 'center',
    },
    nativePickerBackdrop: {
        zIndex: NEW_SESSION_PICKER_LAYERS.backdrop,
    },
    configBox: {
        backgroundColor: theme.colors.input.background,
        borderRadius: Platform.select({ default: 16, android: 20 }),
        paddingVertical: 4,
        paddingHorizontal: 4,
        overflow: 'hidden',
    },
    mobileConfigBox: {
        position: 'relative',
        backgroundColor: 'transparent',
        borderRadius: 0,
        paddingVertical: 0,
        paddingHorizontal: 0,
        overflow: 'visible',
    },
    configBoxWithPopover: {
        overflow: 'visible',
    },
    sidebarConfigBox: {
        backgroundColor: 'transparent',
        borderRadius: 0,
        paddingVertical: 0,
        paddingHorizontal: 0,
        overflow: 'visible',
    },
    popover: {
        borderRadius: 12,
        paddingVertical: 4,
        marginTop: 4,
        borderWidth: 1,
        borderColor: theme.colors.divider,
        ...Platform.select({
            web: {
                boxShadow: '0 4px 20px rgba(0, 0, 0, 0.12)',
            },
            default: {
                shadowColor: '#000',
                shadowOffset: { width: 0, height: 4 },
                shadowOpacity: 0.12,
                shadowRadius: 10,
                elevation: 8,
            },
        }),
    },
    nativePickerViewportPopover: {
        position: 'absolute',
        left: 20,
        right: 20,
        zIndex: NEW_SESSION_PICKER_LAYERS.popup,
    },
    nativePopoverSurface: {
        width: '100%',
        maxHeight: 264,
        borderRadius: 24,
        paddingHorizontal: 12,
        paddingVertical: 10,
        marginTop: 0,
        overflow: 'hidden',
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.glass.border,
        shadowColor: theme.colors.glass.shadow,
        shadowOffset: { width: 0, height: 12 },
        shadowOpacity: 1,
        shadowRadius: 32,
        elevation: 14,
    },
    sidebarPopover: {
        minWidth: 0,
        alignSelf: 'stretch',
        backgroundColor: 'transparent',
        borderRadius: 0,
        borderWidth: 0,
        overflow: 'hidden',
        paddingVertical: 0,
        marginTop: -2,
        marginRight: 6,
        marginBottom: 6,
        marginLeft: 24,
        ...Platform.select({
            web: {
                boxShadow: 'none',
            },
            default: {
                shadowOpacity: 0,
                elevation: 0,
            },
        }),
    },
    configRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        minWidth: 0,
        paddingHorizontal: 12,
        paddingVertical: Platform.select({ web: 10, default: 12 }),
        borderRadius: 12,
        minHeight: Platform.select({ web: 0, default: 48 }),
    },
    configRowWithToggle: {
        flexDirection: 'row',
        alignItems: 'center',
    },
    collapseToggle: {
        paddingHorizontal: 12,
        paddingVertical: 10,
        justifyContent: 'center',
        alignItems: 'center',
    },
    collapsedRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingHorizontal: 12,
        paddingVertical: Platform.select({ web: 10, default: 12 }),
        borderRadius: 12,
        minHeight: Platform.select({ web: 0, default: 48 }),
    },
    collapsedIconsRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
        paddingHorizontal: 4,
        paddingBottom: 8,
    },
    collapsedIconButton: {
        width: 34,
        height: 28,
        borderRadius: 8,
        justifyContent: 'center',
        alignItems: 'center',
    },
    flashLabel: {
        alignSelf: 'center',
        paddingVertical: 4,
    },
    flashLabelText: {
        fontSize: 12,
        ...Typography.default(),
    },
    configRowPressed: {
        opacity: 0.6,
    },
    agentIcon: {
        width: 15,
        height: 15,
    },
    collapsedAgentIcon: {
        width: 14,
        height: 14,
    },
    configLabel: {
        minWidth: 0,
        fontSize: Platform.select({ web: 14, default: 16 }),
        color: theme.colors.text,
        ...Typography.default('semiBold'),
        ...Platform.select({ web: { userSelect: 'none' } as any, default: {} }),
    },
    configValueText: {
        flex: 1,
        flexShrink: 1,
    },
    configInlineField: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        minWidth: 0,
        flexShrink: 1,
    },
    configInlineText: {
        minWidth: 0,
        flexShrink: 1,
    },
    inputBox: {
        backgroundColor: Platform.select({ web: theme.dark ? theme.colors.surfaceHigh : theme.colors.surface, default: theme.colors.input.background }),
        borderRadius: Platform.select({ web: 20, default: 16, android: 20 }),
        overflow: 'hidden',
        paddingTop: Platform.select({ web: 6, default: 2 }),
        paddingBottom: 8,
        paddingHorizontal: Platform.select({ web: 10, default: 8 }),
        // Exact match with the in-session AgentInput lmcPanel so both read as one dialog.
        ...(Platform.OS === 'web'
            ? {
                position: 'relative' as const,
                borderWidth: 1,
                borderColor: theme.dark ? 'rgba(255,255,255,0.10)' : 'rgba(16,24,40,0.10)',
                ...lmcElevation(theme, 2),
            }
            : {}),
    },
    lmcIconButton: {
        width: 30,
        height: 30,
        borderRadius: 999,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: 1,
        borderColor: 'transparent',
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(16,24,40,0.045)',
    },
    lmcChip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        height: 30,
        paddingLeft: 10,
        paddingRight: 8,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: 'transparent',
        backgroundColor: theme.dark ? 'rgba(255,255,255,0.06)' : 'rgba(16,24,40,0.045)',
        maxWidth: 380,
        flexShrink: 1,
        minWidth: 0,
    },
    lmcChipActive: {
        borderColor: theme.colors.radio.active,
    },
    lmcChipText: {
        fontSize: 13,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
        flexShrink: 1,
    },
    mobileInputBox: {
        minHeight: 98,
        flexDirection: 'column',
        alignItems: 'stretch',
        backgroundColor: Platform.select({
            ios: 'transparent',
            android: theme.colors.glass.backgroundStrong,
            default: theme.colors.glass.backgroundStrong,
        }),
        borderRadius: 26,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.glass.border,
        paddingVertical: 6,
        paddingLeft: 8,
        paddingRight: 6,
    },
    inputField: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingLeft: 8,
        paddingRight: 8,
        paddingVertical: 4,
        minHeight: 40,
    },
    mobileInputField: {
        // No `flex: 1` here: inside this auto-height column it resolves to a
        // zero flex-basis with no free space to grow into, which pinned the row
        // to `minHeight` and clipped the composer to two lines. The in-session
        // composer's equivalent (AgentInput's `mobileInputContainer`) sizes to
        // content the same way.
        minWidth: 0,
        minHeight: 44,
        paddingLeft: 10,
        paddingRight: 6,
        paddingVertical: 0,
    },
    actionButtonsContainer: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        paddingHorizontal: 0,
        minHeight: Platform.select({ web: 0, default: 46 }),
    },
    mobileActionButtonsContainer: {
        width: '100%',
        minHeight: 40,
        justifyContent: 'space-between',
        gap: 2,
    },
    mobileComposerLeftControls: {
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
        overflow: 'hidden',
    },
    composerAgentButton: {
        height: 36,
        maxWidth: 210,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingHorizontal: 10,
        borderRadius: 18,
    },
    composerAgentLabel: {
        minWidth: 0,
        flexShrink: 1,
        color: theme.colors.button.secondary.tint,
        fontSize: 13,
        ...Typography.default('semiBold'),
    },
    composerControlActive: {
        backgroundColor: theme.colors.glass.backgroundSubtle,
    },
    actionButtonsLeft: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Platform.select({ web: 8, default: 2 }),
        marginRight: Platform.select({ web: 8, default: 0 }),
        flex: 1,
        minWidth: 0,
        overflow: 'hidden',
    },
    composerActionButton: {
        width: 38,
        height: 38,
        borderRadius: 19,
        alignItems: 'center',
        justifyContent: 'center',
    },
    sendButton: {
        width: COMPOSER_SEND_BUTTON_SIZE,
        height: COMPOSER_SEND_BUTTON_SIZE,
        borderRadius: COMPOSER_SEND_BUTTON_SIZE / 2,
        justifyContent: 'center',
        alignItems: 'center',
        flexShrink: 0,
        marginLeft: 8,
    },
    // Same light-on-dark pair as the in-session composer: black would vanish on the dark card.
    sendButtonActive: {
        backgroundColor: theme.dark ? '#F5F5F5' : theme.colors.button.primary.background,
    },
    sendButtonInactive: {
        backgroundColor: theme.dark ? '#3A3A3C' : theme.colors.button.primary.disabled,
    },
    mobileSendButton: {
        width: 38,
        height: 38,
        borderRadius: 19,
        marginLeft: 0,
        backgroundColor: Platform.select({
            ios: 'transparent',
            // mobileInputBox — the composer panel directly behind this button —
            // is itself painted glass.backgroundStrong, so reusing that token
            // here gave the button the exact same color as its parent and the
            // send affordance vanished into the panel. iOS stays transparent
            // because the real glass material renders there.
            android: theme.colors.surfaceHighest,
            default: 'transparent',
        }),
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: theme.colors.glass.highlight,
        overflow: 'hidden',
    },
    mobileSendButtonActive: {
        opacity: 1,
    },
    mobileSendButtonInactive: {
        opacity: 0.56,
    },
    sendButtonInner: {
        width: '100%',
        height: '100%',
        alignItems: 'center',
        justifyContent: 'center',
    },
    sendButtonInnerPressed: {
        opacity: 0.7,
    },
}));

// Bottom sheet styles
const sheetStyles = {
    iosContainer: {
        flex: 1,
    } as const,
    handleRow: {
        alignItems: 'center' as const,
        paddingTop: 10,
        paddingBottom: 6,
    },
    handle: {
        width: 36,
        height: 4,
        borderRadius: 2,
        opacity: 0.3,
    },
    overlay: {
        flex: 1,
        justifyContent: 'flex-end' as const,
    },
    backdrop: {
        position: 'absolute' as const,
        top: 0,
        left: 0,
        right: 0,
        bottom: 0,
        overflow: 'hidden' as const,
    },
    backdropScrim: {
        ...StyleSheet.absoluteFillObject,
        backgroundColor: 'rgba(0, 0, 0, 0.14)',
    },
    sheet: {
        borderTopLeftRadius: 16,
        borderTopRightRadius: 16,
        maxHeight: '70%' as const,
    },
    sheetSurface: {
        borderTopLeftRadius: 24,
        borderTopRightRadius: 24,
        overflow: 'hidden' as const,
        borderWidth: StyleSheet.hairlineWidth,
    },
};

// Picker styles
const pickerStyles = {
    container: {
        paddingHorizontal: 16,
        paddingBottom: 8,
    } as const,
    embeddedContainer: {
        width: '100%',
        maxWidth: '100%',
        minWidth: 0,
        alignSelf: 'stretch',
        paddingHorizontal: 0,
        paddingBottom: 2,
    } as const,
    composerSettingsContainer: {
        paddingHorizontal: 0,
        paddingTop: 4,
        paddingBottom: 8,
    } as const,
    composerPickerHeader: {
        minHeight: 40,
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        gap: 4,
        paddingBottom: 4,
    } as const,
    composerPickerBackButton: {
        width: 36,
        height: 36,
        borderRadius: 18,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
    } as const,
    composerPickerTitle: {
        flex: 1,
        minWidth: 0,
        fontSize: 14,
        ...Typography.default('semiBold'),
    } as const,
    title: {
        fontSize: 18,
        paddingVertical: 12,
        paddingHorizontal: 4,
        ...Typography.default('semiBold'),
        ...Platform.select({ web: { userSelect: 'none' } as any, default: {} }),
    } as const,
    titleRow: {
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        justifyContent: 'space-between' as const,
    },
    doneButtonPressable: {
        width: 44,
        height: 44,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
    },
    doneButtonGlass: {
        width: 40,
        height: 36,
        borderRadius: 18,
        alignItems: 'center' as const,
        justifyContent: 'center' as const,
        overflow: 'hidden' as const,
        borderWidth: 1,
        backgroundColor: 'rgba(255,255,255,0.08)',
    },
    searchRow: {
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        gap: 10,
        paddingHorizontal: 12,
        paddingVertical: 10,
        borderRadius: 12,
        marginBottom: 8,
    },
    embeddedSearchRow: {
        width: '100%',
        minWidth: 0,
        paddingHorizontal: 4,
        paddingVertical: 8,
        borderRadius: 0,
        marginBottom: 4,
    } as const,
    searchInput: {
        flex: 1,
        minWidth: 0,
        fontSize: 15,
        padding: 0,
        ...Typography.default(),
        ...Platform.select({ web: { outlineStyle: 'none' } as any, default: {} }),
    } as const,
    pathInputRow: {
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        gap: 10,
        paddingHorizontal: 12,
        minHeight: 46,
        borderRadius: 12,
        marginBottom: 8,
        borderWidth: 1,
    },
    embeddedPathInputRow: {
        width: '100%',
        minWidth: 0,
        paddingHorizontal: 4,
        minHeight: 38,
        borderRadius: 0,
        borderWidth: 0,
        marginBottom: 4,
    } as const,
    pathInputField: {
        flex: 1,
        minWidth: 0,
    } as const,
    pathTextInput: {
        fontSize: 16,
        minHeight: 44,
        paddingVertical: 0,
        ...Typography.default(),
        ...Platform.select({
            android: { textAlignVertical: 'center' as const },
            web: { outlineStyle: 'none' } as any,
            default: {},
        }),
    } as const,
    embeddedPathTextInput: {
        fontSize: 15,
        minHeight: 34,
    } as const,
    pathMetaText: {
        fontSize: 13,
        paddingHorizontal: 4,
        paddingBottom: 8,
        ...Typography.default(),
        ...Platform.select({ web: { userSelect: 'none' } as any, default: {} }),
    } as const,
    sectionLabel: {
        fontSize: 13,
        paddingHorizontal: 4,
        paddingBottom: 8,
        ...Typography.default('semiBold'),
        ...Platform.select({ web: { userSelect: 'none' } as any, default: {} }),
    } as const,
    option: {
        flexDirection: 'row' as const,
        alignItems: 'center' as const,
        gap: 12,
        paddingHorizontal: 12,
        paddingVertical: 12,
        borderRadius: 12,
    },
    embeddedOption: {
        width: '100%',
        maxWidth: '100%',
        minWidth: 0,
        paddingHorizontal: 4,
        paddingVertical: 8,
        borderRadius: 0,
    } as const,
    optionPressed: {
        opacity: 0.6,
    } as const,
    optionText: {
        minWidth: 0,
        flexShrink: 1,
        fontSize: 15,
        ...Typography.default(),
        ...Platform.select({ web: { userSelect: 'none' } as any, default: {} }),
    } as const,
    divider: {
        height: 1,
        marginHorizontal: 12,
        marginVertical: 4,
    } as const,
    optionList: {
        flexGrow: 0,
        flexShrink: 1,
    } as const,
    embeddedOptionList: {
        width: '100%',
        maxWidth: '100%',
        minWidth: 0,
        maxHeight: 176,
    } as const,
    embeddedOptionListContent: {
        width: '100%',
        maxWidth: '100%',
        minWidth: 0,
    } as const,
    emptyText: {
        fontSize: 14,
        textAlign: 'center' as const,
        paddingVertical: 20,
        ...Typography.default(),
        ...Platform.select({ web: { userSelect: 'none' } as any, default: {} }),
    } as const,
};

export default React.memo(NewSessionScreen);
