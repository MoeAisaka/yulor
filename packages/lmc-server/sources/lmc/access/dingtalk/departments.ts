/**
 * DingTalk organisation structure: which department an account belongs to.
 *
 * Two sources, in this order:
 *   1. An admin override stored in the member policy (`departmentOverrideId`), resolved against the
 *      departments this server has seen (`LmcDingtalkDepartment`).
 *   2. The department path synced from DingTalk onto the account's binding.
 *
 * Syncing is best effort everywhere it is triggered (sign-in, bind, membership sync): an ambiguous
 * DingTalk answer writes nothing, so a stored department is only ever replaced by a confirmed one.
 * The result feeds usage accounting per department and the department -> compute pool routing.
 */

import { db } from '@/storage/db';
import type { Prisma } from '@/generated/client';
import { memberPolicyStore } from '../memberPolicies';
import {
    DINGTALK_DEPT_ID_RE,
    DINGTALK_ROOT_DEPT_ID,
    createDepartmentSyncCache,
    type DepartmentLookup,
    type DepartmentParentsLookup,
    type DepartmentSyncCache,
    type DingtalkClient,
    type SubDepartmentsLookup,
} from './client';

export { createDepartmentSyncCache, type DepartmentSyncCache } from './client';

export const DEPT_PATH_SEPARATOR = ' / ';
export const DEPT_PATH_MAX = 512;
const MAX_DEPT_DEPTH = 32;

export type AccountDepartmentInfo = {
    primaryDeptId: string;
    topDeptId: string;
    topDeptName: string;
    leafDeptId: string;
    leafDeptName: string;
    deptPath: string;
    /** leaf -> top, excluding root '1' */
    ancestorIds: string[];
    overridden?: boolean;
};

export type DepartmentRow = { corpId: string; deptId: string; name: string; parentId: string | null };
export type BindingDepartmentFields = {
    deptIds: string[];
    primaryDeptId: string;
    topDeptId: string;
    topDeptName: string;
    leafDeptId: string;
    leafDeptName: string;
    deptPath: string;
    deptAncestorIds: string[];
    deptSyncedAt: Date;
};
export type BindingDepartmentRow = { accountId: string; corpId: string } & {
    [K in keyof Omit<BindingDepartmentFields, 'deptIds' | 'deptAncestorIds' | 'deptSyncedAt'>]: string | null;
} & { deptAncestorIds: unknown };

/** Persistence boundary. Production: Prisma (below). Tests: in-memory fake (testkit.ts). */
export interface DepartmentStore {
    upsertDepartments(rows: DepartmentRow[]): Promise<void>;
    saveBindingDepartment(accountId: string, fields: BindingDepartmentFields): Promise<void>;
    /** Bindings of the given accounts (all bindings when omitted). */
    listBindingDepartments(accountIds?: readonly string[]): Promise<BindingDepartmentRow[]>;
    listDepartments(): Promise<DepartmentRow[]>;
}

type DepartmentDbClient = Pick<Prisma.TransactionClient, 'lmcDingtalkBinding' | 'lmcDingtalkDepartment'>;

const bindingDepartmentSelect = {
    accountId: true,
    corpId: true,
    primaryDeptId: true,
    topDeptId: true,
    topDeptName: true,
    leafDeptId: true,
    leafDeptName: true,
    deptPath: true,
    deptAncestorIds: true,
} as const;

export function prismaDepartmentStore(client: DepartmentDbClient = db): DepartmentStore {
    return {
        async upsertDepartments(rows) {
            for (const row of rows) {
                await client.lmcDingtalkDepartment.upsert({
                    where: { corpId_deptId: { corpId: row.corpId, deptId: row.deptId } },
                    create: row,
                    update: { name: row.name, parentId: row.parentId },
                });
            }
        },
        async saveBindingDepartment(accountId, fields) {
            // updateMany: a binding removed meanwhile is simply not written, never an error.
            await client.lmcDingtalkBinding.updateMany({
                where: { accountId },
                data: {
                    deptIds: fields.deptIds as Prisma.InputJsonValue,
                    primaryDeptId: fields.primaryDeptId,
                    topDeptId: fields.topDeptId,
                    topDeptName: fields.topDeptName,
                    leafDeptId: fields.leafDeptId,
                    leafDeptName: fields.leafDeptName,
                    deptPath: fields.deptPath,
                    deptAncestorIds: fields.deptAncestorIds as Prisma.InputJsonValue,
                    deptSyncedAt: fields.deptSyncedAt,
                },
            });
        },
        listBindingDepartments: (accountIds) => client.lmcDingtalkBinding.findMany({
            where: accountIds ? { accountId: { in: [...accountIds] } } : {},
            select: bindingDepartmentSelect,
            take: 5000,
        }),
        listDepartments: () => client.lmcDingtalkDepartment.findMany({
            select: { corpId: true, deptId: true, name: true, parentId: true },
            orderBy: [{ corpId: 'asc' }, { deptId: 'asc' }],
            take: 10_000,
        }),
    };
}

