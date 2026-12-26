import { usePersonalizationMotion } from '@/hooks/usePersonalizationMotion';
import { motionDuration } from '@/sync/personalization';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
    View,
    Modal,
    TouchableWithoutFeedback,
    Animated,
    StyleSheet,
    KeyboardAvoidingView,
    Platform
} from 'react-native';
import { AnimatedBlurBackdrop } from '@/components/AnimatedOverlay';
import { CompactControlTextContext, InteractiveControlTextContext, ModalSelectableTextContext } from '@/components/textLayoutContext';

// On web, stop events from propagating to expo-router's modal overlay
// which intercepts clicks when it applies pointer-events: none to body
const stopPropagation = (e: { stopPropagation: () => void }) => e.stopPropagation();
const webEventHandlers = Platform.OS === 'web'
    ? { onClick: stopPropagation, onPointerDown: stopPropagation, onTouchStart: stopPropagation }
    : {};

// A local preview can stay mounted underneath another custom modal.
let openStaticWebModals = 0;
const staticWebModalAttribute = 'data-lmc-static-modal-open';
/** Just past the 130ms CSS exit in interaction.css, so the last frame is already transparent. */
const STATIC_WEB_EXIT_MS = 135;

/**
 * Text in a dialog can be selected unless it labels a control. Context crosses the portal, so a
 * dialog rendered from within a button also drops what that button said about its own label.
 */
function ModalTextScope({ children }: { children: React.ReactNode }) {
    return (
        <ModalSelectableTextContext.Provider value={true}>
            <InteractiveControlTextContext.Provider value={false}>
                <CompactControlTextContext.Provider value={false}>{children}</CompactControlTextContext.Provider>
            </InteractiveControlTextContext.Provider>
        </ModalSelectableTextContext.Provider>
    );
}

/**
 * A dialog on its way out must not hold the keyboard. React Native Web traps focus until the dialog is
 * unmounted, then hands it back to whatever had it before, so without this a composer focused right
 * after closing would lose the focus twice.
 */
function useReleasedFocus(leaving: boolean) {
    const panel = useRef<View>(null);
    const [opener] = useState(() => (Platform.OS === 'web' && typeof document !== 'undefined' ? document.activeElement as HTMLElement | null : null));
    useLayoutEffect(() => {
        const node = panel.current as unknown as HTMLElement | null;
        if (!leaving || typeof document === 'undefined' || !node?.isConnected) return;
        // The trap wraps the panel from outside, so its whole portal goes inert.
        let layer = node;
        while (layer.parentElement && layer.parentElement !== document.body) layer = layer.parentElement;
        const held = document.activeElement;
        layer.setAttribute('inert', '');
        if (held && layer.contains(held)) {
            if (opener?.isConnected && opener !== document.body) opener.focus({ preventScroll: true });
            else (held as HTMLElement).blur?.();
        }
        return () => {
            layer.removeAttribute('inert');
            const current = document.activeElement as HTMLElement | null;
            // Runs after the trap has handed the focus back.
            setTimeout(() => {
                if (current && current !== document.body && current.isConnected && !layer.contains(current) && document.activeElement !== current && (document.activeElement === opener || document.activeElement === document.body)) current.focus({ preventScroll: true });
            }, 0);
        };
    }, [leaving, opener]);
    return panel;
}

interface BaseModalProps {
    visible: boolean;
    onClose?: () => void;
    children: React.ReactNode;
    animationType?: 'fade' | 'slide' | 'none';
    transparent?: boolean;
    closeOnBackdrop?: boolean;
    closeOnRequestClose?: boolean;
    blurBackdrop?: boolean;
    staticWebPresentation?: boolean;
    /** True when another modal sits below this one on web, giving the upper backdrop a clearer dim scrim. */
    stacked?: boolean;
    onExitComplete?: () => void;
}

