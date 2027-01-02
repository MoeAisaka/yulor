import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    platform: { OS: 'ios' },
    requestMediaLibraryPermissionsAsync: vi.fn(),
    launchImageLibraryAsync: vi.fn(),
    manipulateAsync: vi.fn(),
    generateThumbhash: vi.fn(),
}));

vi.mock('react-native', () => ({
    Platform: mocks.platform,
}));

vi.mock('expo-document-picker', () => ({
    getDocumentAsync: vi.fn(),
}));
vi.mock('expo-image-picker', () => ({
    requestMediaLibraryPermissionsAsync: mocks.requestMediaLibraryPermissionsAsync,
    launchImageLibraryAsync: mocks.launchImageLibraryAsync,
}));

vi.mock('expo-image-manipulator', () => ({
    SaveFormat: { JPEG: 'jpeg' },
    manipulateAsync: mocks.manipulateAsync,
}));

vi.mock('@/modal', () => ({
    Modal: { alert: vi.fn() },
}));

vi.mock('@/text', () => ({
    t: (key: string) => key,
}));

vi.mock('@/utils/thumbhash', () => ({
    generateThumbhash: mocks.generateThumbhash,
}));

import { normalizePickedAssetForUpload } from './useImagePicker';

describe('normalizePickedAssetForUpload', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mocks.platform.OS = 'ios';
    });

    it('normalizes iOS image picker assets to JPEG before upload', async () => {
        mocks.manipulateAsync.mockResolvedValue({
            uri: 'file:///tmp/ImageManipulator/IMG_9824.jpg',
            width: 4032,
            height: 3024,
        });

        const normalized = await normalizePickedAssetForUpload({
            uri: 'file:///tmp/IMG_9824.HEIC',
            width: 4032,
            height: 3024,
            fileName: 'IMG_9824.HEIC',
            fileSize: 2_701_533,
        });

        expect(mocks.manipulateAsync).toHaveBeenCalledWith(
            'file:///tmp/IMG_9824.HEIC',
            [],
            { compress: expect.any(Number), format: 'jpeg' },
        );
        expect(normalized).toEqual({
            uri: 'file:///tmp/ImageManipulator/IMG_9824.jpg',
            mimeType: 'image/jpeg',
            name: 'IMG_9824.jpg',
            width: 4032,
            height: 3024,
        });
    });

    it('preserves picked video assets without running image JPEG manipulation', async () => {
        const normalized = await normalizePickedAssetForUpload({
            uri: 'blob:https://example.test/screen-recording',
            type: 'video',
            width: 1170,
            height: 2532,
            mimeType: 'video/mp4',
            fileName: 'ScreenRecording.mp4',
            fileSize: 18_500_000,
        });

        expect(mocks.manipulateAsync).not.toHaveBeenCalled();
        expect(normalized).toEqual({
            uri: 'blob:https://example.test/screen-recording',
            mimeType: 'video/mp4',
            name: 'ScreenRecording.mp4',
            width: 0,
            height: 0,
        });
    });
});

describe('unsent attachments survive switching sessions', () => {
    it('restores the picked files when the composer for the same session mounts again', async () => {
        const React = await import('react');
        // @ts-expect-error react-test-renderer ships without type declarations here
        const TestRenderer: any = (await import('react-test-renderer')).default;
        const { useImagePicker } = await import('./useImagePicker');
        let api: ReturnType<typeof useImagePicker> | null = null;
        const Composer = ({ id }: { id: string }) => { api = useImagePicker(id); return null; };
        const file = { id: 'f1', uri: 'blob:x', width: 1, height: 1, mimeType: 'text/plain', size: 3, name: 'notes.txt' };

        let renderer: any;
        await TestRenderer.act(async () => { renderer = TestRenderer.create(React.createElement(Composer, { id: 'a' })); });
        await TestRenderer.act(async () => { api!.addImages([file]); });
        // Switching away unmounts this composer; another session starts empty.
        await TestRenderer.act(async () => { renderer.unmount(); renderer = TestRenderer.create(React.createElement(Composer, { id: 'b' })); });
        expect(api!.selectedImages).toEqual([]);
        await TestRenderer.act(async () => { renderer.unmount(); renderer = TestRenderer.create(React.createElement(Composer, { id: 'a' })); });
        expect(api!.selectedImages).toEqual([file]);
        // Sending clears it, so it does not come back a second time.
        await TestRenderer.act(async () => { api!.clearImages(); });
        await TestRenderer.act(async () => { renderer.unmount(); renderer = TestRenderer.create(React.createElement(Composer, { id: 'a' })); });
        expect(api!.selectedImages).toEqual([]);
        // Same mounted composer moving to another session swaps drafts too.
        await TestRenderer.act(async () => { api!.addImages([file]); });
        await TestRenderer.act(async () => { renderer.update(React.createElement(Composer, { id: 'b' })); });
        expect(api!.selectedImages).toEqual([]);
        await TestRenderer.act(async () => { renderer.update(React.createElement(Composer, { id: 'a' })); });
        expect(api!.selectedImages).toEqual([file]);
        const { restoreAttachmentDraft, MAX_IMAGES_PER_MESSAGE } = await import('./useImagePicker');
        const returned = Array.from({ length: MAX_IMAGES_PER_MESSAGE }, (_, i) => ({ ...file, id: 'returned-' + i }));
        await TestRenderer.act(async () => {
            api!.addImages([file, ...returned]);
            api!.addImages([{ ...file, id: 'overflow' }]);
        });
        expect(api!.selectedImages).toEqual([file, ...returned.slice(0, MAX_IMAGES_PER_MESSAGE - 1)]);
        await TestRenderer.act(async () => { api!.clearImages(); api!.addImages([file]); });
        await TestRenderer.act(async () => { api!.restoreImages(returned); });
        await TestRenderer.act(async () => { api!.addImages([{ ...file, id: 'overflow' }]); });
        expect(api!.selectedImages).toEqual([...returned, file]);
        await TestRenderer.act(async () => { renderer.update(React.createElement(Composer, { id: 'b' })); });
        restoreAttachmentDraft('a', [file, { ...file, id: 'late' }]);
        expect(api!.selectedImages).toEqual([]);
        await TestRenderer.act(async () => { renderer.update(React.createElement(Composer, { id: 'a' })); });
        expect(api!.selectedImages.map(image => image.id)).toEqual(['late', ...returned.map(item => item.id), file.id]);
        renderer.unmount();
    });
});

