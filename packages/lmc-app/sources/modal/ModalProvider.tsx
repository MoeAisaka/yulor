import React, { createContext, useContext, useState, useEffect, useLayoutEffect, useCallback } from 'react';
import { Platform } from 'react-native';
import { ModalState, ModalConfig, ModalContextValue } from './types';
import { Modal } from './ModalManager';
import { WebAlertModal } from './components/WebAlertModal';
import { WebPromptModal } from './components/WebPromptModal';
import { CustomModal } from './components/CustomModal';
import { isModalDismissible } from './modalDismissal';
import { ImagePreviewLayer, closeImagePreview, isImagePreviewOpen } from '@/components/ImagePreviewModal';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const ModalContext = createContext<ModalContextValue | undefined>(undefined);

export function useModal() {
    const context = useContext(ModalContext);
    if (!context) {
        throw new Error('useModal must be used within a ModalProvider');
    }
    return context;
}

export function ModalProvider({ children }: { children: React.ReactNode }) {
    const [state, setState] = useState<ModalState>({
        modals: []
    });

    const generateId = useCallback(() => {
        return Date.now().toString(36) + Math.random().toString(36).substr(2);
    }, []);

    const showModal = useCallback((config: Omit<ModalConfig, 'id'>): string => {
        const id = generateId();
        const modalConfig: ModalConfig = { ...config, id } as ModalConfig;

        setState(prev => ({
            // Drop any surface already playing its exit animation so a follow-up modal opens cleanly without lingering behind it.
            modals: [
                ...prev.modals.filter(modal => !(modal.type === 'custom' && modal.exiting)),
                modalConfig,
            ]
        }));

        return id;
    }, [generateId]);

    const hideModal = useCallback((id: string) => {
        setState(prev => ({
            modals: prev.modals.flatMap(modal => modal.id !== id ? [modal]
                : modal.type === 'custom' && modal.animateExit && prev.modals.at(-1)?.id === id
                    ? [{ ...modal, exiting: true }] : [])
        }));
    }, []);

    const removeModal = useCallback((id: string) => {
        setState(prev => ({ modals: prev.modals.filter(modal => modal.id !== id) }));
    }, []);

    const hideAllModals = useCallback(() => {
        closeImagePreview();
        setState({ modals: [] });
    }, []);

    const dismissModal = useCallback((modal: ModalConfig) => {
        if (modal.type === 'confirm') {
            Modal.resolveConfirm(modal.id, false);
        } else if (modal.type === 'prompt') {
            Modal.resolvePrompt(modal.id, null);
        }
        hideModal(modal.id);
    }, [hideModal]);

    const dismissTopModal = useCallback(() => {
        if (isImagePreviewOpen()) {
            closeImagePreview();
            return true;
        }
        const currentModal = state.modals[state.modals.length - 1];
        if (!currentModal) {
            return false;
        }
        if (currentModal.type === 'custom' && currentModal.exiting) {
            return true;
        }
        if (!isModalDismissible(currentModal)) {
            return true;
        }
        dismissModal(currentModal);
        return true;
    }, [dismissModal, state.modals]);

    // Register before child passive effects fire (e.g. OAuth callback handlers on initial mount).
    useIsomorphicLayoutEffect(() => {
        Modal.setFunctions(showModal, hideModal, hideAllModals);
    }, [showModal, hideModal, hideAllModals]);

    const contextValue: ModalContextValue = {
        state,
        showModal,
        hideModal,
        hideAllModals,
        dismissTopModal
    };

    const renderModal = (modal: ModalConfig, index: number) => {
        if (modal.type === 'alert') {
            return (
                <WebAlertModal
                    key={modal.id}
                    config={modal}
                    onClose={() => hideModal(modal.id)}
                />
            );
        }
        if (modal.type === 'confirm') {
            return (
                <WebAlertModal
                    key={modal.id}
                    config={modal}
                    onClose={() => hideModal(modal.id)}
                    onConfirm={(value) => {
                        Modal.resolveConfirm(modal.id, value);
                        hideModal(modal.id);
                    }}
                />
            );
        }
        if (modal.type === 'prompt') {
            return (
                <WebPromptModal
                    key={modal.id}
                    config={modal}
                    onClose={() => hideModal(modal.id)}
                    onConfirm={(value) => {
                        Modal.resolvePrompt(modal.id, value);
                        hideModal(modal.id);
                    }}
                />
            );
        }
        return (
            <CustomModal
                key={modal.id}
                config={modal}
                stacked={index > 0}
                onClose={() => hideModal(modal.id)}
                onExitComplete={() => removeModal(modal.id)}
            />
        );
    };

    const currentModal = state.modals[state.modals.length - 1];
    // On web, keep covered modals mounted in portal order so nested dialogs or confirm prompts never wipe parent state.
    // On native iOS/Android, UIKit only presents one <Modal> at a time, so render only the active top modal.
    const renderedModals = Platform.OS === 'web'
        ? state.modals
        : (currentModal ? [currentModal] : []);

    return (
        <ModalContext.Provider value={contextValue}>
            {children}
            {renderedModals.map((modal, index) => renderModal(modal, index))}
            <ImagePreviewLayer />
        </ModalContext.Provider>
    );
}
