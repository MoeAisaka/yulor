import * as React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { HubEntryPage } from '@/components/lmc/resourceHub/native/HubEntryPage';

/** One entry at its own address, so a link or a message opens straight on it. */
export default React.memo(function ResourceScreen() {
    const { id } = useLocalSearchParams<{ id: string }>();
    return <HubEntryPage id={id} />;
});
