import { SessionOwnershipConflict } from './sessionOwnership';
import type { SessionRefreshOptions } from './sessionRefresh';
/**
 * HTTP control server for daemon management
 * Provides endpoints for listing sessions, stopping sessions, and daemon shutdown
 */

import { randomBytes, timingSafeEqual } from 'node:crypto';
import fastify, { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';
import { logger } from '@/ui/logger';
import { Metadata } from '@/api/types';
import { decodeBase64 } from '@/api/encryption';
import { TrackedSession, SessionEncryptionData } from './types';
import { SpawnSessionOptions, SpawnSessionResult } from '@/modules/common/registerCommonHandlers';

/** Body of POST /session-activity. Strict: unknown keys (engine, account, role…) are refused. */
export const SessionActivityBodySchema = z.object({
  sessionId: z.string().min(1).max(256),
  pid: z.number().int().positive().max(2 ** 31 - 1),
  thinking: z.boolean(),
}).strict();
export type SessionActivityReport = z.infer<typeof SessionActivityBodySchema>;

export function startDaemonControlServer({
  getChildren,
  stopSession,
  spawnSession,
  resumeSession,
  requestShutdown,
  onHappySessionWebhook,
  prepareSessionRefresh,
  canAuthorizeLegacyRefresh,
  onSessionActivity,
  controlToken: providedControlToken,
}: {
  /** A runner reports whether its turn is in progress. Returns false when the daemon does not
   * track this session at this pid; the daemon decides engine and account from its own records. */
  onSessionActivity?: (report: SessionActivityReport) => boolean;
  prepareSessionRefresh?: (sessionId: string, pid: number, options: SessionRefreshOptions) => Promise<{ error?: string }>;
  canAuthorizeLegacyRefresh?: (sessionId: string, pid: number) => Promise<boolean> | boolean;
  getChildren: () => TrackedSession[];
  stopSession: (sessionId: string) => boolean;
  spawnSession: (options: SpawnSessionOptions) => Promise<SpawnSessionResult>;
  resumeSession?: (sessionId: string, options?: { model?: string; effort?: string; permissionMode?: string; engine?: 'claude' | 'codex' | 'agy' }) => Promise<SpawnSessionResult>;
  requestShutdown: () => void;
  onHappySessionWebhook: (sessionId: string, metadata: Metadata, encryption?: SessionEncryptionData) => void;
  controlToken?: string;
}): Promise<{ port: number; controlToken: string; stop: () => Promise<void> }> {
  const controlToken = providedControlToken && providedControlToken.length >= 32
    ? providedControlToken
    : randomBytes(32).toString('hex');
  const expectedTokenBuf = Buffer.from(controlToken, 'utf8');

  const isAuthorizedToken = (headerAuth: unknown, headerAlt: unknown): boolean => {
    let candidate = '';
    if (typeof headerAuth === 'string' && headerAuth.startsWith('Bearer ')) {
      candidate = headerAuth.slice(7).trim();
    } else if (typeof headerAlt === 'string' && headerAlt.trim()) {
      candidate = headerAlt.trim();
    }
    if (!candidate) return false;
    const candBuf = Buffer.from(candidate, 'utf8');
    if (candBuf.length !== expectedTokenBuf.length) return false;
    return timingSafeEqual(candBuf, expectedTokenBuf);
  };

  return new Promise((resolve) => {
    const app = fastify({
      logger: false // We use our own logger
    });

    // Reject browser cross-origin requests and non-localhost Host headers (DNS rebinding guard),
    // and require constant-time Bearer controlToken authentication on all control endpoints.
    app.addHook('onRequest', async (request, reply) => {
      if (request.headers.origin) {
        return reply.code(403).send({ error: 'Forbidden origin' });
      }
      const host = String(request.headers.host || '').trim().toLowerCase();
      if (host && !/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/.test(host)) {
        return reply.code(403).send({ error: 'Forbidden host' });
      }
      const urlPath = (request.url || '').split('?')[0];
      if (urlPath === '/prepare-session-refresh') {
        // Verified inside preHandler so pre-v237 tracked children can complete a one-time
        // in-place refresh while unauthorized callers still get rejected.
        return;
      }
      if (!isAuthorizedToken(request.headers.authorization, request.headers['x-lmc-control-token'])) {
        return reply.code(401).send({ error: 'Unauthorized daemon control request' });
      }
    });

    // Set up Zod type provider
    app.setValidatorCompiler(validatorCompiler);
    app.setSerializerCompiler(serializerCompiler);
    const typed = app.withTypeProvider<ZodTypeProvider>();

    typed.post('/prepare-session-refresh', { schema: { body: z.object({
      sessionId: z.string().min(1), pid: z.number().int().positive(),
      options: z.object({ receiveSeq: z.number().int().nonnegative().optional(), model: z.string().optional(), effort: z.string().optional(), permissionMode: z.string().optional(),
        fastMode: z.boolean().optional(),
        codexServiceTier: z.enum(['fast','default']).optional(),
        codexContextLimits: z.object({ contextWindow: z.number().optional(), autoCompactTokenLimit: z.number().optional() }).optional(),
        engine: z.enum(['claude', 'codex', 'agy']).optional(),
        autoReload: z.boolean().optional(),
        expectedMcpRevision: z.string().trim().min(1).max(64).optional(),
      }),
    }) } }, async (request, reply) => {
      const authed = isAuthorizedToken(request.headers.authorization, request.headers['x-lmc-control-token']);
      if (!authed) {
        // Narrow rolling-upgrade bridge ONLY for an already-running pre-v237 session PID refreshing itself
        // (covers both in-memory tracked children and detached sessions persisted across daemon restarts).
        let isTrackedSelf = false;
        if (!request.headers.authorization) {
          isTrackedSelf = getChildren().some(
            (child) => child.happySessionId === request.body.sessionId && child.pid === request.body.pid,
          );
          if (!isTrackedSelf && canAuthorizeLegacyRefresh) {
            isTrackedSelf = await canAuthorizeLegacyRefresh(request.body.sessionId, request.body.pid);
          }
        }
        if (!isTrackedSelf) {
          return reply.code(401).send({ error: 'Unauthorized daemon control request' });
        }
      }
      return prepareSessionRefresh
        ? prepareSessionRefresh(request.body.sessionId, request.body.pid, request.body.options)
        : { error: 'Daemon does not support session refresh' };
    });

    // Session reports itself after creation
    typed.post('/session-started', {
      schema: {
        body: z.object({
          sessionId: z.string(),
          metadata: z.any(),
          encryption: z.object({
            encryptionKey: z.string(),
            encryptionVariant: z.enum(['legacy', 'dataKey']),
            seq: z.number(),
            metadataVersion: z.number(),
            agentStateVersion: z.number(),
          }).optional()
        }),
        response: {
          200: z.object({
            status: z.literal('ok')
          }),
          409: z.object({ error: z.string(), code: z.string() })
        }
      }
    }, async (request, reply) => {
      const { sessionId, metadata, encryption } = request.body;

      logger.debug(`[CONTROL SERVER] Session started: ${sessionId}`);

      let encryptionData: SessionEncryptionData | undefined;
      if (encryption) {
        encryptionData = {
          encryptionKey: decodeBase64(encryption.encryptionKey),
          encryptionVariant: encryption.encryptionVariant,
          seq: encryption.seq,
          metadataVersion: encryption.metadataVersion,
          agentStateVersion: encryption.agentStateVersion,
        };
      }

      try { onHappySessionWebhook(sessionId, metadata, encryptionData); }
      catch (error) {
        if (error instanceof SessionOwnershipConflict) return reply.code(409).send({ error: error.message, code: error.code });
        throw error;
      }

      return { status: 'ok' as const };
    });

    // A runner reports a change of its turn state (and repeats it while busy)
    typed.post('/session-activity', {
      schema: {
        body: SessionActivityBodySchema,
        response: {
          200: z.object({ status: z.literal('ok') }),
          404: z.object({ error: z.string() }),
        },
      },
    }, async (request, reply) => {
      if (!onSessionActivity || !onSessionActivity(request.body)) {
        return reply.code(404).send({ error: 'Session not tracked by this daemon' });
      }
      return { status: 'ok' as const };
    });

    // List all tracked sessions
    typed.post('/list', {
      schema: {
        response: {
          200: z.object({
            children: z.array(z.object({
              startedBy: z.string(),
              happySessionId: z.string(),
              pid: z.number()
            }))
          })
        }
      }
    }, async () => {
      const children = getChildren();
      logger.debug(`[CONTROL SERVER] Listing ${children.length} sessions`);
      return { 
        children: children
          .filter(child => child.happySessionId !== undefined)
          .map(child => ({
            startedBy: child.startedBy,
            happySessionId: child.happySessionId!,
            pid: child.pid
          }))
      }
    });

    // Stop specific session
    typed.post('/stop-session', {
      schema: {
        body: z.object({
          sessionId: z.string()
        }),
        response: {
          200: z.object({
            success: z.boolean()
          })
        }
      }
    }, async (request) => {
      const { sessionId } = request.body;

      logger.debug(`[CONTROL SERVER] Stop session request: ${sessionId}`);
      const success = stopSession(sessionId);
      return { success };
    });

    // Spawn new session
    typed.post('/spawn-session', {
      schema: {
        body: z.object({
          directory: z.string(),
          sessionId: z.string().optional(),
          agent: z.enum(['claude', 'codex', 'gemini', 'openclaw', 'agy']).optional(),
          permissionMode: z.string().optional(),
          modelMode: z.string().optional(),
          effortLevel: z.string().optional(),
          environmentVariables: z.record(z.string(), z.string()).optional(),
          hubSessionId: z.string().optional(),
          title: z.string().max(120).optional(),
        }),
        response: {
          200: z.object({
            success: z.boolean(),
            sessionId: z.string().optional(),
            approvedNewDirectoryCreation: z.boolean().optional()
          }),
          409: z.object({
            success: z.boolean(),
            requiresUserApproval: z.boolean().optional(),
            actionRequired: z.string().optional(),
            directory: z.string().optional()
          }),
          500: z.object({
            success: z.boolean(),
            error: z.string().optional()
          })
        }
      }
    }, async (request, reply) => {
      const { directory, sessionId, agent, permissionMode, modelMode, effortLevel, environmentVariables, hubSessionId, title } = request.body;

      logger.debug(`[CONTROL SERVER] Spawn session request: dir=${directory}, sessionId=${sessionId || 'new'}, agent=${agent || 'default'}${hubSessionId ? `, hub=${hubSessionId}` : ''}`);
      const result = await spawnSession({ directory, sessionId, agent, permissionMode, modelMode, effortLevel, environmentVariables, hubSessionId, title });

      switch (result.type) {
        case 'success':
          // Check if sessionId exists, if not return error
          if (!result.sessionId) {
            reply.code(500);
            return {
              success: false,
              error: 'Failed to spawn session: no session ID returned'
            };
          }
          return {
            success: true,
            sessionId: result.sessionId,
            approvedNewDirectoryCreation: true
          };
        
        case 'requestToApproveDirectoryCreation':
          reply.code(409); // Conflict - user input needed
          return { 
            success: false,
            requiresUserApproval: true,
            actionRequired: 'CREATE_DIRECTORY',
            directory: result.directory
          };
        
        case 'error':
          reply.code(500);
          return { 
            success: false,
            error: result.errorMessage
          };
      }
    });

    // Resume an archived or stopped worker session on this machine
    typed.post('/resume-session', {
      schema: {
        body: z.object({
          sessionId: z.string().min(1),
          model: z.string().optional(),
          effort: z.string().optional(),
          permissionMode: z.string().optional(),
          engine: z.enum(['claude', 'codex', 'agy']).optional(),
        }),
        response: {
          200: z.object({
            success: z.boolean(),
            sessionId: z.string().optional(),
            error: z.string().optional(),
          }),
          500: z.object({
            success: z.boolean(),
            error: z.string().optional(),
          }),
        }
      }
    }, async (request, reply) => {
      if (!resumeSession) {
        reply.code(500);
        return { success: false, error: 'Daemon does not support local session resume' };
      }
      const { sessionId, model, effort, permissionMode, engine } = request.body;
      logger.debug(`[CONTROL SERVER] Resume session request: ${sessionId}`);
      const result = await resumeSession(sessionId, { model, effort, permissionMode, engine });
      if (result.type === 'success') {
        return { success: true, sessionId: result.sessionId ?? sessionId };
      }
      reply.code(500);
      return {
        success: false,
        error: result.type === 'error' ? result.errorMessage : 'Directory unavailable for session resume',
      };
    });

    // Stop daemon
    typed.post('/stop', {
      schema: {
        response: {
          200: z.object({
            status: z.string()
          })
        }
      }
    }, async () => {
      logger.debug('[CONTROL SERVER] Stop daemon request received');

      // Give time for response to arrive
      setTimeout(() => {
        logger.debug('[CONTROL SERVER] Triggering daemon shutdown');
        requestShutdown();
      }, 50);

      return { status: 'stopping' };
    });

    app.listen({ port: 0, host: '127.0.0.1' }, (err, address) => {
      if (err) {
        logger.debug('[CONTROL SERVER] Failed to start:', err);
        throw err;
      }

      const port = parseInt(address.split(':').pop()!);
      logger.debug(`[CONTROL SERVER] Started on port ${port}`);

      resolve({
        port,
        controlToken,
        stop: async () => {
          logger.debug('[CONTROL SERVER] Stopping server');
          await app.close();
          logger.debug('[CONTROL SERVER] Server stopped');
        }
      });
    });
  });
}
