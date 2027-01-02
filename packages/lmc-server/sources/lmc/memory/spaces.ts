import { db } from '@/storage/db';
import { grants, type Actor, type Grant } from './rbac';
import { denied, subspace } from './types';

export type Access = { actor: Actor; spaces: Grant[]; defaultId: string };
export function definition(g: Grant) {
    const policy = { personal: 'owner', company: 'all', dept: 'dept', specialist: 'specialist', confidential: 'executive' }[g.kind];
    return {
        id: g.id, kind: g.kind, ownerAccountId: g.ownerAccountId ?? null,
        deptId: g.deptId ?? null, specialistId: g.specialistId ?? null,
        readPolicy: policy, writePolicy: g.kind === 'company' || g.kind === 'dept' ? 'admin_or_distill' : policy,
        isolationMode: 'strict',
    };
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
            ...list.map(definition),
            ...(root.kind === 'personal' ? [{ ...definition(root), id: { startsWith: root.id + ':' } }] : []),
        ] }, select: { id: true },
    });
    let present = new Set((await lookup()).map(s => s.id));
    // Public sessions must not even lazily insert a space. Never upsert ownership on a slug collision.
    const create = list.filter(g => !present.has(g.id) && !actor.group && (!actor.specialist || (g.kind === 'specialist' && g.writable)));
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

export function readable(access: Access, requested?: string): string[] {
    const ids = access.spaces.filter(g => requested ? g.id === requested : !g.explicit).map(g => g.id);
    if (requested && !ids.length) denied();
    return ids;
}

export function writable(access: Access, requested = access.defaultId) {
    return access.spaces.find(g => g.id === requested && g.writable) ?? denied();
}