// ---------------------------------------------------------------------------------------------
// Sync
// ---------------------------------------------------------------------------------------------

export type DepartmentSyncResult = 'synced' | 'skipped' | 'unknown';
export type DepartmentSyncClient = Pick<DingtalkClient, 'getDepartment' | 'listParentDepartments'>;

function clipPath(path: string): string {
    const chars = Array.from(path);
    return chars.length > DEPT_PATH_MAX ? chars.slice(0, DEPT_PATH_MAX).join('') : path;
}

/** `ids` reordered leaf -> top by following parent links; the order DingTalk returned when the links do not cover them. */
function orderLeafToTop(leaf: string, ids: readonly string[], parentOf: ReadonlyMap<string, string | null>): string[] {
    const wanted = new Set(ids);
    const out: string[] = [];
    let cursor: string | null = leaf;
    while (cursor && wanted.has(cursor) && !out.includes(cursor) && out.length < MAX_DEPT_DEPTH) {
        out.push(cursor);
        cursor = parentOf.get(cursor) ?? null;
    }
    return out.length === wanted.size ? out : [leaf, ...ids.filter((id) => id !== leaf)];
}

/**
 * Resolves the full department path of one member and stores it.
 *
 * `deptIds` is the member's `dept_id_list`. The primary department is its first entry other than
 * the organisation root `"1"` (or the root when that is the only one). Returns `unknown`, having
 * written nothing, whenever DingTalk could not confirm the whole path.
 */
export async function syncMemberDepartment(input: {
    client: DepartmentSyncClient;
    store: DepartmentStore;
    corpId: string;
    accountId: string;
    deptIds: readonly string[] | undefined;
    cache?: DepartmentSyncCache;
    now?: () => number;
}): Promise<DepartmentSyncResult> {
    const deptIds = Array.from(new Set((input.deptIds ?? []).filter((id) => DINGTALK_DEPT_ID_RE.test(id))));
    if (deptIds.length === 0) return 'skipped';
    const cache = input.cache ?? createDepartmentSyncCache();
    const getDepartment = (deptId: string) => {
        let pending = cache.departments.get(deptId);
        if (!pending) {
            pending = input.client.getDepartment(deptId).catch((): DepartmentLookup => ({ kind: 'unknown' }));
            cache.departments.set(deptId, pending);
        }
        return pending;
    };
    const listParents = (deptId: string) => {
        let pending = cache.parents.get(deptId);
        if (!pending) {
            pending = input.client.listParentDepartments(deptId).catch((): DepartmentParentsLookup => ({ kind: 'unknown' }));
            cache.parents.set(deptId, pending);
        }
        return pending;
    };

    const chain = await resolveDepartmentChain(deptIds, getDepartment, listParents);
    if (!chain) return 'unknown';
    await input.store.upsertDepartments(chain.rows.map((row) => ({ corpId: input.corpId, ...row })));
    const info = infoFromChain(chain.rows.map((row) => ({ corpId: input.corpId, ...row })), false)!;
    await input.store.saveBindingDepartment(input.accountId, {
        deptIds,
        primaryDeptId: chain.primaryDeptId,
        topDeptId: info.topDeptId,
        topDeptName: info.topDeptName,
        leafDeptId: info.leafDeptId,
        leafDeptName: info.leafDeptName,
        deptPath: info.deptPath,
        deptAncestorIds: info.ancestorIds,
        deptSyncedAt: new Date((input.now ?? Date.now)()),
    });
    return 'synced';
}

