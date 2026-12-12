import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AccessError } from './policy';
import {
    isValidClashControllerUrl,
    isValidTrafficNoProxy,
    isValidTrafficProxyUrl,
    sanitizeTrafficEgressForAdmin,
    sanitizeTrafficEgressForViewer,
    TrafficEgressModeSchema,
    trafficEgressStore,
    type MachineTrafficEgressBinding,
    type StoredTrafficEgressProfile,
    type TrafficEgressApplyStatus,
} from './trafficEgress';

export interface TrafficEgressActorAccount {
    id: string;
    role: string;
    enabled: boolean;
}

export interface TrafficEgressMachineRecord {
    id: string;
    accountId: string;
}

export interface TrafficEgressRoutesDeps {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string } | null>;
    loadAccount: (userId: string) => Promise<TrafficEgressActorAccount | null>;
    listAccessibleMachineIds: (userId: string) => Promise<Set<string>>;
    findMachine: (machineId: string) => Promise<TrafficEgressMachineRecord | null>;
    callMachineHostNetworkRpc: (
        actorUserId: string,
        machineId: string,
        payload: Record<string, unknown>,
        timeoutMs?: number,
    ) => Promise<Record<string, unknown>>;
    onAudit?: (actorId: string, action: string, detail?: Record<string, unknown>) => Promise<void>;
}

const idParamSchema = z.object({
    id: z.string().regex(/^[\w-]{1,191}$/, '无效的 ID'),
});

const egressProfileBodySchema = z
    .object({
        name: z.string().trim().min(1, '请填写出口名称').max(48, '出口名称最多 48 个字符'),
        note: z.string().trim().max(120, '备注最多 120 个字符').optional(),
        mode: TrafficEgressModeSchema.default('label'),
        proxyUrl: z
            .string()
            .max(512)
            .transform((v) => v.trim())
            .refine((v) => v === '' || isValidTrafficProxyUrl(v), '无效的代理地址（仅支持 http/https/socks5/socks5h）')
            .optional(),
        noProxy: z
            .string()
            .max(512)
            .transform((v) => v.trim().replace(/\s*,\s*/g, ','))
            .refine((v) => v === '' || isValidTrafficNoProxy(v), 'NO_PROXY 包含非法字符')
            .optional(),
        clashApiUrl: z
            .string()
            .max(256)
            .transform((v) => v.trim())
            .refine(
                (v) => v === '' || isValidClashControllerUrl(v),
                'Clash 控制接口仅允许本机回环或局域网地址（http/https）',
            )
            .optional(),
        clashGroup: z.string().trim().max(120, '策略组名称过长').optional(),
        clashNode: z.string().trim().max(160, '节点名称过长').optional(),
        clashSecret: z
            .string()
            .max(256)
            .transform((v) => v.trim())
            .refine((v) => !/[\r\n\0]/.test(v), 'Clash 密钥包含非法字符')
            .optional(),
        clearClashSecret: z.boolean().optional(),
    })
    .strict()
    .superRefine((data, ctx) => {
        if (data.mode === 'proxy' && !data.proxyUrl) {
            ctx.addIssue({
                code: z.ZodIssueCode.custom,
                path: ['proxyUrl'],
                message: '代理地址模式必须填写代理地址（如 http://127.0.0.1:7890）',
            });
        }
        if (data.mode === 'clash') {
            if (!data.clashApiUrl) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['clashApiUrl'],
                    message: 'Clash 模式必须填写控制接口地址（如 http://127.0.0.1:9090）',
                });
            }
            if (!data.clashGroup) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['clashGroup'],
                    message: 'Clash 模式必须填写策略组名称',
                });
            }
            if (!data.clashNode) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: ['clashNode'],
                    message: 'Clash 模式必须填写目标节点名称',
                });
            }
        }
    });

const bindMachineBodySchema = z
    .object({
        egressId: z.string().regex(/^[\w-]{1,64}$/, '无效的流量出口 ID').nullable(),
        applyNow: z.boolean().optional().default(true),
    })
    .strict();

function extractBearerToken(authorization: unknown): string {
    if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) {
        throw new AccessError(401, 'unauthorized', '请先登录');
    }
    const token = authorization.slice(7).trim();
    if (!token) {
        throw new AccessError(401, 'unauthorized', '请先登录');
    }
    return token;
}

function sanitizeRpcDetail(raw: unknown, secret?: string): string {
    const text = typeof raw === 'string' ? raw : '';
    const firstLine = text.split(/\r?\n/, 1)[0]?.trim() ?? '';
    const redacted = secret && secret.length >= 3 ? firstLine.split(secret).join('***') : firstLine;
    return redacted.slice(0, 220);
}

