// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    content: '',
    filesByPath: {} as Record<string, string>,
    change: null as null | ((value: string) => void),
    kind: null as string | null,
    response: null as null | { success: boolean; content?: string; error?: string },
    resource: null as null | ((request: any) => unknown),
    previewed: null as null | Blob,
    file: null as any,
    htmlActions: null as React.ReactNode,
    root: '/repo',
    git: null as any,
    commands: [] as string[],
    patch: '',
    writes: [] as Array<{ path: string; content: string; expectedHash?: string | null }>,
    writeResponse: null as null | { success: boolean; error?: string; hash?: string },
    alerts: [] as Array<[string, string]>,
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    ActivityIndicator: () => null,
    ScrollView: ({ children, testID }: any) => React.createElement('div', { 'data-testid': testID }, children),
    View: ({ children, testID }: any) => React.createElement('div', { 'data-testid': testID }, children),
}));
vi.mock('react-native-unistyles', () => ({
    StyleSheet: { create: (fn: any) => fn({ colors: {} }), hairlineWidth: 1 },
    useUnistyles: () => ({ theme: { dark: false, colors: {} } }),
}));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('expo-clipboard', () => ({ setStringAsync: async () => {} }));
vi.mock('@/components/InteractionPressable', () => ({
    InteractionPressable: ({ children, onPress, testID }: any) => React.createElement('button', { 'data-testid': testID, onClick: onPress }, children),
}));
vi.mock('@/components/interactionGeometry', () => ({ iconActionFrame: {} }));
vi.mock('@/components/StyledText', () => ({ Text: ({ children }: any) => React.createElement('span', {}, children) }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/components/markdown/MarkdownView', () => ({ MarkdownView: () => React.createElement('div', { 'data-testid': 'reading' }) }));
vi.mock('@/components/lmc/MarkdownReviewView', () => ({ MarkdownReviewView: () => React.createElement('div', { 'data-testid': 'reviewing' }) }));
vi.mock('@/components/diff/DiffChunk', () => ({ DiffChunk: () => null }));
vi.mock('@/sync/ops', () => ({
    sessionReadFile: async (_id: string, filePath?: string) => {
        if (filePath && filePath in state.filesByPath) {
            return { success: true, content: btoa(state.filesByPath[filePath]) };
        }
        return state.response ?? { success: true, content: btoa(state.content) };
    },
    sessionWriteFile: async (_id: string, filePath: string, content: string, expectedHash?: string | null) => {
        state.writes.push({ path: filePath, content, expectedHash });
        return state.writeResponse ?? { success: true };
    },
    sessionBash: async (_id: string, request: { command: string }) => { state.commands.push(request.command); return { success: true, stdout: state.patch }; },
}));
vi.mock('@/modal', () => ({ Modal: { alert: (title: string, message: string) => { state.alerts.push([title, message]); } } }));
vi.mock('@/text', () => ({ t: (key: string, args?: any) => (args?.limit ? `${key}:${args.limit}` : args?.name ? `${key}:${args.name}` : key), getCurrentLanguage: () => 'en' }));
vi.mock('@/components/layout', () => ({ layout: { maxWidth: 800 } }));
vi.mock('@/sync/storage', () => ({
    useSession: () => ({ metadata: { path: state.root } }),
    useSessionGitStatusFiles: () => state.git,
    storage: { getState: () => ({ getSessionPathKey: () => null, applyGitStatusFiles: () => {} }) },
}));
vi.mock('@/sync/gitStatusFiles', () => ({ getGitStatusFiles: async () => null }));
vi.mock('@/sync/rig', () => ({ rigCanWriteFiles: () => true, rigCanUseShell: () => true }));
vi.mock('@/components/diff/DiffFileView', () => ({
    DiffFileView: ({ file }: any) => React.createElement('div', { 'data-testid': 'diff-file' }, file.path),
}));
vi.mock('@/utils/lmc/fileKinds', () => ({
    decodeBase64ToBytes: (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0)),
    fileName: (path: string) => path.split('/').pop(),
    isBinaryExtension: () => false,
    looksBinary: () => false,
}));
vi.mock('@/utils/deliverResourceFile', () => ({ deliverResourceFile: async () => {} }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: () => {} }));
vi.mock('@/components/RichFilePreview', () => ({
    RichFilePreview: ({ file, htmlActions }: any) => {
        state.file = file;
        state.htmlActions = htmlActions ?? null;
        return React.createElement('div', { 'data-testid': 'rich' }, htmlActions ?? null);
    },
}));
vi.mock('@/utils/lmc/filePreview', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@/utils/lmc/filePreview')>();
    return {
        ...actual,
        getFilePreviewKind: () => state.kind,
        isBinaryPreviewKind: () => state.kind === 'docx',
        readFilePreview: async (blob: Blob) => { state.previewed = blob; return { kind: 'docx', blocks: [], truncated: false }; },
        revokeFilePreviewUrls: () => {},
    };
});
vi.mock('@/components/preview/CodeTextPreview', () => ({
    CodeTextPreview: ({ text, truncation }: any) => React.createElement('pre', {
        'data-testid': 'truncated-preview',
        'data-truncated': String(Boolean(truncation)),
    }, text),
}));
vi.mock('@/utils/readSessionResource', () => ({ readSessionResource: async (_id: string, request: any) => state.resource!(request) }));
vi.mock('@/sync/apiFileAssets', () => ({ FILE_PREVIEW_LIMIT: 32 * 1024 * 1024 }));
vi.mock('@/components/lmc/workspaceBusStore', () => ({ useWorkspaceBus: {} }));
vi.mock('@/components/lmc/lmcColors', () => ({ lmcColors: () => ({}) }));
vi.mock('@/components/lmc/elevation', () => ({ lmcElevation: () => ({}), lmcSurfaceBorder: () => ({}) }));
vi.mock('@/components/codeReader/fileReaderStore', () => ({ buildAskAgentPrompt: () => '', buildCodeReference: () => '', normalizeReaderPath: (p: string) => p }));
vi.mock('@/components/codeReader/codeSymbols', () => ({ extractFileSymbols: () => [], searchCodeSymbol: async () => null }));
vi.mock('@/components/codeReader/CodeOutlinePanel', () => ({ CodeOutlinePanel: () => null }));
vi.mock('@/components/codeReader/SymbolLookupPanel', () => ({ SymbolLookupPanel: () => null }));
vi.mock('@/components/codeReader/GitBlameView', () => ({ GitBlameView: () => null }));
vi.mock('@/components/codeReader/GitHistoryView', () => ({ GitHistoryView: () => null }));
vi.mock('@/components/codeReader/codeDiagnostics', () => ({ useFileDiagnostics: () => [] }));
vi.mock('@/components/CodeEditor', () => ({
    CodeEditor: ({ value, onChange }: any) => {
        state.change = onChange;
        return React.createElement('pre', { 'data-testid': 'editor' }, value);
    },
}));