/** Leaf-to-top rows of the primary department of `deptIds`; null when DingTalk could not confirm the whole path. */
async function resolveDepartmentChain(
    deptIds: readonly string[],
    getDepartment: (deptId: string) => Promise<DepartmentLookup>,
    listParents: (deptId: string) => Promise<DepartmentParentsLookup>,
): Promise<{ primaryDeptId: string; rows: Array<Omit<DepartmentRow, 'corpId'>> } | null> {
    const primaryDeptId = deptIds.find((id) => id !== DINGTALK_ROOT_DEPT_ID) ?? DINGTALK_ROOT_DEPT_ID;
    let chainIds: string[] = [primaryDeptId];
    if (primaryDeptId !== DINGTALK_ROOT_DEPT_ID) {
        const parents = await listParents(primaryDeptId);
        if (parents.kind !== 'found') return null;
        chainIds = [primaryDeptId, ...parents.parentIds.filter((id) => id !== primaryDeptId && id !== DINGTALK_ROOT_DEPT_ID)];
        if (chainIds.length > MAX_DEPT_DEPTH) return null;
    }
    const found = new Map<string, { name: string; parentId: string | null }>();
    for (const deptId of chainIds) {
        const department = await getDepartment(deptId);
        if (department.kind !== 'found') return null;
        found.set(deptId, { name: department.name, parentId: department.parentId });
    }
    const ordered = orderLeafToTop(primaryDeptId, chainIds, new Map([...found].map(([id, row]) => [id, row.parentId])));
    return {
        primaryDeptId,
        rows: ordered.map((deptId) => ({
            deptId,
            name: found.get(deptId)!.name,
            parentId: deptId === DINGTALK_ROOT_DEPT_ID ? null : found.get(deptId)!.parentId,
        })),
    };
}

/**
 * Department of an employee who has no Yulor account, straight from their `dept_id_list`.
 * The departments seen on the way are stored best effort (so admins can pick them later);
 * nothing else is written. Null when there is no list or DingTalk could not confirm the path.
 */
export async function resolveDepartmentFromDeptIds(input: {
    client: DepartmentSyncClient;
    corpId: string;
    deptIds: readonly string[] | undefined;
    store?: DepartmentStore;
    cache?: DepartmentSyncCache;
}): Promise<AccountDepartmentInfo | null> {
    const deptIds = Array.from(new Set((input.deptIds ?? []).filter((id) => DINGTALK_DEPT_ID_RE.test(id))));
    if (deptIds.length === 0) return null;
    const cache = input.cache ?? createDepartmentSyncCache();
    const chain = await resolveDepartmentChain(
        deptIds,
        (deptId) => cachedLookup(cache.departments, deptId, () => input.client.getDepartment(deptId), { kind: 'unknown' }),
        (deptId) => cachedLookup(cache.parents, deptId, () => input.client.listParentDepartments(deptId), { kind: 'unknown' }),
    );
    if (!chain) return null;
    const rows = chain.rows.map((row) => ({ corpId: input.corpId, ...row }));
    if (input.store) await input.store.upsertDepartments(rows).catch(() => {});
    return infoFromChain(rows, false);
}

function cachedLookup<T>(map: Map<string, Promise<T>>, key: string, load: () => Promise<T>, fallback: T): Promise<T> {
    let pending = map.get(key);
    if (!pending) {
        pending = load().catch((): T => fallback);
        map.set(key, pending);
    }
    return pending;
}

// ---------------------------------------------------------------------------------------------
// Resolution
// ---------------------------------------------------------------------------------------------

type DepartmentIndex = Map<string, Map<string, DepartmentRow>>;

function indexDepartments(rows: readonly DepartmentRow[]): DepartmentIndex {
    const index: DepartmentIndex = new Map();
    for (const row of rows) {
        let corp = index.get(row.corpId);
        if (!corp) index.set(row.corpId, (corp = new Map()));
        corp.set(row.deptId, row);
    }
    return index;
}

