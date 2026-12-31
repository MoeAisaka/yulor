import { createHash } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';

const SAFE_ACCOUNT_ID = /^[\w-]{1,191}$/;
const SAFE_SPACE_ID = /^[a-zA-Z0-9._-]{1,128}$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

/**
 * Deterministic, collision-resistant account slug matching `lmc-cli`'s
 * `deriveSharedAccountSlug` so server registration-time provisioning and
 * host-side lazy provisioning always converge on the exact same Space/Agent ID.
 */
export function deriveSharedAccountSlug(accountId: string, accountUsername?: string): string {
    if (!SAFE_ACCOUNT_ID.test(accountId)) {
        throw new Error('Invalid account identifier');
    }
    const idHash = createHash('sha256').update(accountId).digest('hex').slice(0, 6);
    const rawName = typeof accountUsername === 'string' ? accountUsername.trim() : '';
    if (rawName) {
        if (/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,40}$/.test(rawName)) {
            const lower = rawName.toLowerCase();
            return lower === 'default' ? `u-default-${idHash}` : lower;
        }
        const cleaned = rawName
            .toLowerCase()
            .replace(/[^a-z0-9_-]+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 28);
        return cleaned ? `${cleaned}-${idHash}` : `u-${idHash}`;
    }
    const lowerId = accountId.toLowerCase().slice(0, 48);
    return lowerId === 'default' ? `u-default-${idHash}` : lowerId;
}

function renderSafeId(template: string, vars: Record<string, string>, label: string): string {
    const rendered = template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, key: string) => vars[key] ?? '');
    if (!SAFE_SPACE_ID.test(rendered) || rendered.toLowerCase() === 'default') {
        throw new Error(`Invalid auto-provisioned ${label}: ${JSON.stringify(rendered)}`);
    }
    return rendered;
}

export function memberMemorySpaceId(accountId: string, username?: string, template?: string): string {
    return renderSafeId(template ?? process.env.LMC_NMEM_SPACE_TEMPLATE ?? 'member-{accountSlug}',
        { accountSlug: deriveSharedAccountSlug(accountId, username), accountId }, 'spaceId');
}