export function BaseModal({
    visible,
    onClose,
    children,
    animationType = 'fade',
    transparent = true,
    closeOnBackdrop = true,
    closeOnRequestClose = true,
    blurBackdrop = false,
    staticWebPresentation,
    stacked = false,
    onExitComplete,
}: BaseModalProps) {
    const motion = usePersonalizationMotion();
    const staticWeb = Platform.OS === 'web' && (staticWebPresentation ?? blurBackdrop);
    const fadeAnim = useRef(new Animated.Value(0)).current;
    const exitCallback = useRef(onExitComplete);
    exitCallback.current = onExitComplete;
    // A modal that was covered mid-exit comes back already closed: it must not flash again.
    const hasOpened = useRef(visible);

    const panel = useReleasedFocus(staticWeb && !visible && !!onExitComplete && hasOpened.current);

    useLayoutEffect(() => {
        if (!staticWeb || !visible || typeof document === 'undefined') return;
        const root = document.documentElement;
        openStaticWebModals += 1;
        if (openStaticWebModals === 1) root.setAttribute(staticWebModalAttribute, '');
        return () => {
            openStaticWebModals -= 1;
            if (openStaticWebModals === 0) root.removeAttribute(staticWebModalAttribute);
        };
    }, [staticWeb, visible]);

    useEffect(() => {
        if (staticWeb) {
            if (visible) {
                hasOpened.current = true;
                return;
            }
            if (!exitCallback.current) return;
            if (motion === 'off' || !hasOpened.current) {
                exitCallback.current();
                return;
            }
            const timer = setTimeout(() => exitCallback.current?.(), STATIC_WEB_EXIT_MS);
            return () => clearTimeout(timer);
        }
        const animation = Animated.timing(fadeAnim, {
            toValue: visible ? 1 : 0,
            duration: motionDuration(motion, 200),
            useNativeDriver: true,
        });
        animation.start(({ finished }) => {
            if (finished && !visible) exitCallback.current?.();
        });
        return () => animation.stop();
    }, [visible, fadeAnim, motion, staticWeb]);

    const handleBackdropPress = () => {
        if (visible && closeOnBackdrop && onClose) {
            onClose();
        }
    };

    if (staticWeb) {
        const state = visible ? 'open' : 'closing';
        return (
            <Modal
                visible={visible || (!!onExitComplete && hasOpened.current)}
                transparent={transparent}
                animationType="none"
                onRequestClose={closeOnRequestClose ? onClose : () => {}}
            >
                <KeyboardAvoidingView
                    style={[styles.container, styles.staticContainer]}
                    behavior="height"
                    {...webEventHandlers}
                    {...{ dataSet: { lmcStaticModal: 'true' } }}
                >
                    <TouchableWithoutFeedback accessible={false} focusable={false} onPress={handleBackdropPress}>
                        <View
                            {...({ dataSet: { yulorModalBackdrop: 'true', state } } as object)}
                            style={[styles.backdrop, stacked ? styles.stackedStaticBackdrop : styles.staticBackdrop]}
                        />
                    </TouchableWithoutFeedback>
                    <View
                        ref={panel}
                        {...({ dataSet: { yulorModalPanel: 'true', state } } as object)}
                        pointerEvents={visible ? 'auto' : 'none'}
                        style={styles.content}
                    >
                        <ModalTextScope>{children}</ModalTextScope>
                    </View>
                </KeyboardAvoidingView>
            </Modal>
        );
    }

    return (
        <Modal
            visible={visible || !!onExitComplete}
            transparent={transparent}
            // On web, BaseModal drives its own fadeAnim; keeping RNW Modal animationType="none" avoids double-fading
            // and activates the top modal immediately in RNW's stack so lower focus traps cannot steal input focus.
            animationType={Platform.OS === 'web' || onExitComplete || motion === 'off' ? 'none' : animationType}
            onRequestClose={closeOnRequestClose ? onClose : () => {}}
        >
            <KeyboardAvoidingView
                style={styles.container}
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
                {...webEventHandlers}
            >
                {Platform.OS === 'web' ? (
                    <TouchableWithoutFeedback accessible={false} focusable={false} onPress={handleBackdropPress}>
                        <Animated.View
                            style={[
                                styles.backdrop,
                                blurBackdrop && ({ backgroundColor: 'rgba(0, 0, 0, 0.08)', backdropFilter: 'blur(5px)', WebkitBackdropFilter: 'blur(5px)' } as any),
                                {
                                    opacity: fadeAnim.interpolate({
                                        inputRange: [0, 1],
                                        outputRange: [0, blurBackdrop ? 1 : 0.5],
                                    }),
                                },
                            ]}
                        />
                    </TouchableWithoutFeedback>
                ) : (
                    <Animated.View style={[StyleSheet.absoluteFillObject, { opacity: fadeAnim }]}>
                      <AnimatedBlurBackdrop
                        blurIntensity={44}
                        dimColor="rgba(0, 0, 0, 0.42)"
                        onPress={handleBackdropPress}
                      />
                    </Animated.View>
                )}
                
                <Animated.View
                    pointerEvents={visible ? 'auto' : 'none'}
                    style={[
                        styles.content,
                        {
                            opacity: fadeAnim,
                            transform: [{
                                scale: fadeAnim.interpolate({
                                    inputRange: [0, 1],
                                    outputRange: [motion === 'full' ? 0.985 : 1, 1]
                                })
                            }]
                        }
                    ]}
                >
                    <ModalTextScope>{children}</ModalTextScope>
                </Animated.View>
            </KeyboardAvoidingView>
        </Modal>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        justifyContent: 'center',
        alignItems: 'center',
        // On web, ensure modal can receive pointer events when body has pointer-events: none
        ...Platform.select({ web: { pointerEvents: 'auto' as const } })
    },
    backdrop: {
        ...StyleSheet.absoluteFillObject,
        backgroundColor: 'black',
    },
    staticContainer: {
        overflow: 'hidden',
    },
    staticBackdrop: {
        backgroundColor: 'rgba(0, 0, 0, 0.08)',
    },
    stackedStaticBackdrop: {
        backgroundColor: 'rgba(0, 0, 0, 0.28)',
    },
    content: {
        zIndex: 1
    }
});
