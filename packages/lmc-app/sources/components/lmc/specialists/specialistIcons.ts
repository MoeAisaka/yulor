import type { SpecialistIcon, SpecialistTriggerKind } from '@/sync/apiSpecialists';
import { t } from '@/text';

export const SPECIALIST_ICON_NAMES = {
    analytics: 'analytics-outline',
    shield: 'shield-checkmark-outline',
    code: 'code-slash-outline',
    document: 'document-text-outline',
    radar: 'radio-outline',
    sparkles: 'sparkles-outline',
    rocket: 'rocket-outline',
    megaphone: 'megaphone-outline',
    layers: 'layers-outline',
    pulse: 'pulse-outline',
} as const satisfies Record<SpecialistIcon, string>;
/** An icon added by a newer server still draws something. */
export const specialistIcon = (icon: SpecialistIcon) => SPECIALIST_ICON_NAMES[icon] ?? SPECIALIST_ICON_NAMES.sparkles;

export function triggerLabel(kind: SpecialistTriggerKind): string {
    switch (kind) {
        case 'manual': return t('lmc.specialists.triggerManual');
        case 'schedule': return t('lmc.specialists.triggerSchedule');
        case 'webhook': return t('lmc.specialists.triggerWebhook');
    }
}
