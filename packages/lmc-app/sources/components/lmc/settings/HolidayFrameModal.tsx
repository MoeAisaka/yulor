import * as React from 'react';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { holidayFrameCopy } from './holidayFrameCopy';
import { LazyHolidayFrameMenu } from './lazySettingsPanes';
import { FloatingBlurShell } from './MarketplaceDialogShell';
import { useSettingsNavigation } from './settingsNavigation';

/** The menu on its own, for screens that are not inside the settings window. */
export function HolidayFrameModal({ visible, onClose }: { visible: boolean; onClose: () => void }) {
    return (
        <FloatingBlurShell
            visible={visible}
            title={holidayFrameCopy(isChineseLanguage(getCurrentLanguage())).menuTitle}
            onClose={onClose}
            maxWidth={640}
            testID="holiday-frame-modal"
        >
            <LazyHolidayFrameMenu embedded />
        </FloatingBlurShell>
    );
}

/**
 * Opens the menu as a page of the settings window, or in its own dialog elsewhere.
 * Render `modal` once in the screen that calls `open`.
 */
export function useHolidayFramesEntry(): { open: () => void; modal: React.ReactNode } {
    const settingsNav = useSettingsNavigation();
    const [visible, setVisible] = React.useState(false);
    const close = React.useCallback(() => setVisible(false), []);
    return {
        open: settingsNav ? settingsNav.openHolidayFrames : () => setVisible(true),
        modal: settingsNav ? null : <HolidayFrameModal visible={visible} onClose={close} />,
    };
}
