import * as React from 'react';
import { scanBoundSshDeviceWorkspaceSkills, type WorkspaceSkillItem } from './apiAccounts';
import { storage } from './storage';

/** A workspace skill together with the bound PC it lives on. */
export interface CachedWorkspaceSkill extends WorkspaceSkillItem {
    alias: string;
    workspacePath: string;
}

export interface WorkspaceSkillsEntry {
    alias: string;
    path: string;
    skills: CachedWorkspaceSkill[];
    truncated: boolean;
    scannedAt: number;
    error?: string;
}

export const WORKSPACE_SKILLS_TTL_MS = 5 * 60_000;
export const WORKSPACE_SKILLS_MAX_ENTRIES = 24;
/** Built-in slash commands always win over a workspace skill of the same name. */
const BUILT_IN_COMMANDS = new Set(['compact', 'clear', 'goal', 'mcp', 'skills']);

let scopeAccountId: string | null = null;
const entries = new Map<string, WorkspaceSkillsEntry>();
const inflight = new Map<string, Promise<WorkspaceSkillsEntry>>();
const listeners = new Set<() => void>();
let version = 0;

const keyOf = (alias: string, path: string) => `${alias.trim().toLowerCase()}\u0000${path.trim()}`;
const emit = () => { version += 1; listeners.forEach((l) => l()); };

function activeAccountId(): string | null {
    return storage.getState().profile?.id ?? null;
}

/** The cache belongs to one account: switching accounts drops everything, including in-flight results. */
function ensureScope(shouldEmit = false) {
    const current = activeAccountId();
    if (current !== scopeAccountId) {
        scopeAccountId = current;
        entries.clear();
        inflight.clear();
        if (shouldEmit) emit();
    }
}

export function resetWorkspaceSkillsStoreForTest() {
    scopeAccountId = null;
    entries.clear();
    inflight.clear();
    version = 0;
}

function remember(key: string, entry: WorkspaceSkillsEntry) {
    entries.delete(key);
    entries.set(key, entry);
    while (entries.size > WORKSPACE_SKILLS_MAX_ENTRIES) {
        const oldest = entries.keys().next().value as string | undefined;
        if (oldest === undefined) break;
        entries.delete(oldest);
    }
    emit();
}

/** Scans one linked folder; a fresh cache entry (under 5 minutes) is reused unless `force`. */
export async function scanWorkspaceSkills(alias: string, path: string, force = false): Promise<WorkspaceSkillsEntry> {
    ensureScope(true);
    const cleanPath = path.trim();
    const key = keyOf(alias, cleanPath);
    const cached = entries.get(key);
    if (cached && !cached.error && !force && Date.now() - cached.scannedAt < WORKSPACE_SKILLS_TTL_MS) return cached;
    const pending = inflight.get(key);
    if (pending && !force) return pending;
    const scope = scopeAccountId;
    const run = (async (): Promise<WorkspaceSkillsEntry> => {
        let entry: WorkspaceSkillsEntry;
        try {
            const res = await scanBoundSshDeviceWorkspaceSkills(alias, { path: cleanPath });
            entry = res.ok
                ? {
                    alias,
                    path: cleanPath,
                    skills: res.skills.map((skill) => ({ ...skill, alias, workspacePath: res.workspacePath })),
                    truncated: res.truncated,
                    scannedAt: Date.now(),
                }
                : { alias, path: cleanPath, skills: [], truncated: false, scannedAt: Date.now(), error: res.error };
        } catch (e) {
            entry = { alias, path: cleanPath, skills: [], truncated: false, scannedAt: Date.now(), error: e instanceof Error ? e.message : 'scan failed' };
        }
        // Discard the answer if the account changed while the PC was answering.
        if (scope === scopeAccountId && scope === activeAccountId()) remember(key, entry);
        return entry;
    })();
    inflight.set(key, run);
    run.finally(() => {
        if (inflight.get(key) === run) inflight.delete(key);
    });
    return run;
}

function configuredDirs(): Array<{ alias: string; path: string }> {
    const dirs = storage.getState().settings?.sshDeviceWorkspaceDirs ?? {};
    const out: Array<{ alias: string; path: string }> = [];
    for (const [alias, paths] of Object.entries(dirs)) {
        for (const path of paths ?? []) if (path.trim()) out.push({ alias, path });
    }
    return out;
}

export function getConfiguredWorkspaceDirs() {
    return configuredDirs();
}

/** Scans every linked folder (stale or missing entries only, unless `force`). Never throws. */
export async function refreshConfiguredWorkspaceSkills(force = false): Promise<void> {
    ensureScope(true);
    await Promise.all(configuredDirs().map(({ alias, path }) => scanWorkspaceSkills(alias, path, force).catch(() => undefined)));
}

export function getWorkspaceSkillsEntry(alias: string, path: string): WorkspaceSkillsEntry | undefined {
    ensureScope(false);
    return entries.get(keyOf(alias, path));
}

/** Cached skills of the linked folders only (a folder that was unlinked no longer contributes). */
export function getCachedWorkspaceSkills(): CachedWorkspaceSkill[] {
    ensureScope(false);
    const out: CachedWorkspaceSkill[] = [];
    const seen = new Set<string>();
    for (const { alias, path } of configuredDirs()) {
        const entry = entries.get(keyOf(alias, path));
        if (!entry) continue;
        for (const skill of entry.skills) {
            const id = `${skill.alias}\u0000${skill.name}`;
            if (seen.has(id)) continue;
            seen.add(id);
            out.push(skill);
        }
    }
    return out;
}

export function useWorkspaceSkills(): CachedWorkspaceSkill[] {
    const [, setTick] = React.useState(0);
    React.useEffect(() => {
        const listener = () => setTick((n) => n + 1);
        listeners.add(listener);
        return () => { listeners.delete(listener); };
    }, []);
    // Recomputed on every change of the cache, linked folders, or active account.
    const profileId = storage((s) => s.profile?.id);
    const dirs = storage((s) => s.settings?.sshDeviceWorkspaceDirs);
    void profileId; void dirs; void version;
    return getCachedWorkspaceSkills();
}

/**
 * `/name ...` for a cached workspace skill gets a pointer to the skill file on the bound PC, so the
 * agent reads and follows it. Built-in commands, unknown names and `/nameX` are left untouched.
 */
export function expandWorkspaceSkillPrompt(rawText: string, skills: readonly CachedWorkspaceSkill[]): string {
    const match = /^\/([^\s/]+)(?=\s|$)/.exec(rawText);
    if (!match) return rawText;
    const name = match[1]!;
    if (BUILT_IN_COMMANDS.has(name)) return rawText;
    const skill = skills.find((candidate) => candidate.name === name);
    if (!skill) return rawText;
    return `${rawText}\n\n[Personal PC Workspace Skill: alias="${skill.alias}", path="${skill.path}"] — Read this skill file from the bound personal PC via lan_companion(fs_read) or ssh and follow its instructions.`;
}
