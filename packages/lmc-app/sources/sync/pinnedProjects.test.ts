import { describe, expect, it } from 'vitest';
import {
    MAX_PINNED_PROJECTS,
    MAX_SESSION_PROJECT_OVERRIDES,
    SESSION_PROJECT_NONE,
    addPinnedProject,
    buildPinnedProject,
    findEquivalentPinnedProject,
    groupSessionsByPinnedProjects,
    isPathWithinProjectRoot,
    isWindowsProjectPath,
    matchSessionToPinnedProject,
    mergeSessionProjectOverrides,
    normalizeProjectPath,
    overridesClearedForProject,
    parsePinnedProjects,
    parseSessionProjectOverrides,
    pinnedProjectBasename,
    pinnedProjectDraftFromSession,
    pinnedProjectToBoundLanWorkspace,
    removePinnedProject,
    resolveSessionListViewMode,
    updatePinnedProject,
    type PinnedProject,
    type PinnedProjectSessionLike,
} from './pinnedProjects';

const NOW = 1_700_000_000_000;

function lanProject(id: string, alias: string, path: string, extra: Partial<PinnedProject> = {}): PinnedProject {
    return { id, name: id, kind: 'lan', alias, path, createdAt: NOW, updatedAt: NOW, ...extra };
}

function hostProject(id: string, machineId: string, path: string, extra: Partial<PinnedProject> = {}): PinnedProject {
    return { id, name: id, kind: 'host', machineId, path, createdAt: NOW, updatedAt: NOW, ...extra };
}

function lanSession(id: string, alias: string, path: string, extra: Partial<PinnedProjectSessionLike> = {}): PinnedProjectSessionLike {
    return { id, metadata: { boundLanWorkspace: { alias, path } }, ...extra };
}

function hostSession(id: string, machineId: string, path: string, extra: Partial<PinnedProjectSessionLike> = {}): PinnedProjectSessionLike {
    return { id, metadata: { machineId, path }, ...extra };
}

describe('normalizeProjectPath', () => {
    it('turns backslashes into slashes and trims redundant trailing slashes', () => {
        expect(normalizeProjectPath('  D:\\Work\\yulor\\  ')).toBe('D:/Work/yulor');
        expect(normalizeProjectPath('/Users/dev/projects///')).toBe('/Users/dev/projects');
        expect(normalizeProjectPath('/a//b///c')).toBe('/a/b/c');
    });

    it('keeps the filesystem root, drive roots and the UNC prefix', () => {
        expect(normalizeProjectPath('/')).toBe('/');
        expect(normalizeProjectPath('///')).toBe('/');
        expect(normalizeProjectPath('C:\\')).toBe('C:/');
        expect(normalizeProjectPath('C:')).toBe('C:/');
        expect(normalizeProjectPath('\\\\server\\share\\')).toBe('//server/share');
        expect(normalizeProjectPath('')).toBe('');
        expect(normalizeProjectPath(null)).toBe('');
    });

    it('detects Windows paths from the drive, the UNC prefix or the os hint', () => {
        expect(isWindowsProjectPath('C:\\Users')).toBe(true);
        expect(isWindowsProjectPath('//server/share')).toBe(true);
        expect(isWindowsProjectPath('/home/dev')).toBe(false);
        expect(isWindowsProjectPath('/home/dev', 'windows')).toBe(true);
    });
});

describe('isPathWithinProjectRoot', () => {
    it('matches the root itself and any nested folder', () => {
        expect(isPathWithinProjectRoot('/work/app', '/work/app')).toBe(true);
        expect(isPathWithinProjectRoot('/work/app/src/lib', '/work/app/')).toBe(true);
    });

    it('does not match a sibling that merely shares a prefix', () => {
        expect(isPathWithinProjectRoot('/work/app-two', '/work/app')).toBe(false);
        expect(isPathWithinProjectRoot('/work', '/work/app')).toBe(false);
    });

    it('ignores case on Windows and respects it on POSIX', () => {
        expect(isPathWithinProjectRoot('d:\\work\\YULOR\\src', 'D:/Work/yulor')).toBe(true);
        expect(isPathWithinProjectRoot('/Work/App', '/work/app')).toBe(false);
        expect(isPathWithinProjectRoot('/Work/App', '/work/app', 'windows')).toBe(true);
    });

    it('treats a drive root and the filesystem root as containing everything below', () => {
        expect(isPathWithinProjectRoot('C:/anything/here', 'C:\\')).toBe(true);
        expect(isPathWithinProjectRoot('/anything', '/')).toBe(true);
    });

    it('never matches an empty root or target', () => {
        expect(isPathWithinProjectRoot('/a', '')).toBe(false);
        expect(isPathWithinProjectRoot('', '/a')).toBe(false);
    });
});