import { FileViewPanel } from './FileViewPanel';

/** jsdom's Blob has no text(). */
const readBlob = (blob: Blob) => new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsText(blob);
});

describe('FileViewPanel', () => {
    let container: HTMLDivElement;
    let root: Root;
    const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    /** The chunked reader is imported on demand, which takes as long as the machine is busy. */
    const settle = () => act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        await vi.dynamicImportSettled();
        await new Promise((resolve) => setTimeout(resolve, 20));
    });
    const mount = async (filePath: string, draftKey?: string) => {
        act(() => root.render(React.createElement(FileViewPanel, { key: filePath, sessionId: 's1', filePath, draftKey })));
        await settle();
    };

    beforeEach(() => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        root = createRoot(container);
        state.content = 'original';
        state.filesByPath = {};
        state.kind = null;
        state.response = null;
        state.resource = null;
        state.previewed = null;
        state.htmlActions = null;
        state.git = null;
        state.root = '/repo';
        state.commands = [];
        state.patch = '';
        state.writes = [];
        state.writeResponse = null;
        state.alerts = [];
    });
    afterEach(() => act(() => root.unmount()));

    /** Mounts with a header host, returning the latest published header props. */
    const mountWithHeader = async (filePath: string) => {
        let header: React.ReactElement<any> | null = null;
        const onHeaderRightSlotChange = (slot: React.ReactNode) => { if (slot) header = slot as React.ReactElement<any>; };
        act(() => root.render(React.createElement(FileViewPanel, { key: filePath, sessionId: 's1', filePath, onHeaderRightSlotChange })));
        await settle();
        return () => header!.props;
    };
    const changed = (fullPath: string) => ({ stagedFiles: [], unstagedFiles: [{ fullPath, status: 'modified', linesAdded: 1, linesRemoved: 1, isStaged: false }] });

    it('previews SVG from the text on screen through a Blob URL, and lets go of each one', async () => {
        state.kind = 'svg';
        state.content = '<svg xmlns="http://www.w3.org/2000/svg"><script>window.pwned=1</script></svg>';
        const blobs: Blob[] = [];
        const revoked: string[] = [];
        const originals = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
        URL.createObjectURL = (blob: any) => { blobs.push(blob); return `blob:${blobs.length}`; };
        URL.revokeObjectURL = (url: string) => { revoked.push(url); };
        try {
            const header = await mountWithHeader('art/penguin.svg');
            expect(header().displayMode).toBe('preview');
            expect(header().hasRichPreview).toBe(true);
            expect(state.file).toEqual({ kind: 'svg', url: 'blob:1', mime: 'image/svg+xml' });
            expect(blobs[0].type).toBe('image/svg+xml');
            expect(container.querySelector('script')).toBeNull();
            expect(header().onDownload).toBeDefined();

            act(() => header().onDisplayModeChange('edit'));
            await settle();
            expect(revoked).toEqual(['blob:1']);
            act(() => state.change!('<svg id="second"/>'));
            act(() => header().onDisplayModeChange('preview'));
            expect(await readBlob(blobs[1])).toBe('<svg id="second"/>');
            expect(state.file.url).toBe('blob:2');

            act(() => header().onDisplayModeChange('code'));
            await settle();
            expect(byTestId('editor')!.textContent).toBe('<svg id="second"/>');
            act(() => header().onDisplayModeChange('preview'));
            act(() => root.unmount());
            expect(revoked).toEqual(['blob:1', 'blob:2', 'blob:3']);
            root = createRoot(container);
        } finally {
            Object.assign(URL, { createObjectURL: originals.create, revokeObjectURL: originals.revoke });
        }
    });

    it('returns to the rendered preview when the host asks for it again', async () => {
        state.kind = 'structured';
        let header: any = null;
        const onHeaderRightSlotChange = (slot: any) => { if (slot) header = slot.props; };
        const show = (previewRequestSeq?: number) => act(async () => {
            root.render(React.createElement(FileViewPanel, { sessionId: 's1', filePath: 'a.yaml', onHeaderRightSlotChange, previewRequestSeq }));
        });
        await show();
        await settle();
        act(() => header.onDisplayModeChange('code'));
        await settle();
        await show(7);
        expect(header.displayMode).toBe('preview');
    });

    it('never injects SVG markup into the page', async () => {
        const { readFileSync } = await import('node:fs');
        const { resolve } = await import('node:path');
        for (const file of ['FileViewPanel.tsx', 'RichFilePreview.tsx', 'FileDiffPane.tsx']) {
            expect(readFileSync(resolve(process.cwd(), 'sources/components', file), 'utf8')).not.toContain('dangerouslySetInnerHTML');
        }
    });

    it.each([
        ['relative', '/repo', 'src/a.ts', 'src/a.ts'],
        ['absolute', '/repo', '/repo/src/a.ts', 'src/a.ts'],
        ['backslashes', 'C:\\Work\\repo', 'c:\\work\\repo\\src\\a.ts', 'src/a.ts'],
    ])('switches to the changes of a %s path and back to where the reader was', async (_name, sessionRoot, filePath, gitPath) => {
        state.root = sessionRoot;
        state.git = changed(gitPath);
        state.patch = '--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\n';
        const header = await mountWithHeader(filePath);
        expect(header().onToggleDiff).toBeDefined();
        act(() => header().onDisplayModeChange('edit'));
        act(() => header().onToggleDiff());
        await settle();
        expect(header().displayMode).toBe('diff');
        expect(byTestId('file-diff-pane')).not.toBeNull();
        expect(byTestId('diff-file')!.textContent).toBe('src/a.ts');
        expect(state.commands[0]).toContain('git');
        act(() => header().onToggleDiff());
        await settle();
        expect(header().displayMode).toBe('edit');
        expect(byTestId('editor')).not.toBeNull();
    });

    it('offers no changes view for an unchanged file, and leaves it once the change is gone', async () => {
        state.git = changed('other.ts');
        const header = await mountWithHeader('src/a.ts');
        expect(header().onToggleDiff).toBeUndefined();

        state.git = changed('src/b.ts');
        state.patch = '--- a/src/b.ts\n+++ b/src/b.ts\n@@ -1 +1 @@\n-old\n+new\n';
        const next = await mountWithHeader('src/b.ts');
        act(() => next().onToggleDiff());
        await settle();
        state.git = { stagedFiles: [], unstagedFiles: [] };
        await mountWithHeader('src/b.ts');
        await act(async () => { root.render(React.createElement(FileViewPanel, { key: 'src/b.ts', sessionId: 's1', filePath: 'src/b.ts', onHeaderRightSlotChange: () => {} })); });
        expect(byTestId('file-diff-pane')).toBeNull();
        expect(byTestId('editor')).not.toBeNull();
    });

    it('reads Markdown by default and only annotates after the toggle', async () => {
        await mount('docs/prd.md');
        expect(byTestId('reading')).not.toBeNull();
        expect(byTestId('reviewing')).toBeNull();
        act(() => byTestId('markdown-review-toggle')!.click());
        expect(byTestId('reviewing')).not.toBeNull();
        expect(byTestId('reading')).toBeNull();
    });

    it('restores unsaved edits after the panel was torn down, only with a draft key', async () => {
        await mount('a.ts', 's1:a.ts');
        act(() => state.change!('edited'));
        await mount('b.ts', 's1:b.ts');
        expect(byTestId('editor')!.textContent).toBe('original');
        await mount('a.ts', 's1:a.ts');
        expect(byTestId('editor')!.textContent).toBe('edited');

        await mount('c.ts');
        act(() => state.change!('lost'));
        await mount('b.ts');
        await mount('c.ts');
        expect(byTestId('editor')!.textContent).toBe('original');
    });

    it('previews a document from the ordinary read', async () => {
        state.kind = 'docx';
        await mount('a.docx');
        expect(byTestId('rich')).not.toBeNull();
        expect(await readBlob(state.previewed!)).toBe('original');
    });

    it('reads in chunks when one reply cannot carry the file', async () => {
        state.kind = 'docx';
        state.response = { success: false, error: 'payload too large' };
        const requests: any[] = [];
        state.resource = (request) => {
            requests.push(request);
            return request.offset ? { success: true, content: btoa('def'), nextOffset: null } : { success: true, content: btoa('abc'), nextOffset: 3, revision: 'r1', size: 6 };
        };
        await mount('b.docx');
        expect(requests).toEqual([{ path: 'b.docx', action: 'download' }, { path: 'b.docx', action: 'download', offset: 3, revision: 'r1' }]);
        expect(await readBlob(state.previewed!)).toBe('abcdef');
    });

    it('stops at the limit of the file kind and names it', async () => {
        state.kind = 'docx';
        state.response = { success: false, error: 'timeout' };
        state.resource = () => ({ success: true, content: btoa('abc'), nextOffset: 3, size: 49 * 1024 * 1024 });
        await mount('c.docx');
        expect(container.textContent).toContain('lmc.savedFiles.previewTooLarge:48');
    });

    it('previews rich text first, with the code view one press away', async () => {
        state.kind = 'structured';
        let header: React.ReactNode = null;
        act(() => root.render(React.createElement(FileViewPanel, { key: 'a.yaml', sessionId: 's1', filePath: 'a.yaml', onHeaderRightSlotChange: (slot: React.ReactNode) => { header = slot; } })));
        await settle();
        expect(byTestId('rich')).not.toBeNull();
        expect(state.file).toEqual({ kind: 'structured', text: 'original', bytes: undefined });
        act(() => (header as React.ReactElement<any>).props.onDisplayModeChange('code'));
        expect(byTestId('rich')).toBeNull();
    });

    it('keeps the original bytes of mail, and reads legacy subtitles', async () => {
        state.kind = 'eml';
        await mount('a.eml');
        expect(new TextDecoder().decode(state.file.bytes)).toBe('original');
        state.kind = 'subtitle';
        state.content = '\u00d6\u00d0';
        await mount('a.srt');
        expect(state.file).toEqual({ kind: 'subtitle', text: '\u4e2d', bytes: undefined });
    });

    it('names the limit the Agent reports', async () => {
        state.kind = 'docx';
        state.response = { success: false, error: 'timeout' };
        state.resource = () => ({ success: false, error: 'File too large (limit 40 MB)' });
        await mount('d.docx');
        expect(container.textContent).toContain('previewTooLarge:40');
    });

    it.each([[null, 'gone.ts'], ['docx', 'gone.docx']])('says a missing file is missing (%s)', async (kind, name) => {
        state.kind = kind;
        state.response = { success: false, error: "ENOENT: no such file or directory, open '/Users/someone/gone'" };
        await mount(name);
        expect(container.textContent).toContain(`lmc.files.notFoundInWorkspace:${name}`);
        expect(container.textContent).not.toContain('/Users');
    });

    it('exports a self-contained single-file HTML bundle with inlined local assets', async () => {
        state.kind = 'html';
        state.filesByPath = {
            '/repo/demo/index.html': '<!doctype html><html><head><link rel="stylesheet" href="./app.css"></head><body><h1>Demo</h1></body></html>',
            '/repo/demo/app.css': 'h1 { color: crimson; }',
        };
        const blobs: Blob[] = [];
        const originals = { create: URL.createObjectURL, revoke: URL.revokeObjectURL };
        URL.createObjectURL = (blob: any) => { blobs.push(blob); return `blob:export-${blobs.length}`; };
        URL.revokeObjectURL = () => {};
        const clicks: string[] = [];
        const origClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function () { clicks.push(this.download); };
        try {
            await mount('/repo/demo/index.html');
            const exportBtn = byTestId('html-export-single-file') as HTMLButtonElement | null;
            expect(exportBtn).not.toBeNull();
            expect(exportBtn!.disabled).toBe(false);
            act(() => { exportBtn!.click(); });
            expect(clicks).toEqual(['index-standalone.html']);
            expect(blobs).toHaveLength(1);
            // Must never hand untrusted HTML to the browser as a same-origin text/html blob URL.
            expect(blobs[0].type).toBe('application/octet-stream');
            const exportedHtml = await readBlob(blobs[0]);
            expect(exportedHtml).toContain('color: crimson');
            expect(exportedHtml).not.toContain("connect-src 'none'");
        } finally {
            HTMLAnchorElement.prototype.click = origClick;
            Object.assign(URL, { createObjectURL: originals.create, revokeObjectURL: originals.revoke });
        }
    });

    it('blocks editing and saving when multibyte UTF-8 edits exceed 512 KiB', async () => {
        const header = await mountWithHeader('notes.txt');
        expect(header().canWrite).toBe(true);
        // 180,000 CJK chars = 180,000 UTF-16 code units (< 512K chars) but 540,000 UTF-8 bytes (> 512 KiB).
        act(() => state.change!('中'.repeat(180_000)));
        expect(header().canWrite).toBe(false);
        await act(async () => {
            await header().onSave();
        });
        expect(state.writes).toEqual([]);
    });

    it('reloads clean files into bounded prefix preview when growing past 2 MiB, while preserving unsaved local drafts', async () => {
        let oversized = false;
        state.resource = (req) => {
            if (!oversized) {
                return { success: true, content: btoa('small-v1'), nextOffset: null, size: 8, revision: 'r1' };
            }
            if (req.prefixOnly) {
                return { success: true, content: btoa('HEAD-PREFIX-LINE'), nextOffset: null, size: 3 * 1024 * 1024, revision: 'r2' };
            }
            return { success: true, content: btoa('HEAD-CHUNK'), nextOffset: 10, size: 3 * 1024 * 1024, revision: 'r2' };
        };

        // 1. Clean file: 5s poll detects >2 MiB growth and automatically switches to bounded prefix preview.
        vi.useFakeTimers();
        try {
            act(() => root.render(React.createElement(FileViewPanel, { key: 'clean.log', sessionId: 's1', filePath: 'clean.log' })));
            await act(async () => {
                await vi.advanceTimersByTimeAsync(50);
                await vi.dynamicImportSettled();
                await vi.advanceTimersByTimeAsync(50);
            });
            expect(byTestId('editor')!.textContent).toBe('small-v1');

            oversized = true;
            await act(async () => {
                await vi.advanceTimersByTimeAsync(5050);
                await vi.dynamicImportSettled();
                await vi.advanceTimersByTimeAsync(50);
            });
            expect(byTestId('truncated-preview')).not.toBeNull();
            expect(byTestId('truncated-preview')!.textContent).toContain('HEAD-PREFIX-LINE');

            // 2. Dirty file: 5s poll detects >2 MiB growth but preserves unsaved local draft until user explicitly reloads.
            oversized = false;
            act(() => root.render(React.createElement(FileViewPanel, { key: 'dirty.log', sessionId: 's1', filePath: 'dirty.log' })));
            await act(async () => {
                await vi.advanceTimersByTimeAsync(50);
                await vi.dynamicImportSettled();
                await vi.advanceTimersByTimeAsync(50);
            });
            act(() => state.change!('my-unsaved-draft'));
            expect(byTestId('editor')!.textContent).toBe('my-unsaved-draft');

            oversized = true;
            await act(async () => {
                await vi.advanceTimersByTimeAsync(5050);
                await vi.dynamicImportSettled();
                await vi.advanceTimersByTimeAsync(50);
            });
            expect(byTestId('editor')!.textContent).toBe('my-unsaved-draft');
            expect(byTestId('external-change-banner')).not.toBeNull();
            expect(byTestId('truncated-preview')).toBeNull();

            // Explicit user reload discards local draft and switches to bounded prefix preview.
            await act(async () => {
                byTestId('external-change-reload')!.click();
                await vi.advanceTimersByTimeAsync(50);
                await vi.dynamicImportSettled();
                await vi.advanceTimersByTimeAsync(50);
            });
            expect(byTestId('truncated-preview')).not.toBeNull();
            expect(byTestId('truncated-preview')!.textContent).toContain('HEAD-PREFIX-LINE');
        } finally {
            vi.useRealTimers();
        }
    });

    it('preserves unsaved local draft and alerts on save conflict when disk file exceeds 2 MiB', async () => {
        let oversized = false;
        state.resource = () => (oversized
            ? { success: true, content: btoa('HUGE'), nextOffset: 4, size: 3 * 1024 * 1024, revision: 'r2' }
            : { success: true, content: btoa('initial'), nextOffset: null, size: 7, revision: 'r1' });
        const header = await mountWithHeader('conflict.log');
        act(() => state.change!('important-local-edit'));
        oversized = true;
        state.writeResponse = { success: false, error: 'File hash mismatch' };

        await act(async () => {
            await header().onSave();
        });
        expect(state.writes).toHaveLength(1);
        expect(byTestId('editor')!.textContent).toBe('important-local-edit');
        expect(byTestId('external-change-banner')).not.toBeNull();
        expect(state.alerts).toHaveLength(1);
    });
});
