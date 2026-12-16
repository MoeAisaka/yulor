import * as React from 'react';
import { ItemList } from '@/components/ItemList';
import { LazyDevicesUpgradePane } from '@/components/lmc/settings/lazySettingsPanes';

export default function DevicesSettingsScreen() {
    return <ItemList style={{ paddingTop: 0 }}><LazyDevicesUpgradePane /></ItemList>;
}