async function applyEgressToHost(
    deps: TrafficEgressRoutesDeps,
    actorId: string,
    machineId: string,
    profile: StoredTrafficEgressProfile | null,
    previousProfile: StoredTrafficEgressProfile | null,
): Promise<{
    status: TrafficEgressApplyStatus;
    appliedAt?: string;
    detail: string;
}> {
    if (!profile) {
        // Unbinding: only clear host proxy if previously bound to an egress that set proxyUrl.
        if (!previousProfile || !previousProfile.proxyUrl) {
            return { status: 'label_only', detail: '已解除绑定' };
        }
        try {
            await deps.callMachineHostNetworkRpc(
                actorId,
                machineId,
                { action: 'apply-egress', mode: 'clear-proxy' },
                15_000,
            );
            return {
                status: 'applied',
                appliedAt: new Date().toISOString(),
                detail: '已解除绑定并清理出口托管代理',
            };
        } catch (error) {
            if (error instanceof AccessError && error.code === 'machine_offline') {
                return { status: 'pending_offline', detail: '已解除绑定；设备离线，代理将在下次重配或手动下发后清理' };
            }
            return {
                status: 'failed',
                detail: sanitizeRpcDetail(error instanceof Error ? error.message : '宿主机代理清理失败'),
            };
        }
    }

    if (profile.mode === 'label') {
        if (previousProfile?.proxyUrl) {
            try {
                await deps.callMachineHostNetworkRpc(
                    actorId,
                    machineId,
                    { action: 'apply-egress', mode: 'clear-proxy' },
                    15_000,
                );
            } catch {
                // Best-effort cleanup when switching from proxy-backed egress to label-only egress.
            }
        }
        return {
            status: 'label_only',
            detail: `仅标记归属：${profile.name}`,
        };
    }

    const rpcPayload: Record<string, unknown> = {
        action: 'apply-egress',
        mode: profile.mode,
        egressName: profile.name,
        ...(profile.proxyUrl ? { proxyUrl: profile.proxyUrl } : {}),
        ...(profile.noProxy ? { noProxy: profile.noProxy } : {}),
        ...(profile.mode === 'clash'
            ? {
                  clashApiUrl: profile.clashApiUrl,
                  clashGroup: profile.clashGroup,
                  clashNode: profile.clashNode,
                  ...(profile.clashSecret ? { clashSecret: profile.clashSecret } : {}),
              }
            : {}),
    };

    try {
        const res = await deps.callMachineHostNetworkRpc(actorId, machineId, rpcPayload, 20_000);
        const detail = sanitizeRpcDetail(
            typeof res.detail === 'string' && res.detail.trim()
                ? res.detail
                : profile.mode === 'clash'
                    ? `Clash ${profile.clashGroup} → ${profile.clashNode}`
                    : `代理已生效：${profile.proxyUrl}`,
            profile.clashSecret,
        );
        return {
            status: 'applied',
            appliedAt: new Date().toISOString(),
            detail,
        };
    } catch (error) {
        if (error instanceof AccessError && error.code === 'machine_offline') {
            return {
                status: 'pending_offline',
                detail: '绑定已保存；宿主机当前离线，上线后点击「重新下发」即可切换出口',
            };
        }
        if (error instanceof AccessError && error.code === 'agent_upgrade_required') {
            return {
                status: 'failed',
                detail: '绑定已保存；该机 Agent 版本较旧，需升级至 1.2.249+ 后支持自动下发流量出口',
            };
        }
        return {
            status: 'failed',
            detail: sanitizeRpcDetail(
                error instanceof Error ? error.message : '下发流量出口失败',
                profile.clashSecret,
            ) || '下发流量出口失败',
        };
    }
}

