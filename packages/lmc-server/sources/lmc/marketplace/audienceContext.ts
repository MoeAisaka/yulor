import { db } from '@/storage/db';
import { prismaDepartmentStore, resolveAccountDepartments } from '../access/dingtalk/departments';
import type { AccountAudienceContext } from './types';

/**
 * Loads the normalized directory department IDs (including every parent ancestor across
 * all direct departments, or strictly the admin override when set) for `accountId`.
 */
export async function loadAccountAudienceContext(accountId: string): Promise<AccountAudienceContext & { lookupIncomplete?: true }> {
    const [resolvedMap, dtBinding, knownDepts] = await Promise.all([
        resolveAccountDepartments([accountId]).catch(() => null),
        db.lmcDingtalkBinding.findUnique({
            where: { accountId },
            select: {
                corpId: true,
                deptIds: true,
                primaryDeptId: true,
                topDeptId: true,
                leafDeptId: true,
                deptAncestorIds: true,
            },
        }),
        prismaDepartmentStore().listDepartments().catch(() => null),
    ]);
    // A failed lookup cannot establish that prior department access was revoked;
    // still return any directly bound departments alongside lookupIncomplete so
    // non-revocation callers keep working without widening access.
    const lookupIncomplete = !resolvedMap || !knownDepts;
    const resolved = resolvedMap?.get(accountId) ?? null;
    const deptSet = new Set<string>();
    const add = (v: unknown) => {
        const s = typeof v === 'number' && Number.isFinite(v)
            ? String(Math.trunc(v))
            : typeof v === 'string'
                ? v.trim()
                : '';
        if (s && s !== '1') deptSet.add(s);
    };
    const parentByDept = new Map<string, string | null>();
    for (const d of (knownDepts ?? [])) {
        if (!dtBinding?.corpId || d.corpId === dtBinding.corpId) {
            parentByDept.set(d.deptId, d.parentId);
        }
    }
    const addWithAncestors = (rawId: unknown) => {
        const start = typeof rawId === 'number' && Number.isFinite(rawId)
            ? String(Math.trunc(rawId))
            : typeof rawId === 'string'
                ? rawId.trim()
                : '';
        let cur: string | null = start;
        let guard = 0;
        while (cur && cur !== '1' && guard < 32) {
            if (deptSet.has(cur)) break;
            deptSet.add(cur);
            cur = parentByDept.get(cur) ?? null;
            guard += 1;
        }
    };
    if (resolved?.overridden) {
        resolved.ancestorIds.forEach(addWithAncestors);
        addWithAncestors(resolved.primaryDeptId);
        addWithAncestors(resolved.topDeptId);
        addWithAncestors(resolved.leafDeptId);
    } else {
        if (resolved) {
            resolved.ancestorIds.forEach(addWithAncestors);
            addWithAncestors(resolved.primaryDeptId);
            addWithAncestors(resolved.topDeptId);
            addWithAncestors(resolved.leafDeptId);
        }
        if (dtBinding) {
            if (Array.isArray(dtBinding.deptIds)) dtBinding.deptIds.forEach(addWithAncestors);
            if (Array.isArray(dtBinding.deptAncestorIds)) dtBinding.deptAncestorIds.forEach(add);
            addWithAncestors(dtBinding.primaryDeptId);
            addWithAncestors(dtBinding.topDeptId);
            addWithAncestors(dtBinding.leafDeptId);
        }
    }
    return lookupIncomplete ? { deptIds: [...deptSet], lookupIncomplete: true } : { deptIds: [...deptSet] };
}
