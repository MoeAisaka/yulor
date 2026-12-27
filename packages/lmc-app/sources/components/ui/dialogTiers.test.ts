import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('react-native', () => ({ Platform: { OS: 'web' } }));

import { uiDialog } from './tokens';

const read = (file: string) => readFileSync(resolve(__dirname, '..', `${file}.tsx`), 'utf8');

describe('secondary window widths', () => {
    it('has two sizes and one split size', () => {
        expect(uiDialog).toEqual({ workspaceWidth: 1100, workspaceHeight: 840, compactWidth: 640, splitWidth: 1420 });
        expect(read('lmc/UtilityDialog')).toContain('maxWidth = uiDialog.workspaceWidth');
    });

    it.each([
        'SavedFileDialog', 'SavedFilesDialog', 'lmc/SessionToolOverlay', 'lmc/SessionChangesDialog',
        'lmc/ScheduledRoutinesDialog', 'lmc/ReflectDialog', 'lmc/SessionInfoDialog', 'lmc/MembersDialog',
    ])('%s is a workspace', (file) => {
        expect(read(file)).toContain('uiDialog.workspaceWidth');
        expect(read(file)).not.toMatch(/<UtilityDialog[^>]*maxWidth=\{\d/);
    });

    it.each(['lmc/UsageDialog', 'lmc/LeaderboardDialog', 'lmc/FeedbackDialog', 'lmc/MarketplaceDialog', 'lmc/settings/LmcSettingsDialog'])('%s is a page, not a window', (file) => {
        expect(read(file)).toContain('<StandalonePage');
        expect(read(file)).toContain('openStandalonePage(');
        expect(read(file)).not.toMatch(/<UtilityDialog|Modal\.show/);
    });

    it.each(['lmc/SessionFilesDialog', 'lmc/SessionPreviewDialog'])('%s widens only when split', (file) => {
        expect(read(file)).toContain('maxWidth={splitPath ? uiDialog.splitWidth : uiDialog.workspaceWidth}');
    });

    it.each([
        ['lmc/ResourceSharingDialog', 2], ['lmc/LanSshGuideDialog', 1], ['lmc/CheckpointsDialog', 1], ['lmc/ReviewQueueDialog', 1],
        ['lmc/BotTriggersDialog', 1], ['lmc/InteractivePanelDialog', 1], ['lmc/YulorTierDialog', 1],
    ] as const)('%s is compact', (file, windows) => {
        expect(read(file).match(/maxWidth=\{uiDialog\.compactWidth\}/g)).toHaveLength(windows);
    });
});
