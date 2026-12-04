import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { marketplaceStore } from './store';
import {
    buildPromptSuggestions,
    optimizePrompt,
    PromptOptimizeInputSchema,
} from './promptHelper';
import {
    CustomItemInputSchema,
    CustomItemPatchSchema,
    LocalInventoryReportSchema,
    MarketplaceError,
    SAFE_ITEM_ID_RE,
    SubscriptionPatchSchema,
    WorkflowRenderInputSchema,
} from './types';

export interface MarketplaceRouteDeps {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string } | null>;
    loadAccount: (userId: string) => Promise<{ id: string; enabled: boolean } | null>;
}

const itemParamsSchema = z.object({ id: z.string().regex(SAFE_ITEM_ID_RE) }).strict();

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
    const res = schema.safeParse(value);
    if (!res.success) {
        throw new MarketplaceError(400, 'invalid_input', '输入参数格式无效');
    }
    return res.data;
}

function bearerToken(req: FastifyRequest): string {
    const header = req.headers.authorization;
    return header?.startsWith('Bearer ') ? header.slice(7) : '';
}

export function registerMarketplaceRoutes(app: FastifyInstance, deps: MarketplaceRouteDeps): void {
    app.register(async (scope) => {
        scope.removeContentTypeParser('application/json');
        scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
            const text = typeof body === 'string' ? body.trim() : '';
            if (!text) return done(null, undefined);
            try { done(null, JSON.parse(text)); }
            catch { done(new MarketplaceError(400, 'invalid_input', '输入参数格式无效')); }
        });

        scope.addHook('onRequest', async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            if (req.headers.origin && req.headers.origin !== deps.origin) {
                return reply.code(403).send({ error: '请求来源无效', code: 'invalid_origin' });
            }
        });

        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof MarketplaceError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            const statusCode = (error as { statusCode?: number } | null)?.statusCode;
            if (statusCode && statusCode >= 400 && statusCode < 500) {
                return reply.code(statusCode).send({ error: '输入无效', code: 'invalid_input' });
            }
            return reply.code(500).send({ error: '能力市场操作失败，请稍后重试', code: 'marketplace_error' });
        });

        const requireAuth = async (req: FastifyRequest, allowedKinds: readonly ('web' | 'device')[]) => {
            const verified = await deps.verifyToken(bearerToken(req));
            if (!verified) throw new MarketplaceError(401, 'auth_required', '请先登录 Yulor');
            if (!allowedKinds.includes(verified.kind as 'web' | 'device')) {
                throw new MarketplaceError(
                    403,
                    verified.kind === 'web' ? 'runtime_token_required' : 'web_required',
                    verified.kind === 'web'
                        ? '运行时密钥解析接口仅允许受信任 Agent 设备凭据调用'
                        : '登录身份不匹配',
                );
            }
            const account = await deps.loadAccount(verified.userId);
            if (!account || !account.enabled) {
                throw new MarketplaceError(401, 'account_unavailable', '账号已停用或登录已失效');
            }
            return { ...account, tokenKind: verified.kind };
        };

        // ── Personal Marketplace APIs (Zero plaintext secrets echoed back) ───

        scope.get('/v1/lmc/marketplace', async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            return marketplaceStore.getView(actor.id);
        });

        scope.put('/v1/lmc/marketplace/items/:id/subscription', { bodyLimit: 64 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const { id } = parse(itemParamsSchema, req.params);
            const patch = parse(SubscriptionPatchSchema, req.body ?? {});
            const item = marketplaceStore.updateSubscription(actor.id, id, patch);
            return { item };
        });

        scope.post('/v1/lmc/marketplace/custom', { bodyLimit: 128 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const input = parse(CustomItemInputSchema, req.body);
            const item = marketplaceStore.createPersonalItem(actor.id, input);
            return { item };
        });

        scope.patch('/v1/lmc/marketplace/custom/:id', { bodyLimit: 128 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const { id } = parse(itemParamsSchema, req.params);
            const patch = parse(CustomItemPatchSchema, req.body ?? {});
            const item = marketplaceStore.updatePersonalItem(actor.id, id, patch);
            return { item };
        });

        scope.delete('/v1/lmc/marketplace/custom/:id', async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const { id } = parse(itemParamsSchema, req.params);
            marketplaceStore.deletePersonalItem(actor.id, id);
            return { success: true };
        });

        scope.post('/v1/lmc/marketplace/workflows/:id/render', { bodyLimit: 32 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const { id } = parse(itemParamsSchema, req.params);
            const body = parse(WorkflowRenderInputSchema, req.body ?? {});
            return marketplaceStore.renderWorkflow(actor.id, id, body.inputs);
        });

        // ── Prompt Suggestions & Prompt Optimizer ────────────────────────────

        scope.get('/v1/lmc/marketplace/prompt-suggestions', async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const view = marketplaceStore.getView(actor.id);
            const enabledMcpNames = view.items
                .filter((i) => i.kind === 'mcp' && i.enabled && i.mcp?.serverName)
                .map((i) => i.mcp!.serverName);
            const activeWorkflows = view.items
                .filter((i) => i.kind === 'workflow' && i.enabled && i.workflow)
                .map((i) => ({
                    id: i.id,
                    name: i.name,
                    nameEn: i.nameEn,
                    description: i.description,
                    descriptionEn: i.descriptionEn,
                    slashCommand: i.workflow!.slashCommand,
                    content: i.workflow!.content,
                }));
            return {
                suggestions: buildPromptSuggestions({ enabledMcpNames, activeWorkflows }),
            };
        });

        scope.post('/v1/lmc/marketplace/prompt-optimize', { bodyLimit: 32 * 1024 }, async (req) => {
            await requireAuth(req, ['web', 'device']);
            const input = parse(PromptOptimizeInputSchema, req.body);
            return optimizePrompt(input);
        });

        // ── Trusted Agent Runtime Endpoints (Device token only; rejects web) ─

        scope.get('/v1/lmc/marketplace/runtime', async (req) => {
            const actor = await requireAuth(req, ['device']);
            return marketplaceStore.resolveRuntimeBundle(actor.id);
        });

        scope.put('/v1/lmc/marketplace/runtime/local-inventory', { bodyLimit: 2 * 1024 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['device']);
            const report = parse(LocalInventoryReportSchema, req.body ?? {});
            return marketplaceStore.reportLocalInventory(actor.id, report);
        });
    });
}
