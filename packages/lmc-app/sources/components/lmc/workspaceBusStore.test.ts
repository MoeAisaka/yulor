import { beforeEach, describe, expect, it } from 'vitest';
import { makeInteractivePanelKey, resolveStageTab, useWorkspaceBus, type StageTabKey } from './workspaceBusStore';

const bus = () => useWorkspaceBus.getState();
const only = (...open: StageTabKey[]) => Object.fromEntries(
    (['session', 'artifact', 'plan', 'preview', 'terminal', 'browser', 'files', 'diff', 'workers'] as StageTabKey[])
        .map((key) => [key, open.includes(key)]),
) as Record<StageTabKey, boolean>;

beforeEach(() => {
    bus().closeFilesStage();
    bus().closeDiffStage();
    bus().closeWorkersStage();
    useWorkspaceBus.setState({
        pinnedArtifact: null,
        seenInteractivePanelKeys: {},
        dismissedInteractivePanelKeys: {},
    });
});

describe('workspace stage state', () => {
    it('opens files with a path, keeps it for the same session and drops it for another', () => {
        bus().openFilesStage('a', 'src/x.ts');
        expect(bus()).toMatchObject({ openFilesSessionId: 'a', openStageFilePath: 'src/x.ts' });
        bus().openFilesStage('a');
        expect(bus().openStageFilePath).toBe('src/x.ts');
        bus().openFilesStage('b');
        expect(bus()).toMatchObject({ openFilesSessionId: 'b', openStageFilePath: null });
        bus().closeFilesStage();
        expect(bus()).toMatchObject({ openFilesSessionId: null, openStageFilePath: null });
    });

    it('opens and closes changes and workers independently', () => {
        bus().openDiffStage('a');
        bus().openWorkersStage('a');
        expect(bus()).toMatchObject({ openDiffSessionId: 'a', openWorkersSessionId: 'a' });
        bus().closeDiffStage();
        expect(bus()).toMatchObject({ openDiffSessionId: null, openWorkersSessionId: 'a' });
    });

    it('asks for focus on every open and only clears the request it consumed', () => {
        bus().openDiffStage('a');
        const first = bus().pendingStageFocus!;
        bus().openWorkersStage('a');
        expect(bus().pendingStageFocus).toMatchObject({ tab: 'workers' });
        bus().consumeStageFocus(first.seq);
        expect(bus().pendingStageFocus).not.toBeNull();
        bus().consumeStageFocus(bus().pendingStageFocus!.seq);
        expect(bus().pendingStageFocus).toBeNull();
    });

    it('keeps the selected tab while open, otherwise falls back by urgency', () => {
        expect(resolveStageTab('diff', only('diff', 'browser'))).toBe('diff');
        expect(resolveStageTab('diff', only('files', 'terminal', 'browser'))).toBe('browser');
        expect(resolveStageTab('plan', only('workers', 'files'))).toBe('files');
        expect(resolveStageTab('session', only())).toBeNull();
    });
});

describe('interactive panel seen/dismiss persistence', () => {
    it('marks a session-bound interactive panel as seen when unpinned so returning does not re-open it', () => {
        const key = makeInteractivePanelKey('sess-1', 'panel-main', 1);
        bus().pinArtifact({
            id: 'panel-main',
            title: 'Preview',
            html: '<p>ok</p>',
            sessionId: 'sess-1',
            revision: 1,
        });
        bus().unpinArtifact();
        expect(bus().pinnedArtifact).toBeNull();
        expect(bus().seenInteractivePanelKeys[key]).toBe(true);
        expect(bus().dismissedInteractivePanelKeys[key]).toBeUndefined();
    });

    it('dismissing a panel hides that revision and unpins it when active, while a newer revision stays fresh', () => {
        const rev1 = makeInteractivePanelKey('sess-1', 'panel-main', 1);
        const rev2 = makeInteractivePanelKey('sess-1', 'panel-main', 2);
        bus().pinArtifact({
            id: 'panel-main',
            title: 'Preview',
            html: '<p>v1</p>',
            sessionId: 'sess-1',
            revision: 1,
        });
        bus().dismissInteractivePanel(rev1);
        expect(bus().pinnedArtifact).toBeNull();
        expect(bus().seenInteractivePanelKeys[rev1]).toBe(true);
        expect(bus().dismissedInteractivePanelKeys[rev1]).toBe(true);
        expect(bus().seenInteractivePanelKeys[rev2]).toBeUndefined();
        expect(bus().dismissedInteractivePanelKeys[rev2]).toBeUndefined();
    });

    it('bounds tracked panel keys to prevent unbounded growth', () => {
        for (let i = 0; i < 140; i++) {
            bus().dismissInteractivePanel(makeInteractivePanelKey('sess-1', `p-${i}`, 1));
        }
        expect(Object.keys(bus().seenInteractivePanelKeys).length).toBeLessThanOrEqual(120);
        expect(Object.keys(bus().dismissedInteractivePanelKeys).length).toBeLessThanOrEqual(120);
        expect(bus().dismissedInteractivePanelKeys[makeInteractivePanelKey('sess-1', 'p-139', 1)]).toBe(true);
        expect(bus().dismissedInteractivePanelKeys[makeInteractivePanelKey('sess-1', 'p-0', 1)]).toBeUndefined();
    });
});
