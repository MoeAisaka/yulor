import { openStandalonePage } from '../standaloneNavigation';
import type { MemoryTab } from './memoryModel';

/** Kept apart from the page, so a menu that leads there does not load it. */
export function openMemory(tab?: MemoryTab): void {
    openStandalonePage('/memory', { tab });
}
