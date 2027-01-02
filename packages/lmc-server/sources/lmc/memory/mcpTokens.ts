import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import type { LmcMemoryMcpToken } from '@/generated/client';
import { db } from '@/storage/db';
import { allowedTools, toolNames } from './mcpTools';
import { resolveActor, type Actor } from './rbac';
import { sanitizeMemory } from './sanitizer';
import { definition, provision, type Access } from './spaces';
import { denied, MemoryError, serviceSpaceId, spaceId } from './types';

const list = z.array(z.literal('shared-all')).max(1);
const common = {
    name: z.string().trim().min(1).max(120).regex(/^[^\p{C}]+$/u).refine(s => !sanitizeMemory(s).blocked && !/ymem_[ps]_/i.test(s)),
    expiresInDays: z.number().int().min(1).max(3650).optional(),
    allowedTools: allowedTools.optional(),
};
export const personalToken = z.strictObject({ ...common, pinnedSpaceId: spaceId.optional() });
export const serviceToken = z.strictObject({ ...common, ownSpaceId: serviceSpaceId, readOnlySpaceIds: list.default([]) });

export function canManageServices(actor: Actor) {
    return actor.web && !actor.group && !actor.specialist && !actor.confidential && !actor.service
        && (actor.role === 'admin' || actor.role === 'co_admin');
}

function digest(secret: string) {
    return createHash('sha256').update(secret).digest('hex');
}

function snippets(origin: string, token: string, service: boolean) {
    const url = origin + '/v1/lmc/memory/mcp';
    const headers = { Authorization: 'Bearer ' + token };
    const http = { type: 'http', url, headers };
    if (service) return {
        openclaw: { mcp: { servers: { yulor: { transport: 'streamable-http', url, headers } } } },
        generic: http,
    };
    return {
        claude: { mcpServers: { yulor: http } },
        codex: ['[mcp_servers.yulor]', 'url = ' + JSON.stringify(url),
            'http_headers = { Authorization = ' + JSON.stringify(headers.Authorization) + ' }'].join('\n'),
        agy: { mcpServers: { yulor: { serverUrl: url, headers } } },
    };
}

const metadata = {
    id: true, name: true, tokenKind: true, tokenPrefix: true, ownSpaceId: true, readOnlySpaceIdsJson: true,
    allowedToolsJson: true, createdAt: true, lastUsedAt: true, expiresAt: true, revokedAt: true,
} as const;

function describe({ ownSpaceId, readOnlySpaceIdsJson, allowedToolsJson, ...rest }: Pick<LmcMemoryMcpToken, keyof typeof metadata>) {
    return { ...rest, ...(rest.tokenKind === 'service' ? { ownSpaceId, readOnlySpaceIds: list.parse(JSON.parse(readOnlySpaceIdsJson)) }
        : { pinnedSpaceId: ownSpaceId }), allowedTools: allowedToolsJson === null ? null : allowedTools.parse(JSON.parse(allowedToolsJson)) };
}

export async function listTokens(actor: Actor, selection: 'personal' | 'service' | 'both') {
    if (selection !== 'personal' && !canManageServices(actor)) denied();
    const rows = await db.lmcMemoryMcpToken.findMany({
        where: { OR: [
            ...(selection !== 'service' ? [{ tokenKind: 'personal', accountId: actor.id }] : []),
            ...(selection !== 'personal' ? [{ tokenKind: 'service', accountId: null }] : []),
        ] }, select: metadata, orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    });
    return { tokens: rows.map(describe) };
}

export async function issueToken(actor: Actor, origin: string,
    input: z.output<typeof personalToken> | z.output<typeof serviceToken>) {
    const service = 'ownSpaceId' in input;
    if (service && !canManageServices(actor)) denied();
    const ownSpaceId = service ? input.ownSpaceId : input.pinnedSpaceId ?? null;
    if (!service && ownSpaceId && !(await provision(actor)).spaces.some(g =>
        g.kind === 'personal' && g.id === ownSpaceId && g.ownerAccountId === actor.id && g.writable)) denied();

    const token = (service ? 'ymem_s_' : 'ymem_p_') + randomBytes(32).toString('base64url');
    const row = await db.$transaction(async tx => {
        if (service) {
            const own = definition({ id: input.ownSpaceId, kind: 'service', writable: true });
            const spaces = [own];
            if (input.readOnlySpaceIds.length) spaces.push(definition({ id: 'shared-all', kind: 'company', writable: false }));
            await tx.lmcMemorySpace.createMany({ skipDuplicates: true, data: spaces.map(space => ({
                ...space, name: space.id, distillEnabled: false,
            })) });
            // Rotation may reuse a live service space, never repurpose a colliding or archived row.
            for (const space of spaces) {
                if (!await tx.lmcMemorySpace.findFirst({ where: { ...space, archivedAt: null, distillEnabled: false },
                    select: { id: true } })) denied();
            }
        }
        return tx.lmcMemoryMcpToken.create({ data: {
            tokenKind: service ? 'service' : 'personal', name: input.name, tokenHash: digest(token), tokenPrefix: token.slice(0, 15),
            accountId: service ? null : actor.id, ownSpaceId, createdByAccountId: actor.id,
            readOnlySpaceIdsJson: JSON.stringify(service ? input.readOnlySpaceIds : []),
            allowedToolsJson: input.allowedTools ? JSON.stringify(input.allowedTools) : null,
            expiresAt: input.expiresInDays ? new Date(Date.now() + input.expiresInDays * 86400_000) : null,
        }, select: metadata });
    });
    return { ...describe(row), token, snippets: snippets(origin, token, service) };
}

