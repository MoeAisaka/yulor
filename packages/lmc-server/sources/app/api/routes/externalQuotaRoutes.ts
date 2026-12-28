import { z } from 'zod';
import { Fastify } from '../types';
import { db } from '@/storage/db';
import { log } from '@/utils/log';

const ALLOWED_ICONS = new Set([
    'phone-portrait-outline',
    'cellular-outline',
    'wifi-outline',
    'server-outline',
    'cloud-outline',
    'speedometer-outline',
    'wallet-outline',
    'card-outline',
    'hardware-chip-outline',
    'analytics-outline',
    'stats-chart-outline',
    'pulse-outline',
]);

export const ExternalQuotaTabConfigSchema = z.object({
    id: z.string().regex(/^[a-z0-9_-]{1,32}$/),
    label: z.string().min(1).max(32),
    protocol: z.enum(['mcp', 'http']).default('mcp'),
    url: z.string().url(),
    tool: z.string().min(1).max(64).optional(),
    roles: z.array(z.enum(['admin', 'executive', 'co_admin', 'member'])).min(1).default(['admin']),
    authMode: z.enum(['forward-bearer', 'none']).default('forward-bearer'),
    timeoutMs: z.number().int().min(500).max(15000).default(5000),
}).refine((tab) => tab.protocol !== 'mcp' || Boolean(tab.tool), {
    message: 'tool is required when protocol is mcp',
});

export type ExternalQuotaTabConfig = z.infer<typeof ExternalQuotaTabConfigSchema>;

export const ExternalQuotaMetricSchema = z.object({
    id: z.string().min(1).max(128),
    label: z.string().min(1).max(120),
    remainingText: z.string().min(1).max(64),
    totalText: z.string().max(120).nullish(),
    percent: z.number().min(0).max(100).nullable(),
    tone: z.enum(['normal', 'warning', 'muted']).default('normal'),
    metaLeft: z.string().max(120).nullish(),
    metaRight: z.string().max(120).nullish(),
});

export const ExternalQuotaCardSchema = z.object({
    id: z.string().min(1).max(128),
    title: z.string().min(1).max(80),
    icon: z.string().max(48).nullish().transform((v) => (v && ALLOWED_ICONS.has(v) ? v : 'stats-chart-outline')),
    stale: z.boolean().optional().default(false),
    staleLabel: z.string().max(48).nullish(),
    emptyText: z.string().max(120).nullish(),
    footerText: z.string().max(120).nullish(),
    metrics: z.array(ExternalQuotaMetricSchema).max(16),
});

export const ExternalQuotaWidgetPayloadSchema = z.object({
    title: z.string().max(64).nullish(),
    footnote: z.string().max(240).nullish(),
    updatedAt: z.number().finite().nullish(),
    stale: z.boolean().optional().default(false),
    cards: z.array(ExternalQuotaCardSchema).max(16),
});

export type ExternalQuotaWidgetPayload = z.infer<typeof ExternalQuotaWidgetPayloadSchema>;

export function parseExternalQuotaTabsEnv(raw: string | undefined): ExternalQuotaTabConfig[] {
    if (!raw || !raw.trim()) return [];
    try {
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return [];
        const out: ExternalQuotaTabConfig[] = [];
        const seen = new Set<string>();
        for (const item of parsed) {
            const res = ExternalQuotaTabConfigSchema.safeParse(item);
            if (!res.success) {
                log({ module: 'external-quota', level: 'warn' }, 'Skipped invalid YULOR_EXTERNAL_QUOTA_TABS entry');
                continue;
            }
            if (seen.has(res.data.id)) continue;
            seen.add(res.data.id);
            out.push(res.data);
            if (out.length >= 6) break;
        }
        return out;
    } catch {
        log({ module: 'external-quota', level: 'warn' }, 'Failed to parse YULOR_EXTERNAL_QUOTA_TABS JSON');
        return [];
    }
}

export async function fetchExternalQuotaWidget(
    tab: ExternalQuotaTabConfig,
    callerAuthHeader: string | undefined,
    fetchImpl: typeof fetch = fetch,
): Promise<
    | { ok: true; data: ExternalQuotaWidgetPayload }
    | { ok: false; status: 403 | 502; error: string }
