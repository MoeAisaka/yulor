import { db } from '@/storage/db';
import type { WebPushSubscriptionRepo, WebPushSubscriptionRow } from './webPushService';

export const prismaWebPushRepo: WebPushSubscriptionRepo = {
    async findByAccountAndHash(accountId: string, endpointHash: string): Promise<WebPushSubscriptionRow | null> {
        return db.accountWebPushSubscription.findUnique({
            where: {
                accountId_endpointHash: { accountId, endpointHash },
            },
        });
    },

    async countByAccount(accountId: string): Promise<number> {
        return db.accountWebPushSubscription.count({
            where: { accountId },
        });
    },

    async upsert(params): Promise<WebPushSubscriptionRow> {
        return db.accountWebPushSubscription.upsert({
            where: {
                accountId_endpointHash: {
                    accountId: params.accountId,
                    endpointHash: params.endpointHash,
                },
            },
            update: {
                endpoint: params.endpoint,
                p256dh: params.p256dh,
                auth: params.auth,
                label: params.label,
                failureCount: 0,
            },
            create: {
                accountId: params.accountId,
                endpointHash: params.endpointHash,
                endpoint: params.endpoint,
                p256dh: params.p256dh,
                auth: params.auth,
                label: params.label,
            },
        });
    },

    async listByAccount(accountId: string): Promise<WebPushSubscriptionRow[]> {
        return db.accountWebPushSubscription.findMany({
            where: { accountId },
            orderBy: { createdAt: 'desc' },
        });
    },

    async findByIdForAccount(accountId: string, id: string): Promise<WebPushSubscriptionRow | null> {
        return db.accountWebPushSubscription.findFirst({
            where: { id, accountId },
        });
    },

    async deleteByIdForAccount(accountId: string, id: string): Promise<boolean> {
        const result = await db.accountWebPushSubscription.deleteMany({
            where: { id, accountId },
        });
        return result.count > 0;
    },

    async markSuccess(id: string, at: Date): Promise<void> {
        await db.accountWebPushSubscription.updateMany({
            where: { id },
            data: {
                failureCount: 0,
                lastSuccessAt: at,
            },
        });
    },

    async recordFailure(id: string, deleteAtThreshold: number): Promise<void> {
        try {
            const updated = await db.accountWebPushSubscription.update({
                where: { id },
                data: { failureCount: { increment: 1 } },
                select: { failureCount: true },
            });
            if (updated.failureCount >= deleteAtThreshold) {
                await db.accountWebPushSubscription.deleteMany({
                    where: { id, failureCount: { gte: deleteAtThreshold } },
                });
            }
        } catch (error) {
            if ((error as { code?: string }).code !== 'P2025') {
                throw error;
            }
        }
    },
};
