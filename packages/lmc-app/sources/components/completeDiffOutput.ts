import type { SessionBashResponse } from '@/sync/ops';

// A partial base64 string may still decode successfully into a broken image.
export function completeDiffOutput(response: SessionBashResponse | null): string | null {
    if (response?.truncated) throw new Error('Output too large to display the complete diff.');
    return response?.success ? response.stdout ?? null : null;
}
