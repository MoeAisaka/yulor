/**
 * Product-level session details for regular members. Administrators see every
 * metadata row; members see the provider, model and a friendly workspace name,
 * never host names, raw server paths, runtime builds or process details.
 */

export type SessionMetadataRow =
    | 'cliOutdatedBanner'
    | 'host'
    | 'migratedFrom'
    | 'path'
    | 'workspace'
    | 'cliVersion'
    | 'actualEngine'
    | 'agentBuild'
    | 'operatingSystem'
    | 'client'
    | 'aiProvider'
    | 'model'
    | 'sandbox'
    | 'skipPermissions'
    | 'processId'
    | 'happyHome'
    | 'copyMetadata'
    | 'copyMetadataAndLogs';

const ADMIN_ROWS: readonly SessionMetadataRow[] = [
    'cliOutdatedBanner', 'host', 'migratedFrom', 'path', 'cliVersion', 'actualEngine', 'agentBuild', 'operatingSystem',
    'client', 'aiProvider', 'model', 'sandbox', 'skipPermissions', 'processId', 'happyHome', 'copyMetadata', 'copyMetadataAndLogs',
];
const MEMBER_ROWS: readonly SessionMetadataRow[] = ['aiProvider', 'model', 'workspace'];

export function sessionMetadataRows(fullTechnicalView: boolean): ReadonlySet<SessionMetadataRow> {
    return new Set(fullTechnicalView ? ADMIN_ROWS : MEMBER_ROWS);
}

/** Managed roots a shared host keeps member workspaces under. */
const MANAGED_MARKERS = ['/shared-workspaces/', '/migrated-workspaces/', '/shared-accounts/', '/.lmc/workspaces/', '/.lmc/', '/.yulor/', '/workspaces/'];

/**
 * A friendly workspace name for a member: the project folder when the session
 * runs in one, otherwise the generic cloud workspace label. Never a full path.
 */
export function formatMemberWorkspaceLabel(path: string | null | undefined, homeDir: string | null | undefined, cloudLabel = 'Cloud Workspace'): string {
    const normalize = (p: string) => p.replace(/\\/g, '/').replace(/\/+/g, '/').replace(/\/$/, '');
    const raw = normalize((path ?? '').trim());
    if (!raw || raw === '~' || raw === '/') return cloudLabel;
    const home = homeDir ? normalize(homeDir.trim()) : '';
    const lower = `${raw.toLowerCase()}/`;
    if (home && lower === `${home.toLowerCase()}/`) return cloudLabel;

    const segments = raw.split('/').filter(Boolean);
    const last = segments[segments.length - 1] ?? '';
    const projectsAt = segments.lastIndexOf('projects');
    if (projectsAt >= 0 && projectsAt < segments.length - 1) return last;

    const marker = MANAGED_MARKERS.find(m => lower.includes(m));
    if (marker) {
        // `<root>/<account>` is the member's own workspace root; anything deeper is a named folder.
        const rest = lower.slice(lower.indexOf(marker) + marker.length).split('/').filter(Boolean);
        return rest.length > 1 ? last : cloudLabel;
    }
    // Outside a managed root: only the folder name, so host paths never show.
    return /^[a-z]:$/i.test(last) ? cloudLabel : last;
}
