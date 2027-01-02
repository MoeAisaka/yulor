import * as React from 'react';
import { uiTones } from '@/components/ui/tokens';
import { Platform, View, type LayoutChangeEvent } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import Animated, { Easing, useAnimatedStyle, useSharedValue, withSpring, withTiming } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { PickerMenuDivider, PickerMenuEmpty, PickerMenuRow, PickerMenuSectionHeader, PickerMenuTitle } from './PickerMenu';
import { StableTabPanels } from './SegmentedTabs';
import { StopSlider } from './StopSlider';
import { ProviderIcon } from '@/components/ProviderIcon';
import type { EffortLevel, ModelMode, PermissionMode } from '@/components/modelModeOptions';
import { getPermissionModeMenuLabel, getPermissionModeShortLabel } from '@/utils/permissionModeLabels';
import { isFullAutonomyPermissionKey, permissionScale, permissionScaleIndex } from '@/sync/permissionScale';
import { ENGINE_NAMES, engineForModelKey, engineModelGroups, type EngineModelGroup } from '@/sync/engineModelCatalog';
import type { SwitchableEngine } from '@/sync/engineSwitch';
import type { Metadata } from '@/sync/storageTypes';
import { hapticsLight } from '@/components/haptics';
import { usePersonalizationMotion } from '@/hooks/usePersonalizationMotion';
import { motionDuration } from '@/sync/personalization';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { t } from '@/text';

/**
 * A drill-in, so it should read as one: the list arrives from the right, the
 * panel behind it from the left. Driven by a shared value rather than by an
 * entering animation — on web those re-parent the node they animate, and this
 * subtree has to stay put under the pointer that is pressing it.
 */
const DRILL_DURATION_MS = 160;
const TAB_SLIDE_DURATION_MS = 220;
const SLIDE_EASING_CSS = 'cubic-bezier(.215, .61, .355, 1)';
const FAST_SPRING = { damping: 20, stiffness: 320, mass: 0.6 } as const;
const useIsomorphicLayoutEffect = Platform.OS === 'web' && typeof window !== 'undefined'
    ? React.useLayoutEffect
    : React.useEffect;

type EngineTabRect = { x: number; y: number; width: number; height: number };

export function measureEngineTabRect(tabNode: unknown, containerNode: unknown): EngineTabRect | null {
    if (!tabNode || typeof tabNode !== 'object') return null;
    const el = tabNode as {
        offsetLeft?: number;
        offsetTop?: number;
        offsetWidth?: number;
        offsetHeight?: number;
        offsetParent?: unknown;
        getBoundingClientRect?: () => { left: number; top: number; width: number; height: number };
    };
    if (
        typeof el.offsetLeft === 'number'
        && typeof el.offsetTop === 'number'
        && typeof el.offsetWidth === 'number'
        && typeof el.offsetHeight === 'number'
        && el.offsetWidth > 0
        && el.offsetHeight > 0
        && (!containerNode || el.offsetParent === containerNode)
    ) {
        return { x: el.offsetLeft, y: el.offsetTop, width: el.offsetWidth, height: el.offsetHeight };
    }
    if (
        typeof el.getBoundingClientRect === 'function'
        && containerNode
        && typeof (containerNode as { getBoundingClientRect?: unknown }).getBoundingClientRect === 'function'
    ) {
        const tabRect = el.getBoundingClientRect();
        const containerRect = (containerNode as { getBoundingClientRect: () => { left: number; top: number } }).getBoundingClientRect();
        if (tabRect.width > 0 && tabRect.height > 0) {
            return {
                x: Math.max(0, tabRect.left - containerRect.left),
                y: Math.max(0, tabRect.top - containerRect.top),
                width: tabRect.width,
                height: tabRect.height,
            };
        }
    }
    return null;
}

const SmoothHeightMeasureContext = React.createContext<(() => void) | null>(null);

