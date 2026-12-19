/**
 * Attachment upload/download routes for image attachments in chat sessions.
 *
 * Two storage modes:
 * - S3: Returns presigned PUT/GET URLs. Server never touches file bytes.
 * - Local: Server accepts/serves encrypted blobs directly.
 *
 * No database records — attachments are identified by their ref path.
 * Cleanup happens when sessions are deleted (Phase 8).
 */
import { z } from 'zod';
import * as crypto from 'crypto';
import { BlockList, isIP } from 'node:net';
import { createInFlightAdmission } from '@/app/api/bodyLimits';
import { Fastify } from '../types';
import type { FastifyRequest } from 'fastify';
import { trustedProxies } from '@/lmc/trustedProxies';
import { readableSession } from '@/lmc/access/sessions';
import { db } from '@/storage/db';
import { s3client, s3bucket, isLocalStorage, readLocalFile, putLocalFileExclusive, localDirUsage, LocalFileConflictError } from '@/storage/files';

const MAX_FILE_SIZE = 50 * 1024 * 1024; // 50MB: LMC delivers arbitrary files to the session's Mac, not just images
const PRESIGNED_TTL_SECONDS = 15 * 60; // 15 minutes (design spec)
// Route body limit: the file plus slack for framing. The global API limit is far lower.
export const ATTACHMENT_BODY_LIMIT = MAX_FILE_SIZE + 1024;
// Per-session local-storage quota, so a runaway loop cannot fill the server's disk
// while still comfortably accommodating multi-month sessions and multi-part large files (up to 2 GiB each).
export const MAX_SESSION_ATTACHMENT_FILES = 20_000;
export const MAX_SESSION_ATTACHMENT_BYTES = 32 * 1024 * 1024 * 1024;
const MIN_SESSION_ATTACHMENT_FILES = 200;
const UPPER_SESSION_ATTACHMENT_FILES = 200_000;
const MIN_SESSION_ATTACHMENT_BYTES = 256 * 1024 * 1024;
const UPPER_SESSION_ATTACHMENT_BYTES = 256 * 1024 * 1024 * 1024;

function parseBoundedEnvInt(name: string, fallback: number, min: number, max: number): number {
    const raw = process.env[name]?.trim();
    if (!raw || !/^\d+$/.test(raw)) return fallback;
    const parsed = Number(raw);
    if (!Number.isSafeInteger(parsed)) return fallback;
    return Math.min(max, Math.max(min, parsed));
}

export function resolveSessionAttachmentQuota(): { maxFiles: number; maxBytes: number } {
    return {
        maxFiles: parseBoundedEnvInt(
            'LMC_MAX_SESSION_ATTACHMENT_FILES',
            MAX_SESSION_ATTACHMENT_FILES,
            MIN_SESSION_ATTACHMENT_FILES,
            UPPER_SESSION_ATTACHMENT_FILES,
        ),
        maxBytes: parseBoundedEnvInt(
            'LMC_MAX_SESSION_ATTACHMENT_BYTES',
            MAX_SESSION_ATTACHMENT_BYTES,
            MIN_SESSION_ATTACHMENT_BYTES,
            UPPER_SESSION_ATTACHMENT_BYTES,
        ),
    };
}

// Serializes quota check + write per session inside this process, so two parallel uploads
// cannot both pass the quota check and together exceed it.
const sessionUploadQueues = new Map<string, Promise<unknown>>();
function withSessionUploadLock<T>(sessionId: string, task: () => Promise<T>): Promise<T> {
    const previous = sessionUploadQueues.get(sessionId) ?? Promise.resolve();
    const run = previous.catch(() => undefined).then(task);
    const settled = run.then(() => undefined, () => undefined);
    sessionUploadQueues.set(sessionId, settled);
    void settled.then(() => {
        if (sessionUploadQueues.get(sessionId) === settled) sessionUploadQueues.delete(sessionId);
    });
    return run;
}

// Per-user, per-process token bucket for request-upload. Sized above a full 2 GiB
// multi-part upload (256 x 8 MiB parts) so large files transfer at full line speed
// without hitting 429 stalls, while still stopping an infinite client loop.
const UPLOAD_RATE_WINDOW_MS = 60_000;
const UPLOAD_RATE_MAX = 600;
const uploadRateState = new Map<string, { count: number; windowStart: number }>();

/**
 * Build the base URL the client should use to reach our local-mode upload /
 * download endpoints. Keep the connected origin, including supported aliases:
 * existing Claude/Codex Agents only send credentials to their configured server
 * URL. Replacing an alias with PUBLIC_URL makes the subsequent blob request
 * anonymous. Only the configured immediate proxies may supply forwarded
 * host/protocol (Fastify's trustProxy address filtering applies to IPs only).
 */
