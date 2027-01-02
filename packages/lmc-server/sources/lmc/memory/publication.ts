import type { Prisma } from '@/generated/client';
import { definition } from './spaces';
import { denied } from './types';
import { lockSpace } from './store';
import type { Grant } from './rbac';

// Internal publishers can provision only the company space or an extraction's validated department.
export async function lockPublicationSpace(tx: Prisma.TransactionClient, deptId?: string) {
    const grant: Grant = deptId
        ? { kind: 'dept', id: 'dept:' + deptId, deptId, writable: true }
        : { kind: 'company', id: 'shared-all', writable: true };
    const space = definition(grant);
    if (!await tx.lmcMemorySpace.findUnique({ where: { id: space.id }, select: { id: true } })) {
        await tx.lmcMemorySpace.createMany({ data: [{ ...space, name: space.id, distillEnabled: false }], skipDuplicates: true });
    }
    await lockSpace(tx, grant);
    if (!await tx.lmcMemorySpace.findFirst({ where: { ...space, archivedAt: null }, select: { id: true } })) denied();
    return space.id;
}