function useWebTransitionArmed() {
    const [armed, setArmed] = React.useState(false);
    React.useEffect(() => {
        if (Platform.OS !== 'web') return;
        let done = false;
        const arm = () => {
            if (done) return;
            done = true;
            setArmed(true);
        };
        let innerId = 0;
        let outerId = 0;
        if (typeof requestAnimationFrame === 'function') {
            outerId = requestAnimationFrame(() => {
                innerId = requestAnimationFrame(arm);
            });
        }
        const fallbackTimer = setTimeout(arm, 50);
        return () => {
            done = true;
            if (outerId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(outerId);
            if (innerId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(innerId);
            clearTimeout(fallbackTimer);
        };
    }, []);
    return armed;
}

function SmoothPopoverHeight(props: { children: React.ReactNode; contentKey: string }) {
    const motion = usePersonalizationMotion();
    const innerRef = React.useRef<HTMLDivElement | null>(null);
    const [height, setHeight] = React.useState<number | undefined>(undefined);
    const armed = useWebTransitionArmed();

    const measure = React.useCallback(() => {
        if (Platform.OS !== 'web') return;
        const el = innerRef.current;
        if (!el) return;
        const next = el.offsetHeight || el.scrollHeight;
        if (next > 0) {
            setHeight((prev) => (prev !== undefined && Math.abs(prev - next) < 0.5 ? prev : next));
        }
    }, []);

    useIsomorphicLayoutEffect(() => {
        if (Platform.OS !== 'web') return;
        const el = innerRef.current;
        if (!el) return;
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [measure, props.contentKey]);

    if (Platform.OS !== 'web') {
        return <View>{props.children}</View>;
    }

    const duration = motionDuration(motion, TAB_SLIDE_DURATION_MS);
    return (
        <SmoothHeightMeasureContext.Provider value={measure}>
            <div
                data-testid="composer-model-height-box"
                data-yulor-smooth-height="true"
                style={{
                    height: height !== undefined ? `${height}px` : undefined,
                    overflow: 'hidden',
                    // The card is the only thing that has to follow its height.
                    contain: 'layout style',
                    transition: armed && duration > 0 ? `height ${duration}ms ${SLIDE_EASING_CSS}` : 'none',
                    willChange: armed && duration > 0 ? 'height' : undefined,
                }}
            >
                <div ref={innerRef} style={{ width: '100%', display: 'flow-root' }}>
                    {props.children}
                </div>
            </div>
        </SmoothHeightMeasureContext.Provider>
    );
}

/** On the web `[data-yulor-drill]` in interaction.css slides the page in; native runs it in a worklet. */
const MotionView = (Platform.OS === 'web' ? View : Animated.View) as typeof Animated.View;

/** Props for a page that slides in from `from` px when it appears, or each time `trigger` changes. */
function useDrillIn(from: number, trigger: unknown, skipInitial = false): { style?: object; dataSet?: Record<string, string> } {
    const web = Platform.OS === 'web';
    const motion = usePersonalizationMotion();
    const progress = useSharedValue(1);
    const initialRef = React.useRef(true);
    // Two names for one animation, because the browser only starts an animation whose name has changed.
    const [run, setRun] = React.useState({ trigger, count: skipInitial ? 0 : 1 });
    if (web && run.trigger !== trigger) setRun({ trigger, count: run.count + 1 });
    React.useEffect(() => {
        if (web) return;
        if (skipInitial && initialRef.current) {
            initialRef.current = false;
            return;
        }
        initialRef.current = false;
        const duration = motionDuration(motion, DRILL_DURATION_MS);
        if (duration <= 0) {
            progress.value = 1;
            return;
        }
        progress.value = 0;
        progress.value = withTiming(1, { duration, easing: Easing.out(Easing.cubic) });
    }, [motion, progress, skipInitial, trigger, web]);
    const style = useAnimatedStyle(() => ({
        opacity: progress.value,
        transform: [{ translateX: from * (1 - progress.value) }],
    }));
    if (!web) return { style };
    return run.count > 0 ? { dataSet: { yulorDrill: run.count % 2 ? 'a' : 'b' }, style: { '--yulor-drill-from': `${from}px` } } : {};
}

/**
 * Everything about how the next message gets answered, in one panel.
 *
 * Model, Fast mode, effort and permission are all "how should this be answered",
 * and effort + permission are ordered scales. The model leads because it is
 * picked rather than adjusted, followed immediately by the Fast lightning switch.
 */

export type ComposerModelPanelProps = {
    flavor?: string | null;
    metadata?: Metadata | null;
    modelMode: ModelMode | null;
    availableModels: ModelMode[];
    onModelModeChange?: (model: ModelMode) => void;
    fastMode?: boolean;
    fastModeSupported?: boolean;
    onFastModeChange?: (enabled: boolean) => void;
    effortLevel: EffortLevel | null;
    availableEffortLevels: EffortLevel[];
    onEffortLevelChange?: (level: EffortLevel) => void;
    permissionMode: PermissionMode | null;
    availableModes: PermissionMode[];
    onPermissionModeChange?: (mode: PermissionMode) => void;
    /**
     * Names a permission mode for display. The composer uses it to append the
     * sandbox qualifier, which changes what "never asks" actually means.
     */
    permissionLabel?: (mode: PermissionMode) => string;
    permissionLeading?: (mode: PermissionMode) => React.ReactNode;
    /**
     * Offered only for a live session on an engine that can be left. Picking a
     * model belonging to the other engine is how a switch is requested; the
     * caller owns the confirmation and the handoff.
     */
    onEngineSwitch?: (engine: SwitchableEngine, model: ModelMode) => void;
    allowedEngines?: readonly SwitchableEngine[] | null;
    /** Optional inline engine tabs (used on New Session so engine + model + effort + permission live in one panel). */
    engineTabs?: Array<{ key: string; label: string; active: boolean; onSelect: () => void }>;
    onClose: () => void;
};

export function ComposerModelPanel(props: ComposerModelPanelProps) {
    const { theme } = useUnistyles();
    const currentAccount = useCurrentLmcAccount();
    const [showingModels, setShowingModels] = React.useState(false);
    const panelMotion = useDrillIn(-14, showingModels, true);

    const groups = React.useMemo(() => (
        props.onEngineSwitch ? engineModelGroups(props.flavor, props.metadata, t, props.modelMode?.key, props.allowedEngines, currentAccount.effectivePolicy, { accountRole: currentAccount.role, sessionRole: 'interactive' }) : null
    ), [currentAccount.effectivePolicy, currentAccount.role, props.allowedEngines, props.flavor, props.metadata, props.modelMode?.key, props.onEngineSwitch]);

    const pickModel = React.useCallback((model: ModelMode, chosenEngine?: SwitchableEngine) => {
        hapticsLight();
        const engine = chosenEngine ?? (groups ? engineForModelKey(groups, model.key) : null);
        if (groups && engine && engine !== props.flavor) {
            props.onEngineSwitch?.(engine, model);
            props.onClose();
            return;
        }
        props.onModelModeChange?.(model);
        setShowingModels(false);
    }, [groups, props]);

    const scale = permissionScale(props.flavor, props.availableModes);
    const scaleIndex = scale ? permissionScaleIndex(scale, props.permissionMode?.key) : -1;
    const canOpenModels = props.availableModels.length > 0 && !!props.onModelModeChange;
    const showsFastRow = !!props.onFastModeChange;
    const fastSupported = Boolean(props.fastModeSupported);
    const fastActive = Boolean(props.fastMode) && fastSupported;
    const currentEngine: SwitchableEngine | null = props.flavor === 'claude' || props.flavor === 'codex' || props.flavor === 'agy'
        ? props.flavor
        : null;
    const currentEngineLabel = groups?.[0]?.label ?? (currentEngine ? ENGINE_NAMES[currentEngine] : null);
    const currentEngineIcon = props.modelMode?.providerName
        ? <ProviderIcon kind={props.modelMode.providerKind} size={14} />
        : groups
            ? <ProviderIcon kind={groups[0].engine} size={14} />
            : currentEngine
                ? <ProviderIcon kind={currentEngine} size={14} />
                : null;

    return (
        <SmoothPopoverHeight contentKey={showingModels ? 'models' : `overview:${props.flavor ?? ''}`}>
            {showingModels ? (
                <ModelList
                    groups={groups}
                    fallback={props.availableModels}
                    selectedKey={props.modelMode?.key}
                    disabled={!props.onModelModeChange}
                    onPick={pickModel}
                    onBack={() => setShowingModels(false)}
                />
            ) : (
                <MotionView {...panelMotion}>
                    {props.engineTabs && props.engineTabs.length > 1 && (
                        <>
                            <SlidingCreationEngineBar tabs={props.engineTabs} />
                            <PickerMenuDivider />
                        </>
                    )}
            {canOpenModels && (
                <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={t('agentInput.model.title')}
                    onPress={() => { hapticsLight(); setShowingModels(true); }}
                    style={({ pressed }) => [styles.modelRow, Platform.OS !== 'web' && pressed && { backgroundColor: theme.colors.surfacePressed }]}
                >
                    {currentEngineIcon}
                    <Text style={styles.modelName} numberOfLines={1}>{props.modelMode?.name ?? t('agentInput.model.title')}</Text>
                    {!!currentEngineLabel && <Text style={styles.modelEngine} numberOfLines={1}>{currentEngineLabel}</Text>}
                    <View style={{ flex: 1 }} />
                    <Ionicons name="chevron-forward" size={15} color={theme.colors.textSecondary} />
                </Pressable>
            )}

            {showsFastRow && (
                <>
                    {canOpenModels && <PickerMenuDivider />}
                    <FastModeSwitchRow
                        flavor={props.flavor}
                        active={fastActive}
                        supported={fastSupported}
                        onToggle={() => {
                            if (!fastSupported) return;
                            hapticsLight();
                            props.onFastModeChange?.(!fastActive);
                        }}
                    />
                </>
            )}

            {props.availableEffortLevels.length > 1 && !!props.onEffortLevelChange && (
                <>
                    {(canOpenModels || showsFastRow) && <PickerMenuDivider />}
                    <StopSlider
                        title={t('agentInput.effort.panelTitle')}
                        valueLabel={props.effortLevel?.name ?? props.availableEffortLevels[0].name}
                        leftLabel={t('agentInput.effort.faster')}
                        rightLabel={t('agentInput.effort.smarter')}
                        stepLabels={props.availableEffortLevels.length <= 6
                            ? props.availableEffortLevels.map((level) => level.name)
                            : undefined}
                        count={props.availableEffortLevels.length}
                        index={Math.max(0, props.availableEffortLevels.findIndex((level) => level.key === props.effortLevel?.key))}
                        onChange={(index) => { hapticsLight(); props.onEffortLevelChange?.(props.availableEffortLevels[index]); }}
                    />
                </>
            )}

            {!!props.onPermissionModeChange && scale && scaleIndex >= 0 ? (
                <>
                    <PickerMenuDivider />
                    <StopSlider
                        title={t('agentInput.permissionMode.panelTitle')}
                        valueLabel={props.permissionLabel?.(scale[scaleIndex]) ?? scale[scaleIndex].name}
                        description={scale[scaleIndex].description}
                        leftLabel={t('agentInput.permissionMode.stricter')}
                        rightLabel={t('agentInput.permissionMode.looser')}
                        stepLabels={scale.map((mode) => getPermissionModeShortLabel(mode) ?? mode.name)}
                        tone="permission"
                        cautionAtEnd={isFullAutonomyPermissionKey(scale[scale.length - 1]?.key)}
                        count={scale.length}
                        index={scaleIndex}
                        onChange={(index) => { hapticsLight(); props.onPermissionModeChange?.(scale[index]); }}
                    />
                </>
            ) : !!props.onPermissionModeChange && props.availableModes.length > 0 ? (
                <>
                    <PickerMenuDivider />
                    <PickerMenuTitle>{t('agentInput.permissionMode.panelTitle')}</PickerMenuTitle>
                    {props.availableModes.map((mode) => (
                        <PickerMenuRow
                            key={mode.key}
                            label={props.permissionLabel?.(mode) ?? getPermissionModeMenuLabel(mode)}
                            description={mode.description}
                            selected={props.permissionMode?.key === mode.key}
                            disabled={mode.disabled}
                            leading={props.permissionLeading?.(mode)}
                            onPress={() => { hapticsLight(); props.onPermissionModeChange?.(mode); }}
                        />
                    ))}
                </>
            ) : null}
                </MotionView>
            )}
        </SmoothPopoverHeight>
    );
}

function SlidingCreationEngineBar(props: {
    tabs: Array<{ key: string; label: string; active: boolean; onSelect: () => void }>;
}) {
    const { theme } = useUnistyles();
    const motion = usePersonalizationMotion();
    const armed = useWebTransitionArmed();
    const [barWidth, setBarWidth] = React.useState(0);
    const tabRefs = React.useRef<Array<View | null>>([]);
    const count = Math.max(1, props.tabs.length);
    const activeIndex = Math.max(0, props.tabs.findIndex((tab) => tab.active));
    const duration = motionDuration(motion, TAB_SLIDE_DURATION_MS);
    const segmentWidth = Math.max(0, (barWidth - 6 - 3 * (count - 1)) / count);
    const pillX = useSharedValue(0);

    React.useEffect(() => {
        if (Platform.OS === 'web' || segmentWidth <= 0) return;
        const target = activeIndex * (segmentWidth + 3);
        pillX.value = duration > 0
            ? withTiming(target, { duration, easing: Easing.out(Easing.cubic) })
            : target;
    }, [activeIndex, duration, pillX, segmentWidth]);

    const nativePillStyle = useAnimatedStyle(() => ({
        transform: [{ translateX: pillX.value }],
    }));

    const handleKeyDown = (event: React.KeyboardEvent, current: number) => {
        let next: number;
        if (event.key === 'ArrowRight') next = (current + 1) % props.tabs.length;
        else if (event.key === 'ArrowLeft') next = (current - 1 + props.tabs.length) % props.tabs.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = props.tabs.length - 1;
        else return;
        event.preventDefault();
        tabRefs.current[next]?.focus();
        if (!props.tabs[next].active) {
            hapticsLight();
            props.tabs[next].onSelect();
        }
    };

    const pillBg = theme.dark ? 'rgba(255, 255, 255, 0.11)' : theme.colors.surface;
    const pillShadow = theme.dark ? '0 1px 2px rgba(0, 0, 0, 0.25)' : '0 1px 3px rgba(15, 23, 42, 0.08)';

    return (
        <View
            accessibilityRole="tablist"
            onLayout={Platform.OS === 'web' ? undefined : (event) => setBarWidth(event.nativeEvent.layout.width)}
            style={styles.creationEngineBar}
        >
            {Platform.OS === 'web' ? (
                <div
                    aria-hidden="true"
                    data-testid="creation-engine-tabs-indicator"
                    style={{
                        position: 'absolute',
                        left: 3,
                        top: 3,
                        bottom: 3,
                        pointerEvents: 'none',
                        zIndex: 0,
                        width: `calc((100% - ${6 + 3 * (count - 1)}px) / ${count})`,
                        borderRadius: 8,
                        backgroundColor: pillBg,
                        boxShadow: pillShadow,
                        transform: `translateX(calc(${activeIndex * 100}% + ${activeIndex * 3}px))`,
                        transition: armed && duration > 0 ? `transform ${duration}ms ${SLIDE_EASING_CSS}` : 'none',
                        willChange: armed && duration > 0 ? 'transform' : undefined,
                    }}
                />
            ) : segmentWidth > 0 ? (
                <Animated.View
                    pointerEvents="none"
                    style={[
                        {
                            position: 'absolute',
                            left: 3,
                            top: 3,
                            bottom: 3,
                            width: segmentWidth,
                            borderRadius: 8,
                            backgroundColor: pillBg,
                        },
                        nativePillStyle,
                    ]}
                />
            ) : null}
            {props.tabs.map((tab, i) => (
                <Pressable
                    key={tab.key}
                    ref={(node: View | null) => { tabRefs.current[i] = node; }}
                    interaction="none"
                    dataSet={{ 'yulor-tab': 'true' }}
                    accessibilityRole="tab"
                    accessibilityLabel={tab.label}
                    accessibilityState={{ selected: tab.active }}
                    {...(Platform.OS === 'web' ? {
                        'aria-selected': tab.active,
                        tabIndex: tab.active ? 0 : -1,
                        onKeyDown: (event: React.KeyboardEvent) => handleKeyDown(event, i),
                    } : {})}
                    onPress={() => {
                        if (!tab.active) {
                            hapticsLight();
                            tab.onSelect();
                        }
                    }}
                    style={({ pressed }) => [
                        styles.creationEngineTab,
                        Platform.OS !== 'web' && segmentWidth <= 0 && tab.active && { backgroundColor: pillBg },
                        pressed && { opacity: 0.72 },
                    ]}
                >
                    <ProviderIcon kind={tab.key} size={13} />
                    <Text
                        numberOfLines={1}
                        style={[
                            styles.creationEngineTabText,
                            !tab.active && { color: theme.colors.textSecondary },
                        ]}
                    >
                        {tab.label}
                    </Text>
                </Pressable>
            ))}
        </View>
    );
}

function FastModeSwitchRow(props: {
    flavor?: string | null;
    active: boolean;
    supported: boolean;
    onToggle: () => void;
}) {
    const { theme } = useUnistyles();
    const web = Platform.OS === 'web';
    const thumbX = useSharedValue(props.active ? 20 : 0);
    const iconPulse = useSharedValue(1);

    const motion = usePersonalizationMotion();
    const [taps, setTaps] = React.useState(0);

    React.useEffect(() => {
        if (!web) thumbX.value = withSpring(props.active ? 20 : 0, FAST_SPRING);
    }, [props.active, thumbX, web]);

    const thumbStyle = useAnimatedStyle(() => ({
        transform: [{ translateX: thumbX.value }],
    }));

    const medallionAnimStyle = useAnimatedStyle(() => ({
        transform: [{ scale: iconPulse.value }],
    }));

    const subtitle = !props.supported
        ? ((props.flavor === 'claude' || props.flavor === 'codex')
            ? t('localFeatures.fastModeUnsupported')
            : t('localFeatures.fastModeUnsupportedEngine'))
        : props.active
            ? t('localFeatures.fastModeActive')
            : (props.flavor === 'codex'
                ? t('localFeatures.fastModeCodexHint')
                : t('localFeatures.fastModeClaudeHint'));

    const amberColor = uiTones(theme).warning.fg;
    const rowActiveBg = theme.dark ? 'rgba(245, 158, 11, 0.10)' : 'rgba(245, 158, 11, 0.08)';
    const rowActiveBorder = theme.dark ? 'rgba(245, 158, 11, 0.28)' : 'rgba(217, 119, 6, 0.22)';
    const medallionBg = props.active
        ? (theme.dark ? 'rgba(251, 191, 36, 0.22)' : 'rgba(245, 158, 11, 0.18)')
        : theme.colors.surfaceHighest;

    const webAriaProps = Platform.OS === 'web'
        ? {
            'aria-checked': props.active,
            'aria-disabled': !props.supported ? true : undefined,
        }
        : {};

    return (
        <Pressable
            accessibilityRole="switch"
            accessibilityLabel={t('localFeatures.fastMode')}
            accessibilityState={{ checked: props.active, disabled: !props.supported }}
            disabled={!props.supported}
            onPress={() => {
                if (!props.supported) return;
                if (web) setTaps((count) => count + 1);
                else {
                    iconPulse.value = 1.14;
                    iconPulse.value = withSpring(1, FAST_SPRING);
                }
                props.onToggle();
            }}
            {...webAriaProps}
            style={({ pressed }) => [
                styles.fastRow,
                props.active && {
                    backgroundColor: rowActiveBg,
                    borderColor: rowActiveBorder,
                },
                !props.active && Platform.OS !== 'web' && pressed && props.supported && {
                    backgroundColor: theme.colors.surfacePressed,
                },
                Platform.OS !== 'web' && pressed && props.supported && { opacity: 0.86 },
                !props.supported && styles.fastRowDisabled,
            ]}
        >
            <MotionView
                {...(web && taps > 0 ? ({ dataSet: { yulorTactilePop: taps % 2 ? 'a' : 'b' } } as object) : {})}
                style={[styles.fastMedallion, { backgroundColor: medallionBg }, web ? null : medallionAnimStyle]}
            >
                <Ionicons
                    name={props.active ? 'flash' : 'flash-outline'}
                    size={15}
                    color={props.active ? amberColor : theme.colors.textSecondary}
                />
            </MotionView>
            <View style={styles.fastTextCol}>
                <View style={styles.fastTitleLine}>
                    <Text style={styles.fastTitle} numberOfLines={1}>
                        {t('localFeatures.fastMode')}
                    </Text>
                    {props.active && (
                        <View style={[styles.fastActivePill, { backgroundColor: theme.dark ? 'rgba(251, 191, 36, 0.20)' : 'rgba(245, 158, 11, 0.15)' }]}>
                            <Text style={[styles.fastActivePillText, { color: amberColor }]}>FAST</Text>
                        </View>
                    )}
                </View>
                <Text style={styles.fastSubtitle} numberOfLines={1}>
                    {subtitle}
                </Text>
            </View>
            <View
                pointerEvents="none"
                style={[
                    styles.fastSwitchTrack,
                    {
                        backgroundColor: props.active
                            ? (theme.dark ? '#F59E0B' : '#EA8C00')
                            : theme.colors.surfaceHighest,
                    },
                    props.active && styles.fastSwitchTrackActive,
                ]}
            >
                <MotionView
                    testID="fast-mode-thumb"
                    style={[
                        styles.fastSwitchThumb,
                        { backgroundColor: '#FFFFFF' },
                        web ? ({ transform: `translate3d(${props.active ? 20 : 0}px, 0, 0)`, transition: `transform ${motionDuration(motion, TAB_SLIDE_DURATION_MS)}ms ${SLIDE_EASING_CSS}` } as object) : thumbStyle,
                    ]}
                >
                    <Ionicons
                        name={props.active ? 'flash' : 'flash-outline'}
                        size={11}
                        color={props.active ? '#D97706' : '#94A3B8'}
                    />
                </MotionView>
            </View>
        </Pressable>
    );
}

function SlidingModelEngineTabs(props: {
    groups: EngineModelGroup[];
    selectedEngine: SwitchableEngine;
    idPrefix: string;
    onSelect: (engine: SwitchableEngine) => void;
}) {
    const { theme } = useUnistyles();
    const motion = usePersonalizationMotion();
    const containerRef = React.useRef<unknown>(null);
    const tabNodesRef = React.useRef<Record<string, unknown>>({});
    const layoutsRef = React.useRef<Record<string, EngineTabRect>>({});
    const hasPositionedRef = React.useRef(false);
    const prevSelectedRef = React.useRef<SwitchableEngine | null>(null);
    const [layoutVersion, setLayoutVersion] = React.useState(0);
    const [webThumb, setWebThumb] = React.useState<(EngineTabRect & { animate: boolean }) | null>(null);
    const [nativeThumbReady, setNativeThumbReady] = React.useState(false);

    const thumbX = useSharedValue(0);
    const thumbY = useSharedValue(0);
    const thumbW = useSharedValue(0);
    const thumbH = useSharedValue(0);

    const groupsSignature = React.useMemo(
        () => props.groups.map((g) => `${g.engine}\u0000${g.label}`).join('\u0001'),
        [props.groups],
    );

    const syncWebLayouts = React.useCallback(() => {
        if (Platform.OS !== 'web') return;
        const activeKeys = new Set<string>(props.groups.map((g) => g.engine));
        let changed = false;
        for (const existing of Object.keys(layoutsRef.current)) {
            if (!activeKeys.has(existing)) {
                delete layoutsRef.current[existing];
                delete tabNodesRef.current[existing];
                changed = true;
            }
        }
        const containerNode = containerRef.current;
        for (const group of props.groups) {
            const rect = measureEngineTabRect(tabNodesRef.current[group.engine], containerNode);
            if (!rect) continue;
            const prev = layoutsRef.current[group.engine];
            if (
                !prev
                || Math.abs(prev.x - rect.x) >= 0.5
                || Math.abs(prev.y - rect.y) >= 0.5
                || Math.abs(prev.width - rect.width) >= 0.5
                || Math.abs(prev.height - rect.height) >= 0.5
            ) {
                layoutsRef.current[group.engine] = rect;
                changed = true;
            }
        }
        if (changed) {
            setLayoutVersion((v) => v + 1);
        }
    }, [props.groups]);

    useIsomorphicLayoutEffect(() => {
        if (Platform.OS !== 'web') return;
        syncWebLayouts();
    }, [groupsSignature, props.selectedEngine, syncWebLayouts]);

    React.useEffect(() => {
        if (Platform.OS !== 'web' || typeof window === 'undefined') return;
        const containerNode = containerRef.current as Element | null;
        let ro: ResizeObserver | null = null;
        if (containerNode && typeof ResizeObserver !== 'undefined') {
            ro = new ResizeObserver(() => syncWebLayouts());
            ro.observe(containerNode);
        }
        let cancelled = false;
        const fontSet = typeof document !== 'undefined'
            ? (document as Document & { fonts?: { ready?: Promise<unknown> } }).fonts
            : undefined;
        fontSet?.ready?.then(() => {
            if (!cancelled) syncWebLayouts();
        }).catch(() => {});
        return () => {
            cancelled = true;
            ro?.disconnect();
        };
    }, [groupsSignature, syncWebLayouts]);

    useIsomorphicLayoutEffect(() => {
        const rect = layoutsRef.current[props.selectedEngine];
        if (!rect || rect.width <= 0 || rect.height <= 0) return;
        const selectionChanged = hasPositionedRef.current
            && prevSelectedRef.current !== null
            && prevSelectedRef.current !== props.selectedEngine;
        const duration = selectionChanged ? motionDuration(motion, TAB_SLIDE_DURATION_MS) : 0;

        if (Platform.OS === 'web') {
            setWebThumb((prev) => {
                const animate = duration > 0;
                if (
                    prev
                    && Math.abs(prev.x - rect.x) < 0.5
                    && Math.abs(prev.y - rect.y) < 0.5
                    && Math.abs(prev.width - rect.width) < 0.5
                    && Math.abs(prev.height - rect.height) < 0.5
                    && prev.animate === animate
                ) {
                    return prev;
                }
                return { ...rect, animate };
            });
        } else {
            if (duration <= 0) {
                thumbX.value = rect.x;
                thumbY.value = rect.y;
                thumbW.value = rect.width;
                thumbH.value = rect.height;
            } else {
                const timing = { duration, easing: Easing.out(Easing.cubic) };
                thumbX.value = withTiming(rect.x, timing);
                thumbY.value = withTiming(rect.y, timing);
                thumbW.value = withTiming(rect.width, timing);
                thumbH.value = withTiming(rect.height, timing);
            }
            if (!nativeThumbReady) setNativeThumbReady(true);
        }

        prevSelectedRef.current = props.selectedEngine;
        if (!hasPositionedRef.current) {
            hasPositionedRef.current = true;
        }
    }, [props.selectedEngine, layoutVersion, groupsSignature, motion, nativeThumbReady, thumbX, thumbY, thumbW, thumbH]);

    const handleNativeTabLayout = React.useCallback((engine: SwitchableEngine, event: LayoutChangeEvent) => {
        if (Platform.OS === 'web') {
            syncWebLayouts();
            return;
        }
        const { x, y, width, height } = event.nativeEvent.layout;
        const prev = layoutsRef.current[engine];
        if (
            prev
            && Math.abs(prev.x - x) < 0.5
            && Math.abs(prev.y - y) < 0.5
            && Math.abs(prev.width - width) < 0.5
            && Math.abs(prev.height - height) < 0.5
        ) {
            return;
        }
        layoutsRef.current[engine] = { x, y, width, height };
        setLayoutVersion((v) => v + 1);
    }, [syncWebLayouts]);

    const nativePillStyle = useAnimatedStyle(() => ({
        transform: [{ translateX: thumbX.value }, { translateY: thumbY.value }],
        width: thumbW.value,
        height: thumbH.value,
    }));

    const handleKeyDown = (event: React.KeyboardEvent, current: number) => {
        let next: number;
        if (event.key === 'ArrowRight') next = (current + 1) % props.groups.length;
        else if (event.key === 'ArrowLeft') next = (current - 1 + props.groups.length) % props.groups.length;
        else if (event.key === 'Home') next = 0;
        else if (event.key === 'End') next = props.groups.length - 1;
        else return;
        event.preventDefault();
        const nextEngine = props.groups[next].engine;
        const targetNode = tabNodesRef.current[nextEngine] as { focus?: () => void } | null;
        targetNode?.focus?.();
        if (nextEngine !== props.selectedEngine) {
            hapticsLight();
            props.onSelect(nextEngine);
        }
    };

    const duration = motionDuration(motion, TAB_SLIDE_DURATION_MS);
    const pillBg = theme.dark ? 'rgba(255, 255, 255, 0.09)' : 'rgba(15, 23, 42, 0.055)';
    const pillBorder = theme.dark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.10)';
    const pillActive = Platform.OS === 'web' ? Boolean(webThumb) : nativeThumbReady;

    return (
        <View
            ref={(node) => { containerRef.current = node; }}
            accessibilityRole="tablist"
            testID="composer-model-engine-tabs"
            style={styles.engineTabs}
        >
            {Platform.OS === 'web' && webThumb && (
                <div
                    aria-hidden="true"
                    data-testid="composer-model-engine-tabs-indicator"
                    style={{
                        position: 'absolute',
                        left: 0,
                        top: 0,
                        pointerEvents: 'none',
                        zIndex: 0,
                        borderRadius: 9,
                        boxSizing: 'border-box',
                        backgroundColor: pillBg,
                        border: `1px solid ${pillBorder}`,
                        width: `${webThumb.width}px`,
                        height: `${webThumb.height}px`,
                        transform: `translate3d(${webThumb.x}px, ${webThumb.y}px, 0)`,
                        transition: webThumb.animate && duration > 0
                            ? `transform ${duration}ms ${SLIDE_EASING_CSS}`
                            : 'none',
                        willChange: webThumb.animate && duration > 0 ? 'transform' : undefined,
                    }}
                />
            )}
            {Platform.OS !== 'web' && nativeThumbReady && (
                <Animated.View
                    pointerEvents="none"
                    testID="composer-model-engine-tabs-indicator"
                    style={[
                        {
                            position: 'absolute',
                            left: 0,
                            top: 0,
                            borderRadius: 9,
                            borderWidth: StyleSheet.hairlineWidth,
                            backgroundColor: pillBg,
                            borderColor: pillBorder,
                        },
                        nativePillStyle,
                    ]}
                />
            )}
            {props.groups.map((group, i) => {
                const selected = props.selectedEngine === group.engine;
                return (
                    <Pressable
                        key={group.engine}
                        ref={(node: unknown) => {
                            if (node) tabNodesRef.current[group.engine] = node;
                            else delete tabNodesRef.current[group.engine];
                        }}
                        interaction="none"
                        dataSet={{ 'yulor-tab': 'true' }}
                        nativeID={`${props.idPrefix}-tab-${group.engine}`}
                        accessibilityRole="tab"
                        accessibilityLabel={group.label}
                        accessibilityState={{ selected }}
                        {...(Platform.OS === 'web' ? {
                            'aria-selected': selected,
                            'aria-controls': `${props.idPrefix}-panel-${group.engine}`,
                            tabIndex: selected ? 0 : -1,
                            onKeyDown: (event: React.KeyboardEvent) => handleKeyDown(event, i),
                        } : {})}
                        onLayout={(event) => handleNativeTabLayout(group.engine, event)}
                        onPress={() => {
                            if (!selected) {
                                hapticsLight();
                                props.onSelect(group.engine);
                            }
                        }}
                        style={({ pressed }) => [styles.engineTab, {
                            backgroundColor: selected && !pillActive ? pillBg : 'transparent',
                            borderColor: selected && !pillActive ? pillBorder : 'transparent',
                            opacity: pressed ? 0.6 : 1,
                        }]}
                    >
                        <ProviderIcon kind={group.engine} size={13} />
                        <Text style={[styles.engineTabText, !selected && { color: theme.colors.textSecondary }]}>{group.label}</Text>
                    </Pressable>
                );
            })}
        </View>
    );
}

function ModelList(props: {
    groups: EngineModelGroup[] | null;
    fallback: ModelMode[];
    selectedKey?: string | null;
    disabled?: boolean;
    onPick: (model: ModelMode, engine?: SwitchableEngine) => void;
    onBack: () => void;
}) {
    const { theme } = useUnistyles();
    const listMotion = useDrillIn(14, true);
    const notifyOuterHeight = React.useContext(SmoothHeightMeasureContext);
    const tabsId = React.useId().replace(/[^a-zA-Z0-9_-]/g, '');
    const [browsedEngine, setBrowsedEngine] = React.useState<SwitchableEngine | undefined>(() => props.groups?.find(group => group.current)?.engine);
    const visibleGroup = props.groups?.find(group => group.engine === browsedEngine) ?? props.groups?.[0];

    const renderGroupBody = (
        section: { key: string; title: string | null; hint: string | null; icon?: React.ReactNode; models: ModelMode[]; isCurrentEngine: boolean },
    ) => (
        <View>
            {!!section.title && <PickerMenuSectionHeader title={section.title} hint={section.hint} icon={section.icon} />}
            {section.models.map((model) => (
                <PickerMenuRow
                    key={`${section.key}:${model.key}`}
                    label={model.name}
                    description={section.title ? undefined : model.description}
                    selected={props.selectedKey === model.key && section.isCurrentEngine}
                    disabled={props.disabled || model.disabled}
                    leading={model.providerName ? <ProviderIcon kind={model.providerKind} size={13} /> : undefined}
                    trailing={model.supportsFastMode ? (
                        <Ionicons
                            name="flash-outline"
                            size={12}
                            color={theme.dark ? '#FBBF24' : '#D97706'}
                            style={{ opacity: 0.72 }}
                        />
                    ) : undefined}
                    onPress={() => props.onPick(model, props.groups ? section.key as SwitchableEngine : undefined)}
                />
            ))}
            {section.models.length === 0 && (
                <PickerMenuEmpty>{t('agentInput.model.configureInCli')}</PickerMenuEmpty>
            )}
        </View>
    );

    const hasMultipleGroups = Boolean(props.groups && props.groups.length > 1 && visibleGroup);

    return (
        <MotionView {...listMotion}>
            <Pressable
                accessibilityRole="button"
                onPress={props.onBack}
                style={({ pressed }) => [styles.backRow, Platform.OS !== 'web' && pressed && { backgroundColor: theme.colors.surfacePressed }]}
            >
                <Ionicons name="chevron-back" size={15} color={theme.colors.textSecondary} />
                <Text style={styles.backLabel}>{t('agentInput.model.title')}</Text>
            </Pressable>
            {hasMultipleGroups && props.groups && visibleGroup && (
                <SlidingModelEngineTabs
                    groups={props.groups}
                    selectedEngine={visibleGroup.engine}
                    idPrefix={`composer-model-${tabsId}`}
                    onSelect={setBrowsedEngine}
                />
            )}
            <PickerMenuDivider />
            {hasMultipleGroups && props.groups && visibleGroup ? (
                <StableTabPanels
                    fitContent
                    animateHeight={false}
                    onHeightCommit={notifyOuterHeight ?? undefined}
                    selected={visibleGroup.engine}
                    idPrefix={`composer-model-${tabsId}`}
                    testID="composer-model-engine-panels"
                    items={props.groups.map((group) => ({
                        value: group.engine,
                        children: renderGroupBody({
                            key: group.engine,
                            title: group.label,
                            hint: group.current ? t('agentInput.model.engineCurrentHint') : t('agentInput.model.engineSwitchHint'),
                            icon: <ProviderIcon kind={group.engine} size={14} />,
                            models: group.models,
                            isCurrentEngine: group.current,
                        }),
                    }))}
                />
            ) : (
                renderGroupBody(visibleGroup ? {
                    key: visibleGroup.engine,
                    title: visibleGroup.label,
                    hint: visibleGroup.current ? t('agentInput.model.engineCurrentHint') : t('agentInput.model.engineSwitchHint'),
                    icon: <ProviderIcon kind={visibleGroup.engine} size={14} />,
                    models: visibleGroup.models,
                    isCurrentEngine: visibleGroup.current,
                } : {
                    key: 'models',
                    title: null,
                    hint: null,
                    models: props.fallback,
                    isCurrentEngine: true,
                })
            )}
        </MotionView>
    );
}

const styles = StyleSheet.create((theme) => ({
    engineTabs: { position: 'relative', flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 8, paddingHorizontal: 6, paddingBottom: 4 },
    engineTab: { zIndex: 1, flexDirection: 'row', alignItems: 'center', gap: 5, paddingHorizontal: 9, paddingVertical: 6, borderRadius: 9, borderWidth: StyleSheet.hairlineWidth },
    engineTabText: { fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default('semiBold') },
    creationEngineBar: {
        position: 'relative',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 3,
        marginHorizontal: 8,
        marginTop: 4,
        marginBottom: 4,
        padding: 3,
        borderRadius: 11,
        backgroundColor: theme.dark ? 'rgba(255, 255, 255, 0.045)' : 'rgba(15, 23, 42, 0.045)',
    },
    creationEngineTab: {
        zIndex: 1,
        flex: 1,
        minWidth: 0,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 5,
        minHeight: 30,
        paddingHorizontal: 8,
        paddingVertical: 5,
        borderRadius: 8,
    },
    creationEngineTabText: {
        fontSize: 12.5,
        lineHeight: 16,
        flexShrink: 1,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    modelRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 7,
        minHeight: 38,
        paddingHorizontal: 10,
        marginHorizontal: 6,
        marginTop: Platform.OS === 'web' ? 0 : 2,
        borderRadius: 10,
    },
    modelName: { fontSize: 15, lineHeight: 22, color: theme.colors.text, ...Typography.default('semiBold') },
    modelEngine: { fontSize: 12, lineHeight: 22, color: theme.colors.textSecondary, flexShrink: 1, ...Typography.default() },
    fastRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minHeight: 46,
        paddingHorizontal: 10,
        paddingVertical: 7,
        marginHorizontal: 6,
        marginTop: 6,
        borderRadius: 10,
        borderWidth: StyleSheet.hairlineWidth,
        borderColor: 'transparent',
        ...Platform.select({
            web: { cursor: 'pointer', userSelect: 'none' } as any,
            default: {},
        }),
    },
    fastRowDisabled: {
        opacity: 0.55,
        ...Platform.select({
            web: { cursor: 'not-allowed' } as any,
            default: {},
        }),
    },
    fastMedallion: {
        width: 28,
        height: 28,
        borderRadius: 9,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    fastTextCol: {
        flex: 1,
        minWidth: 0,
        gap: 1,
    },
    fastTitleLine: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
    },
    fastTitle: {
        fontSize: 13,
        lineHeight: 18,
        color: theme.colors.text,
        ...Typography.default('semiBold'),
    },
    fastActivePill: {
        paddingHorizontal: 5,
        paddingVertical: 1,
        borderRadius: 5,
    },
    fastActivePillText: {
        fontSize: 9.5,
        lineHeight: 12,
        letterSpacing: 0.5,
        ...Typography.default('semiBold'),
    },
    fastSubtitle: {
        fontSize: 11,
        lineHeight: 15,
        color: theme.colors.textSecondary,
        ...Typography.default(),
    },
    fastSwitchTrack: {
        width: 46,
        height: 26,
        borderRadius: 13,
        padding: 2,
        justifyContent: 'center',
        flexShrink: 0,
    },
    fastSwitchTrackActive: Platform.select({
        web: { boxShadow: '0 0 10px rgba(245, 158, 11, 0.32)' } as any,
        default: {},
    }),
    fastSwitchThumb: {
        width: 22,
        height: 22,
        borderRadius: 11,
        alignItems: 'center',
        justifyContent: 'center',
        ...Platform.select({
            web: { boxShadow: '0 1px 4px rgba(0,0,0,0.18)' },
            default: { shadowColor: '#000', shadowOpacity: 0.18, shadowRadius: 3, shadowOffset: { width: 0, height: 1 }, elevation: 2 },
        }),
    },
    backRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        minHeight: 34,
        paddingHorizontal: 10,
        marginHorizontal: 6,
        marginTop: Platform.OS === 'web' ? 0 : 2,
        borderRadius: 10,
    },
    backLabel: { fontSize: 13.5, lineHeight: 22, color: theme.colors.text, ...Typography.default('semiBold') },
}));
