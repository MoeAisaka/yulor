import { createHash, randomBytes } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { createInFlightAdmission } from '@/app/api/bodyLimits';
import { isPendingApprovalBlocked, parseBearerAuthorization, PENDING_APPROVAL_CODE, PENDING_APPROVAL_MESSAGE } from './pendingApproval';
import { AccessError } from './policy';

const MAX_BUNDLE_BYTES = 1024 * 1024 * 1024; // 1 GiB compressed & encrypted cap
const MAX_TOTAL_DISK_BYTES = 4 * 1024 * 1024 * 1024; // 4 GiB global ephemeral staging cap
const BUNDLE_TTL_MS = 10 * 60_000; // 10 minutes ephemeral TTL
const MAX_BUNDLES_PER_ACCOUNT = 8;
const MAX_CONCURRENT_BUNDLE_UPLOADS = 4;

interface StoredBundleEntry {
    id: string;
    accountId: string;
    filePath: string;
    size: number;
    sha256: string;
    createdAt: number;
    expiresAt: number;
    downloading: boolean;
}

export interface MigrationBundleRoutesDeps {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string } | null>;
    loadAccount: (userId: string) => Promise<{ id: string; role: string; enabled: boolean } | null>;
    bundleDir?: string;
    maxBytes?: number;
    ttlMs?: number;
}

const bundleIdParamSchema = z.object({
    id: z.string().regex(/^mb_[a-f0-9]{24}$/, '无效的迁移包 ID'),
});

function extractBearerToken(authorization: unknown): string {
    const parsed = parseBearerAuthorization(authorization);
    if (!parsed.isBearer || !parsed.token) {
        throw new AccessError(401, 'unauthorized', '请先登录');
    }
    return parsed.token;
}

function safeUnlink(filePath: string): void {
    try {
        if (existsSync(filePath)) unlinkSync(filePath);
    } catch {
        // Best-effort cleanup
    }
}

/**
 * Ephemeral end-to-end-encrypted staging endpoint for lossless cross-machine
 * native session migration (Antigravity .db / Claude .jsonl / Codex rollout).
 *
 * Security & resource invariants:
 * - Server only ever receives opaque AES-256-GCM ciphertext (`application/octet-stream`).
 * - Streams directly to temp disk (zero RAM buffering), capped at 1 GiB.
 * - Strictly same-account isolation, one-time-read auto-delete, 10-minute TTL.
 */