/** The chain of known departments from `deptId` up to its top-level one (leaf first). */
function chainFromTable(corp: ReadonlyMap<string, DepartmentRow> | undefined, deptId: string): DepartmentRow[] {
    const chain: DepartmentRow[] = [];
    let cursor: string | null = deptId;
    while (cursor && chain.length < MAX_DEPT_DEPTH) {
        const row: DepartmentRow | undefined = corp?.get(cursor);
        if (!row || chain.includes(row)) break;
        chain.push(row);
        cursor = row.parentId && row.parentId !== DINGTALK_ROOT_DEPT_ID ? row.parentId : null;
    }
    return chain;
}

function infoFromChain(chain: readonly DepartmentRow[], overridden: boolean): AccountDepartmentInfo | null {
    if (chain.length === 0) return null;
    const leaf = chain[0];
    const top = chain[chain.length - 1];
    return {
        primaryDeptId: leaf.deptId,
        topDeptId: top.deptId,
        topDeptName: top.name,
        leafDeptId: leaf.deptId,
        leafDeptName: leaf.name,
        deptPath: clipPath([...chain].reverse().map((row) => row.name).join(DEPT_PATH_SEPARATOR)),
        ancestorIds: chain.map((row) => row.deptId).filter((id) => id !== DINGTALK_ROOT_DEPT_ID),
        ...(overridden ? { overridden: true } : {}),
    };
}

function infoFromBinding(row: BindingDepartmentRow): AccountDepartmentInfo | null {
    if (!row.primaryDeptId || !row.topDeptId || !row.leafDeptId) return null;
    const ancestorIds = Array.isArray(row.deptAncestorIds)
        ? row.deptAncestorIds.filter((id): id is string => typeof id === 'string' && DINGTALK_DEPT_ID_RE.test(id) && id !== DINGTALK_ROOT_DEPT_ID)
        : [];
    return {
        primaryDeptId: row.primaryDeptId,
        topDeptId: row.topDeptId,
        topDeptName: row.topDeptName ?? row.topDeptId,
        leafDeptId: row.leafDeptId,
        leafDeptName: row.leafDeptName ?? row.leafDeptId,
        deptPath: row.deptPath ?? row.leafDeptName ?? row.leafDeptId,
        ancestorIds,
    };
}

/**
 * Effective department of many accounts with two queries: override (resolved against the known
 * departments, preferring the account's own organisation) -> synced binding fields -> null.
 */
export async function resolveAccountDepartments(
    accountIds: readonly string[],
    store: DepartmentStore = prismaDepartmentStore(),
): Promise<Map<string, AccountDepartmentInfo | null>> {
    const out = new Map<string, AccountDepartmentInfo | null>();
    if (accountIds.length === 0) return out;
    const overrides = memberPolicyStore.listDepartmentOverrideIds(accountIds);
    const bindings = new Map((await store.listBindingDepartments(accountIds)).map((row) => [row.accountId, row]));
    const index = Object.keys(overrides).length > 0 ? indexDepartments(await store.listDepartments()) : new Map();
    for (const accountId of accountIds) {
        const binding = bindings.get(accountId) ?? null;
        const overrideId = overrides[accountId];
        let info: AccountDepartmentInfo | null = null;
        if (overrideId) {
            const corpIds = [...(binding ? [binding.corpId] : []), ...[...index.keys()].filter((corpId) => corpId !== binding?.corpId)];
            for (const corpId of corpIds) {
                info = infoFromChain(chainFromTable(index.get(corpId), overrideId), true);
                if (info) break;
            }
        }
        out.set(accountId, info ?? (binding ? infoFromBinding(binding) : null));
    }
    return out;
}

export async function resolveAccountDepartment(
    accountId: string,
    store: DepartmentStore = prismaDepartmentStore(),
): Promise<AccountDepartmentInfo | null> {
    return (await resolveAccountDepartments([accountId], store)).get(accountId) ?? null;
}

export type DepartmentListEntry = {
    deptId: string;
    name: string;
    parentId: string | null;
    path: string;
    topDeptId: string;
    topDeptName: string;
    /** Accounts whose effective department is this one or anything below it. */
    memberCount: number;
};

