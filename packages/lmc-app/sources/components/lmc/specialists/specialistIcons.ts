import type { SpecialistIcon } from '@/sync/apiSpecialists';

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
