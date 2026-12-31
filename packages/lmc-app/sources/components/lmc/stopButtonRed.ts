/** Muted crimson stop fill aligned with the quota card's restrained red palette. */
export const STOP_BUTTON_RED = '#C84448';
/** Darker muted crimson for dark surfaces so the stop circle stays calm and glare-free. */
export const STOP_BUTTON_RED_DARK = '#B84448';

export function resolveStopButtonRed(dark: boolean): string {
    return dark ? STOP_BUTTON_RED_DARK : STOP_BUTTON_RED;
}
