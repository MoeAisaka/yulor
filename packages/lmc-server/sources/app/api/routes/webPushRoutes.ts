import { z } from 'zod';
import type { Fastify } from '../types';
import { prismaWebPushRepo } from '@/app/push/webPushRepo';
import { sendWebPush } from '@/app/push/webPushSend';
import {
    WebPushServiceError,
    deleteWebPushSubscription,
    getWebPushConfig,
    listWebPushSubscriptions,
    subscribeWebPush,
    testWebPushSubscription,
    type WebPushSender,
    type WebPushSubscriptionRepo,
} from '@/app/push/webPushService';
import type { VapidKeys } from '@/app/push/webPushCrypto';

const SubscribeBodySchema = z.object({
    endpoint: z.string().max(2048),
    keys: z.object({
        p256dh: z.string().max(128),
        auth: z.string().max(64),
    }).strict(),
    label: z.string().max(80).optional(),
}).strict();

const IdParamsSchema = z.object({
    id: z.string().min(1).max(191),
}).strict();

const TestBodySchema = z.object({
    title: z.string().max(80).optional(),
    body: z.string().max(200).optional(),
}).strict();

const defaultSender: WebPushSender = (row, message, keys) => sendWebPush(row, message, { keys });

export interface WebPushRoutesDeps {
    repo?: WebPushSubscriptionRepo;
    loadKeys?: () => VapidKeys | null;
    send?: WebPushSender;
}

export function webPushRoutes(app: Fastify, deps: WebPushRoutesDeps = {}) {
    const repo = deps.repo ?? prismaWebPushRepo;
    const serviceDeps = deps.loadKeys ? { loadKeys: deps.loadKeys } : {};
    const send = deps.send ?? defaultSender;

    const stripEmptyJsonContentType = async (req: { headers: Record<string, unknown> }) => {
        if (!req.headers['transfer-encoding'] && (!req.headers['content-length'] || req.headers['content-length'] === '0')) {
            delete req.headers['content-type'];
        }
    };

    app.get('/v1/push/web/config', {
        preHandler: app.authenticate,
        schema: {
            response: {
                200: z.object({
                    available: z.boolean(),
                    publicKey: z.string().nullable(),
                }),
            },
        },
    }, async (_request, reply) => {
        reply.header('Cache-Control', 'no-store');
        return reply.send(getWebPushConfig(serviceDeps));
    });

    app.post('/v1/push/web/subscriptions', {
        logLevel: 'silent',
        preHandler: app.authenticate,
        schema: {
            body: SubscribeBodySchema,
            response: {
                200: z.object({
                    id: z.string(),
                    endpointHash: z.string(),
                    label: z.string(),
                    createdAt: z.number(),
                }),
                400: z.object({ error: z.string() }).passthrough(),
                409: z.object({ error: z.literal('too_many_subscriptions') }),
                503: z.object({ error: z.literal('web_push_unavailable') }),
            },
        },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        try {
            const result = await subscribeWebPush(repo, request.userId, request.body, serviceDeps);
            return reply.send(result);
        } catch (error) {
            if (error instanceof WebPushServiceError) {
                if (error.code === 'invalid_subscription') return reply.code(400).send({ error: 'invalid_subscription' });
                if (error.code === 'too_many_subscriptions') return reply.code(409).send({ error: 'too_many_subscriptions' });
                if (error.code === 'web_push_unavailable') return reply.code(503).send({ error: 'web_push_unavailable' });
            }
            throw error;
        }
    });

    app.get('/v1/push/web/subscriptions', {
        preHandler: app.authenticate,
        schema: {
            response: {
                200: z.object({
                    subscriptions: z.array(z.object({
                        id: z.string(),
                        endpointHash: z.string(),
                        label: z.string(),
                        createdAt: z.number(),
                        lastSuccessAt: z.number().nullable(),
                    })),
                }),
            },
        },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        return reply.send(await listWebPushSubscriptions(repo, request.userId));
    });

    app.delete('/v1/push/web/subscriptions/:id', {
        onRequest: stripEmptyJsonContentType,
        preHandler: app.authenticate,
        schema: {
            params: IdParamsSchema,
            response: {
                200: z.object({ deleted: z.boolean() }),
            },
        },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        return reply.send(await deleteWebPushSubscription(repo, request.userId, request.params.id));
    });

    app.post('/v1/push/web/subscriptions/:id/test', {
        onRequest: stripEmptyJsonContentType,
        preValidation: async (request) => {
            const rawBody: unknown = request.body;
            if (rawBody === undefined || rawBody === null || rawBody === '') {
                (request as { body: unknown }).body = {};
            }
        },
        preHandler: app.authenticate,
        schema: {
            params: IdParamsSchema,
            body: TestBodySchema,
            response: {
                200: z.object({ result: z.enum(['sent', 'gone', 'failed']) }),
                404: z.object({ error: z.literal('not_found') }),
                503: z.object({ error: z.literal('web_push_unavailable') }),
            },
        },
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        try {
            const result = await testWebPushSubscription(
                repo,
                request.userId,
                request.params.id,
                request.body,
                { ...serviceDeps, send },
            );
            return reply.send(result);
        } catch (error) {
            if (error instanceof WebPushServiceError) {
                if (error.code === 'not_found') return reply.code(404).send({ error: 'not_found' });
                if (error.code === 'web_push_unavailable') return reply.code(503).send({ error: 'web_push_unavailable' });
            }
            throw error;
        }
    });
}
