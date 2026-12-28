import * as React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const platformMock = vi.hoisted(() => ({ OS: 'web' as string }));

vi.mock('react-native', () => ({
    Platform: platformMock,
}));

import {
    acquireWebImageBlobUrl,
    canCopyImageToClipboard,
    copyImageUriToClipboard,
    releaseWebImageBlobUrl,
    resetWebImageBlobCacheForTests,
    resolveImageUriAsPngBlob,
    useWebCopyableImageUri,
} from './webImageClipboard';

// 1x1 transparent PNG in base64
const TINY_PNG_DATA_URI =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

describe('webImageClipboard', () => {
    let createObjectUrlSpy: ReturnType<typeof vi.fn>;
    let revokeObjectUrlSpy: ReturnType<typeof vi.fn>;
    let nextBlobSeq = 0;

    beforeEach(() => {
        platformMock.OS = 'web';
        nextBlobSeq = 0;
        createObjectUrlSpy = vi.fn(() => `blob:https://yulor.local/${++nextBlobSeq}`);
        revokeObjectUrlSpy = vi.fn();
        vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
        vi.spyOn(URL, 'createObjectURL').mockImplementation(createObjectUrlSpy as unknown as typeof URL.createObjectURL);
        vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revokeObjectUrlSpy as unknown as typeof URL.revokeObjectURL);
    });

    afterEach(() => {
        resetWebImageBlobCacheForTests();
        vi.useRealTimers();
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('converts raster data:image URIs to ref-counted blob: URLs and delays revocation', () => {
        vi.useFakeTimers();

        const first = acquireWebImageBlobUrl(TINY_PNG_DATA_URI);
        const second = acquireWebImageBlobUrl(TINY_PNG_DATA_URI);
        expect(first).toBe('blob:https://yulor.local/1');
        expect(second).toBe(first);
        expect(createObjectUrlSpy).toHaveBeenCalledTimes(1);

        // Release first ref -> still held by second ref
        releaseWebImageBlobUrl(TINY_PNG_DATA_URI);
        vi.advanceTimersByTime(10_000);
        expect(revokeObjectUrlSpy).not.toHaveBeenCalled();

        // Release last ref -> revoked only after 5s grace
        releaseWebImageBlobUrl(TINY_PNG_DATA_URI);
        vi.advanceTimersByTime(4999);
        expect(revokeObjectUrlSpy).not.toHaveBeenCalled();

        // Re-acquiring inside grace cancels pending revocation
        const third = acquireWebImageBlobUrl(TINY_PNG_DATA_URI);
        expect(third).toBe(first);
        vi.advanceTimersByTime(10_000);
        expect(revokeObjectUrlSpy).not.toHaveBeenCalled();

        // Final release + full grace -> revokes once
        releaseWebImageBlobUrl(TINY_PNG_DATA_URI);
        vi.advanceTimersByTime(5000);
        expect(revokeObjectUrlSpy).toHaveBeenCalledTimes(1);
        expect(revokeObjectUrlSpy).toHaveBeenCalledWith(first);
    });

    it('never converts SVG data URIs, non-image URIs, malformed base64, or native platforms', () => {
        expect(acquireWebImageBlobUrl('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).toBeNull();
        expect(acquireWebImageBlobUrl('https://example.com/pic.png')).toBeNull();
        expect(acquireWebImageBlobUrl('data:image/png;base64,***not-base64***')).toBeNull();

        platformMock.OS = 'ios';
        expect(acquireWebImageBlobUrl(TINY_PNG_DATA_URI)).toBeNull();
    });

    it('hook upgrades data:image URIs to blob: URLs on web and keeps https/blob untouched', async () => {
        vi.useFakeTimers();
        let observed: string | null = null;
        function Probe({ uri }: { uri: string | null }) {
            observed = useWebCopyableImageUri(uri);
            return null;
        }

        let tree: any;
        await act(async () => {
            tree = create(React.createElement(Probe, { uri: TINY_PNG_DATA_URI }));
        });
        expect(observed).toBe('blob:https://yulor.local/1');

        await act(async () => {
            tree.update(React.createElement(Probe, { uri: 'https://example.com/a.png' }));
        });
        expect(observed).toBe('https://example.com/a.png');

        // Old data URI gets revoked after 5s grace
        vi.advanceTimersByTime(5000);
        expect(revokeObjectUrlSpy).toHaveBeenCalledWith('blob:https://yulor.local/1');

        act(() => tree.unmount());
    });

    it('writes a pure image/png ClipboardItem synchronously inside copyImageUriToClipboard', async () => {
        const writeMock = vi.fn(async () => {});
        const createdItems: Array<Record<string, unknown>> = [];
        class FakeClipboardItem {
            static supports(type: string) {
                return type === 'image/png';
            }
            readonly items: Record<string, unknown>;
            constructor(items: Record<string, unknown>) {
                this.items = items;
                createdItems.push(items);
            }
        }
        vi.stubGlobal('ClipboardItem', FakeClipboardItem);
        vi.stubGlobal('navigator', { clipboard: { write: writeMock } });

        expect(canCopyImageToClipboard()).toBe(true);

        await copyImageUriToClipboard(TINY_PNG_DATA_URI);
        expect(writeMock).toHaveBeenCalledTimes(1);
        expect(createdItems).toHaveLength(1);
        expect(Object.keys(createdItems[0])).toEqual(['image/png']);

        const resolvedBlob = await (createdItems[0]['image/png'] as Promise<Blob>);
        expect(resolvedBlob).toBeInstanceOf(Blob);
        expect(resolvedBlob.type).toBe('image/png');
        expect(resolvedBlob.size).toBeGreaterThan(0);

        const directBlob = await resolveImageUriAsPngBlob(TINY_PNG_DATA_URI);
        expect(directBlob.type).toBe('image/png');
    });

    it('reports unsupported when ClipboardItem rejects image/png or on native', () => {
        vi.stubGlobal('ClipboardItem', { supports: () => false });
        vi.stubGlobal('navigator', { clipboard: { write: vi.fn() } });
        expect(canCopyImageToClipboard()).toBe(false);

        platformMock.OS = 'android';
        vi.stubGlobal('ClipboardItem', { supports: () => true });
        expect(canCopyImageToClipboard()).toBe(false);
    });

    it('preserves aspect ratio when scaling oversized non-PNG images and falls back if createImageBitmap rejects', async () => {
        const canvases: Array<{ width: number; height: number; drawn: number[] }> = [];
        vi.stubGlobal('document', {
            createElement: (tag: string) => {
                expect(tag).toBe('canvas');
                const canvas = {
                    width: 0,
                    height: 0,
                    drawn: [] as number[],
                    getContext: () => ({
                        drawImage: (_img: unknown, _x: number, _y: number, w: number, h: number) => {
                            canvas.drawn = [w, h];
                        },
                    }),
                    toBlob: (cb: (blob: Blob | null) => void, mime: string) => {
                        cb(new Blob([new Uint8Array([1, 2, 3])], { type: mime }));
                    },
                };
                canvases.push(canvas);
                return canvas;
            },
        });

        // 1200x20000 JPEG -> scaled proportionally to 492x8192 (never squashed to 1200x8192)
        const closeMock = vi.fn();
        vi.stubGlobal('createImageBitmap', vi.fn(async () => ({ width: 1200, height: 20000, close: closeMock })));
        vi.stubGlobal('fetch', vi.fn(async () => ({
            ok: true,
            blob: async () => new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }),
        })));
        const pngFromTallJpeg = await resolveImageUriAsPngBlob('https://example.com/tall.jpg');
        expect(pngFromTallJpeg.type).toBe('image/png');
        expect(canvases[0].width).toBe(492);
        expect(canvases[0].height).toBe(8192);
        expect(canvases[0].drawn).toEqual([492, 8192]);
        expect(closeMock).toHaveBeenCalledTimes(1);

        // createImageBitmap rejects (e.g. SVG) -> falls back to <img> path cleanly
        vi.stubGlobal('createImageBitmap', vi.fn(async () => { throw new Error('SVG not supported'); }));
        class FakeImage {
            naturalWidth = 1000;
            naturalHeight = 500;
            onload: (() => void) | null = null;
            onerror: (() => void) | null = null;
            set src(_v: string) {
                queueMicrotask(() => this.onload?.());
            }
        }
        vi.stubGlobal('Image', FakeImage);
        vi.stubGlobal('fetch', vi.fn(async () => ({
            ok: true,
            blob: async () => new Blob(['<svg/>'], { type: 'image/svg+xml' }),
        })));
        const pngFromSvg = await resolveImageUriAsPngBlob('blob:https://yulor.local/svg-1');
        expect(pngFromSvg.type).toBe('image/png');
        expect(canvases[1].width).toBe(1000);
        expect(canvases[1].height).toBe(500);
    });
});
