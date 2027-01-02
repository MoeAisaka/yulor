import React from 'react';
// @ts-expect-error react-test-renderer has no declarations in this workspace.
import { act, create } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
    getFileAsset: vi.fn(), fileAssetBlob: vi.fn(), fileAssetPrefixBytes: vi.fn(), downloadFileAsset: vi.fn(),
    getFileShares: vi.fn(), getFileDeliveries: vi.fn(), createFileShare: vi.fn(),
    deliverFileAsset: vi.fn(), revokeFileShare: vi.fn(), decryptFileReceipt: vi.fn(),
}));
vi.mock('@/sync/persistence', () => ({ loadSettings: () => ({ settings: {} }) }));
vi.mock('@/sync/apiFileAssets', () => ({ ...api, FILE_PREVIEW_LIMIT: 16 * 1024 * 1024 }));
vi.mock('react-native', () => ({ View: 'View', ScrollView: 'ScrollView', Pressable: 'Pressable', ActivityIndicator: 'ActivityIndicator', Platform: { OS: 'web', select: (options: any) => options.web ?? options.default } }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: {} } }) }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/FileIcon', () => ({ FileIcon: () => null }));
vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: 'MarkdownView' }));
vi.mock('@/components/lmc/SettingsSelect', () => ({ SettingsMenuHost: 'SettingsMenuHost', SettingsSelect: 'SettingsSelect' }));
vi.mock('@/components/lmc/SegmentedTabs', () => ({ SegmentedTabs: 'SegmentedTabs' }));
const mockMachines = vi.hoisted(() => ({ current: [] as any[] }));
const openDownloadDialogSpy = vi.hoisted(() => vi.fn());
vi.mock('@/sync/storage', () => ({ useAllSessions: () => [], useAllMachines: () => mockMachines.current }));
vi.mock('@/sync/apiAccounts', () => ({ accountMe: vi.fn(() => Promise.resolve({ capabilities: { fileSharing: false } })) }));
vi.mock('@/components/lmc/DownloadToMachineDialog', () => ({ openDownloadToMachineDialog: openDownloadDialogSpy }));
vi.mock('@/components/lmc/ResourceSharingDialog', () => ({ openResourceSharing: vi.fn() }));

vi.mock('@/components/CodeEditor', () => ({ CodeEditor: 'MockEditor' }));

import { SavedFileDetails } from './SavedFileDetails';

const id = '11111111-1111-4111-8111-111111111110';
const file = { manifest: { id, name: 'notes.md', mimeType: 'text/markdown', size: 100, parts: [] }, key: new Uint8Array(32), createdAt: 1 };
let renderer: ReturnType<typeof create> | undefined;
const clipboard = vi.fn();
async function mount() {
    await act(async () => { renderer = create(React.createElement(SavedFileDetails, { id })); });
}
async function press(label: string) {
    const button = renderer.root.findAllByType('Pressable').find((node: any) => node.findAllByType('Text').some((text: any) => text.props.children === label));
    expect(button).toBeTruthy();
    await act(async () => { button.props.onPress(); });
}
beforeEach(() => {
    vi.clearAllMocks();
    mockMachines.current = [];
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.stubGlobal('window', { location: { origin: 'https://lmc.example:8443', href: 'https://lmc.example:8443/session/chat' } });
    vi.stubGlobal('navigator', { clipboard: { writeText: clipboard } });
    api.getFileAsset.mockResolvedValue(file);
    api.getFileShares.mockResolvedValue([]);
    api.getFileDeliveries.mockResolvedValue([]);
    api.fileAssetBlob.mockResolvedValue(new Blob(['preview body']));
});
afterEach(async () => {
    if (renderer) await act(async () => renderer.unmount());
    renderer = undefined;
    vi.unstubAllGlobals(); vi.restoreAllMocks();
});

