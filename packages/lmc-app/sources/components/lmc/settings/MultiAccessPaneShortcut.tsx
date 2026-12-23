import * as React from 'react';
import { View } from 'react-native';
import { Item } from '@/components/Item';
import { ItemGroup } from '@/components/ItemGroup';
import { getCurrentLanguage, isChineseLanguage } from '@/text';
import { useSettingsNavigation } from './settingsNavigation';
import { SettingsRowIcon } from './settingsPrimitives';

/** One row that takes the reader to the multi-device access page, from wherever a robot or push setting used to be. */
export function MultiAccessShortcut({ testID }: { testID?: string }) {
    const settingsNav = useSettingsNavigation();
    const zh = isChineseLanguage(getCurrentLanguage());
    const open = () => {
        if (settingsNav) settingsNav.openMultiAccess();
        // Outside the settings dialog (a standalone page or dialog): open it on that section.
        else void import('./LmcSettingsDialog').then((m) => m.openLmcSettings('access'));
    };
    return (
        <ItemGroup>
            <View testID={testID}>
                <Item
                    title={zh ? '多端访问' : 'Multi-Device Access'}
                    subtitle={zh ? '电脑、手机访问与钉钉机器人在这里设置' : 'Desktop, phone access and DingTalk bots are set up here'}
                    subtitleLines={0}
                    icon={<SettingsRowIcon name="globe-outline" tone="accent" />}
                    onPress={open}
                    showDivider={false}
                />
            </View>
        </ItemGroup>
    );
}
