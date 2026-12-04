import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { Server } from 'socket.io';
import { z } from 'zod';
import { db } from '@/storage/db';
import { lmcAuth } from './auth';

export class PersonalLanSshError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        message: string,
    ) {
        super(message);
    }
}

/**
 * AES-256-GCM dataKey wire format shared by the browser and native lmc-cli Agents
 * (matches `encryptWithDataKey` / `decryptWithDataKey` in `lmc-cli/src/api/encryption.ts`).
 */
export function encryptPersonalRpcJson(key: Uint8Array, value: unknown): string {
    const nonce = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    const plaintext = Buffer.from(JSON.stringify(value));
    try {
        return Buffer.concat([
            Buffer.from([0]),
            nonce,
            cipher.update(plaintext),
            cipher.final(),
            cipher.getAuthTag(),
        ]).toString('base64');
    } finally {
        plaintext.fill(0);
    }
}

export function decryptPersonalRpcJson(key: Uint8Array, value: string): unknown {
    const bytes = Buffer.from(value, 'base64');
    if (bytes.length < 30 || bytes[0] !== 0) {
        throw new Error('Invalid encrypted RPC payload');
    }
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(1, 13));
    decipher.setAuthTag(bytes.subarray(-16));
    const plaintext = Buffer.concat([
        decipher.update(bytes.subarray(13, -16)),
        decipher.final(),
    ]);
    try {
        return JSON.parse(plaintext.toString('utf8'));
    } finally {
        plaintext.fill(0);
    }
}

export interface PersonalMachineSocket {
    timeout(ms: number): {
        emitWithAck(event: 'rpc-request', payload: { method: string; params: string }): Promise<unknown>;
    };
}

let ioServer: Server | undefined;

export function initPersonalLanSsh(server: Server): void {
    ioServer = server;
}

async function defaultFindMachineSocket(ownerId: string, machineId: string): Promise<PersonalMachineSocket> {
    const method = `${machineId}:personal-ssh`;
    const sockets = ioServer
        ? await ioServer.in(`rpc:${ownerId}:${method}`).timeout(3000).fetchSockets()
        : [];
    const targets = sockets.filter(
        (socket) =>
            socket.data.userId === ownerId
            && socket.data.machineId === machineId
            && socket.data.clientType === 'machine-scoped'
            && socket.data.authKind === 'device',
    );
    if (targets.length === 0) {
        throw new PersonalLanSshError(
            409,
            'agent_upgrade_required',
            '设备未在线或 Agent 版本过旧，暂不支持局域网免密 SSH 向导',
        );
    }
    return targets[0] as unknown as PersonalMachineSocket;
}

export interface PersonalLanSshRouteDeps {
    origin: string;
    verifyToken?: (token: string) => Promise<{ userId: string; kind: string } | null>;
    findAccount?: (userId: string) => Promise<{ id: string; username: string | null; enabled: boolean } | null>;
    findMachine?: (machineId: string) => Promise<{ id: string; accountId: string; dataEncryptionKey: Uint8Array | null } | null>;
    withMachineKey?: <T>(
        accountId: string,
        ownerKey: Uint8Array,
        work: (key: Uint8Array) => Promise<T> | T,
    ) => Promise<T>;
    findMachineSocket?: (ownerId: string, machineId: string) => Promise<PersonalMachineSocket>;
}

const idSchema = z.object({ id: z.string().regex(/^[\w-]{1,191}$/) }).strict();
const aliasParamsSchema = z.object({
    id: z.string().regex(/^[\w-]{1,191}$/),
    alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/),
}).strict();
const sshTestBodySchema = z.object({
    alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/),
    host: z.string().trim().min(1).max(253),
    port: z.number().int().min(1).max(65535).optional(),
    username: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,63}$/),
    os: z.enum(['windows', 'macos', 'linux']).optional(),
}).strict();

