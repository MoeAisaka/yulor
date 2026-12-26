import React, { useEffect, useRef } from 'react';
import {
    View,
    Modal,
    TouchableWithoutFeedback,
    Animated,
    StyleSheet,
    KeyboardAvoidingView,
    Platform
} from 'react-native';
import { LocalBlurHalo } from '@/components/AnimatedOverlay';
import { currentMotion } from '@/hooks/usePaneMotion';
import { motionDuration } from '@/sync/personalization';

interface CommandPaletteModalProps {
    visible: boolean;
    /** Asks for the palette to close; whoever holds it turns `visible` off. */
    onClose: () => void;
    /** Runs once the way out has played. */
    onExited: () => void;
    children: React.ReactNode;
}

export function CommandPaletteModal({
    visible,
    onClose,
    onExited,
    children
}: CommandPaletteModalProps) {
    const fadeAnim = useRef(new Animated.Value(0)).current;
    const scaleAnim = useRef(new Animated.Value(currentMotion() === 'full' ? 0.95 : 1)).current;
    const exited = useRef(onExited);
    exited.current = onExited;

    useEffect(() => {
        const motion = currentMotion();
        const small = motion === 'full' ? 0.95 : 1;
        const run = Animated.parallel(visible ? [
            Animated.timing(fadeAnim, { toValue: 1, duration: motionDuration(motion, 200), useNativeDriver: true }),
            motion === 'full'
                ? Animated.spring(scaleAnim, { toValue: 1, friction: 10, tension: 60, useNativeDriver: true })
                : Animated.timing(scaleAnim, { toValue: 1, duration: 0, useNativeDriver: true }),
        ] : [
            Animated.timing(fadeAnim, { toValue: 0, duration: motionDuration(motion, 150), useNativeDriver: true }),
            Animated.timing(scaleAnim, { toValue: small, duration: motionDuration(motion, 150), useNativeDriver: true }),
        ]);
        run.start(({ finished }) => { if (finished && !visible) exited.current(); });
        return () => run.stop();
    }, [visible, fadeAnim, scaleAnim]);

    return (
        <Modal
            visible
            transparent={true}
            animationType="none"
            onRequestClose={onClose}
        >
            <KeyboardAvoidingView 
                style={styles.container}
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            >
                <TouchableWithoutFeedback onPress={onClose}>
                    <Animated.View 
                        style={[
                            Platform.OS === 'web' ? styles.backdrop : styles.nativeBackdrop,
                            {
                                opacity: fadeAnim.interpolate({
                                    inputRange: [0, 1],
                                    outputRange: [0, 0.7]
                                })
                            }
                        ]}
                    >
                        {Platform.OS !== 'web' && <View pointerEvents="none" style={styles.backdropScrim} />}
                    </Animated.View>
                </TouchableWithoutFeedback>
                
                <Animated.View
                    style={[
                        styles.content,
                        {
                            opacity: fadeAnim,
                            transform: [{ scale: scaleAnim }]
                        }
                    ]}
                >
                    {Platform.OS !== 'web' && <LocalBlurHalo borderRadius={24} expansion={18} blurIntensity={38} />}
                    {children}
                </Animated.View>
            </KeyboardAvoidingView>
        </Modal>
    );
}

const styles = StyleSheet.create({
    container: {
        flex: 1,
        justifyContent: 'flex-start',
        alignItems: 'center',
        // Position at 30% from top of viewport
        ...(Platform.OS === 'web' ? {
            paddingTop: '30vh',
        } as any : {
            paddingTop: 200, // Fallback for native
        })
    },
    backdrop: {
        ...StyleSheet.absoluteFillObject,
        backgroundColor: 'rgba(15, 15, 15, 0.75)',
    },
    nativeBackdrop: {
        ...StyleSheet.absoluteFillObject,
    },
    backdropScrim: {
        ...StyleSheet.absoluteFillObject,
        backgroundColor: 'rgba(0, 0, 0, 0.14)',
    },
    content: {
        zIndex: 1,
        width: '90%',
        maxWidth: 800, // Increased from 640
    }
});
