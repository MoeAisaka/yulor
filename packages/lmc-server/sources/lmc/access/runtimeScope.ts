import { db } from '@/storage/db';

export const SESSION_READABLE_KV_KEYS = new Set<string>([
    'lmc:routines:v1',
    'lmc:review-queue:v1',
    'lmc:quota-snapshot:v1',
]);

export const SESSION_WRITABLE_KV_KEYS = new Set<string>([
    'lmc:routines:v1',
    'lmc:review-queue:v1',
]);

export type RuntimeScope = { sessionId: string; machineId: string };
export function parseRuntimeScope(value: unknown): RuntimeScope | null {
    const scope = value as Partial<RuntimeScope> | null;
    return scope && typeof scope.sessionId === 'string' && /^[\w-]{1,191}$/.test(scope.sessionId) && typeof scope.machineId === 'string' && /^[\w-]{1,191}$/.test(scope.machineId) ? scope as RuntimeScope : null;
}

/** Default deny: a session runner can only access its own session, read-only transcripts of same-account sessions, own account Marketplace, same-host SSH/worker launch, and session-bound agent mail. */
export async function allowsRuntimeHttp(
    scope: RuntimeScope,
    method: string,
    pathname: string,
    body?: any,
    searchParams?: URLSearchParams,
    accountId?: string,
): Promise<boolean> {
    const sid = encodeURIComponent(scope.sessionId);
    const mid = encodeURIComponent(scope.machineId);
    if (method === 'GET' && pathname === `/v1/sessions/${sid}`) return true;
    if (['GET', 'POST'].includes(method) && pathname === `/v3/sessions/${sid}/messages`) return true;
    // Allow read-only transcript fetch (`read_session_transcript` / `recall_interactive_block`)
    // for another session owned by the exact same account (`accountId`). Cross-account
    // sessions (owner, other members, web-shared sessions) and all writes remain denied.
    const transcriptMatch = method === 'GET'
        ? (pathname.match(/^\/v3\/sessions\/([\w-]{1,191})\/messages$/)
            ?? pathname.match(/^\/v1\/lmc\/sessions\/([\w-]{1,191})\/transcript$/))
        : null;
    if (transcriptMatch && accountId) {
        const row = await db.session.findUnique({ where: { id: transcriptMatch[1] }, select: { accountId: true } });
        return row?.accountId === accountId;
    }
    if (method === 'POST' && pathname === `/v1/sessions/${sid}/push-event`) return true;
    if (method === 'POST' && pathname === `/v1/sessions/${sid}/archive`) return true;
    if (method === 'POST' && [`/v1/lmc/runtime/${sid}/start`, `/v1/lmc/runtime/${sid}/authorize`, `/v1/lmc/sessions/${sid}/commands/claim`].includes(pathname)) return true;
    if (method === 'GET' && pathname === `/v1/lmc/sessions/${sid}/commands/pending`) return true;
    if (method === 'GET' && pathname === `/v1/sessions/${sid}/file-deliveries`) return true;
    if (method === 'POST' && new RegExp(`^/v1/sessions/${sid}/file-deliveries/[\\w-]+/ack$`).test(pathname)) return true;
    if (['GET', 'PUT', 'POST'].includes(method) && pathname.startsWith(`/v1/sessions/${sid}/attachments/`)) return true;
    if (method === 'GET' && pathname === `/v1/lmc/runtime/${sid}/published-files`) return true;
    // v2.9.0 compute cluster: own-session encrypted turn-delta vault + same-host health signals.
    if (method === 'POST' && pathname === `/v1/lmc/cluster/sync/${sid}/push`) return true;
    if (method === 'GET' && pathname === `/v1/lmc/cluster/sync/${sid}/pull`) return true;
    if (method === 'POST' && pathname === '/v1/lmc/cluster/health-signal') return body?.machineId === scope.machineId;
    if (method === 'POST' && pathname === '/v1/lmc/cluster/runs') return body?.hubSessionId === scope.sessionId;

    // Strictly whitelisted own-account KV keys (scheduled routines, review queue, read-only quota cache).
    if (method === 'GET' && pathname.startsWith('/v1/kv/')) {
        try {
            const key = decodeURIComponent(pathname.slice('/v1/kv/'.length));
            return SESSION_READABLE_KV_KEYS.has(key);
        } catch {
            return false;
        }
    }
    if (method === 'POST' && pathname === '/v1/kv') {
        const mutations = body?.mutations;
        return Array.isArray(mutations)
            && mutations.length > 0
            && mutations.length <= 20
            && mutations.every((m: any) => typeof m?.key === 'string' && SESSION_WRITABLE_KV_KEYS.has(m.key));
    }

    // Own-account aggregate token/cost usage summary for daily recap and workspace recap.
    if (method === 'POST' && pathname === '/v1/usage/query') return true;

    // Own-account Capability Marketplace (strictly excludes /admin/* and /accounts/*).
    if (method === 'GET' && (pathname === '/v1/lmc/marketplace' || pathname === '/v1/lmc/marketplace/revisions' || pathname === '/v1/lmc/marketplace/runtime' || pathname === '/v1/lmc/marketplace/prompt-suggestions')) return true;
    if (method === 'POST' && (pathname === '/v1/lmc/marketplace/custom' || pathname === '/v1/lmc/marketplace/prompt-optimize')) return true;
    if (method === 'PUT' && /^\/v1\/lmc\/marketplace\/items\/[A-Za-z0-9._-]{1,64}\/subscription$/.test(pathname)) return true;
    if (method === 'POST' && /^\/v1\/lmc\/marketplace\/items\/[A-Za-z0-9._-]{1,64}\/probe$/.test(pathname)) return true;
    if (['PATCH', 'DELETE'].includes(method) && /^\/v1\/lmc\/marketplace\/custom\/[A-Za-z0-9._-]{1,64}$/.test(pathname)) return true;
    if (method === 'POST' && /^\/v1\/lmc\/marketplace\/workflows\/[A-Za-z0-9._-]{1,64}\/render$/.test(pathname)) return true;

    // Shared machines directory (sanitized), plus same-host worker spawn & personal LAN SSH.
    if (method === 'GET' && (pathname === '/v1/lmc/shared-machines' || pathname === '/v1/lmc/machines/roles' || pathname === '/v1/lmc/ssh/profile')) return true;
    if (method === 'POST' && pathname === `/v1/lmc/machines/${mid}/runs`) {
        if (body?.hubSessionId !== undefined && body.hubSessionId !== scope.sessionId) return false;
        return true;
    }
    if (method === 'POST' && pathname === '/v1/lmc/orchestration/spawn-worker') {
        return typeof body?.hubSessionId === 'string' && body.hubSessionId === scope.sessionId;
    }
    const sshAliasPattern = '[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}';
    if (method === 'GET' && pathname === `/v1/lmc/machines/${mid}/ssh`) return true;
    if (method === 'POST' && pathname === `/v1/lmc/machines/${mid}/ssh/test`) return true;
    if (method === 'DELETE' && new RegExp(`^/v1/lmc/machines/${mid}/ssh/${sshAliasPattern}$`).test(pathname)) return true;
    if (method === 'POST' && new RegExp(`^/v1/lmc/machines/${mid}/ssh/${sshAliasPattern}/companion/install$`).test(pathname)) return true;
    if (method === 'GET' && new RegExp(`^/v1/lmc/machines/${mid}/ssh/${sshAliasPattern}/companion/status$`).test(pathname)) return true;
    if (method === 'DELETE' && new RegExp(`^/v1/lmc/machines/${mid}/ssh/${sshAliasPattern}/companion$`).test(pathname)) return true;

    // Same-account agent mail, strictly bound to this session's identity for sends/reads/acks.
    if (method === 'GET' && (pathname === '/v1/lmc/agent/channel-key' || pathname === '/v1/lmc/agent/directory')) return true;
    if (method === 'PUT' && pathname === '/v1/lmc/agent/directory') {
        return body?.sessionId === scope.sessionId;
    }
    if (method === 'POST' && pathname === '/v1/lmc/agent/mail') {
        return body?.fromSessionId === scope.sessionId;
    }
    if (method === 'GET' && pathname === '/v1/lmc/agent/mail') {
        return searchParams?.get('sessionId') === scope.sessionId;
    }
    if (method === 'POST' && pathname === '/v1/lmc/agent/mail/ack') {
        return body?.sessionId === scope.sessionId;
    }

    if (method === 'GET' && pathname === '/v1/files/capabilities') return true;
    if (method === 'POST' && pathname === '/v1/files') {
        if (typeof body?.id !== 'string') return false;
        const existing = await db.fileAsset.findUnique({ where: { id: body.id }, select: { runtimeSessionId: true } });
        return !existing || existing.runtimeSessionId === scope.sessionId;
    }
    const share = pathname.match(/^\/v1\/file-shares\/([\w-]+)$/);
    if (share && method === 'DELETE') {
        const row = await db.fileShare.findUnique({ where: { id: share[1] }, select: { asset: { select: { runtimeSessionId: true } } } });
        return row?.asset.runtimeSessionId === scope.sessionId;
    }
    const file = pathname.match(/^\/v1\/files\/([\w-]+)(?:\/(?:parts\/\d+|complete|abort|shares))?$/);
    if (file && ['GET', 'PUT', 'POST'].includes(method)) {
        const row = await db.fileAsset.findUnique({ where: { id: file[1] }, select: { runtimeSessionId: true } });
        if (row?.runtimeSessionId === scope.sessionId) return true;
        // An inbox delivery grants this runtime access to that one file only.
        if (method === 'GET' && !pathname.includes('/shares')) return !!await db.fileDelivery.findFirst({ where: { assetId: file[1], sessionId: scope.sessionId }, select: { id: true } });
        return false;
    }
    return false;
}

export function allowsRuntimePacket(scope: RuntimeScope, packet: any[]): boolean {
    const [event, data] = packet;
    if (event === 'ping') return true;
    if (event === 'rpc-register' || event === 'rpc-unregister') return typeof data?.method === 'string' && data.method.startsWith(scope.sessionId + ':');
    if (['message', 'session-alive', 'session-end', 'update-metadata', 'update-state'].includes(event)) return data?.sid === scope.sessionId;
    if (event === 'usage-report' || event === 'usage-report-v2') return data?.sessionId === scope.sessionId;
    return false;
}