describe('saved file overlay content', () => {
    it.each([
        ['notes.md', 'text/markdown'],
        ['NOTES.MD', 'text/plain'],
        ['report.markdown', 'application/octet-stream'],
        ['document', 'text/markdown; charset=utf-8'],
        ['document', 'text/x-markdown'],
    ])('renders %s (%s) as a Markdown document', async (name, mimeType) => {
        const markdown = '# Report\n\n- **Finding**: `ready`\n\n| Item | Status |\n| --- | --- |\n| Preview | Ready |\n\n```ts\nconst ready = true;\n```';
        api.getFileAsset.mockResolvedValue({ ...file, manifest: { ...file.manifest, name, mimeType } });
        api.fileAssetBlob.mockResolvedValue(new Blob([markdown]));
        await mount();
        const document = renderer.root.findByType('MarkdownView');
        expect(document.props.markdown).toBe(markdown);
        expect(document.props.inferOptions).toBe(false);
        expect(document.props.presentation).toBe('prose');
        expect(api.createFileShare).not.toHaveBeenCalled();
        expect(api.deliverFileAsset).not.toHaveBeenCalled();
    });

    it.each([
        ['notes.txt', 'text/plain'],
        ['config.yaml', 'application/octet-stream'],
        ['data.json', 'application/json'],
    ])('keeps %s as literal text', async (name, mimeType) => {
        const text = '# Literal text\n**not formatting**';
        api.getFileAsset.mockResolvedValue({ ...file, manifest: { ...file.manifest, name, mimeType } });
        api.fileAssetBlob.mockResolvedValue(new Blob([text]));
        await mount();
        await act(async () => { await vi.dynamicImportSettled(); });
        expect(renderer.root.findAllByType('MarkdownView')).toHaveLength(0);
        expect(renderer.root.findAllByType('Text').some((node: any) => node.props.children === text)).toBe(true);
    });

    it('renders TSV uploaded with a generic MIME type as a table', async () => {
        api.getFileAsset.mockResolvedValue({ ...file, manifest: { ...file.manifest, name: 'data.TSV', mimeType: 'application/octet-stream' } });
        api.fileAssetBlob.mockResolvedValue(new Blob(['Name\tStatus\r\nYulor\tReady']));
        await mount();
        expect(renderer.root.findByType('table').props['aria-label']).toBe('data.TSV');
        expect(renderer.root.findAllByType('td').map((node: any) => node.props.children)).toEqual(['Name', 'Status', 'Yulor', 'Ready']);
    });

    it('falls back to the built-in PDF reader with a normalized PDF Blob when pdf.js cannot load', async () => {
        api.getFileAsset.mockResolvedValue({ ...file, manifest: { ...file.manifest, name: 'report.pdf', mimeType: 'application/octet-stream' } });
        api.fileAssetBlob.mockResolvedValue(new Blob(['%PDF-1.7\n']));
        const url = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:report');
        await mount();
        expect((url.mock.calls[0][0] as Blob).type).toBe('application/pdf');
        expect(renderer.root.findByType('iframe').props).toMatchObject({ src: 'blob:report', title: 'report.pdf' });
    });

    it('frames code with language, line count, copy and search once the editor has loaded', async () => {
        vi.stubGlobal('document', {});
        api.getFileAsset.mockResolvedValue({ ...file, manifest: { ...file.manifest, name: 'main.rs', mimeType: 'text/plain' } });
        api.fileAssetBlob.mockResolvedValue(new Blob(['fn main() {\n}']));
        await mount();
        await act(async () => { await vi.dynamicImportSettled(); });
        expect(renderer.root.findByType('MockEditor').props).toMatchObject({ value: 'fn main() {\n}', language: 'rust', readOnly: true, wordWrap: true });
        const output = JSON.stringify(renderer.toJSON());
        expect(output).toContain('rust');
        expect(output).toContain('2 lines');
        const button = (label: string) => renderer.root.findAllByType('button').find((node: any) => node.props['aria-label'] === label);
        await act(async () => { button('Copy').props.onClick(); });
        expect(clipboard).toHaveBeenCalledWith('fn main() {\n}');
        expect(button('Copied')).toBeTruthy();
    });

    it('applies the limit of the file kind and names it', async () => {
        api.getFileAsset.mockResolvedValue({ ...file, manifest: { ...file.manifest, name: 'a.pdf', mimeType: 'application/pdf', size: 17 * 1024 * 1024 } });
        await mount();
        expect(JSON.stringify(renderer.toJSON())).toContain('File exceeds 16 MiB');
    });

    it('does not embed a mislabeled PDF as active content', async () => {
        api.getFileAsset.mockResolvedValue({ ...file, manifest: { ...file.manifest, name: 'report.pdf', mimeType: 'application/pdf' } });
        api.fileAssetBlob.mockResolvedValue(new Blob(['<!doctype html><h1>Not a PDF</h1>']));
        await mount();
        expect(renderer.root.findAllByType('iframe')).toHaveLength(0);
    });

    it('previews on opening without creating a public share or sending a file, and copies the stable file URL', async () => {
        await mount();
        expect(api.fileAssetBlob).toHaveBeenCalledTimes(1);
        expect(JSON.stringify(renderer.toJSON())).toContain('preview body');
        await press('Copy link');
        expect(clipboard).toHaveBeenCalledWith('https://lmc.example:8443/saved-files/' + id);
        expect(api.createFileShare).not.toHaveBeenCalled();
        expect(api.deliverFileAsset).not.toHaveBeenCalled();
    });

    it('aborts an unfinished preview on close and releases a late object URL', async () => {
        api.getFileAsset.mockResolvedValue({ ...file, manifest: { ...file.manifest, mimeType: 'image/png' } });
        let resolve!: (blob: Blob) => void;
        api.fileAssetBlob.mockReturnValue(new Promise<Blob>(r => { resolve = r; }));
        const createURL = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:late-preview');
        const revokeURL = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
        await mount();
        const signal = api.fileAssetBlob.mock.calls[0][3] as AbortSignal;
        await act(async () => renderer.unmount()); renderer = undefined;
        expect(signal.aborted).toBe(true);
        await act(async () => resolve(new Blob(['image'])));
        expect(createURL).toHaveBeenCalledOnce();
        expect(revokeURL).toHaveBeenCalledWith('blob:late-preview');
    });

    it('shows a preview failure and allows a successful retry', async () => {
        api.fileAssetBlob.mockRejectedValueOnce(new Error('预览连接中断'));
        await mount();
        expect(JSON.stringify(renderer.toJSON())).toContain('预览连接中断');
        await press('Load preview');
        expect(JSON.stringify(renderer.toJSON())).toContain('preview body');
        expect(JSON.stringify(renderer.toJSON())).not.toContain('预览连接中断');
    });

    it('reads only a bounded prefix of oversized Markdown and keeps the full download available', async () => {
        const large = { ...file, manifest: { ...file.manifest, size: 17 * 1024 * 1024 } };
        api.getFileAsset.mockResolvedValue(large);
        api.fileAssetPrefixBytes.mockResolvedValue({ bytes: new TextEncoder().encode('first line'), totalBytes: large.manifest.size });
        await mount();
        expect(api.fileAssetPrefixBytes).toHaveBeenCalledWith(large, 256 * 1024, expect.any(AbortSignal));
        expect(api.fileAssetBlob).not.toHaveBeenCalled();
        expect(JSON.stringify(renderer.toJSON())).toContain('Showing only the first');
        await press('Download here');
        expect(api.downloadFileAsset).toHaveBeenCalledOnce();
    });

    it('does not fetch oversized previews and keeps download available', async () => {
        api.getFileAsset.mockResolvedValue({ ...file, manifest: { ...file.manifest, name: 'report.html', mimeType: 'text/html', size: 17 * 1024 * 1024 } });
        await mount();
        expect(api.fileAssetPrefixBytes).not.toHaveBeenCalled();
        expect(api.fileAssetBlob).not.toHaveBeenCalled();
        expect(JSON.stringify(renderer.toJSON())).toContain('File exceeds 16 MiB');
        await press('Download here');
        expect(api.downloadFileAsset).toHaveBeenCalledOnce();
    });

    it('distinguishes Download here and Save to bound PC', async () => {
        await mount();
        await press('Save to bound PC');
        expect(openDownloadDialogSpy).toHaveBeenCalledWith({ fileId: id, fileName: 'notes.md', fileSizeBytes: 100 });
        await press('Download here');
        expect(api.downloadFileAsset).toHaveBeenCalledOnce();
    });
});
