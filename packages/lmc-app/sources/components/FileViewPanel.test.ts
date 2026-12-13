// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
    content: '',
    change: null as null | ((value: string) => void),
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
    sessionReadFile: async () => ({ success: true, content: btoa(state.content) }),
    sessionWriteFile: async () => ({ success: true }),
}));
vi.mock('@/modal', () => ({ Modal: { alert: () => {} } }));
vi.mock('@/text', () => ({ t: (key: string) => key, getCurrentLanguage: () => 'en' }));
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
vi.mock('@/components/RichFilePreview', () => ({ RichFilePreview: () => null }));
vi.mock('@/utils/lmc/filePreview', () => ({ getFilePreviewKind: () => null, readFilePreview: async () => null }));
vi.mock('@/sync/apiFileAssets', () => ({ FILE_PREVIEW_LIMIT: 1 }));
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

describe('FileViewPanel', () => {
    let container: HTMLDivElement;
    let root: Root;
    const byTestId = (id: string) => container.querySelector(`[data-testid="${id}"]`) as HTMLElement | null;
    const settle = () => act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
    const mount = async (filePath: string, draftKey?: string) => {
        act(() => root.render(React.createElement(FileViewPanel, { key: filePath, sessionId: 's1', filePath, draftKey })));
        await settle();
    };

    beforeEach(() => {
        (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
        container = document.createElement('div');
        root = createRoot(container);
        state.content = 'original';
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
});