function directJsonRequest(
    baseUrl: URL,
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    apiKey: string | null,
    body?: unknown,
    timeoutMs = 10_000,
): Promise<{ status: number; body: unknown }> {
    const targetUrl = new URL(path.replace(/^\//, ''), `${baseUrl.toString().replace(/\/+$/, '')}/`);
    const isHttps = targetUrl.protocol === 'https:';
    const transport = isHttps ? https : http;
    const payload = body !== undefined ? Buffer.from(JSON.stringify(body), 'utf8') : null;
    const headers: Record<string, string> = {
        Accept: 'application/json',
        Host: targetUrl.host,
    };
    if (apiKey) {
        headers.Authorization = `Bearer ${apiKey}`;
        headers['X-NMEM-API-Key'] = apiKey;
    }
    if (payload) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = String(payload.length);
    }

    return new Promise((resolveReq, rejectReq) => {
        const req = transport.request(
            {
                protocol: targetUrl.protocol,
                hostname: targetUrl.hostname,
                port: targetUrl.port || (isHttps ? 443 : 80),
                method,
                path: `${targetUrl.pathname}${targetUrl.search}`,
                headers,
                timeout: timeoutMs,
                agent: false,
            },
            (res) => {
                const chunks: Buffer[] = [];
                res.on('data', (chunk: Buffer) => chunks.push(chunk));
                res.on('end', () => {
                    const text = Buffer.concat(chunks).toString('utf8');
                    let parsed: unknown = text;
                    try {
                        parsed = text ? JSON.parse(text) : null;
                    } catch {
                        // Keep text for diagnostics.
                    }
                    resolveReq({ status: res.statusCode ?? 0, body: parsed });
                });
            },
        );
        req.on('timeout', () => req.destroy(new Error(`Timeout after ${timeoutMs}ms calling ${method} ${path}`)));
        req.on('error', rejectReq);
        if (payload) req.write(payload);
        req.end();
    });
}

export interface ProvisionMemberNmemSpaceOptions {
    accountId: string;
    username?: string;
    apiUrl?: string;
    apiKey?: string | null;
    spaceIdTemplate?: string;
    agentIdTemplate?: string;
}

export interface ProvisionMemberNmemSpaceResult {
    provisioned: boolean;
    spaceId?: string;
    agentId?: string;
    ruleId?: string;
    skippedReason?: string;
}

/**
 * Idempotently provisions an isolated Nowledge Mem Space, dedicated Agent Profile,
 * and active space boundary Guidance Rule immediately when a new member registers.
 * Uses canonical Nowledge Mem camelCase OpenAPI payload fields.
 */
export async function provisionMemberNmemSpace(
    opts: ProvisionMemberNmemSpaceOptions,
): Promise<ProvisionMemberNmemSpaceResult> {
    const rawUrl = (opts.apiUrl ?? process.env.LMC_NMEM_API_URL ?? '').trim();
    if (!rawUrl) {
        return { provisioned: false, skippedReason: 'unconfigured' };
    }
    let baseUrl: URL;
    try {
        baseUrl = new URL(rawUrl);
        if (baseUrl.protocol !== 'http:' && baseUrl.protocol !== 'https:') {
            return { provisioned: false, skippedReason: 'invalid_url' };
        }
    } catch {
        return { provisioned: false, skippedReason: 'invalid_url' };
    }

    const apiKey = (opts.apiKey !== undefined ? opts.apiKey : (process.env.LMC_NMEM_API_KEY ?? null)) || null;
    const accountSlug = deriveSharedAccountSlug(opts.accountId, opts.username);
    const spaceId = memberMemorySpaceId(opts.accountId, opts.username, opts.spaceIdTemplate);
    const agentId = renderSafeId(
        opts.agentIdTemplate ?? process.env.LMC_NMEM_AGENT_TEMPLATE ?? '{spaceId}-helper',
        { accountSlug, accountId: opts.accountId, spaceId },
        'agentId',
    );
    const displayName = opts.username?.trim() || spaceId;
    const ruleId = `space-${spaceId}-boundary`;

    // 1. Ensure strict isolated Space exists (`sharedSpaceIds: []`, `defaultRetrievalMode: 'strict'`).
    const spacesRes = await directJsonRequest(baseUrl, 'GET', '/spaces', apiKey);
    if (spacesRes.status < 200 || spacesRes.status >= 300) {
        throw new Error(`GET /spaces failed (HTTP ${spacesRes.status})`);
    }
    const spacesBody = isPlainRecord(spacesRes.body) ? spacesRes.body : {};
    const spaces = Array.isArray(spacesBody.spaces) ? spacesBody.spaces : [];
    const foundSpace = spaces.find(
        (item) => isPlainRecord(item) && (item.id === spaceId || item.key === spaceId),
    ) as Record<string, unknown> | undefined;

    if (!foundSpace) {
        const createSpace = await directJsonRequest(baseUrl, 'POST', '/spaces', apiKey, {
            id: spaceId,
            name: displayName,
            defaultRetrievalMode: 'strict',
            sharedSpaceIds: [],
            description: `Strict isolated memory space for ${displayName}`,
            instructions: `Operate strictly within Space ${spaceId}. Never reference or blend context from any other account or space.`,
        });
        if (createSpace.status !== 409 && (createSpace.status < 200 || createSpace.status >= 300)) {
            throw new Error(`POST /spaces failed (HTTP ${createSpace.status})`);
        }
    } else {
        const mode = foundSpace.defaultRetrievalMode ?? foundSpace.default_retrieval_mode;
        const shared = foundSpace.sharedSpaceIds ?? foundSpace.shared_space_ids ?? [];
        if (mode !== 'strict' || (Array.isArray(shared) && shared.length > 0)) {
            const tighten = await directJsonRequest(
                baseUrl,
                'PATCH',
                `/spaces/${encodeURIComponent(spaceId)}`,
                apiKey,
                { defaultRetrievalMode: 'strict', sharedSpaceIds: [] },
            );
            if (tighten.status < 200 || tighten.status >= 300) {
                throw new Error(`PATCH /spaces/${spaceId} failed (HTTP ${tighten.status})`);
            }
        }
    }

    // 2. Ensure dedicated Agent Profile exists.
    const profilesRes = await directJsonRequest(baseUrl, 'GET', '/settings/agent-profiles', apiKey);
    if (profilesRes.status < 200 || profilesRes.status >= 300) {
        throw new Error(`GET /settings/agent-profiles failed (HTTP ${profilesRes.status})`);
    }
    const profilesBody = profilesRes.body;
    const existingProfiles = Array.isArray(profilesBody)
        ? profilesBody
        : isPlainRecord(profilesBody)
            ? (Array.isArray(profilesBody.agentProfiles)
                ? profilesBody.agentProfiles
                : Array.isArray(profilesBody.agent_profiles)
                    ? profilesBody.agent_profiles
                    : Array.isArray(profilesBody.profiles)
                        ? profilesBody.profiles
                        : [])
            : [];
    const foundProfile = existingProfiles.find(
        (a) => isPlainRecord(a) && (a.id === agentId || a.agent_id === agentId || a.agentId === agentId),
    );
    if (!foundProfile) {
        const createProfile = await directJsonRequest(baseUrl, 'POST', '/settings/agent-profiles', apiKey, {
            id: agentId,
            displayName: `${displayName} Assistant`,
            role: 'member-assistant',
            defaultSpaceId: spaceId,
            description: `Dedicated assistant scoped strictly to Space ${spaceId}.`,
            instructions: `Operate strictly within Space ${spaceId}. Never reference or assume context from other accounts or spaces.`,
        });
        if (createProfile.status !== 409 && (createProfile.status < 200 || createProfile.status >= 300)) {
            throw new Error(`POST /settings/agent-profiles failed (HTTP ${createProfile.status})`);
        }
    }

    // 3. Ensure active space-scoped boundary Guidance Rule exists.
    const rulesRes = await directJsonRequest(baseUrl, 'GET', '/settings/rules', apiKey);
    if (rulesRes.status >= 200 && rulesRes.status < 300) {
        const rulesBody = rulesRes.body;
        const existingRules = Array.isArray(rulesBody)
            ? rulesBody
            : isPlainRecord(rulesBody) && Array.isArray(rulesBody.rules)
                ? rulesBody.rules
                : [];
        const foundRule = existingRules.find((r) => isPlainRecord(r) && r.id === ruleId);
        if (!foundRule) {
            const createRule = await directJsonRequest(baseUrl, 'POST', '/settings/rules', apiKey, {
                id: ruleId,
                scope: 'space',
                spaceId,
                priority: 95,
                status: 'active',
                title: `Strict Space Boundary (${spaceId})`,
                body: `Operate strictly inside Space "${spaceId}". Do not reference, query, or blend context from any other account or space.`,
            });
            if (createRule.status !== 409 && (createRule.status < 200 || createRule.status >= 300)) {
                throw new Error(`POST /settings/rules (${ruleId}) failed (HTTP ${createRule.status})`);
            }
        }
    }

    return { provisioned: true, spaceId, agentId, ruleId };
}

/**
 * Non-fatal registration-time hook: provisions immediately when configured,
 * while host-side fail-closed `nmemAutoProvision` remains the guaranteed safety net.
 */
export async function provisionMemberNmemSpaceBestEffort(
    opts: ProvisionMemberNmemSpaceOptions,
): Promise<ProvisionMemberNmemSpaceResult> {
    try {
        return await provisionMemberNmemSpace(opts);
    } catch {
        return { provisioned: false, skippedReason: 'upstream_error' };
    }
}
