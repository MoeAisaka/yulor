import { Platform, Alert } from 'react-native';
import { t } from '@/text';
import { AlertButton, ModalConfig, CustomModalConfig, IModal } from './types';

const MAX_PENDING_ALERTS = 10;

class ModalManagerClass implements IModal {
    private showModalFn: ((config: Omit<ModalConfig, 'id'>) => string) | null = null;
    private hideModalFn: ((id: string) => void) | null = null;
    private hideAllModalsFn: (() => void) | null = null;
    private pendingAlerts: Array<Omit<ModalConfig, 'id'>> = [];
    private confirmResolvers: Map<string, (value: boolean) => void> = new Map();
    private promptResolvers: Map<string, (value: string | null) => void> = new Map();

    setFunctions(
        showModal: (config: Omit<ModalConfig, 'id'>) => string,
        hideModal: (id: string) => void,
        hideAllModals: () => void
    ) {
        this.showModalFn = showModal;
        this.hideModalFn = hideModal;
        this.hideAllModalsFn = hideAllModals;
        if (this.pendingAlerts.length > 0) {
            const queued = this.pendingAlerts.splice(0, this.pendingAlerts.length);
            for (const config of queued) {
                showModal(config);
            }
        }
    }

    /** Test helper to reset registered provider callbacks and queued alerts. */
    resetForTest() {
        this.showModalFn = null;
        this.hideModalFn = null;
        this.hideAllModalsFn = null;
        this.pendingAlerts = [];
        this.confirmResolvers.clear();
        this.promptResolvers.clear();
    }

    private generateId(): string {
        return Date.now().toString(36) + Math.random().toString(36).substr(2);
    }

    alert(title: string, message?: string, buttons?: AlertButton[]): void {
        if (Platform.OS === 'web') {
            const config = {
                type: 'alert',
                title,
                message,
                buttons: buttons || [{ text: t('common.ok') }]
            } as Omit<ModalConfig, 'id'>;
            // Child mount effects (e.g. OAuth callback handlers) run before ModalProvider's
            // parent effect; buffer pre-init alerts instead of dropping them silently.
            if (!this.showModalFn) {
                if (this.pendingAlerts.length >= MAX_PENDING_ALERTS) {
                    this.pendingAlerts.shift();
                }
                this.pendingAlerts.push(config);
                return;
            }

            this.showModalFn(config);
        } else {
            // Use native alert
            Alert.alert(title, message, buttons);
        }
    }

    async confirm(
        title: string,
        message?: string,
        options?: {
            cancelText?: string;
            confirmText?: string;
            destructive?: boolean;
        }
    ): Promise<boolean> {
        if (Platform.OS === 'web') {
            // Show custom web modal
            if (!this.showModalFn) {
                console.error('ModalManager not initialized. Make sure ModalProvider is mounted.');
                return false;
            }

            const modalId = this.showModalFn({
                type: 'confirm',
                title,
                message,
                cancelText: options?.cancelText,
                confirmText: options?.confirmText,
                destructive: options?.destructive
            } as Omit<ModalConfig, 'id'>);

            return new Promise<boolean>((resolve) => {
                this.confirmResolvers.set(modalId, resolve);
            });
        } else {
            // Use native alert
            return new Promise<boolean>((resolve) => {
                Alert.alert(
                    title,
                    message,
                    [
                        {
                            text: options?.cancelText || t('common.cancel'),
                            style: 'cancel',
                            onPress: () => resolve(false)
                        },
                        {
                            text: options?.confirmText || t('common.ok'),
                            style: options?.destructive ? 'destructive' : 'default',
                            onPress: () => resolve(true)
                        }
                    ],
                    { cancelable: false }
                );
            });
        }
    }

    show(config: Omit<CustomModalConfig, 'id' | 'type'>): string {
        if (!this.showModalFn) {
            console.error('ModalManager not initialized. Make sure ModalProvider is mounted.');
            return '';
        }

        return this.showModalFn({
            ...config,
            type: 'custom'
        });
    }

    hide(id: string): void {
        if (!this.hideModalFn) {
            console.error('ModalManager not initialized. Make sure ModalProvider is mounted.');
            return;
        }

        this.hideModalFn(id);
    }

    hideAll(): void {
        for (const resolve of this.confirmResolvers.values()) resolve(false);
        for (const resolve of this.promptResolvers.values()) resolve(null);
        this.confirmResolvers.clear();
        this.promptResolvers.clear();
        if (!this.hideAllModalsFn) {
            console.error('ModalManager not initialized. Make sure ModalProvider is mounted.');
            return;
        }

        this.hideAllModalsFn();
    }

    resolveConfirm(id: string, value: boolean): void {
        const resolver = this.confirmResolvers.get(id);
        if (resolver) {
            resolver(value);
            this.confirmResolvers.delete(id);
        }
    }

    resolvePrompt(id: string, value: string | null): void {
        const resolver = this.promptResolvers.get(id);
        if (resolver) {
            resolver(value);
            this.promptResolvers.delete(id);
        }
    }

    async prompt(
        title: string,
        message?: string,
        options?: {
            placeholder?: string;
            defaultValue?: string;
            cancelText?: string;
            confirmText?: string;
            inputType?: 'default' | 'secure-text' | 'email-address' | 'numeric';
        }
    ): Promise<string | null> {
        if (Platform.OS === 'ios' && !options?.inputType) {
            // Use native Alert.prompt on iOS (only supports basic text input)
            return new Promise<string | null>((resolve) => {
                // @ts-ignore - Alert.prompt is iOS only
                Alert.prompt(
                    title,
                    message,
                    [
                        {
                            text: options?.cancelText || t('common.cancel'),
                            style: 'cancel',
                            onPress: () => resolve(null)
                        },
                        {
                            text: options?.confirmText || t('common.ok'),
                            onPress: (text?: string) => resolve(text || null)
                        }
                    ],
                    'plain-text',
                    options?.defaultValue,
                    'default'
                );
            });
        } else {
            // Use custom modal for web and Android
            if (!this.showModalFn) {
                console.error('ModalManager not initialized. Make sure ModalProvider is mounted.');
                return null;
            }

            const modalId = this.showModalFn({
                type: 'prompt',
                title,
                message,
                placeholder: options?.placeholder,
                defaultValue: options?.defaultValue,
                cancelText: options?.cancelText,
                confirmText: options?.confirmText,
                inputType: options?.inputType
            } as Omit<ModalConfig, 'id'>);

            return new Promise<string | null>((resolve) => {
                this.promptResolvers.set(modalId, resolve);
            });
        }
    }
}

export const Modal = new ModalManagerClass();
