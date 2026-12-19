// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    content: '',
    change: null as null | ((value: string) => void),
    kind: null as string | null,
    response: null as null | { success: boolean; content?: string; error?: string },
    resource: null as null | ((request: any) => unknown),
    previewed: null as null | Blob,
    file: null as any,
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web' },
    ActivityIndicator: () => null,
    ScrollView: ({ children }: any) => React.createElement('div', {}, children),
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
    sessionReadFile: async () => state.response ?? { success: true, content: btoa(state.content) },
    sessionWriteFile: async () => ({ success: true }),
}));
vi.mock('@/modal', () => ({ Modal: { alert: () => {} } }));
vi.mock('@/text', () => ({ t: (key: string, args?: any) => (args?.limit ? `${key}:${args.limit}` : args?.name ? `${key}:${args.name}` : key), getCurrentLanguage: () => 'en' }));
vi.mock('@/components/layout', () => ({ layout: { maxWidth: 800 } }));
vi.mock('@/sync/storage', () => ({ useSession: () => ({ metadata: {} }) }));
vi.mock('@/sync/rig', () => ({ rigCanWriteFiles: () => true }));
vi.mock('@/utils/lmc/fileKinds', () => ({
    decodeBase64ToBytes: (value: string) => Uint8Array.from(atob(value), (c) => c.charCodeAt(0)),
    fileName: (path: string) => path.split('/').pop(),
    isBinaryExtension: () => false,
    looksBinary: () => false,
}));
vi.mock('@/utils/deliverResourceFile', () => ({ deliverResourceFile: async () => {} }));
vi.mock('@/components/lmc/Toast', () => ({ showToast: () => {} }));
vi.mock('@/components/RichFilePreview', () => ({ RichFilePreview: ({ file }: any) => { state.file = file; return React.createElement('div', { 'data-testid': 'rich' }); } }));
vi.mock('@/utils/lmc/filePreview', () => ({
    getFilePreviewKind: () => state.kind,
    isBinaryPreviewKind: () => state.kind === 'docx',
    readFilePreview: async (blob: Blob) => { state.previewed = blob; return { kind: 'docx', blocks: [], truncated: false }; },
    revokeFilePreviewUrls: () => {},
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
        state.kind = null;
        state.response = null;
        state.resource = null;
        state.previewed = null;
    });
    afterEach(() => act(() => root.unmount()));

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
});
