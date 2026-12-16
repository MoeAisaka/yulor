import { useTicker } from './useTicker';

/** Whole seconds since `date`, on the shared one-second clock. Null stands still at 0. */
export function useElapsedTime(date: Date | number | null | undefined): number {
    const since = date instanceof Date ? date.getTime() : date;
    const now = useTicker(since ? 1000 : null);
    return since ? Math.max(0, Math.floor((now - since) / 1000)) : 0;
}