describe('all-format attachment size limits & native web file picker', () => {
    it('routes heavy design/3D/CAD formats through the 2 GB large-file tier instead of the 25 MB vision image cap', async () => {
        const { attachmentSizeLimit, isInlineVisionImageMime, MAX_FILE_SIZE, MAX_LARGE_FILE_SIZE, MAX_ATTACHMENT_FILE_SIZE } = await import('@/sync/attachmentTypes');
        expect(isInlineVisionImageMime('image/png')).toBe(true);
        expect(isInlineVisionImageMime('image/jpeg; charset=binary')).toBe(true);
        expect(isInlineVisionImageMime('image/vnd.adobe.photoshop')).toBe(false);
        expect(isInlineVisionImageMime('image/tiff')).toBe(false);
        expect(isInlineVisionImageMime('image/x-exr')).toBe(false);
        expect(isInlineVisionImageMime('model/gltf-binary')).toBe(false);
        expect(isInlineVisionImageMime('application/octet-stream')).toBe(false);

        expect(attachmentSizeLimit('image/png', true)).toBe(MAX_FILE_SIZE);
        expect(attachmentSizeLimit('image/vnd.adobe.photoshop', true)).toBe(MAX_LARGE_FILE_SIZE);
        expect(attachmentSizeLimit('image/tiff', true)).toBe(MAX_LARGE_FILE_SIZE);
        expect(attachmentSizeLimit('model/gltf-binary', true)).toBe(MAX_LARGE_FILE_SIZE);
        expect(attachmentSizeLimit('application/octet-stream', false)).toBe(MAX_ATTACHMENT_FILE_SIZE);
    });

    it('opens an unfiltered native file input on web so .glb/.skp/.py/.zip files are directly selectable', async () => {
        const React = await import('react');
        // @ts-expect-error react-test-renderer ships without type declarations here
        const TestRenderer: any = (await import('react-test-renderer')).default;
        mocks.platform.OS = 'web';

        const listeners = new Map<string, () => void>();
        const fakeFile = new Blob([new Uint8Array([0x67, 0x6c, 0x54, 0x46])], { type: '' }) as Blob & { name: string };
        Object.defineProperty(fakeFile, 'name', { value: 'chair.glb' });
        const fakeInput: any = {
            type: '',
            multiple: false,
            oncancel: null,
            style: {},
            files: [fakeFile],
            parentNode: null,
            addEventListener: (ev: string, fn: () => void) => listeners.set(ev, fn),
            click: () => { listeners.get('change')?.(); },
            getAttribute: () => null,
        };
        const appendChild = vi.fn((node: any) => { node.parentNode = { removeChild: vi.fn() }; });
        const winAdd = vi.fn();
        vi.stubGlobal('document', { createElement: vi.fn(() => fakeInput), body: { appendChild } });
        vi.stubGlobal('window', { addEventListener: winAdd, removeEventListener: vi.fn() });
        const origCreate = URL.createObjectURL;
        const origRevoke = URL.revokeObjectURL;
        URL.createObjectURL = vi.fn(() => 'blob:mock-glb');
        URL.revokeObjectURL = vi.fn();

        try {
            const { useImagePicker } = await import('./useImagePicker');
            let api: ReturnType<typeof useImagePicker> | null = null;
            const Composer = () => { api = useImagePicker('web-all-formats'); return null; };
            let renderer: any;
            await TestRenderer.act(async () => { renderer = TestRenderer.create(React.createElement(Composer)); });
            await TestRenderer.act(async () => { await api!.pickFiles(); });
            expect(fakeInput.type).toBe('file');
            expect(fakeInput.multiple).toBe(true);
            expect(fakeInput.accept).toBeUndefined();
            // Modern browsers supporting `oncancel` never attach a premature window focus cancellation timer.
            expect(winAdd).not.toHaveBeenCalledWith('focus', expect.any(Function), expect.anything());
            expect(api!.selectedImages).toHaveLength(1);
            expect(api!.selectedImages[0]).toMatchObject({ name: 'chair.glb', mimeType: 'application/octet-stream' });
            renderer.unmount();
        } finally {
            URL.createObjectURL = origCreate;
            URL.revokeObjectURL = origRevoke;
            vi.unstubAllGlobals();
        }
    });
});
