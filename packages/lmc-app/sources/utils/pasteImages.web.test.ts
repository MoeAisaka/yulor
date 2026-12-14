import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/text', () => ({
    getCurrentLanguage: () => 'en',
}));

import {
    captureDropPayload,
    fileToAttachmentPreview,
    resolveDropPayload,
    type DropEntryLike,
} from './pasteImages.web';

function makeFileEntry(name: string, content = 'abc', type = 'text/plain'): DropEntryLike {
    const file = new File([content], name, { type });
    return {
        isFile: true,
        isDirectory: false,
        name,
        file: (cb) => cb(file),
    };
}

function makeDirEntry(name: string, batches: DropEntryLike[][]): DropEntryLike {
    return {
        isFile: false,
        isDirectory: true,
        name,
        createReader: () => {
            let index = 0;
            return {
                readEntries: (cb) => {
                    const batch = index < batches.length ? batches[index++] : [];
                    cb(batch);
                },
            };
        },
    };
}

describe('pasteImages.web drop expansion and snapshotting', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('expands mixed files + dropped folder (multi-batch) while skipping OS junk files', async () => {
        const folder = makeDirEntry('01_原图', [
            [makeFileEntry('.DS_Store', 'junk'), makeFileEntry('._img1.png', 'junk'), makeFileEntry('img1.png', 'png1', 'image/png')],
            [makeFileEntry('img2.png', 'png2', 'image/png')],
        ]);
        const items = [
            { kind: 'file', webkitGetAsEntry: () => makeFileEntry('00_复制给Claude.txt', 'hello') },
            { kind: 'file', webkitGetAsEntry: () => folder },
            { kind: 'file', webkitGetAsEntry: () => makeFileEntry('02_参考站点.md', '# ref') },
        ];
        const event = { dataTransfer: { items, files: [] } } as unknown as DragEvent;
        const payload = captureDropPayload(event);
        const resolved = await resolveDropPayload(payload, { maxFiles: 20 });

        expect(resolved.directoryCount).toBe(1);
        expect(resolved.unreadableCount).toBe(0);
        expect(resolved.truncated).toBe(false);
        expect(resolved.files.map((f) => f.name)).toEqual([
            '00_复制给Claude.txt',
            'img1.png',
            'img2.png',
            '02_参考站点.md',
        ]);
    });

    it('reports empty folders cleanly without queueing unreadable directory handles', async () => {
        const emptyFolder = makeDirEntry('empty_dir', [[makeFileEntry('.DS_Store')]]);
        const event = {
            dataTransfer: {
                items: [{ kind: 'file', webkitGetAsEntry: () => emptyFolder }],
                files: [],
            },
        } as unknown as DragEvent;
        const resolved = await resolveDropPayload(captureDropPayload(event), { maxFiles: 20 });
        expect(resolved.files).toEqual([]);
        expect(resolved.directoryCount).toBe(1);
        expect(resolved.unreadableCount).toBe(0);
    });

    it('caps collected files at maxFiles and marks truncated', async () => {
        const children = Array.from({ length: 6 }, (_, i) => makeFileEntry(`f${i}.txt`));
        const folder = makeDirEntry('many', [children]);
        const resolved = await resolveDropPayload(
            { items: [{ kind: 'entry', entry: folder }] },
            { maxFiles: 3 },
        );
        expect(resolved.files.map((f) => f.name)).toEqual(['f0.txt', 'f1.txt', 'f2.txt']);
        expect(resolved.truncated).toBe(true);
    });

    it('falls back to dataTransfer.files when webkitGetAsEntry is unavailable', async () => {
        const f1 = new File(['hello'], 'doc.md', { type: 'text/markdown' });
        const event = { dataTransfer: { files: [f1] } } as unknown as DragEvent;
        const resolved = await resolveDropPayload(captureDropPayload(event), { maxFiles: 10 });
        expect(resolved.files).toEqual([f1]);
    });

    it('snapshots a readable non-image file and returns webBlob on preview', async () => {
        const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:https://example.test/snap1');
        const file = new File(['markdown body'], '02_ref.md', { type: 'text/markdown' });
        const preview = await fileToAttachmentPreview(file, vi.fn());

        expect(preview).not.toBeNull();
        expect(preview?.uri).toBe('blob:https://example.test/snap1');
        expect(preview?.size).toBe(13);
        expect(preview?.webBlob).toBeInstanceOf(Blob);
        expect(await preview!.webBlob.text()).toBe('markdown body');
        expect(createObjectURL).toHaveBeenCalledWith(preview?.webBlob);
    });

    it('returns null and avoids creating a dangling object URL when file handle is unreadable', async () => {
        const createObjectURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:https://example.test/never');
        const unreadable = {
            name: '01_folder',
            size: 96,
            type: '',
            arrayBuffer: vi.fn().mockRejectedValue(Object.assign(new Error('NotReadableError'), { name: 'NotReadableError' })),
            slice: vi.fn(),
        } as unknown as File;

        const preview = await fileToAttachmentPreview(unreadable, vi.fn());
        expect(preview).toBeNull();
        expect(createObjectURL).not.toHaveBeenCalled();
    });
});
