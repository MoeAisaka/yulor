import * as React from 'react';
import { Platform, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { YulorIcon } from './lmc/YulorIcon';
import { useUnistyles } from 'react-native-unistyles';
import { t } from '@/text';
import { SessionActionsPopover, type SessionActionsAnchor } from './SessionActionsPopover';
import { HANDOFF_AMBER, type MobileToolboxDotTone, type MobileToolboxToolItem } from './lmc/MobileHeaderToolbox';

interface SessionHeaderActionsProps {
    sessionId: string;
    /** Phone header: workbench tools folded into the same menu, above the session actions. */
    toolboxItems?: MobileToolboxToolItem[];
    /** Corner status dot for the folded workbench tools. */
    toolboxDotTone?: MobileToolboxDotTone;
    /** 36x36 button (phone header) instead of 44x44. */
    compact?: boolean;
}

/** Uses the same actions and visibility rules as the session list menu. */
export function SessionHeaderActions({ sessionId, toolboxItems, toolboxDotTone, compact }: SessionHeaderActionsProps) {
    const { theme } = useUnistyles();
    const button = React.useRef<View>(null);
    const [anchor, setAnchor] = React.useState<SessionActionsAnchor | null>(null);
    const size = compact ? 36 : 44;
    const showDot = Boolean(toolboxDotTone && toolboxDotTone !== 'none');
    const dotColor = toolboxDotTone === 'handoff' ? HANDOFF_AMBER : theme.colors.radio.active;
    return <>
        <Pressable ref={button}
            {...(Platform.OS === 'web' ? { dataSet: { lmcTourAnchor: 'session-actions' } } : {})}
            accessibilityRole="button" accessibilityLabel={t('localFeatures.sessionMenu')}
            accessibilityState={{ expanded: anchor !== null }}
            tooltip={t('localFeatures.sessionMenu')}
            style={{ borderRadius: compact ? 10 : 12, width: size, height: size, alignItems: 'center', justifyContent: 'center' }}
            onPress={() => button.current?.measureInWindow((x, y, width, height) => setAnchor({ type: 'rect', x, y, width, height }))}>
            <YulorIcon name="ellipsis" size={20} color={theme.colors.textSecondary} strokeWidth={1.75} />
            {showDot && (
                <View
                    testID="session-mobile-toolbox-dot"
                    pointerEvents="none"
                    style={{
                        position: 'absolute',
                        top: 6,
                        right: 6,
                        width: 7,
                        height: 7,
                        borderRadius: 3.5,
                        borderWidth: 1.5,
                        backgroundColor: dotColor,
                        borderColor: theme.colors.surface,
                    }}
                />
            )}
        </Pressable>
        <SessionActionsPopover
            sessionId={sessionId}
            anchor={anchor}
            visible={anchor !== null}
            onClose={() => setAnchor(null)}
            toolboxItems={toolboxItems}
        />
    </>;
}