export function registerPersonalLanSshRoutes(app: FastifyInstance, deps: PersonalLanSshRouteDeps): void {
    const verifyToken = deps.verifyToken ?? ((token: string) => lmcAuth.verifyToken(token));
    const findAccount = deps.findAccount ?? ((userId: string) =>
        db.account.findUnique({ where: { id: userId }, select: { id: true, username: true, enabled: true } }));
    const findMachine = deps.findMachine ?? ((machineId: string) =>
        db.machine.findUnique({ where: { id: machineId }, select: { id: true, accountId: true, dataEncryptionKey: true } }));
    const withMachineKey = deps.withMachineKey ?? (<T>(accountId: string, ownerKey: Uint8Array, work: (key: Uint8Array) => Promise<T> | T) =>
        db.$transaction((tx) => lmcAuth.withResourceKey(tx, { accountId, ownerKey, keyMode: 'sealed' }, work)));
    const findMachineSocket = deps.findMachineSocket ?? defaultFindMachineSocket;

    app.register(async (scope) => {
        scope.addHook('onRequest', async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            if (req.headers.origin && req.headers.origin !== deps.origin) {
                return reply.code(403).send({ error: '请求来源无效', code: 'invalid_origin' });
            }
        });

        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof PersonalLanSshError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            if (error instanceof z.ZodError) {
                return reply.code(400).send({ error: '输入无效', code: 'invalid_input' });
            }
            return reply.code(500).send({ error: '设备操作未完成，请稍后重试', code: 'device_error' });
        });

        const requireIdentity = async (
            header: string | undefined,
            allowedKinds: readonly ('web' | 'device')[],
        ) => {
            const token = header?.startsWith('Bearer ') ? header.slice(7) : '';
            const verified = await verifyToken(token);
            if (!verified || !allowedKinds.includes(verified.kind as 'web' | 'device')) {
                throw new PersonalLanSshError(
                    401,
                    allowedKinds.length === 1 && allowedKinds[0] === 'web' ? 'web_required' : 'identity_required',
                    '登录身份不匹配',
                );
            }
            const account = await findAccount(verified.userId);
            if (!account || !account.enabled) {
                throw new PersonalLanSshError(401, 'account_unavailable', '账号已停用或不存在');
            }
            return { ...verified, account };
        };

        async function callPersonalSshRpc(
            ownerId: string,
            machineId: string,
            payload: Record<string, unknown>,
            timeoutMs = 15_000,
        ): Promise<Record<string, unknown>> {
            const machine = await findMachine(machineId);
            if (!machine || machine.accountId !== ownerId) {
                throw new PersonalLanSshError(403, 'device_forbidden', '设备不存在或不属于当前账号');
            }
            if (!machine.dataEncryptionKey) {
                throw new PersonalLanSshError(409, 'legacy_machine', '设备密钥版本较旧，请升级并重新连接');
            }
            const target = await findMachineSocket(ownerId, machineId);
            const params = await withMachineKey(
                ownerId,
                machine.dataEncryptionKey,
                (key) => encryptPersonalRpcJson(key, payload),
            );
            let raw: unknown;
            try {
                raw = await target
                    .timeout(timeoutMs)
                    .emitWithAck('rpc-request', { method: `${machineId}:personal-ssh`, params });
            } catch {
                throw new PersonalLanSshError(504, 'ssh_rpc_timeout', '宿主机响应超时，请确认宿主机在线且网络正常');
            }
            if (typeof raw !== 'string') {
                throw new PersonalLanSshError(
                    409,
                    'agent_upgrade_required',
                    '该宿主机 Agent 版本较旧，暂不支持局域网免密 SSH 向导，请先升级宿主机 Agent',
                );
            }
            const response = await withMachineKey(
                ownerId,
                machine.dataEncryptionKey,
                (key) => decryptPersonalRpcJson(key, raw),
            ) as Record<string, unknown> | null;
            if (!response || typeof response !== 'object' || Array.isArray(response)) {
                throw new PersonalLanSshError(502, 'ssh_rpc_invalid', '宿主机返回了无效的 SSH 状态响应');
            }
            if (typeof response.error === 'string' && !('ok' in response)) {
                const msg = response.error.includes('not found') || response.error.includes('Unsupported')
                    ? '该宿主机 Agent 版本较旧，暂不支持局域网免密 SSH 向导，请先升级宿主机 Agent'
                    : response.error;
                throw new PersonalLanSshError(409, 'ssh_rpc_error', msg);
            }
            return response;
        }

        scope.get('/v1/lmc/accounts/me', async (req) => {
            const actor = await requireIdentity(req.headers.authorization, ['web']);
            return {
                account: {
                    id: actor.account.id,
                    username: actor.account.username ?? null,
                    role: 'admin' as const,
                    enabled: true,
                },
                capabilities: {
                    version: 3,
                    edition: 'personal' as const,
                    fileSharing: false,
                    sessionSharing: false,
                    sharedExecution: false,
                    deviceSharing: false,
                    modelIdentity: 'device' as const,
                },
            };
        });

        scope.get('/v1/lmc/machines/:id/ssh', async (req) => {
            const actor = await requireIdentity(req.headers.authorization, ['web', 'device']);
            const { id: machineId } = idSchema.parse(req.params);
            return callPersonalSshRpc(actor.userId, machineId, { action: 'status' }, 15_000);
        });

        scope.post('/v1/lmc/machines/:id/ssh/test', { bodyLimit: 4096 }, async (req) => {
            const actor = await requireIdentity(req.headers.authorization, ['web', 'device']);
            const { id: machineId } = idSchema.parse(req.params);
            const input = sshTestBodySchema.parse(req.body);
            return callPersonalSshRpc(actor.userId, machineId, { action: 'test-and-save', ...input }, 25_000);
        });

        scope.delete('/v1/lmc/machines/:id/ssh/:alias', async (req) => {
            const actor = await requireIdentity(req.headers.authorization, ['web', 'device']);
            const { id: machineId, alias } = aliasParamsSchema.parse(req.params);
            return callPersonalSshRpc(actor.userId, machineId, { action: 'remove', alias }, 15_000);
        });
    });
}
