import * as React from 'react';
import { Platform, type View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { YulorIcon } from './lmc/YulorIcon';
import { useUnistyles } from 'react-native-unistyles';
import { t } from '@/text';
import { SessionActionsPopover, type SessionActionsAnchor } from './SessionActionsPopover';

/** Uses the same actions and visibility rules as the session list menu. */
export function SessionHeaderActions({ sessionId }: { sessionId: string }) {
    const { theme } = useUnistyles();
    const button = React.useRef<View>(null);
    const [anchor, setAnchor] = React.useState<SessionActionsAnchor | null>(null);
    return <>
        <Pressable ref={button}
            {...(Platform.OS === 'web' ? { dataSet: { lmcTourAnchor: 'session-actions' } } : {})}
            accessibilityRole="button" accessibilityLabel={t('localFeatures.sessionMenu')}
            accessibilityState={{ expanded: anchor !== null }}
            tooltip={t('localFeatures.sessionMenu')}
            style={{ borderRadius: 12, width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
            onPress={() => button.current?.measureInWindow((x, y, width, height) => setAnchor({ type: 'rect', x, y, width, height }))}>
            <YulorIcon name="ellipsis" size={20} color={theme.colors.text} strokeWidth={1.75} />
        </Pressable>
        <SessionActionsPopover sessionId={sessionId} anchor={anchor} visible={anchor !== null} onClose={() => setAnchor(null)} />
    </>;
}