export function registerMigrationBundleRoutes(app: FastifyInstance, deps: MigrationBundleRoutesDeps): void {
    const bundleDir = deps.bundleDir ?? join(tmpdir(), 'yulor-migration-bundles');
    const maxBytes = deps.maxBytes ?? MAX_BUNDLE_BYTES;
    const ttlMs = deps.ttlMs ?? BUNDLE_TTL_MS;
    const entries = new Map<string, StoredBundleEntry>();

    mkdirSync(bundleDir, { recursive: true, mode: 0o700 });
    // Purge any stale files left behind from a prior server process.
    try {
        for (const name of readdirSync(bundleDir)) {
            if (name.startsWith('mb_') && name.endsWith('.enc')) {
                safeUnlink(join(bundleDir, name));
            }
        }
    } catch {
        // Ignore startup cleanup errors.
    }

    const purgeExpired = () => {
        const now = Date.now();
        for (const [id, entry] of entries.entries()) {
            if (!entry.downloading && entry.expiresAt <= now) {
                entries.delete(id);
                safeUnlink(entry.filePath);
            }
        }
    };

    const cleanupTimer = setInterval(purgeExpired, 60_000);
    cleanupTimer.unref?.();
    app.addHook('onClose', async () => {
        clearInterval(cleanupTimer);
        for (const entry of entries.values()) {
            safeUnlink(entry.filePath);
        }
        entries.clear();
    });

    void app.register(async (scope) => {
        scope.setErrorHandler((err, _req, reply) => {
            if (err instanceof AccessError) {
                return reply.code(err.status).send({ error: err.message, code: err.code });
            }
            if (err instanceof z.ZodError) {
                return reply.code(400).send({ error: err.issues[0]?.message || '参数无效', code: 'invalid_request' });
            }
            throw err;
        });

        // Stream raw octet-stream directly to disk without buffering in memory.
        if (scope.hasContentTypeParser('application/octet-stream')) {
            scope.removeContentTypeParser('application/octet-stream');
        }
        scope.addContentTypeParser('application/octet-stream', (_req, payload, done) => {
            done(null, payload);
        });

        const requireAccount = async (req: { headers: Record<string, unknown> }) => {
            const token = extractBearerToken(req.headers.authorization);
            const actor = await deps.verifyToken(token);
            if (!actor || (actor.kind !== 'device' && actor.kind !== 'web')) {
                throw new AccessError(401, 'unauthorized', '登录状态已失效，请重新登录');
            }
            const account = await deps.loadAccount(actor.userId);
            if (!account || !account.enabled) {
                throw new AccessError(403, 'account_disabled', '当前账号已停用');
            }
            if (account.role !== 'admin' && await isPendingApprovalBlocked(account.id, async () => account.role)) {
                throw new AccessError(403, PENDING_APPROVAL_CODE, PENDING_APPROVAL_MESSAGE);
            }
            return { actor, account };
        };

        const uploadAdmission = createInFlightAdmission(MAX_CONCURRENT_BUNDLE_UPLOADS);
        const inFlightByAccount = new Map<string, number>();
        const totalStoredBytes = () => {
            let sum = 0;
            for (const entry of entries.values()) sum += entry.size;
            return sum;
        };
        const uploadAdmissions = new WeakMap<
            object,
            { actor: Awaited<ReturnType<typeof requireAccount>>['actor']; release: () => void }
        >();

        scope.post('/v1/lmc/migration-bundles', {
            bodyLimit: maxBytes,
            onRequest: async (req, reply) => {
                // Enforce origin, Content-Type, declared size, auth, and bounded concurrency BEFORE
                // Fastify invokes any content-type parser (preventing unauthenticated 1 GiB JSON OOM).
                if (typeof req.headers.origin === 'string' && req.headers.origin && req.headers.origin !== deps.origin) {
                    throw new AccessError(403, 'invalid_origin', '请求来源无效');
                }
                const rawCt = typeof req.headers['content-type'] === 'string' ? req.headers['content-type'].split(';', 1)[0].trim().toLowerCase() : '';
                if (rawCt !== 'application/octet-stream') {
                    throw new AccessError(415, 'unsupported_media_type', '迁移包仅支持 application/octet-stream 密文流');
                }
                const declared = req.headers['content-length'];
                if (typeof declared === 'string' && /^\d+$/.test(declared) && Number(declared) > maxBytes) {
                    throw new AccessError(413, 'migration_bundle_too_large', '迁移包超过大小上限（1 GiB）');
                }
                const { actor } = await requireAccount(req);
                purgeExpired();

                let activeForAccount = inFlightByAccount.get(actor.userId) ?? 0;
                for (const entry of entries.values()) {
                    if (entry.accountId === actor.userId) activeForAccount += 1;
                }
                if (activeForAccount >= MAX_BUNDLES_PER_ACCOUNT) {
                    throw new AccessError(429, 'migration_bundle_limit', '当前账号并发迁移任务过多，请稍后再试');
                }
                const declaredBytes = typeof declared === 'string' && /^\d+$/.test(declared) ? Number(declared) : 0;
                if (totalStoredBytes() + declaredBytes > MAX_TOTAL_DISK_BYTES) {
                    throw new AccessError(507, 'migration_storage_full', '临时迁移暂存空间已满，请稍后再试');
                }
                const slot = uploadAdmission.acquire(req, reply);
                if (!slot.ok) {
                    throw slot.reason === 'closed'
                        ? new AccessError(400, 'client_closed', '连接已断开')
                        : new AccessError(503, 'migration_busy', '当前迁移暂存服务繁忙，请稍后重试');
                }
                inFlightByAccount.set(actor.userId, (inFlightByAccount.get(actor.userId) ?? 0) + 1);
                let accountReleased = false;
                const releaseAll = () => {
                    if (!accountReleased) {
                        accountReleased = true;
                        const cur = inFlightByAccount.get(actor.userId) ?? 1;
                        if (cur <= 1) inFlightByAccount.delete(actor.userId);
                        else inFlightByAccount.set(actor.userId, cur - 1);
                    }
                    slot.release();
                };
                reply.raw.once('close', releaseAll);
                reply.raw.once('finish', releaseAll);
                req.raw.once('aborted', releaseAll);
                uploadAdmissions.set(req, { actor, release: releaseAll });
            },
        }, async (req, reply) => {
            const admitted = uploadAdmissions.get(req);
            try {
                if (typeof req.headers.origin === 'string' && req.headers.origin && req.headers.origin !== deps.origin) {
                    throw new AccessError(403, 'invalid_origin', '请求来源无效');
                }
                const actor = admitted?.actor ?? (await requireAccount(req)).actor;
                purgeExpired();

                const stream = req.body as Readable | undefined;
                if (!stream || typeof (stream as Readable).on !== 'function') {
                    throw new AccessError(400, 'invalid_bundle_stream', '需要 application/octet-stream 密文流');
                }

                const id = `mb_${randomBytes(12).toString('hex')}`;
                const filePath = join(bundleDir, `${id}.enc`);
                const hash = createHash('sha256');
                let size = 0;
                let overflow = false;

                await new Promise<void>((resolve, reject) => {
                    const ws = createWriteStream(filePath, { mode: 0o600, flags: 'wx' });
                    let settled = false;
                    const fail = (err: Error) => {
                        if (settled) return;
                        settled = true;
                        const finish = () => {
                            safeUnlink(filePath);
                            reject(err);
                        };
                        if (ws.closed) {
                            finish();
                        } else {
                            ws.once('close', finish);
                            ws.destroy();
                        }
                    };
                    stream.on('data', (chunk: Buffer) => {
                        size += chunk.length;
                        if (size > maxBytes) {
                            overflow = true;
                            stream.pause();
                            fail(new AccessError(413, 'migration_bundle_too_large', '迁移包超过大小上限（1 GiB）'));
                            return;
                        }
                        if (totalStoredBytes() + size > MAX_TOTAL_DISK_BYTES) {
                            overflow = true;
                            stream.pause();
                            fail(new AccessError(507, 'migration_storage_full', '临时迁移暂存空间已满，请稍后再试'));
                            return;
                        }
                        hash.update(chunk);
                        if (!ws.write(chunk)) {
                            stream.pause();
                            ws.once('drain', () => {
                                if (!settled) stream.resume();
                            });
                        }
                    });
                    stream.on('error', (err) => fail(err));
                    ws.on('error', (err) => fail(err));
                    stream.on('end', () => {
                        if (settled || overflow) return;
                        ws.end(() => {
                            if (!settled) {
                                settled = true;
                                resolve();
                            }
                        });
                    });
                });

                if (size <= 0) {
                    safeUnlink(filePath);
                    throw new AccessError(400, 'empty_migration_bundle', '迁移包不能为空');
                }

                const now = Date.now();
                const entry: StoredBundleEntry = {
                    id,
                    accountId: actor.userId,
                    filePath,
                    size,
                    sha256: hash.digest('hex'),
                    createdAt: now,
                    expiresAt: now + ttlMs,
                    downloading: false,
                };
                entries.set(id, entry);

                return reply.code(201).send({
                    bundleId: entry.id,
                    size: entry.size,
                    sha256: entry.sha256,
                    expiresAt: entry.expiresAt,
                });
            } finally {
                admitted?.release();
            }
        });

        scope.get('/v1/lmc/migration-bundles/:id', async (req, reply) => {
            const { actor } = await requireAccount(req);
            const { id } = bundleIdParamSchema.parse(req.params);
            purgeExpired();

            const entry = entries.get(id);
            if (!entry || entry.accountId !== actor.userId || !existsSync(entry.filePath)) {
                throw new AccessError(404, 'migration_bundle_not_found', '迁移包不存在或已过期');
            }
            // Claim atomically on first read (one-time-use); unlink file as soon as stream ends/closes.
            entries.delete(id);

            const rs = createReadStream(entry.filePath);
            let cleaned = false;
            const cleanup = () => {
                if (cleaned) return;
                cleaned = true;
                safeUnlink(entry.filePath);
            };
            rs.once('end', cleanup);
            rs.once('close', cleanup);
            rs.once('error', cleanup);

            reply.header('Content-Type', 'application/octet-stream');
            reply.header('Content-Length', String(entry.size));
            reply.header('X-Bundle-Sha256', entry.sha256);
            reply.header('Cache-Control', 'no-store');
            return reply.send(rs);
        });

        scope.delete('/v1/lmc/migration-bundles/:id', async (req) => {
            const { actor } = await requireAccount(req);
            const { id } = bundleIdParamSchema.parse(req.params);
            const entry = entries.get(id);
            if (entry && entry.accountId === actor.userId && !entry.downloading) {
                entries.delete(id);
                safeUnlink(entry.filePath);
            }
            return { deleted: true, id };
        });
    });
}
