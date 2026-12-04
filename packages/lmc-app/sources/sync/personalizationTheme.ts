import type { Theme } from '../theme';
import { personalizationMetrics, type Personalization } from './personalization';
import { personalizationPalette } from './personalizationPalette';

/** Single source of truth for deriving a personalized Unistyles theme object. */
export function applyPersonalizationToTheme<T extends Theme>(base: T, value: Personalization): T {
    return {
        ...base,
        personalization: personalizationMetrics(value),
        colors: personalizationPalette(base, value),
    };
}
