import { DashboardCard, DashboardChevron } from '@/components/usage/DashboardCard';
import * as React from 'react';
import { Platform, View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';

/** A short, always-visible summary with optional secondary detail. */
export function DashboardSection({ title, summary, children, initiallyOpen = false, testID }: {
    title: string; summary?: string; children: React.ReactNode; initiallyOpen?: boolean; testID?: string;
}) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(initiallyOpen);
    const id = React.useId();
    return <DashboardCard testID={testID} style={{ borderRadius: 14, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surface, overflow: 'hidden', flexShrink: 0 }}>
        <Pressable accessibilityRole="button" accessibilityLabel={title} accessibilityState={{ expanded: open }} aria-controls={id}
            onPress={() => setOpen(v => !v)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14, paddingVertical: 12, minHeight: 48, borderRadius: 13, opacity: Platform.OS !== 'web' && pressed ? 0.65 : 1 })}>
            <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                <Text style={{ fontSize: 14, lineHeight: 20, fontWeight: '600', color: theme.colors.text }}>{title}</Text>
                {!!summary && <Text style={{ fontSize: 12, lineHeight: 18, color: theme.colors.textSecondary }}>{summary}</Text>}
            </View>
            <DashboardChevron expanded={open} color={theme.colors.textSecondary} />
        </Pressable>
        <SmoothCollapsible expanded={open} unmountWhenCollapsed><View nativeID={id} style={{ borderTopWidth: 1, borderColor: theme.colors.divider, padding: 12, gap: 12 }}>{children}</View></SmoothCollapsible>
    </DashboardCard>;
}
