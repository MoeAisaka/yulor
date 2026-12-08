import { Text } from '@/components/StyledText';
import React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import {t} from '@/text';
import { lmcColors } from './lmc/lmcColors';
import {StatusDot} from './StatusDot';
export interface SessionStatusIndicatorProps {state:string; showLabel?:boolean; unread?:boolean}
export function SessionStatusIndicator({state,showLabel=true}:SessionStatusIndicatorProps){
    const { theme } = useUnistyles();
    const active=state==='thinking';const attention=state==='permission_required'||state==='input_required';
    const label=active?t('localFeatures.workingState'):attention?t('localFeatures.attentionState'):state==='waiting'?t('localFeatures.onlineState'):t('localFeatures.offlineState');
    const color=active?lmcColors(theme).brandInk:attention?'#C5790A':state==='waiting'?'#24945B':'#888';
    return <View accessibilityLabel={label} style={{flexDirection:'row',alignItems:'center',gap:5}}><StatusDot color={color} isPulsing={active||attention} size={7}/>{showLabel&&<Text style={{fontSize:11,color}}>{label}</Text>}</View>;
}
