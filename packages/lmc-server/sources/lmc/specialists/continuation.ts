type PriorSession = { id: string; accountId: string; tag: string; metadata: string };
type Restore = {
    where: { id: string; accountId: string; tag: string };
    data: { tag: string; metadata: string; metadataVersion: { increment: number } };
};

export type ContinuationResult = { ok: boolean; error?: string; retryCold?: boolean };

/** A wrapper may have published metadata before prompt delivery failed. Its
 * version is not the claim identity. Only the tag minted for this order is. */
export async function recoverSpecialistReuse(
    prior: PriorSession, runId: string, error: string,
    ops: {
        status: () => Promise<{ ok?: boolean; delivered?: boolean; exited?: boolean } | null>;
        stillQueued: () => boolean;
        revoke: () => Promise<unknown>;
        restore: (input: Restore) => Promise<{ count: number }>;
    },
): Promise<ContinuationResult> {
    const receipt = await ops.status().catch(() => null);
    // ACK lost after real delivery. Never dispatch a second prompt.
    if (receipt?.ok === true && receipt.delivered === true) return { ok: true };
    if (!ops.stillQueued()) return { ok: false, error };
    const revoked = await ops.revoke().then(() => true, () => false);
    if (!ops.stillQueued()) return { ok: false, error };
    const restored = await ops.restore({
        where: { id: prior.id, accountId: prior.accountId, tag: 'specialist:' + runId },
        data: { tag: prior.tag, metadata: prior.metadata, metadataVersion: { increment: 1 } },
    }).catch(() => null);
    if (restored?.count !== 1 || !revoked || receipt?.ok !== true || receipt.exited !== true) {
        return { ok: false, error: '无法确认原会话已退出并恢复绑定，为避免重复执行，本次续单已中止。' };
    }
    return { ok: false, retryCold: true, error };
}
