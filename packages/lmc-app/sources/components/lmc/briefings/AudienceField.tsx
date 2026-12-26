import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import type { BriefingAudience } from '@/sync/apiBriefings';
import { t } from '@/text';
import { useLoungePalette } from './loungeTheme';
import { Label } from './publisherFields';

/** Who may open the issue once it is published. */
export function AudienceField({ value, disabled, onChange }: { value: BriefingAudience; disabled: boolean; onChange: (value: BriefingAudience) => void }) {
    const c = useLoungePalette();
    const choices = [
        { value: 'all' as const, label: t('lmc.lounge.audienceAll'), hint: t('lmc.lounge.audienceAllHint') },
        { value: 'executives' as const, label: t('lmc.lounge.audienceExecutives'), hint: t('lmc.lounge.audienceExecutivesHint') },
    ];
    return (
        <View style={{ gap: 8 }}>
            <Label text={t('lmc.lounge.audience')} />
            <View accessibilityRole="radiogroup" accessibilityLabel={t('lmc.lounge.audience')} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                {choices.map((choice) => {
                    const active = choice.value === value;
                    return (
                        <Pressable key={choice.value} testID={`publisher-audience-${choice.value}`} accessibilityRole="radio" accessibilityLabel={`${choice.label}. ${choice.hint}`} accessibilityState={{ checked: active, disabled }} aria-checked={active} disabled={disabled} onPress={() => onChange(choice.value)}
                            style={{ flexGrow: 1, flexBasis: 230, minWidth: 0, borderRadius: 12, borderWidth: 1, borderColor: active ? c.ink : c.line, backgroundColor: active ? c.soft : 'transparent', paddingHorizontal: 14, paddingVertical: 11, flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
                            <View style={{ height: 20, justifyContent: 'center' }}><Ionicons name={active ? 'radio-button-on' : 'radio-button-off'} size={16} color={active ? c.ink : c.mute} /></View>
                            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                                <Text style={{ fontSize: 14, lineHeight: 20, color: c.ink, ...Typography.default('semiBold') }}>{choice.label}</Text>
                                <Text style={{ fontSize: 12, lineHeight: 18, color: c.sub }}>{choice.hint}</Text>
                            </View>
                        </Pressable>
                    );
                })}
            </View>
        </View>
    );
}