export function registerTrafficEgressRoutes(app: FastifyInstance, deps: TrafficEgressRoutesDeps): void {
    void app.register(async (scope) => {
        scope.setErrorHandler((err, _req, reply) => {
            if (err instanceof AccessError) {
                return reply.code(err.status).send({ error: err.message, code: err.code });
            }
            if (err instanceof z.ZodError) {
                return reply.code(400).send({
                    error: err.issues[0]?.message || '参数无效',
                    code: 'invalid_request',
                });
            }
            throw err;
        });

        const requireAuth = async (
        req: { headers: Record<string, unknown> },
        allowedKinds: readonly string[],
    ): Promise<{ actor: { userId: string; kind: string }; account: TrafficEgressActorAccount }> => {
        const token = extractBearerToken(req.headers.authorization);
        const actor = await deps.verifyToken(token);
        if (!actor || !allowedKinds.includes(actor.kind)) {
            throw new AccessError(401, 'unauthorized', '登录状态已失效，请重新登录');
        }
        const account = await deps.loadAccount(actor.userId);
        if (!account || !account.enabled) {
            throw new AccessError(403, 'account_disabled', '当前账号已停用');
        }
        return { actor, account };
    };

    const requireAdmin = async (
        req: { headers: Record<string, unknown> },
    ): Promise<{ actor: { userId: string; kind: string }; account: TrafficEgressActorAccount }> => {
        const res = await requireAuth(req, ['web', 'device']);
        if (res.account.role !== 'admin') {
            throw new AccessError(403, 'traffic_egress_admin_only', '仅管理员可管理自定义流量出口');
        }
        return res;
    };

    const assertOrigin = (req: { headers: Record<string, unknown> }): void => {
        if (typeof req.headers.origin === 'string' && req.headers.origin && req.headers.origin !== deps.origin) {
            throw new AccessError(403, 'invalid_origin', '请求来源无效');
        }
    };

    scope.get('/v1/lmc/traffic-egresses', async (req) => {
        const { actor, account } = await requireAuth(req, ['web', 'device', 'session']);
        const isAdmin = account.role === 'admin';
        const accessibleIds = await deps.listAccessibleMachineIds(actor.userId);
        const allEgresses = trafficEgressStore.listEgresses();
        const allBindings = trafficEgressStore.getAllBindings();

        const visibleBindings: Record<string, MachineTrafficEgressBinding> = {};
        const referencedEgressIds = new Set<string>();
        for (const [machineId, binding] of Object.entries(allBindings)) {
            if (!isAdmin && !accessibleIds.has(machineId)) continue;
            visibleBindings[machineId] = binding;
            referencedEgressIds.add(binding.egressId);
        }

        const egresses = isAdmin
            ? allEgresses.map(sanitizeTrafficEgressForAdmin)
            : allEgresses
                  .filter((eg) => referencedEgressIds.has(eg.id))
                  .map(sanitizeTrafficEgressForViewer);

        return {
            egresses,
            bindings: visibleBindings,
        };
    });

    scope.post('/v1/lmc/traffic-egresses', { bodyLimit: 16 * 1024 }, async (req, reply) => {
        assertOrigin(req);
        const { actor } = await requireAdmin(req);
        const parsed = egressProfileBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            throw new AccessError(400, 'invalid_traffic_egress', parsed.error.issues[0]?.message || '参数无效');
        }
        const data = parsed.data;
        let created: StoredTrafficEgressProfile;
        try {
            created = trafficEgressStore.createEgress(
                {
                    name: data.name,
                    note: data.note,
                    mode: data.mode,
                    proxyUrl: data.mode === 'label' ? undefined : data.proxyUrl || undefined,
                    noProxy: data.mode === 'label' ? undefined : data.noProxy || undefined,
                    clashApiUrl: data.mode === 'clash' ? data.clashApiUrl || undefined : undefined,
                    clashGroup: data.mode === 'clash' ? data.clashGroup || undefined : undefined,
                    clashNode: data.mode === 'clash' ? data.clashNode || undefined : undefined,
                    clashSecret: data.mode === 'clash' ? data.clashSecret || undefined : undefined,
                },
                actor.userId,
            );
        } catch (error) {
            throw new AccessError(400, 'traffic_egress_limit', error instanceof Error ? error.message : '无法创建流量出口');
        }
        await deps.onAudit?.(actor.userId, 'traffic_egress.create', {
            egressId: created.id,
            name: created.name,
            mode: created.mode,
        });
        return reply.code(201).send({ egress: sanitizeTrafficEgressForAdmin(created) });
    });

    scope.put('/v1/lmc/traffic-egresses/:id', { bodyLimit: 16 * 1024 }, async (req) => {
        assertOrigin(req);
        const { actor } = await requireAdmin(req);
        const { id } = idParamSchema.parse(req.params);
        const parsed = egressProfileBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            throw new AccessError(400, 'invalid_traffic_egress', parsed.error.issues[0]?.message || '参数无效');
        }
        const data = parsed.data;
        const updated = trafficEgressStore.updateEgress(
            id,
            {
                name: data.name,
                note: data.note,
                mode: data.mode,
                proxyUrl: data.mode === 'label' ? undefined : data.proxyUrl || undefined,
                noProxy: data.mode === 'label' ? undefined : data.noProxy || undefined,
                clashApiUrl: data.mode === 'clash' ? data.clashApiUrl || undefined : undefined,
                clashGroup: data.mode === 'clash' ? data.clashGroup || undefined : undefined,
                clashNode: data.mode === 'clash' ? data.clashNode || undefined : undefined,
                clashSecret: data.mode === 'clash' ? data.clashSecret : undefined,
                clearClashSecret: data.clearClashSecret,
            },
            actor.userId,
        );
        if (!updated) {
            throw new AccessError(404, 'traffic_egress_not_found', '找不到该流量出口');
        }
        await deps.onAudit?.(actor.userId, 'traffic_egress.update', {
            egressId: updated.id,
            name: updated.name,
            mode: updated.mode,
        });
        return { egress: sanitizeTrafficEgressForAdmin(updated) };
    });

    scope.delete('/v1/lmc/traffic-egresses/:id', async (req) => {
        assertOrigin(req);
        const { actor } = await requireAdmin(req);
        const { id } = idParamSchema.parse(req.params);
        const result = trafficEgressStore.deleteEgress(id);
        if (!result.deleted) {
            throw new AccessError(404, 'traffic_egress_not_found', '找不到该流量出口');
        }
        await deps.onAudit?.(actor.userId, 'traffic_egress.delete', {
            egressId: id,
            unboundMachineIds: result.unboundMachineIds,
        });
        return { deleted: true, id, unboundMachineIds: result.unboundMachineIds };
    });

    scope.put('/v1/lmc/machines/:id/traffic-egress', { bodyLimit: 4 * 1024 }, async (req) => {
        assertOrigin(req);
        const { actor, account } = await requireAuth(req, ['web', 'device']);
        const { id: machineId } = idParamSchema.parse(req.params);
        const parsed = bindMachineBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            throw new AccessError(400, 'invalid_traffic_egress_binding', parsed.error.issues[0]?.message || '参数无效');
        }

        const machine = await deps.findMachine(machineId);
        if (!machine) {
            throw new AccessError(404, 'machine_not_found', '设备不存在');
        }
        if (machine.accountId !== actor.userId && account.role !== 'admin') {
            throw new AccessError(403, 'machine_egress_forbidden', '仅设备拥有者或管理员可设置设备流量出口');
        }

        const previousBinding = trafficEgressStore.getBinding(machineId);
        const previousProfile = previousBinding ? trafficEgressStore.getEgress(previousBinding.egressId) : null;

        if (parsed.data.egressId === null) {
            trafficEgressStore.deleteBinding(machineId);
            const applyResult = parsed.data.applyNow
                ? await applyEgressToHost(deps, actor.userId, machineId, null, previousProfile)
                : { status: 'label_only' as const, detail: '已解除绑定' };
            await deps.onAudit?.(actor.userId, 'machine.traffic_egress.unbind', {
                machineId,
                previousEgressId: previousBinding?.egressId ?? null,
                applyStatus: applyResult.status,
            });
            return {
                machineId,
                binding: null,
                applyResult,
            };
        }

        const targetProfile = trafficEgressStore.getEgress(parsed.data.egressId);
        if (!targetProfile) {
            throw new AccessError(404, 'traffic_egress_not_found', '所选流量出口不存在');
        }

        const applyResult = parsed.data.applyNow
            ? await applyEgressToHost(deps, actor.userId, machineId, targetProfile, previousProfile)
            : {
                  status: (targetProfile.mode === 'label' ? 'label_only' : 'pending_offline') as TrafficEgressApplyStatus,
                  detail: targetProfile.mode === 'label' ? `仅标记归属：${targetProfile.name}` : '仅保存绑定，未立即下发至宿主机',
              };

        const binding = trafficEgressStore.setBinding(machineId, targetProfile.id, {
            updatedBy: actor.userId,
            lastAppliedAt: applyResult.appliedAt,
            lastApplyStatus: applyResult.status,
            lastApplyDetail: applyResult.detail,
        });

        await deps.onAudit?.(actor.userId, 'machine.traffic_egress.bind', {
            machineId,
            egressId: targetProfile.id,
            egressName: targetProfile.name,
            mode: targetProfile.mode,
            applyStatus: applyResult.status,
        });

        return {
            machineId,
            binding,
            egress: account.role === 'admin'
                ? sanitizeTrafficEgressForAdmin(targetProfile)
                : sanitizeTrafficEgressForViewer(targetProfile),
            applyResult,
        };
    });
    });
}
