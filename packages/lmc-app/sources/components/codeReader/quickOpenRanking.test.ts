import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ ActivityIndicator: 'ActivityIndicator', Platform: { OS: 'web' }, ScrollView: 'ScrollView', TextInput: 'TextInput', View: 'View' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('react-native-unistyles', () => ({ StyleSheet: { create: (fn: any) => fn({ colors: {} }) }, useUnistyles: () => ({ theme: { colors: {} } }) }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}), mono: () => ({}) } }));
vi.mock('@/components/FileIcon', () => ({ FileIcon: 'FileIcon' }));
vi.mock('@/modal', () => ({ Modal: { show: vi.fn() } }));
vi.mock('@/components/lmc/lmcColors', () => ({ lmcColors: () => ({ brand: '#0060F0', brandInk: '#0060F0' }) }));
vi.mock('@/components/lmc/elevation', () => ({ lmcElevation: () => ({}), lmcSurfaceBorder: () => ({}) }));
vi.mock('@/sync/storage', () => ({ storage: { getState: () => ({}) }, useSessionMessages: () => ({ messages: [] }), useSessionProjectFiles: () => null }));
vi.mock('@/sync/projectFiles', () => ({ getProjectFiles: vi.fn() }));
vi.mock('@/utils/sessionResources', () => ({ collectSessionResources: () => [] }));
vi.mock('@/text', () => ({ t: (k: string) => k }));

import { parseQuickOpenQuery, rankQuickOpenItems, type QuickOpenItem } from './QuickOpenFileDialog';

describe('QuickOpenFileDialog helpers', () => {
    it('parses file:line queries cleanly', () => {
        expect(parseQuickOpenQuery('SessionView.tsx:420')).toEqual({ query: 'SessionView.tsx', line: 420 });
        expect(parseQuickOpenQuery('ops.ts')).toEqual({ query: 'ops.ts', line: null });
        expect(parseQuickOpenQuery('foo.ts:0')).toEqual({ query: 'foo.ts:0', line: null });
    });

    it('ranks open tabs and session-touched files ahead of cold files, and supports fuzzy matching', () => {
        const items: QuickOpenItem[] = [
            { path: 'src/cold/SessionView.tsx', fileName: 'SessionView.tsx', dirPath: 'src/cold', isOpenTab: false, isRecent: false, isSessionTouched: false },
            { path: 'src/hot/SessionView.tsx', fileName: 'SessionView.tsx', dirPath: 'src/hot', isOpenTab: true, isRecent: true, isSessionTouched: true },
            { path: 'src/utils/fileReaderStore.ts', fileName: 'fileReaderStore.ts', dirPath: 'src/utils', isOpenTab: false, isRecent: false, isSessionTouched: true },
        ];

        const emptyRanked = rankQuickOpenItems(items, '');
        expect(emptyRanked[0].path).toBe('src/hot/SessionView.tsx');
        expect(emptyRanked[1].path).toBe('src/utils/fileReaderStore.ts');

        const fuzzyRanked = rankQuickOpenItems(items, 'flrdr');
        expect(fuzzyRanked[0].path).toBe('src/utils/fileReaderStore.ts');
    });
});
