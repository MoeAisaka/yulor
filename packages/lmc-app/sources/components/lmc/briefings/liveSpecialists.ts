import type { LiveReadingRoomSpecialist } from '@/sync/apiSpecialists';
import { t } from '@/text';

export function liveStatusLabel(status: LiveReadingRoomSpecialist['status']): string {
    switch (status) {
        case 'active': return t('lmc.specialists.statusRunning');
        case 'needs_approval': return t('lmc.specialists.statusApproval');
        case 'scheduled': return t('lmc.specialists.liveScheduled');
        default: return t('lmc.specialists.standby');
    }
}
