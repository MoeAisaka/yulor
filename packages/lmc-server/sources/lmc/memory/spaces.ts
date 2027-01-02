import { db } from '@/storage/db';
import { specialistStore } from '../specialists/store';
import { grants, isAdmin, type Actor, type Grant } from './rbac';
import { denied, serviceSpaceId, subspace } from './types';

export type Access = { actor: Actor; spaces: Grant[]; defaultId: string };
export function definition(g: Grant) {
    const policy = { personal: 'owner', company: 'all', dept: 'dept', specialist: 'specialist', service: 'service', confidential: 'executive' }[g.kind];
    return {
        id: g.id, kind: g.kind, ownerAccountId: g.ownerAccountId ?? null,
        deptId: g.deptId ?? null, specialistId: g.specialistId ?? null,
        readPolicy: policy, writePolicy: g.kind === 'company' || g.kind === 'dept' ? 'admin_or_distill' : policy,
        isolationMode: 'strict',
    };
}

// Reconcile the durable specialist store on first native use, including handovers
// made in external mode. A stale request cannot take back a transferred space.
async function provisionSpecialist(spec: NonNullable<Actor['specialist']>, root: Grant) {
    await db.$transaction(async tx => {
        const rows = await tx.$queryRaw<Array<{ id: string; ownerAccountId: string }>>`SELECT id, ownerAccountId
            FROM LmcMemorySpace WHERE specialistId = ${spec.id} AND kind = 'specialist' AND archivedAt IS NULL FOR UPDATE`;
        const current = () => {
            const live = specialistStore.getSpecialist(spec.id);
            if (!live?.enabled || live.ownerAccountId !== spec.owner.id || live.memoryScope !== spec.scope
                || live.memoryGeneration !== spec.generation) denied();
        };
        current();
        for (const row of rows) {
            if (row.id !== root.id) {
                await tx.lmcMemorySpace.update({ where: { id: row.id }, data: { archivedAt: new Date() } });
            } else if (row.ownerAccountId !== spec.owner.id) {
                if (spec.scope === 'personal_only') denied();
                await tx.lmcMemorySpace.update({ where: { id: row.id }, data: { ownerAccountId: spec.owner.id } });
            }
        }
        if (root.writable && !rows.some(row => row.id === root.id)) {
            await tx.lmcMemorySpace.createMany({ skipDuplicates: true, data: [{ ...definition(root), name: root.id, distillEnabled: false }] });
        }
        current();
    }, { isolationLevel: 'ReadCommitted' });
}

export async function provision(actor: Actor, suffix?: string): Promise<Access> {
    const list = grants(actor);
    const root = list[0];
    if (suffix) {
        if (root.kind !== 'personal' || !actor.web) denied();
        list.push({ ...root, id: root.id + ':' + subspace.parse(suffix), explicit: true });
    }
    const lookup = () => db.lmcMemorySpace.findMany({
        where: { archivedAt: null, OR: [
            ...list.map(g => g.kind === 'service' ? { ...definition(g), distillEnabled: false } : definition(g)),
            ...(root.kind === 'personal' ? [{ ...definition(root), id: { startsWith: root.id + ':' } }] : []),
        ] }, select: { id: true },
    });
    let present = new Set((await lookup()).map(s => s.id));
    if (actor.specialist && !present.has(root.id)) {
        await provisionSpecialist(actor.specialist, root);
        present = new Set((await lookup()).map(s => s.id));
    }
    // Public sessions must not even lazily insert a space. Never upsert ownership on a slug collision.
    if (actor.service && !present.has(root.id)) denied();
    const create = list.filter(g => !present.has(g.id) && !actor.group && !actor.specialist && !actor.service);
    if (create.length) {
        await db.lmcMemorySpace.createMany({ skipDuplicates: true, data: create.map(g => ({
            ...definition(g), name: g.id, distillEnabled: g.kind === 'personal' && !g.explicit,
        })) });
        present = new Set((await lookup()).map(s => s.id));
    }
    const spaces = list.filter(g => present.has(g.id));
    if (root.kind === 'personal') {
        for (const id of present) {
            if (id.startsWith(root.id + ':') && !list.some(g => g.id === id)) spaces.push({ ...root, id, explicit: true });
        }
    }
    if (suffix && !present.has(root.id + ':' + suffix)) denied();
    return { actor, spaces, defaultId: root.id };
}

// Web administrators can discover service spaces. Directory metadata is never a data grant.
export async function directory(access: Access) {
    if (!isAdmin(access.actor)) return access.spaces;
    const rows = await db.lmcMemorySpace.findMany({ where: { kind: 'service', archivedAt: null },
        select: { id: true }, orderBy: { id: 'asc' } });
    return [...access.spaces, ...rows.map(({ id }): Grant => ({ id, kind: 'service', writable: false, explicit: true }))];
}

export async function serviceImportTarget(id: string): Promise<Grant> {
    const grant: Grant = { id: serviceSpaceId.parse(id), kind: 'service', writable: true };
    if (!await db.lmcMemorySpace.findFirst({ where: { ...definition(grant), archivedAt: null, distillEnabled: false },
        select: { id: true } })) denied();
    return grant;
}

export function readable(access: Access, requested?: string): string[] {
    const ids = access.spaces.filter(g => requested ? g.id === requested : !g.explicit).map(g => g.id);
    if (requested && !ids.length) denied();
    return ids;
}

export function writable(access: Access, requested = access.defaultId) {
    return access.spaces.find(g => g.id === requested && g.writable) ?? denied();
}