/** Every department this server has seen, with its path and the number of accounts under it. */
export async function listKnownDepartments(store: DepartmentStore = prismaDepartmentStore()): Promise<DepartmentListEntry[]> {
    const rows = await store.listDepartments();
    const index = indexDepartments(rows);
    const bindings = await store.listBindingDepartments();
    const effective = await resolveAccountDepartments(bindings.map((row) => row.accountId), store);
    // Overridden accounts without a binding still count towards their department.
    const overriddenOnly = Object.keys(memberPolicyStore.listDepartmentOverrideIds()).filter((id) => !effective.has(id));
    for (const [accountId, info] of await resolveAccountDepartments(overriddenOnly, store)) effective.set(accountId, info);
    const counts = new Map<string, number>();
    for (const info of effective.values()) {
        const ids = info ? (info.ancestorIds.length > 0 ? info.ancestorIds : [info.leafDeptId]) : [];
        for (const deptId of new Set(ids)) counts.set(deptId, (counts.get(deptId) ?? 0) + 1);
    }
    const seen = new Set<string>();
    const out: DepartmentListEntry[] = [];
    for (const row of rows) {
        // The same department id in two organisations is listed once; the list is keyed by id.
        if (seen.has(row.deptId)) continue;
        seen.add(row.deptId);
        const chain = chainFromTable(index.get(row.corpId), row.deptId);
        const top = chain[chain.length - 1] ?? row;
        out.push({
            deptId: row.deptId,
            name: row.name,
            parentId: row.parentId,
            path: clipPath([...chain].reverse().map((item) => item.name).join(DEPT_PATH_SEPARATOR)) || row.name,
            topDeptId: top.deptId,
            topDeptName: top.name,
            memberCount: counts.get(row.deptId) ?? 0,
        });
    }
    return out.sort((a, b) => a.path.localeCompare(b.path) || a.deptId.localeCompare(b.deptId));
}

export type DepartmentTreeSyncClient = Pick<DingtalkClient, 'listSubDepartments'>;

export interface DepartmentTreeSyncResult {
    syncedCount: number;
    complete: boolean;
    truncated: boolean;
}

/**
 * BFS-walks the DingTalk department tree from root `'1'` via `/topapi/v2/department/listsub`
 * and upserts every discovered department. Partial upstream failures never wipe stored rows.
 */
export async function syncAllDingtalkDepartments(input: {
    client: DepartmentTreeSyncClient;
    store: DepartmentStore;
    corpId: string;
    maxDepartments?: number;
}): Promise<DepartmentTreeSyncResult> {
    const maxDepartments = Math.max(1, Math.min(2000, input.maxDepartments ?? 1000));
    const queue: Array<{ deptId: string; depth: number }> = [{ deptId: DINGTALK_ROOT_DEPT_ID, depth: 0 }];
    const visited = new Set<string>([DINGTALK_ROOT_DEPT_ID]);
    const collected: DepartmentRow[] = [];
    let complete = true;
    let truncated = false;

    while (queue.length > 0) {
        const current = queue.shift()!;
        if (current.depth >= MAX_DEPT_DEPTH) {
            truncated = true;
            continue;
        }
        const lookup: SubDepartmentsLookup = await input.client
            .listSubDepartments(current.deptId)
            .catch((): SubDepartmentsLookup => ({ kind: 'unknown' }));
        if (lookup.kind === 'unknown') {
            complete = false;
            continue;
        }
        if (lookup.kind !== 'found') continue;
        for (const child of lookup.departments) {
            if (child.deptId === DINGTALK_ROOT_DEPT_ID || visited.has(child.deptId)) continue;
            if (collected.length >= maxDepartments) {
                truncated = true;
                break;
            }
            visited.add(child.deptId);
            collected.push({
                corpId: input.corpId,
                deptId: child.deptId,
                name: child.name,
                parentId: child.parentId,
            });
            queue.push({ deptId: child.deptId, depth: current.depth + 1 });
        }
        if (truncated) break;
    }

    if (collected.length > 0) {
        await input.store.upsertDepartments(collected);
    }
    return { syncedCount: collected.length, complete, truncated };
}

/** True when `deptId` is a department this server has seen (admin override validation). */
export async function isKnownDepartment(deptId: string, store: DepartmentStore = prismaDepartmentStore()): Promise<boolean> {
    return (await store.listDepartments()).some((row) => row.deptId === deptId);
}
