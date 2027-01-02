import { z } from 'zod';

export const memoryId = z.string().regex(/^[\w-]{1,64}$/);
export const subspace = z.string().regex(/^[\w-]{1,60}$/);
export const serviceSpaceId = z.string().regex(/^(?:service:)?[a-z][a-z0-9_-]{0,63}$/)
    .refine(id => !/^(?:service:)?(?:ymem_[ps]_|member-|dept-|personal-|specialist-)/.test(id))
    .refine(id => !['default', 'all', 'shared-all', 'exec-conf', 'personal', 'dept', 'specialist'].includes(id.replace(/^service:/, '')));
export const spaceId = z.union([
    z.string().max(128).regex(/^(?:personal:[\w-]+(?::[\w-]+)?|dept:[\w-]+|specialist:[\w-]+|exec-conf|shared-all)$/),
    serviceSpaceId,
]);
export const relation = z.enum(['replaces', 'enriches', 'confirms']);
export const lifecycle = z.enum(['active', 'superseded', 'archived']);
export const labels = z.array(z.string().min(1).max(128)).max(64)
    .refine(items => items.join(' ').length <= 512);
const date = z.union([z.iso.date(), z.iso.datetime({ offset: true })]).refine(s => s.length <= 32);
const unitType = z.string().regex(/^[\w-]{1,32}$/);
export const fields = z.strictObject({
    title: z.string().min(1).max(240),
    content: z.string().min(1).max(1_000_000),
    unitType: unitType.default('fact'),
    importance: z.number().min(0).max(1).default(0.5),
    labels: labels.default([]),
    claimStatus: z.string().regex(/^[\w-]{1,24}$/).default('asserted'),
    eventStart: date.nullable().optional(),
    eventEnd: date.nullable().optional(),
});
export const add = fields.extend({ spaceId: spaceId.optional(), sourceRef: z.string().min(1).max(255).optional() });
export const edit = z.strictObject({
    title: fields.shape.title.optional(), content: fields.shape.content.optional(),
    unitType: unitType.optional(), labels: labels.optional(),
    importance: fields.shape.importance.removeDefault().optional(),
    claimStatus: fields.shape.claimStatus.removeDefault().optional(),
    eventStart: fields.shape.eventStart, eventEnd: fields.shape.eventEnd,
    lifecycleState: z.enum(['active', 'archived']).optional(),
}).refine(data => Object.keys(data).length > 0);
export const locator = z.strictObject({ id: memoryId, spaceId: spaceId.optional() });
export const evolve = locator.extend({ relation, memory: fields });
export const page = z.strictObject({ spaceId: spaceId.optional(), limit: z.number().int().min(1).max(100).default(20) });
export const browse = page.extend({ id: memoryId.optional(), cursor: memoryId.optional() });
export const search = page.extend({
    query: z.string().trim().max(1024).default(''),
    unitType: unitType.optional(), labels: labels.optional(),
    eventDateFrom: date.optional(), eventDateTo: date.optional(),
    lifecycleState: lifecycle.optional(), includeSuperseded: z.boolean().optional(),
});
export type Search = z.output<typeof search>;
export type Add = z.output<typeof add>;
export type Edit = z.output<typeof edit>;
export type Evolve = z.output<typeof evolve>;
export type Locator = z.output<typeof locator>;

export class MemoryError extends Error {
    constructor(readonly status: number, code: string, readonly reasons?: string[], readonly recordId?: string) { super(code); }
}
export function denied(): never { throw new MemoryError(403, 'memory_forbidden'); }
