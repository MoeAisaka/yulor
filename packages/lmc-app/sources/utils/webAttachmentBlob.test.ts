import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'zh-Hans',
}));

import { SUPPORTED_LANGUAGE_CODES } from '@/text/_all';
import { createAttachmentDiagnosticError } from '@/sync/attachmentDiagnostics';
import { ATTACHMENT_UPLOAD_COPY, getAttachmentUploadCopy } from '@/utils/lmc/attachmentUploadCopy';
import {
    WEB_ATTACHMENT_SNAPSHOT_MAX_BYTES,
    isLocalFileReadError,
    readWebAttachmentBlob,
    readWebAttachmentBytes,
    snapshotWebFile,
} from './webAttachmentBlob';

describe('webAttachmentBlob', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('snapshots normal files into an immutable in-memory Blob', async () => {
        const raw = new Blob(['hello world'], { type: 'text/plain' });
        const snapped = await snapshotWebFile(raw);
        expect(snapped).not.toBeNull();
        expect(snapped).not.toBe(raw);
        expect(snapped?.size).toBe(11);
        expect(snapped?.type).toBe('text/plain');
        expect(await snapped!.text()).toBe('hello world');
    });

    it('accepts genuine 0-byte empty files', async () => {
        const empty = new Blob([], { type: 'text/plain' });
        const snapped = await snapshotWebFile(empty);
        expect(snapped).not.toBeNull();
        expect(snapped?.size).toBe(0);
    });

    it('returns null for unreadable file handles such as dropped directories', async () => {
        const brokenDir = {
            size: 96,
            type: '',
            arrayBuffer: vi.fn().mockRejectedValue(Object.assign(new Error('Directory cannot be read'), { name: 'NotReadableError' })),
            slice: vi.fn(),
        } as unknown as Blob;
        expect(await snapshotWebFile(brokenDir)).toBeNull();
    });

    it('probes only 1 byte for files larger than the snapshot cap without buffering the whole file', async () => {
        const arrayBuffer = vi.fn();
        const sliceArrayBuffer = vi.fn().mockResolvedValue(new Uint8Array([0x25]).buffer);
        const slice = vi.fn().mockReturnValue({ arrayBuffer: sliceArrayBuffer });
        const largeFile = {
            size: WEB_ATTACHMENT_SNAPSHOT_MAX_BYTES + 1024,
            type: 'application/pdf',
            arrayBuffer,
            slice,
        } as unknown as Blob;

        const snapped = await snapshotWebFile(largeFile);
        expect(snapped).toBe(largeFile);
        expect(arrayBuffer).not.toHaveBeenCalled();
        expect(slice).toHaveBeenCalledWith(0, 1);
    });

    it('returns null when a large file fails its 1-byte readability probe', async () => {
        const largeBroken = {
            size: WEB_ATTACHMENT_SNAPSHOT_MAX_BYTES + 1024,
            type: 'application/zip',
            arrayBuffer: vi.fn(),
            slice: vi.fn().mockReturnValue({
                arrayBuffer: vi.fn().mockRejectedValue(new Error('NotReadableError')),
            }),
        } as unknown as Blob;
        expect(await snapshotWebFile(largeBroken)).toBeNull();
    });

    it('reads directly from webBlob without invoking fetch', async () => {
        const fetchSpy = vi.fn();
        vi.stubGlobal('fetch', fetchSpy);
        const fallback = vi.fn();
        const webBlob = new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'image/png' });

        const blob = await readWebAttachmentBlob({ uri: 'blob:https://example.test/revoked', webBlob });
        expect(blob).toBe(webBlob);
        const bytes = await readWebAttachmentBytes({ uri: 'blob:https://example.test/revoked', webBlob }, fallback);
        expect(Array.from(bytes)).toEqual([1, 2, 3, 4]);
        expect(fetchSpy).not.toHaveBeenCalled();
        expect(fallback).not.toHaveBeenCalled();
    });

    it('converts bare Failed to fetch on blob: fallback into localized localReadFailed message', async () => {
        vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));
        await expect(readWebAttachmentBlob({ uri: 'blob:https://example.test/missing' }))
            .rejects.toThrow(getAttachmentUploadCopy('zh-Hans').localReadFailed);

        const fallback = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
        await expect(readWebAttachmentBytes({ uri: 'blob:https://example.test/missing' }, fallback))
            .rejects.toThrow(getAttachmentUploadCopy('zh-Hans').localReadFailed);
    });

    it('never misclassifies server AttachmentDiagnosticError as a local file read error', () => {
        const netErr = createAttachmentDiagnosticError('request-upload network error: Failed to fetch', {
            leg: 'request-upload',
            method: 'POST',
            url: 'https://example.test/v1/sessions/s1/attachments/request-upload',
            serverUrl: 'https://example.test',
            message: 'Failed to fetch',
        });
        expect(isLocalFileReadError(netErr)).toBe(false);
        expect(isLocalFileReadError(new TypeError('Failed to fetch'))).toBe(true);
        expect(isLocalFileReadError(new TypeError('Load failed'))).toBe(true);
        expect(isLocalFileReadError(new Error('File changed while it was being read'))).toBe(true);
    });

    it('provides complete localized copy across all 11 supported languages', () => {
        for (const lang of SUPPORTED_LANGUAGE_CODES) {
            const copy = ATTACHMENT_UPLOAD_COPY[lang];
            expect(copy).toBeDefined();
            expect(copy.uploadFailedMessage(1, false).length).toBeGreaterThan(0);
            expect(copy.uploadFailedMessage(2, true).length).toBeGreaterThan(0);
            expect(copy.localReadFailed.length).toBeGreaterThan(0);
            expect(copy.unreadableTitle.length).toBeGreaterThan(0);
            expect(copy.unreadableMessage(1).length).toBeGreaterThan(0);
            expect(copy.emptyFolderTitle.length).toBeGreaterThan(0);
            expect(copy.emptyFolderMessage.length).toBeGreaterThan(0);
            expect(copy.folderTruncatedTitle.length).toBeGreaterThan(0);
            expect(copy.folderTruncatedMessage(20).length).toBeGreaterThan(0);
        }
    });
});
