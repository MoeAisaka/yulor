import React from 'react';
import { Platform } from 'react-native';
import { BaseModal } from './BaseModal';
import { CustomModalConfig } from '../types';
import { CommandPaletteModal } from '@/components/CommandPalette/CommandPaletteModal';
import { CommandPalette } from '@/components/CommandPalette';

interface CustomModalProps {
    config: CustomModalConfig;
    stacked?: boolean;
    onClose: () => void;
    onExitComplete?: () => void;
}

export function CustomModal({ config, stacked = false, onClose, onExitComplete }: CustomModalProps) {
    const Component = config.component;
    
    // Use special modal wrapper for CommandPalette with animation support
    if (Component === CommandPalette) {
        return <CommandPaletteWithAnimation config={config} onClose={onClose} />;
    }
    
    return (
        <BaseModal
            visible={!config.exiting}
            onExitComplete={(config.animateExit ?? Platform.OS === 'web') ? onExitComplete : undefined}
            onClose={onClose}
            closeOnBackdrop={config.dismissible !== false}
            closeOnRequestClose={config.dismissible !== false}
            blurBackdrop={config.blurBackdrop}
            staticWebPresentation={config.staticWebPresentation ?? true}
            stacked={stacked}
        >
            <Component {...config.props} onClose={onClose} />
        </BaseModal>
    );
}

// Helper component to manage CommandPalette animation state
function CommandPaletteWithAnimation({ config, onClose }: CustomModalProps) {
    const [isClosing, setIsClosing] = React.useState(false);
    const handleClose = React.useCallback(() => setIsClosing(true), []);

    return (
        <CommandPaletteModal visible={!isClosing} onClose={handleClose} onExited={onClose}>
            <CommandPalette {...config.props} onClose={handleClose} />
        </CommandPaletteModal>
    );
}
