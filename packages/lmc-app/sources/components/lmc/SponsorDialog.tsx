import * as React from 'react';
import { Modal as RNModal, Platform, View, useWindowDimensions } from 'react-native';
import { Image } from 'expo-image';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { AnimatedBlurBackdrop } from '@/components/AnimatedOverlay';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { lmcElevation, lmcSurfaceBorder } from './elevation';
import { renderOnboardingOverlayPortal } from './onboardingPortal';
import { t } from '@/text';

const SPONSOR_QR = require('@/assets/images/sponsor-wechat.jpg');

const stopPropagation = (e: { stopPropagation: () => void }) => e.stopPropagation();
const webEventHandlers = Platform.OS === 'web'
    ? { onClick: stopPropagation, onPointerDown: stopPropagation, onTouchStart: stopPropagation }
    : {};

const styles = StyleSheet.create((theme) => ({
    card: {
        borderRadius: 20,
        backgroundColor: theme.colors.surface,
        paddingHorizontal: 18,
        paddingTop: 16,
        paddingBottom: 18,
        alignItems: 'center',
    },
    header: {
        width: '100%',
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        marginBottom: 14,
    },
    titleGroup: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 9,
        flex: 1,
        minWidth: 0,
    },
    medallion: {
        width: 30,
        height: 30,
        borderRadius: 9,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    title: {
        fontSize: 16,
        lineHeight: 22,
        color: theme.colors.text,
        flexShrink: 1,
        ...Typography.default('semiBold'),
    },
    closeBtn: {
        width: 30,
        height: 30,
        borderRadius: 15,
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
    },
    qrFrame: {
        padding: 10,
        borderRadius: 16,
        backgroundColor: '#FFFFFF',
        borderWidth: 1,
        borderColor: theme.dark ? 'rgba(255, 255, 255, 0.14)' : 'rgba(15, 23, 42, 0.08)',
        marginBottom: 12,
    },
    scanHint: {
        fontSize: 13.5,
        lineHeight: 20,
        color: theme.colors.text,
        textAlign: 'center',
        marginBottom: 6,
        ...Typography.default('semiBold'),
    },
    footnote: {
        fontSize: 12,
        lineHeight: 18,
        color: theme.colors.textSecondary,
        textAlign: 'center',
        paddingHorizontal: 6,
        ...Typography.default(),
    },
}));

function SponsorCard({ onClose }: { onClose?: () => void }) {
    const { theme } = useUnistyles();
    const { width } = useWindowDimensions();
    const cardWidth = Math.min(340, width - 32);
    const qrSize = Math.min(248, cardWidth - 58);

    return (
        <View
            testID="sponsor-dialog"
            style={[
                styles.card,
                lmcSurfaceBorder(theme),
                lmcElevation(theme, 4),
                { width: cardWidth },
            ]}
        >
            <View style={styles.header}>
                <View style={styles.titleGroup}>
                    <View
                        style={[
                            styles.medallion,
                            {
                                backgroundColor: theme.dark
                                    ? 'rgba(251, 191, 36, 0.16)'
                                    : 'rgba(245, 158, 11, 0.12)',
                            },
                        ]}
                    >
                        <Ionicons
                            name="cafe-outline"
                            size={17}
                            color={theme.dark ? '#FBBF24' : '#B45309'}
                        />
                    </View>
                    <Text numberOfLines={1} style={styles.title}>
                        {t('lmc.about.sponsor')}
                    </Text>
                </View>
                <Pressable
                    testID="sponsor-dialog-close"
                    accessibilityRole="button"
                    accessibilityLabel={t('lmc.common.close')}
                    onPress={onClose}
                    style={({ pressed }) => [
                        styles.closeBtn,
                        Platform.OS !== 'web' && pressed && { backgroundColor: theme.colors.surfacePressed },
                    ]}
                >
                    <Ionicons name="close" size={18} color={theme.colors.textSecondary} />
                </Pressable>
            </View>

            <View style={styles.qrFrame}>
                <Image
                    source={SPONSOR_QR}
                    accessibilityLabel={t('lmc.about.sponsor')}
                    style={{ width: qrSize, height: qrSize, borderRadius: 10 }}
                />
            </View>

            <Text style={styles.scanHint}>{t('lmc.about.sponsorScanHint')}</Text>
            <Text style={styles.footnote}>{t('lmc.about.sponsorFootnote')}</Text>
        </View>
    );
}

/**
 * Floating frosted-backdrop overlay that stacks directly above an open Settings
 * modal without unmounting it (ModalProvider only renders one modal at a time).
 */
export function SponsorOverlay({ visible, onClose }: { visible: boolean; onClose: () => void }) {
    const { theme } = useUnistyles();

    React.useEffect(() => {
        if (!visible || Platform.OS !== 'web' || typeof window === 'undefined') return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
            onClose();
        };
        window.addEventListener('keydown', onKeyDown, true);
        return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [visible, onClose]);

    if (!visible) return null;

    if (Platform.OS === 'web') {
        const scrimColor = theme.dark ? 'rgba(0, 0, 0, 0.48)' : 'rgba(15, 23, 42, 0.28)';
        return renderOnboardingOverlayPortal(
            <View
                testID="sponsor-overlay-backdrop"
                {...webEventHandlers}
                style={{
                    position: 'fixed' as any,
                    top: 0,
                    left: 0,
                    right: 0,
                    bottom: 0,
                    zIndex: 10200,
                    alignItems: 'center',
                    justifyContent: 'center',
                    backgroundColor: scrimColor,
                    backdropFilter: 'blur(8px)',
                    WebkitBackdropFilter: 'blur(8px)',
                    pointerEvents: 'auto' as any,
                } as any}
            >
                <Pressable
                    testID="sponsor-dialog-backdrop-dismiss"
                    interaction="none"
                    accessible={false}
                    focusable={false}
                    importantForAccessibility="no"
                    onPress={onClose}
                    style={StyleSheet.absoluteFillObject}
                />
                <SponsorCard onClose={onClose} />
            </View>,
        );
    }

    return (
        <RNModal visible transparent animationType="fade" onRequestClose={onClose}>
            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
                <AnimatedBlurBackdrop
                    blurIntensity={44}
                    dimColor="rgba(0, 0, 0, 0.42)"
                    onPress={onClose}
                />
                <SponsorCard onClose={onClose} />
            </View>
        </RNModal>
    );
}

export function SponsorDialog({ onClose }: { onClose?: () => void }) {
    const { width, height } = useWindowDimensions();

    return (
        <View
            pointerEvents="box-none"
            style={{ width, height, alignItems: 'center', justifyContent: 'center' }}
        >
            <Pressable
                interaction="none"
                accessible={false}
                focusable={false}
                importantForAccessibility="no"
                onPress={onClose}
                style={StyleSheet.absoluteFillObject}
            />
            <SponsorCard onClose={onClose} />
        </View>
    );
}

export function openSponsorDialog() {
    Modal.show({
        component: SponsorDialog,
        props: {},
        blurBackdrop: true,
    });
}
