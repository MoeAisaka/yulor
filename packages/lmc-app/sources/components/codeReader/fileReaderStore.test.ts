import { beforeEach, describe, expect, it } from 'vitest';
import {
    buildAskAgentPrompt,
    buildCodeReference,
    pathBreadcrumbs,
    useFileReaderStore,
} from './fileReaderStore';

describe('fileReaderStore', () => {
    beforeEach(() => {
        useFileReaderStore.setState({ sessions: {} });
    });

    it('opens tabs without duplicates, tracks recent order, and supports back/forward navigation', () => {
        const store = useFileReaderStore.getState();
        store.openTab('s1', 'src/a.ts', { line: 10 });
        store.openTab('s1', 'src/b.ts', { line: 25 });
        store.openTab('s1', 'src/a.ts', { line: 40 });

        let s = useFileReaderStore.getState().sessions.s1;
        expect(s.tabs).toEqual(['src/a.ts', 'src/b.ts']);
        expect(s.activePath).toBe('src/a.ts');
        expect(s.recentPaths).toEqual(['src/a.ts', 'src/b.ts']);
        expect(s.history).toHaveLength(3);
        expect(s.historyIndex).toBe(2);
        expect(s.jumpTarget?.line).toBe(40);

        const back1 = useFileReaderStore.getState().goBack('s1');
        expect(back1).toEqual({ path: 'src/b.ts', line: 25 });
        s = useFileReaderStore.getState().sessions.s1;
        expect(s.activePath).toBe('src/b.ts');
        expect(s.jumpTarget?.line).toBe(25);

        const back2 = useFileReaderStore.getState().goBack('s1');
        expect(back2).toEqual({ path: 'src/a.ts', line: 10 });
        expect(useFileReaderStore.getState().goBack('s1')).toBeNull();

        const fwd = useFileReaderStore.getState().goForward('s1');
        expect(fwd).toEqual({ path: 'src/b.ts', line: 25 });
    });

    it('closes active tab and activates adjacent tab, returning null when last tab closes', () => {
        const store = useFileReaderStore.getState();
        store.openTab('s1', 'a.ts');
        store.openTab('s1', 'b.ts');
        store.openTab('s1', 'c.ts');
        store.setDirty('s1', 'c.ts', true);

        expect(useFileReaderStore.getState().sessions.s1.dirtyPaths['c.ts']).toBe(true);
        const next1 = useFileReaderStore.getState().closeTab('s1', 'c.ts');
        expect(next1).toBe('b.ts');
        expect(useFileReaderStore.getState().sessions.s1.dirtyPaths['c.ts']).toBeUndefined();

        const next2 = useFileReaderStore.getState().closeTab('s1', 'b.ts');
        expect(next2).toBe('a.ts');
        const next3 = useFileReaderStore.getState().closeTab('s1', 'a.ts');
        expect(next3).toBeNull();
    });

    it('builds code references, ask-agent prompts, and breadcrumbs cleanly', () => {
        expect(buildCodeReference('./src\\app.ts', 12, 38)).toBe('@src/app.ts#L12-L38');
        expect(buildCodeReference('src/app.ts', 12, 12)).toBe('@src/app.ts#L12');

        const prompt = buildAskAgentPrompt('src/app.ts', 10, 12, 'const x = 1;', 'explain', 'typescript', 'Explain:');
        expect(prompt).toContain('Explain:');
        expect(prompt).toContain('@src/app.ts#L10-L12');
        expect(prompt).toContain('```typescript\nconst x = 1;\n```');

        expect(pathBreadcrumbs('packages/lmc-app/sources/a.ts')).toEqual([
            { label: 'packages', fullPrefix: 'packages', isLast: false },
            { label: 'lmc-app', fullPrefix: 'packages/lmc-app', isLast: false },
            { label: 'sources', fullPrefix: 'packages/lmc-app/sources', isLast: false },
            { label: 'a.ts', fullPrefix: 'packages/lmc-app/sources/a.ts', isLast: true },
        ]);
    });

    it('opens, updates, and closes split reader panes cleanly when tabs close', () => {
        const store = useFileReaderStore.getState();
        store.openTab('s1', 'src/a.ts');
        store.openTab('s1', 'src/b.ts');
        store.openSplit('s1', 'src/b.ts', { line: 18 });

        let s = useFileReaderStore.getState().sessions.s1;
        expect(s.splitPath).toBe('src/b.ts');
        expect(s.splitJumpTarget?.path).toBe('src/b.ts');
        expect(s.splitJumpTarget?.line).toBe(18);

        // Closing the split tab clears splitPath automatically
        useFileReaderStore.getState().closeTab('s1', 'src/b.ts');
        s = useFileReaderStore.getState().sessions.s1;
        expect(s.splitPath).toBeNull();
        expect(s.splitJumpTarget).toBeNull();

        // Explicit closeSplit clears split pane without closing tabs
        store.openSplit('s1', 'src/c.ts', { line: 4 });
        expect(useFileReaderStore.getState().sessions.s1.tabs).toContain('src/c.ts');
        useFileReaderStore.getState().closeSplit('s1');
        expect(useFileReaderStore.getState().sessions.s1.splitPath).toBeNull();
        expect(useFileReaderStore.getState().sessions.s1.tabs).toContain('src/c.ts');
    });
});
