import * as React from 'react';
import { Image, View } from 'react-native';
import { modelArt } from './hubWhiteModels';

/** The model on the stage. Without a pointer to turn it, it stands still. */
export const HubTurntable = React.memo(function HubTurntable({ type }: { type: string }) {
    return (
        <View testID="hub-turntable" pointerEvents="none" style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}>
            <Image source={modelArt(type).dark} resizeMode="cover" accessibilityIgnoresInvertColors style={{ width: '100%', height: '100%' }} />
        </View>
    );
});
