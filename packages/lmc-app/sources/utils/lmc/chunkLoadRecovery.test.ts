import { beforeEach, describe, expect, it, vi } from 'vitest';

const reloadMock = vi.fn();
vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
    isChineseLanguage: () => true,
    t: (key: string) => key,
}));

import { handleStaleChunkError, isStaleChunkLoadError } from './chunkLoadRecovery';

describe('chunkLoadRecovery', () => {
    beforeEach(() => {
        Object.defineProperty(globalThis, 'location', {
            value: { reload: reloadMock },
            configurable: true,
            writable: true,
        });
    });

    it('detects Expo/Metro, Chrome, Safari, Firefox, and Webpack stale chunk errors', () => {
        expect(isStaleChunkLoadError(new Error('Loading module https://app.example/_expo/static/js/web/messageImage-19788198.js failed.'))).toBe(true);
        expect(isStaleChunkLoadError(new Error('Failed to fetch dynamically imported module: https://app.example/chunk.js'))).toBe(true);
        expect(isStaleChunkLoadError(new Error('Importing a module script failed.'))).toBe(true);
        expect(isStaleChunkLoadError(new Error('ChunkLoadError: Loading chunk 42 failed.'))).toBe(true);
        expect(isStaleChunkLoadError(new Error('Network timeout'))).toBe(false);
        expect(isStaleChunkLoadError(null)).toBe(false);
    });

    it('shows a localized refresh prompt with reload button on stale chunk errors', () => {
        const alertMock = vi.fn();
        const handled = handleStaleChunkError(
            new Error('Loading module https://app.example/_expo/static/js/web/messageImage-abc.js failed.'),
            alertMock,
        );
        expect(handled).toBe(true);
        expect(alertMock).toHaveBeenCalledTimes(1);
        expect(alertMock.mock.calls[0][0]).toBe('发现 Yulor 新版本');
        expect(alertMock.mock.calls[0][2]).toHaveLength(2);
        expect(alertMock.mock.calls[0][2][1].text).toBe('立即刷新');

        alertMock.mockClear();
        expect(handleStaleChunkError(new Error('Canvas render failed'), alertMock)).toBe(false);
        expect(alertMock).not.toHaveBeenCalled();
    });
});
