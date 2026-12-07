import * as React from 'react';
import { View } from 'react-native';
import { YulorLogo } from '@/components/lmc/YulorLogo';

const HEADER_LOGO_SIZE = 28;

/**
 * Shared header logo component used across all main tabs.
 * Extracted to prevent flickering on tab switches - when each tab
 * had its own HeaderLeft, the component would unmount/remount.
 */
export const HeaderLogo = React.memo(() => {
    return (
        <View style={{
            width: 32,
            height: 32,
            alignItems: 'center',
            justifyContent: 'center',
        }}>
            <YulorLogo size={HEADER_LOGO_SIZE} borderRadius={7} />
        </View>
    );
});
