import * as React from 'react';
import { View } from 'react-native';
import { Text } from '@/components/StyledText';
import { getDateLocale, t } from '@/text';
import { LIME, ON_LIME, digits, medium, plain, useHubPalette } from './hubTheme';

/** A day, short. Today is the only one that is lit. */
export function HubWhen({ at }: { at: number }) {
    const c = useHubPalette();
    const date = new Date(at);
    const now = new Date();
    if (date.toDateString() === now.toDateString()) return <View testID="hub-today" style={{ alignSelf: 'center', borderRadius: 8, paddingHorizontal: 6, backgroundColor: LIME }}><Text style={{ fontSize: 12, lineHeight: 18, color: ON_LIME, ...medium }}>{t('lmc.hub.today')}</Text></View>;
    return <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 18, color: c.mute, ...plain, ...digits }}>{date.toLocaleDateString(getDateLocale(), { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })}</Text>;
}