describe('matchSessionToPinnedProject', () => {
    const projects = [
        lanProject('work', 'Office-PC', 'D:\\Work'),
        lanProject('yulor', 'office-pc', 'D:/Work/yulor'),
        hostProject('host', 'machine-1', '/srv/app'),
    ];

    it('matches personal PC folders by alias (any case) and subdirectory', () => {
        expect(matchSessionToPinnedProject(lanSession('s1', 'OFFICE-PC', 'd:\\work\\notes'), projects)?.id).toBe('work');
        expect(matchSessionToPinnedProject(lanSession('s2', 'other-pc', 'D:/Work/notes'), projects)).toBeNull();
    });

    it('lets the deepest pinned root win when roots nest', () => {
        expect(matchSessionToPinnedProject(lanSession('s1', 'office-pc', 'D:/Work/yulor/packages'), projects)?.id).toBe('yulor');
        const reversed = [...projects].reverse();
        expect(matchSessionToPinnedProject(lanSession('s1', 'office-pc', 'D:/Work/yulor'), reversed)?.id).toBe('yulor');
    });

    it('matches host folders by machine id and path', () => {
        expect(matchSessionToPinnedProject(hostSession('s1', 'machine-1', '/srv/app/api'), projects)?.id).toBe('host');
        expect(matchSessionToPinnedProject(hostSession('s1', 'machine-2', '/srv/app/api'), projects)).toBeNull();
        expect(matchSessionToPinnedProject({ id: 's1', metadata: null }, projects)).toBeNull();
    });

    it('honours a manual assignment and an explicit opt-out', () => {
        const session = hostSession('s1', 'machine-9', '/elsewhere');
        expect(matchSessionToPinnedProject(session, projects, { s1: 'work' })?.id).toBe('work');
        const inside = lanSession('s2', 'office-pc', 'D:/Work/yulor');
        expect(matchSessionToPinnedProject(inside, projects, { s2: SESSION_PROJECT_NONE })).toBeNull();
        // An assignment to a project that no longer exists falls back to folder matching.
        expect(matchSessionToPinnedProject(inside, projects, { s2: 'gone' })?.id).toBe('yulor');
    });
});

describe('groupSessionsByPinnedProjects', () => {
    it('keeps project order, session order and counts activity', () => {
        const projects = [hostProject('b', 'm', '/b'), hostProject('a', 'm', '/a')];
        const sessions = [
            hostSession('1', 'm', '/a/x', { active: true, thinking: true }),
            hostSession('2', 'm', '/z'),
            hostSession('3', 'm', '/b', { active: true }),
            hostSession('4', 'm', '/a'),
            hostSession('5', 'm', '/y'),
        ];
        const result = groupSessionsByPinnedProjects(sessions, projects, { unreadIds: new Set(['4']) });
        expect(result.groups.map((group) => group.project.id)).toEqual(['b', 'a']);
        expect(result.groups[1].sessions.map((session) => session.id)).toEqual(['1', '4']);
        expect(result.groups[1]).toMatchObject({ activeCount: 1, thinkingCount: 1, unreadCount: 1 });
        expect(result.groups[0]).toMatchObject({ activeCount: 1, thinkingCount: 0, unreadCount: 0 });
        expect(result.ungroupedSessions.map((session) => session.id)).toEqual(['2', '5']);
    });

    it('returns everything ungrouped when there are no projects', () => {
        const sessions = [hostSession('1', 'm', '/a')];
        expect(groupSessionsByPinnedProjects(sessions, [])).toEqual({ groups: [], ungroupedSessions: sessions });
    });

    it('applies manual overrides while grouping', () => {
        const projects = [hostProject('a', 'm', '/a')];
        const sessions = [hostSession('1', 'm', '/a'), hostSession('2', 'm', '/z')];
        const result = groupSessionsByPinnedProjects(sessions, projects, { overrides: { 1: SESSION_PROJECT_NONE, 2: 'a' } });
        expect(result.groups[0].sessions.map((session) => session.id)).toEqual(['2']);
        expect(result.ungroupedSessions.map((session) => session.id)).toEqual(['1']);
    });
});

describe('resolveSessionListViewMode', () => {
    it('follows the project count in auto mode and the stored choice otherwise', () => {
        expect(resolveSessionListViewMode('auto', [])).toBe('all');
        expect(resolveSessionListViewMode('auto', [{}])).toBe('projects');
        expect(resolveSessionListViewMode(undefined, [{}])).toBe('projects');
        expect(resolveSessionListViewMode('all', [{}])).toBe('all');
        expect(resolveSessionListViewMode('projects', [])).toBe('projects');
    });
});

