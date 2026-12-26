import * as React from 'react';
import { Modal, ScrollView, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { useLoungePalette } from '../../briefings/loungeTheme';
import { HubMenuButton, HubMenuItems, type HubMenuProps } from './HubMenuParts';

export function HubMenu({ testID, label, active, value, options, onChange }: HubMenuProps) {
    const c = useLoungePalette();
    const [open, setOpen] = React.useState(false);
    return (
        <>
            <HubMenuButton testID={testID} label={label} active={active} open={open} onPress={() => setOpen(true)} />
            <Modal visible={open} transparent animationType="fade" onRequestClose={() => setOpen(false)}>
                <Pressable interaction="none" accessibilityLabel={label} onPress={() => setOpen(false)} style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.4)' }}>
                    <View style={{ maxHeight: '60%', borderTopLeftRadius: 20, borderTopRightRadius: 20, padding: 12, paddingBottom: 34, backgroundColor: c.paper }}>
                        <ScrollView><HubMenuItems testID={testID} value={value} options={options} onPick={(next) => { onChange(next); setOpen(false); }} /></ScrollView>
                    </View>
                </Pressable>
            </Modal>
        </>
    );
}
