import { randomUUID } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import {
    MISSION_HOOK_COVERAGE_MATRIX,
    MissionHookRuleSchema,
    type MissionHookCoverageEntry,
    type MissionHookRule,
} from 'lmc-wire';
import { AccessError } from '../access/policy';

const MAX_MANAGED_HOOKS = 50;

interface StoredManagedHooksFile {
    version: 1;
    updatedAt: number;
    updatedBy: string | null;
    hooks: MissionHookRule[];
}

function defaultFilePath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-mission-hooks.json');
}

/**
 * Fail-closed `0o600` atomic store for admin-managed deterministic lifecycle hooks.
 * Corrupted hook policy files never silently reset to empty/allow-all.
 */
export class ManagedMissionHooksStore {
    constructor(private readonly filePathResolver: () => string = defaultFilePath) {}

    private readChecked(): StoredManagedHooksFile {
        const fp = this.filePathResolver();
        if (!existsSync(fp)) {
            return { version: 1, updatedAt: 0, updatedBy: null, hooks: [] };
        }
        try {
            const raw = JSON.parse(readFileSync(fp, 'utf8'));
            if (!raw || typeof raw !== 'object' || raw.version !== 1 || !Array.isArray(raw.hooks)) {
                throw new Error('Invalid managed hooks file format');
            }
            const hooks = raw.hooks.map((item: unknown) => {
                const parsed = MissionHookRuleSchema.parse(item);
                return { ...parsed, source: 'managed' as const };
            });
            return {
                version: 1,
                updatedAt: typeof raw.updatedAt === 'number' && Number.isFinite(raw.updatedAt) ? raw.updatedAt : 0,
                updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : null,
                hooks,
            };
        } catch (err) {
            throw new AccessError(
                500,
                'mission_hooks_store_corrupted',
                `托管钩子策略存储损坏，已拒绝降级：${err instanceof Error ? err.message : String(err)}`,
            );
        }
    }

    private writeAtomic(state: StoredManagedHooksFile): void {
        const fp = this.filePathResolver();
        const dir = dirname(fp);
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        if (process.platform !== 'win32') {
            try { chmodSync(dir, 0o700); } catch {}
        }
        const tmp = `${fp}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
        writeFileSync(tmp, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
        try {
            renameSync(tmp, fp);
            if (process.platform !== 'win32') {
                try { chmodSync(fp, 0o600); } catch {}
            }
        } catch (err) {
            try { unlinkSync(tmp); } catch {}
            throw err;
        }
    }

    listManagedHooks(): { hooks: MissionHookRule[]; updatedAt: number; updatedBy: string | null } {
        const state = this.readChecked();
        return {
            hooks: state.hooks.map((h) => ({ ...h })),
            updatedAt: state.updatedAt,
            updatedBy: state.updatedBy,
        };
    }

    replaceManagedHooks(actorAccountId: string, inputHooks: readonly unknown[]): {
        hooks: MissionHookRule[];
        updatedAt: number;
        updatedBy: string;
    } {
        if (!Array.isArray(inputHooks) || inputHooks.length > MAX_MANAGED_HOOKS) {
            throw new AccessError(400, 'invalid_hooks_count', `托管钩子数量不能超过 ${MAX_MANAGED_HOOKS} 条`);
        }
        // Fail closed if existing store is corrupted before writing.
        this.readChecked();

        const seenIds = new Set<string>();
        const validated: MissionHookRule[] = [];
        for (const raw of inputHooks) {
            const parsed = MissionHookRuleSchema.parse(raw);
            if (seenIds.has(parsed.id)) {
                throw new AccessError(400, 'duplicate_hook_id', `钩子 ID 重复: ${parsed.id}`);
            }
            seenIds.add(parsed.id);
            validated.push({ ...parsed, source: 'managed' });
        }

        const nextState: StoredManagedHooksFile = {
            version: 1,
            updatedAt: Date.now(),
            updatedBy: actorAccountId,
            hooks: validated,
        };
        this.writeAtomic(nextState);
        return {
            hooks: validated.map((h) => ({ ...h })),
            updatedAt: nextState.updatedAt,
            updatedBy: actorAccountId,
        };
    }

    getCoverageMatrix(): readonly MissionHookCoverageEntry[] {
        return MISSION_HOOK_COVERAGE_MATRIX;
    }
}

export const managedMissionHooksStore = new ManagedMissionHooksStore();
