import * as React from 'react';
import { Modal } from 'react-native';

/** Covers the whole window, sidebar included. */
export function HubLayer({ children, onClose }: { children: React.ReactNode; onClose: () => void; /** Web only: plays the way out of everything in it. */ leaving?: boolean }) {
    return <Modal transparent animationType="fade" onRequestClose={onClose}>{children}</Modal>;
}
