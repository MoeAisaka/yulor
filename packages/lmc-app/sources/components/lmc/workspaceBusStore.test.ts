import { beforeEach, describe, expect, it } from 'vitest';
import { resolveStageTab, useWorkspaceBus, type StageTabKey } from './workspaceBusStore';

const bus = () => useWorkspaceBus.getState();
const only = (...open: StageTabKey[]) => Object.fromEntries(
    (['session', 'artifact', 'plan', 'preview', 'terminal', 'browser', 'files', 'diff', 'workers'] as StageTabKey[])
        .map((key) => [key, open.includes(key)]),
) as Record<StageTabKey, boolean>;

beforeEach(() => {
    bus().closeFilesStage();
    bus().closeDiffStage();
    bus().closeWorkersStage();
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
