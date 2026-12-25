import { storage } from '@/sync/storage';
import { sync } from '@/sync/sync';
import {
    SESSION_PROJECT_NONE,
    addPinnedProject,
    buildPinnedProject,
    findEquivalentPinnedProject,
    overridesClearedForProject,
    movePinnedProjectByOffset,
    removePinnedProject,
    reorderPinnedProjects,
    updatePinnedProject,
    type PinnedProject,
    type PinnedProjectDraft,
} from '@/sync/pinnedProjects';

/**
 * Writes behind the sidebar's pinned projects. Every change goes through the
 * synced settings, so a project added on one device shows up on the others.
 */

function currentProjects(): PinnedProject[] {
    return storage.getState().settings.pinnedProjects ?? [];
}

export type SavePinnedProjectResult =
    | { ok: true; project: PinnedProject }
    | { ok: false; reason: 'invalid' }
    | { ok: false; reason: 'duplicate'; existing: PinnedProject };

/** Adds a project, or edits `editId`. The first project also opens the project view. */
export function savePinnedProject(draft: PinnedProjectDraft, editId?: string): SavePinnedProjectResult {
    const projects = currentProjects();
    const duplicate = findEquivalentPinnedProject(projects, draft, editId);
    if (duplicate) return { ok: false, reason: 'duplicate', existing: duplicate };
    if (editId) {
        const built = buildPinnedProject(draft, Date.now(), editId);
        if (!built) return { ok: false, reason: 'invalid' };
        const next = updatePinnedProject(projects, editId, {
            name: built.name,
            kind: built.kind,
            alias: built.alias,
            machineId: built.machineId,
            path: built.path,
            os: built.os,
        });
        const saved = next.find((project) => project.id === editId);
        if (!saved) return { ok: false, reason: 'invalid' };
        sync.applySettings({ pinnedProjects: next });
        return { ok: true, project: saved };
    }
    const project = buildPinnedProject(draft);
    if (!project) return { ok: false, reason: 'invalid' };
    const settings = storage.getState().settings;
    sync.applySettings({
        pinnedProjects: addPinnedProject(projects, project),
        // A person who adds a project wants to see it; an explicit "All" choice is kept.
        ...(settings.sessionListViewMode === 'all' ? {} : { sessionListViewMode: 'projects' as const }),
    });
    return { ok: true, project };
}

export function renamePinnedProject(id: string, name: string): boolean {
    const trimmed = name.trim();
    if (!trimmed) return false;
    const projects = currentProjects();
    const next = updatePinnedProject(projects, id, { name: trimmed.slice(0, 120) });
    sync.applySettings({ pinnedProjects: next });
    return true;
}

export function setPinnedProjectCollapsed(id: string, collapsed: boolean): void {
    const projects = currentProjects();
    if (!projects.some((project) => project.id === id && Boolean(project.collapsed) !== collapsed)) return;
    sync.applySettings({ pinnedProjects: updatePinnedProject(projects, id, { collapsed }) });
}

function saveOrder(projects: readonly PinnedProject[], next: readonly PinnedProject[]): boolean {
    if (next === projects) return false;
    sync.applySettings({ pinnedProjects: [...next] });
    return true;
}

/** Drops a project directly before or after another one. False when the order stays as it was. */
export function reorderPinnedProject(id: string, targetId: string, after: boolean): boolean {
    const projects = currentProjects();
    return saveOrder(projects, reorderPinnedProjects(projects, id, targetId, after));
}

/** Moves a project up (-1) or down (1). False when it is already at that end. */
export function movePinnedProject(id: string, delta: number): boolean {
    const projects = currentProjects();
    return saveOrder(projects, movePinnedProjectByOffset(projects, id, delta));
}

/** Removes the project only: its sessions stay, and manual assignments to it are forgotten. */
export function deletePinnedProject(id: string): void {
    const settings = storage.getState().settings;
    const cleared = overridesClearedForProject(settings.sessionProjectOverrides, id);
    sync.applySettings({
        pinnedProjects: removePinnedProject(currentProjects(), id),
        ...(Object.keys(cleared).length > 0 ? { sessionProjectOverrides: cleared } : {}),
    });
}

/** Puts a session in a project (`projectId`), keeps it out of all (`null`), or returns it to folder matching (`'auto'`). */
export function assignSessionToPinnedProject(sessionId: string, projectId: string | null | 'auto'): void {
    const value = projectId === 'auto' ? null : projectId ?? SESSION_PROJECT_NONE;
    sync.applySettings({ sessionProjectOverrides: { [sessionId]: value } });
}
