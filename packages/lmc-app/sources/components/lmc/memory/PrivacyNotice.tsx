import * as React from 'react';
import { View } from 'react-native';
import { t } from '@/text';
import { privacyReasonLabel } from './memoryModel';
import { Badge, Notice } from './memoryUi';

/** The server kept a text out of a shared space; says what it found and never repeats it. */
export const PrivacyNotice = React.memo(function PrivacyNotice({ reasons }: { reasons: readonly string[] }) {
    return (
        <Notice testID="memory-privacy-blocked" tone="danger" icon="shield-outline" title={t('lmc.memory.privacyTitle')} body={t('lmc.memory.privacyBody')}>
            {reasons.length ? <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>{reasons.map((reason) => <Badge key={reason} tone="danger" label={privacyReasonLabel(reason)} />)}</View> : null}
        </Notice>
    );
});