describe('parsing and editing', () => {
    it('salvages valid projects, drops duplicates and invalid kinds, and caps the list', () => {
        const raw = [
            lanProject('a', 'pc', '/a'),
            lanProject('a', 'pc', '/dup'),
            { id: 'b', name: 'b', kind: 'lan', path: '/b', createdAt: NOW, updatedAt: NOW },
            { id: 'c', name: 'c', kind: 'host', path: '/c', createdAt: NOW, updatedAt: NOW },
            'garbage',
            hostProject('d', 'm', '/d'),
        ];
        expect(parsePinnedProjects(raw).map((project) => project.id)).toEqual(['a', 'd']);
        expect(parsePinnedProjects('nope')).toEqual([]);
        const many = Array.from({ length: MAX_PINNED_PROJECTS + 5 }, (_, index) => hostProject(`p${index}`, 'm', `/p${index}`));
        expect(parsePinnedProjects(many)).toHaveLength(MAX_PINNED_PROJECTS);
    });

    it('builds a project named after its folder and validates its kind', () => {
        const project = buildPinnedProject({ kind: 'lan', alias: 'pc', path: 'D:\\Work\\yulor\\', os: 'windows' }, NOW, 'id1');
        expect(project).toMatchObject({ id: 'id1', name: 'yulor', kind: 'lan', alias: 'pc', os: 'windows' });
        expect(buildPinnedProject({ kind: 'host', path: '/a' }, NOW)).toBeNull();
        expect(buildPinnedProject({ kind: 'lan', alias: 'pc', path: '  ' }, NOW)).toBeNull();
        expect(buildPinnedProject({ kind: 'host', machineId: 'm', path: '/srv/x', name: ' Custom ' }, NOW)?.name).toBe('Custom');
        expect(pinnedProjectBasename('C:\\')).toBe('C:');
    });

    it('finds an equivalent pinned folder regardless of slashes or Windows case', () => {
        const projects = [lanProject('a', 'PC', 'D:/Work'), hostProject('b', 'm', '/srv')];
        expect(findEquivalentPinnedProject(projects, { kind: 'lan', alias: 'pc', path: 'd:\\work\\' })?.id).toBe('a');
        expect(findEquivalentPinnedProject(projects, { kind: 'lan', alias: 'pc', path: 'd:\\work\\' }, 'a')).toBeNull();
        expect(findEquivalentPinnedProject(projects, { kind: 'host', machineId: 'other', path: '/srv' })).toBeNull();
    });

    it('adds, updates and removes projects without touching the others', () => {
        let projects = [hostProject('a', 'm', '/a')];
        projects = addPinnedProject(projects, hostProject('b', 'm', '/b'));
        projects = updatePinnedProject(projects, 'b', { name: 'Renamed', collapsed: true }, NOW + 1);
        expect(projects[1]).toMatchObject({ name: 'Renamed', collapsed: true, updatedAt: NOW + 1 });
        // An invalid patch keeps the old project.
        projects = updatePinnedProject(projects, 'a', { name: '' });
        expect(projects[0].name).toBe('a');
        // Switching kind drops the other kind's locator.
        projects = updatePinnedProject(projects, 'a', { kind: 'lan', alias: 'pc', path: '/home' });
        expect(projects[0]).toMatchObject({ kind: 'lan', alias: 'pc' });
        expect(projects[0].machineId).toBeUndefined();
        expect(removePinnedProject(projects, 'a').map((project) => project.id)).toEqual(['b']);
    });

    it('clears manual assignments that point at a removed project', () => {
        expect(overridesClearedForProject({ s1: 'a', s2: 'b', s3: 'a' }, 'a')).toEqual({ s1: null, s3: null });
    });

    it('merges override deltas, dropping cleared entries and capping the size', () => {
        expect(mergeSessionProjectOverrides({ s1: 'a', s2: 'b' }, { s1: null, s3: SESSION_PROJECT_NONE })).toEqual({ s2: 'b', s3: SESSION_PROJECT_NONE });
        const big = Object.fromEntries(Array.from({ length: MAX_SESSION_PROJECT_OVERRIDES }, (_, index) => [`s${index}`, 'a']));
        const merged = mergeSessionProjectOverrides(big, { latest: 'b' });
        expect(Object.keys(merged)).toHaveLength(MAX_SESSION_PROJECT_OVERRIDES);
        expect(merged.latest).toBe('b');
        expect(merged.s0).toBeUndefined();
        expect(parseSessionProjectOverrides({ ok: 'a', cleared: null, bad: 3, __proto__: 'x' })).toEqual({ ok: 'a', cleared: null });
    });

    it('drafts a project from a session folder and converts personal PC projects back to linked folders', () => {
        expect(pinnedProjectDraftFromSession(lanSession('s', 'pc', 'D:/x'))).toEqual({ kind: 'lan', alias: 'pc', path: 'D:/x', os: null });
        expect(pinnedProjectDraftFromSession(hostSession('s', 'm', '/srv'))).toEqual({ kind: 'host', machineId: 'm', path: '/srv' });
        expect(pinnedProjectDraftFromSession({ id: 's', metadata: { machineId: 'm' } })).toBeNull();
        expect(pinnedProjectToBoundLanWorkspace(lanProject('a', 'pc', '/x', { os: 'darwin' }))).toEqual({ alias: 'pc', path: '/x', os: 'macos' });
        expect(pinnedProjectToBoundLanWorkspace(hostProject('b', 'm', '/x'))).toBeNull();
    });
});