export async function revokeToken(actor: Actor, id: string, service: boolean) {
    if (service && !canManageServices(actor)) denied();
    const revoked = await db.lmcMemoryMcpToken.updateMany({ where: {
        id, tokenKind: service ? 'service' : 'personal', accountId: service ? null : actor.id, revokedAt: null,
    }, data: { revokedAt: new Date() } });
    if (!revoked.count) throw new MemoryError(404, 'memory_token_not_found');
    return { revoked: true };
}

export function unauthorized(): never { throw new MemoryError(401, 'unauthorized'); }

export async function authenticateToken(raw: string) {
    if (!/^ymem_[ps]_[\w-]{43}$/.test(raw)) unauthorized();
    const hash = digest(raw);
    const row = await db.lmcMemoryMcpToken.findUnique({ where: { tokenHash: hash } });
    const stored = Buffer.from(row?.tokenHash ?? '', 'hex');
    const matches = timingSafeEqual(Buffer.from(hash, 'hex'), stored.length === 32 ? stored : Buffer.alloc(32));
    if (!row || !matches || row.revokedAt || (row.expiresAt && row.expiresAt.getTime() <= Date.now())
        || row.tokenPrefix !== raw.slice(0, 15) || row.tokenKind !== (raw.startsWith('ymem_p_') ? 'personal' : 'service')) unauthorized();

    // The conditional write also debounces simultaneous calls from other replicas.
    const cutoff = new Date(Date.now() - 60_000);
    if (!row.lastUsedAt || row.lastUsedAt <= cutoff) {
        void db.lmcMemoryMcpToken.updateMany({ where: { id: row.id, revokedAt: null,
            OR: [{ lastUsedAt: null }, { lastUsedAt: { lte: cutoff } }] }, data: { lastUsedAt: new Date() } }).catch(() => {});
    }
    return row;
}

function restrictions(row: LmcMemoryMcpToken) {
    try {
        return {
            tools: row.allowedToolsJson === null ? toolNames : allowedTools.parse(JSON.parse(row.allowedToolsJson)),
            readOnly: list.parse(JSON.parse(row.readOnlySpaceIdsJson)),
        };
    } catch {
        // Corrupt policy must never expand to defaults.
        return denied();
    }
}

// Rebuild the effective grant on every request. Never reuse a session or trust client identity fields.
export async function tokenScope(row: LmcMemoryMcpToken) {
    const { tools, readOnly } = restrictions(row);
    let access: Access;
    if (row.tokenKind === 'service') {
        if (row.accountId !== null || !serviceSpaceId.safeParse(row.ownSpaceId).success) denied();
        access = await provision({ id: row.id, role: 'member', service: { spaceId: row.ownSpaceId!, shared: readOnly.length > 0 } });
    } else {
        if (row.tokenKind !== 'personal' || !row.accountId || row.accountId !== row.createdByAccountId || readOnly.length) denied();
        const actor = await resolveActor({ userId: row.accountId, kind: 'device' });
        const live = await provision(actor);
        const pin = row.ownSpaceId;
        const defaultId = pin ?? live.defaultId;
        const spaces = live.spaces.flatMap(g => {
            if (g.kind === 'personal' && g.ownerAccountId === actor.id) {
                return pin === null ? [g] : g.id === pin ? [{ ...g, explicit: false }] : [];
            }
            if (g.kind === 'dept' || g.kind === 'company') return [{ ...g, writable: pin === null && actor.role === 'admin' }];
            return [];
        });
        if (!spaces.some(g => g.id === defaultId && g.kind === 'personal')) denied();
        access = { actor, spaces, defaultId };
    }
    return { access, tools };
}