> {
    const headers: Record<string, string> = {
        Accept: 'application/json',
    };
    if (tab.authMode === 'forward-bearer' && typeof callerAuthHeader === 'string' && callerAuthHeader.startsWith('Bearer ')) {
        headers.Authorization = callerAuthHeader;
    }

    try {
        let response: Response;
        if (tab.protocol === 'mcp') {
            headers['Content-Type'] = 'application/json';
            response = await fetchImpl(tab.url, {
                method: 'POST',
                headers,
                body: JSON.stringify({
                    jsonrpc: '2.0',
                    id: 1,
                    method: 'tools/call',
                    params: {
                        name: tab.tool,
                        arguments: {},
                    },
                }),
                signal: AbortSignal.timeout(tab.timeoutMs),
            });
        } else {
            response = await fetchImpl(tab.url, {
                method: 'GET',
                headers,
                signal: AbortSignal.timeout(tab.timeoutMs),
            });
        }

        if (response.status === 401 || response.status === 403) {
            return { ok: false, status: 403, error: 'Forbidden' };
        }
        if (!response.ok) {
            return { ok: false, status: 502, error: `Upstream returned ${response.status}` };
        }

        const body = await response.json().catch(() => null);
        let rawPayload: unknown = body;

        if (tab.protocol === 'mcp') {
            if (!body || typeof body !== 'object') {
                return { ok: false, status: 502, error: 'Invalid MCP response' };
            }
            const rpc = body as Record<string, any>;
            if (rpc.error) {
                const code = Number(rpc.error.code);
                if (code === -32001 || code === -32003) {
                    return { ok: false, status: 403, error: 'Forbidden' };
                }
                return { ok: false, status: 502, error: String(rpc.error.message || 'MCP error') };
            }
            const result = rpc.result;
            if (!result || typeof result !== 'object' || result.isError === true) {
                return { ok: false, status: 502, error: 'MCP tool returned error' };
            }
            if (result.structuredContent !== undefined) {
                rawPayload = result.structuredContent;
            } else if (Array.isArray(result.content) && typeof result.content[0]?.text === 'string') {
                try {
                    rawPayload = JSON.parse(result.content[0].text);
                } catch {
                    return { ok: false, status: 502, error: 'MCP tool returned non-JSON text' };
                }
            } else {
                return { ok: false, status: 502, error: 'MCP tool returned empty payload' };
            }
        }

        const validated = ExternalQuotaWidgetPayloadSchema.safeParse(rawPayload);
        if (!validated.success) {
            return { ok: false, status: 502, error: 'Upstream widget payload failed schema validation' };
        }
        return { ok: true, data: validated.data };
    } catch {
        return { ok: false, status: 502, error: 'External quota provider unavailable' };
    }
}

export interface ExternalQuotaRoutesOptions {
    tabs?: ExternalQuotaTabConfig[];
    fetchImpl?: typeof fetch;
}

export function externalQuotaRoutes(app: Fastify, opts: ExternalQuotaRoutesOptions = {}) {
    const getTabs = () => opts.tabs ?? parseExternalQuotaTabsEnv(process.env.YULOR_EXTERNAL_QUOTA_TABS);
    const fetchImpl = opts.fetchImpl ?? fetch;

    async function loadActiveRole(userId: string): Promise<'admin' | 'executive' | 'co_admin' | 'member' | null> {
        const account = await db.account.findUnique({
            where: { id: userId },
            select: { role: true, enabled: true },
        });
        if (!account || !account.enabled) return null;
        return account.role;
    }

    app.get('/v1/lmc/quota/external-tabs', {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        if ((request as any).runtimeScope) {
            return reply.send({ tabs: [] });
        }
        const tabs = getTabs();
        if (tabs.length === 0) {
            return reply.send({ tabs: [] });
        }
        const role = await loadActiveRole(request.userId);
        if (!role) {
            return reply.send({ tabs: [] });
        }
        const visible = tabs
            .filter((tab) => tab.roles.includes(role))
            .map((tab) => ({ id: tab.id, label: tab.label }));
        return reply.send({ tabs: visible });
    });

    app.get('/v1/lmc/quota/external-tabs/:tabId', {
        preHandler: app.authenticate,
        schema: {
            params: z.object({
                tabId: z.string().regex(/^[a-z0-9_-]{1,32}$/),
            }),
        },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        if ((request as any).runtimeScope) {
            return reply.code(403).send({ error: 'Forbidden' });
        }
        const role = await loadActiveRole(request.userId);
        if (!role) {
            return reply.code(403).send({ error: 'Forbidden' });
        }
        const tab = getTabs().find((item) => item.id === request.params.tabId && item.roles.includes(role));
        if (!tab) {
            return reply.code(404).send({ error: 'Not found' });
        }
        const result = await fetchExternalQuotaWidget(tab, request.headers.authorization, fetchImpl);
        if (!result.ok) {
            return reply.code(result.status).send({ error: result.error });
        }
        return reply.send({
            tab: { id: tab.id, label: tab.label },
            data: result.data,
        });
    });
}
