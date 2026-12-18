import { describe, expect, it } from 'vitest';
import { formatMemberWorkspaceLabel, sessionMetadataRows } from './memberSessionInfo';

describe('member workspace label', () => {
    const cloud = 'Cloud Workspace';
    it.each([
        ['/home/owner/.lmc/shared-workspaces/acc123', '/home/owner', cloud],
        ['/home/owner/.lmc/shared-workspaces/acc123/projects/demo-app', '/home/owner', 'demo-app'],
        ['D:\\Services\\yulor\\workspaces\\alice-1a2b3c\\projects\\report', 'C:\\Users\\svc', 'report'],
        ['D:\\Services\\yulor\\workspaces\\alice-1a2b3c', 'C:\\Users\\svc', cloud],
        ['/data/workspaces/alice-1a2b3c/notes', '/home/owner', 'notes'],
        ['/home/owner/.lmc/shared-accounts/acc123', '/home/owner', cloud],
        ['/home/owner', '/home/owner/', cloud],
        ['C:\\Users\\owner', 'C:\\Users\\owner', cloud],
        ['/home/owner/code/my-repo', '/home/owner', 'my-repo'],
        ['D:\\', undefined, cloud],
        ['', '/home/owner', cloud],
        [undefined, undefined, cloud],
    ])('%s → %s', (path, home, expected) => {
        const label = formatMemberWorkspaceLabel(path as string | undefined, home, cloud);
        expect(label).toBe(expected);
        expect(label).not.toMatch(/[\\/]/);
    });
    it('uses the provided localized label', () => {
        expect(formatMemberWorkspaceLabel('/srv/.lmc/shared-workspaces/a', '/root', '云端工作区')).toBe('云端工作区');
    });
});

describe('session metadata rows', () => {
    it('keeps every technical row for administrators', () => {
        const rows = sessionMetadataRows(true);
        for (const row of ['cliOutdatedBanner', 'host', 'migratedFrom', 'path', 'cliVersion', 'actualEngine', 'agentBuild', 'operatingSystem', 'sandbox', 'skipPermissions', 'processId', 'happyHome', 'copyMetadata', 'copyMetadataAndLogs', 'aiProvider', 'model'] as const) {
            expect(rows.has(row)).toBe(true);
        }
        expect(rows.has('workspace')).toBe(false);
    });
    it('shows members only provider, model and workspace', () => {
        expect([...sessionMetadataRows(false)].sort()).toEqual(['aiProvider', 'model', 'workspace']);
    });
});