function resolveBaseUrl(request: FastifyRequest, proxies: BlockList): string {
    const remote = request.raw.socket.remoteAddress;
    const forwarded = remote && isIP(remote) && proxies.check(remote, isIP(remote) === 6 ? 'ipv6' : 'ipv4');
    const host = forwarded ? request.host : request.headers.host;
    const protocol = forwarded ? request.protocol :
        ((request.raw.socket as { encrypted?: boolean }).encrypted ? 'https' : 'http');
    if (host && ['http', 'https'].includes(protocol)) {
        return `${protocol}://${host}`;
    }
    return process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || '3005'}`;
}

function checkUploadRate(userId: string): boolean {
    const now = Date.now();
    const entry = uploadRateState.get(userId);
    if (!entry || now - entry.windowStart >= UPLOAD_RATE_WINDOW_MS) {
        uploadRateState.set(userId, { count: 1, windowStart: now });
        // Opportunistic prune so the map cannot grow forever from one-shot
        // users churning through the system.
        if (uploadRateState.size > 10_000) {
            for (const [k, v] of uploadRateState) {
                if (now - v.windowStart >= UPLOAD_RATE_WINDOW_MS) {
                    uploadRateState.delete(k);
                }
            }
        }
        return true;
    }
    if (entry.count >= UPLOAD_RATE_MAX) return false;
    entry.count++;
    return true;
}

const SAFE_SESSION_ID_RE = /^[\w-]{1,191}$/;
const SAFE_ATTACHMENT_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

function isSafeAttachmentFilename(name: string): boolean {
    return SAFE_ATTACHMENT_FILE_RE.test(name) && !name.includes('..');
}

export function attachmentRoutes(app: Fastify) {
    const proxies = new BlockList();
    for (const entry of trustedProxies()) {
        const [address, prefix] = entry.split('/');
        const family = isIP(address);
        if (!family) throw new Error('LMC_TRUSTED_PROXIES must contain IP addresses or CIDRs');
        proxies.addSubnet(address, Number(prefix ?? (family === 6 ? 128 : 32)), family === 6 ? 'ipv6' : 'ipv4');
    }

    /**
     * Request an upload URL for an attachment.
     * Returns a ref (storage path) and an uploadUrl to PUT the encrypted blob to.
     */
    app.post('/v1/sessions/:sessionId/attachments/request-upload', {
        schema: {
            params: z.object({
                sessionId: z.string().regex(SAFE_SESSION_ID_RE),
            }),
            body: z.object({
                filename: z.string(),
                size: z.number().max(ATTACHMENT_BODY_LIMIT),
            }),
            response: {
                200: z.object({
                    ref: z.string(),
                    uploadUrl: z.string(),
                    method: z.enum(['PUT', 'POST']),
                    formFields: z.record(z.string(), z.string()).optional(),
                }),
                404: z.object({ error: z.string() }),
                413: z.object({ error: z.string() }),
                429: z.object({ error: z.string() }),
            },
        },
        preHandler: app.authenticate,
    }, async (request, reply) => {
        const { sessionId } = request.params;
        const { size } = request.body;
        const userId = request.userId;

        if (!checkUploadRate(userId)) {
            return reply.code(429).send({ error: 'Too many upload requests. Try again in a minute.' });
        }

        // Verify session ownership or shared collaborative send permission
        const session = await readableSession(userId, sessionId, request.authKind);
        if (!session || (session.shared && !session.accessActions.includes('send'))) {
            return reply.code(404).send({ error: 'Session not found' });
        }

        if (size > ATTACHMENT_BODY_LIMIT) {
            return reply.code(413).send({ error: 'File too large (max 50MB)' });
        }

        // Always .enc — encrypted opaque blobs, never trust client filename for path.
        const attachmentId = crypto.randomUUID();
        const attachmentFile = `${attachmentId}.enc`;
        const ref = `sessions/${sessionId}/attachments/${attachmentFile}`;

        if (isLocalStorage()) {
            // Local mode: client uploads to our own PUT endpoint (the server
            // enforces the size limit by inspecting the request body before
            // it hits disk, so PUT is fine here).
            const baseUrl = resolveBaseUrl(request, proxies);
            const uploadUrl = `${baseUrl}/v1/sessions/${sessionId}/attachments/${attachmentFile}`;
            return reply.send({ ref, uploadUrl, method: 'PUT' });
        } else {
            // S3 mode: presigned POST policy with content-length-range so S3
            // itself rejects oversize uploads — a presigned PUT cannot enforce
            // size and would let a client honest about size in the auth call
            // PUT 500MB at the URL afterwards.
            const policy = s3client.newPostPolicy();
            policy.setBucket(s3bucket);
            policy.setKey(ref);
            policy.setExpires(new Date(Date.now() + PRESIGNED_TTL_SECONDS * 1000));
            policy.setContentLengthRange(0, ATTACHMENT_BODY_LIMIT);
            const { postURL, formData } = await s3client.presignedPostPolicy(policy);
            return reply.send({
                ref,
                uploadUrl: postURL,
                method: 'POST',
                formFields: formData as Record<string, string>,
            });
        }
    });

    const attachmentUploadAdmission = createInFlightAdmission(8);
    const attachmentUploadReleases = new WeakMap<object, () => void>();

    /**
     * Local storage: accept encrypted blob upload via PUT.
     * Only active when S3 is not configured.
     */
    app.put('/v1/sessions/:sessionId/attachments/:attachmentFile', {
        bodyLimit: ATTACHMENT_BODY_LIMIT,
        schema: {
            params: z.object({
                sessionId: z.string(),
                attachmentFile: z.string(),
            }),
            response: {
                200: z.object({ ok: z.boolean() }),
                400: z.object({ error: z.string() }),
                401: z.object({ error: z.string() }),
                403: z.object({ error: z.string() }),
                404: z.object({ error: z.string() }),
                409: z.object({ error: z.string() }),
                413: z.object({ error: z.string() }),
                503: z.object({ error: z.string() }),
            },
        },
        // Refuse oversize, unauthenticated, or overloaded uploads BEFORE Fastify buffers 50 MiB.
        onRequest: async (request, reply) => {
            const declared = request.headers['content-length'];
            if (typeof declared === 'string' && /^\d+$/.test(declared) && Number(declared) > ATTACHMENT_BODY_LIMIT) {
                return reply.code(413).send({ error: 'File too large (max 50MB)' });
            }
            await app.authenticate(request, reply);
            if (reply.sent) return;
            const slot = attachmentUploadAdmission.acquire(request, reply);
            if (!slot.ok) {
                return reply.code(slot.reason === 'closed' ? 400 : 503).send({
                    error: slot.reason === 'closed' ? 'Connection closed' : 'Attachment upload busy, please retry',
                });
            }
            attachmentUploadReleases.set(request, slot.release);
        },
    }, async (request, reply) => {
        const releaseUpload = attachmentUploadReleases.get(request);
        try {
            if (!isLocalStorage()) {
                return reply.code(404).send({ error: 'Direct upload not available in S3 mode' });
            }

            const { sessionId, attachmentFile } = request.params;
            const userId = request.userId;

            // Path traversal protection (validate before any DB lookup)
            if (!SAFE_SESSION_ID_RE.test(sessionId) || !isSafeAttachmentFilename(attachmentFile)) {
                return reply.code(404).send({ error: 'Invalid attachment file' });
            }

            // Verify session ownership or shared collaborative send permission
            const session = await readableSession(userId, sessionId, request.authKind);
            if (!session || (session.shared && !session.accessActions.includes('send'))) {
                return reply.code(404).send({ error: 'Session not found' });
            }

            const body = request.body as Buffer;
            if (body.length > ATTACHMENT_BODY_LIMIT) {
                return reply.code(413).send({ error: 'File too large (max 50MB)' });
            }

            const dir = `sessions/${sessionId}/attachments`;
            const ref = `${dir}/${attachmentFile}`;
            const quota = resolveSessionAttachmentQuota();
            // A retry of an upload that already landed (same bytes) stays idempotent;
            // any other write to an existing name is an overwrite attempt and is refused.
            const sameAsStored = async (): Promise<boolean> => {
                const existing = await readLocalFile(ref).catch(() => null);
                return existing !== null && existing.equals(body);
            };
            const outcome = await withSessionUploadLock(sessionId, async (): Promise<'ok' | 'quota' | 'conflict'> => {
                const usage = await localDirUsage(dir);
                if (usage.files >= quota.maxFiles || usage.bytes + body.length > quota.maxBytes) {
                    return (await sameAsStored()) ? 'ok' : 'quota';
                }
                try {
                    await putLocalFileExclusive(ref, body);
                    return 'ok';
                } catch (error) {
                    if (!(error instanceof LocalFileConflictError)) throw error;
                    return (await sameAsStored()) ? 'ok' : 'conflict';
                }
            });
            if (outcome === 'quota') {
                return reply.code(413).send({ error: 'Session attachment quota exceeded' });
            }
            if (outcome === 'conflict') {
                return reply.code(409).send({ error: 'Attachment already exists' });
            }

            return reply.send({ ok: true });
        } finally {
            releaseUpload?.();
        }
    });

    /**
     * Request a download URL for an attachment by ref. The client follows the
     * returned URL with a normal HTTP GET — in local mode it points back at
     * this server (auth-required), in S3 mode it is a presigned GET URL.
     * Pairs with /request-upload as the design-spec endpoint.
     */
    app.post('/v1/sessions/:sessionId/attachments/request-download', {
        schema: {
            params: z.object({
                sessionId: z.string().regex(SAFE_SESSION_ID_RE),
            }),
            body: z.object({
                ref: z.string(),
            }),
            response: {
                200: z.object({
                    downloadUrl: z.string(),
                }),
                400: z.object({ error: z.string() }),
                404: z.object({ error: z.string() }),
            },
        },
        preHandler: app.authenticate,
    }, async (request, reply) => {
        const { sessionId } = request.params;
        const { ref } = request.body;
        const userId = request.userId;

        reply.header('Cache-Control', 'no-store');
        const session = await readableSession(userId, sessionId, request.authKind);
        if (!session) {
            return reply.code(404).send({ error: 'Session not found' });
        }

        // ref must live strictly under this session's attachments prefix —
        // otherwise a member of session A could craft a ref pointing into
        // session B and ride this endpoint's auth to read it.
        const expectedPrefix = `sessions/${sessionId}/attachments/`;
        if (!ref.startsWith(expectedPrefix)) {
            return reply.code(400).send({ error: 'Ref does not belong to this session' });
        }
        const attachmentFile = ref.slice(expectedPrefix.length);
        if (!isSafeAttachmentFilename(attachmentFile)) {
            return reply.code(400).send({ error: 'Invalid attachment ref' });
        }

        if (isLocalStorage() || session.shared) {
            const baseUrl = resolveBaseUrl(request, proxies);
            const downloadUrl = `${baseUrl}/v1/sessions/${sessionId}/attachments/${attachmentFile}`;
            return reply.send({ downloadUrl });
        }
        const downloadUrl = await s3client.presignedGetObject(s3bucket, ref, PRESIGNED_TTL_SECONDS);
        return reply.send({ downloadUrl });
    });

    /**
     * Download an attachment. Returns the encrypted blob directly (local)
     * or a presigned GET URL redirect (S3). Backs the URL returned by
     * /request-download in local mode; clients can also call this directly.
     */
    app.get('/v1/sessions/:sessionId/attachments/:attachmentFile', {
        schema: {
            params: z.object({
                sessionId: z.string(),
                attachmentFile: z.string(),
            }),
        },
        preHandler: app.authenticate,
    }, async (request, reply) => {
        const { sessionId, attachmentFile } = request.params;
        const userId = request.userId;

        // Path traversal protection (validate before any DB lookup)
        reply.header('Cache-Control', 'no-store');
        if (!SAFE_SESSION_ID_RE.test(sessionId) || !isSafeAttachmentFilename(attachmentFile)) {
            return reply.code(404).send({ error: 'Invalid attachment file' });
        }

        // Verify session ownership
        const session = await readableSession(userId, sessionId, request.authKind);
        if (!session) {
            return reply.code(404).send({ error: 'Session not found' });
        }

        const ref = `sessions/${sessionId}/attachments/${attachmentFile}`;

        if (isLocalStorage() || session.shared) {
            try {
                let bytes: Buffer;
                if (isLocalStorage()) bytes = await readLocalFile(ref);
                else {
                    // Never give shared readers a presigned URL that outlives
                    // their permission. Proxy bounded ciphertext after rechecking.
                    const stream = await s3client.getObject(s3bucket, ref);
                    const chunks: Buffer[] = []; let length = 0;
                    for await (const chunk of stream) {
                        const part = Buffer.from(chunk); length += part.length;
                        if (length > ATTACHMENT_BODY_LIMIT) { stream.destroy(); return reply.code(413).send({ error: 'Attachment too large' }); }
                        chunks.push(part);
                    }
                    bytes = Buffer.concat(chunks);
                }
                if (session.shared && !(await readableSession(userId, sessionId, request.authKind))) return reply.code(404).send({ error: 'Session not found' });
                return reply.type('application/octet-stream').send(bytes);
            } catch (error) {
                if (['ENOENT', 'NoSuchKey', 'NotFound'].includes((error as NodeJS.ErrnoException).code ?? '')) {
                    return reply.code(404).send({ error: 'Attachment not found' });
                }
                throw error;
            }
        } else {
            // S3 mode: redirect to presigned GET URL (15 min, per design).
            const url = await s3client.presignedGetObject(s3bucket, ref, PRESIGNED_TTL_SECONDS);
            return reply.redirect(url);
        }
    });
}
