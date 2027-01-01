import { specialistToolApprover } from '../specialists/store';
import type { Server } from 'socket.io';
import type { Prisma } from '@/generated/client';
import { multiAccountEnabled } from './features';
import { AccessError } from './policy';

let io: Server | undefined;
export function initSharedExecution(server: Server) { io = server; }
export async function hasLiveWorkerRunner(accountId: string, sessionId: string): Promise<boolean> {
    if (!io) throw new Error('Runner presence unavailable');
    const sockets = await io.in(`user:${accountId}:session:${sessionId}`).timeout(3000).fetchSockets();
    return sockets.some(s => s.data.userId === accountId && s.data.clientType === 'session-scoped' && s.data.authKind !== 'web');
}

export async function sharedMachineTarget(ownerId: string, machineId: string) {
    const sockets = io ? await io.in(`rpc:${ownerId}:${machineId}:shared-runtime`).timeout(3000).fetchSockets() : [];
    const targets = sockets.filter(socket => socket.data.userId === ownerId && socket.data.machineId === machineId && socket.data.clientType === 'machine-scoped' && socket.data.authKind === 'device' && socket.data.collaborationProtocol === 1);
    if (targets.length !== 1) throw new AccessError(409, 'agent_upgrade_required', '设备未连接或需升级 Agent 才能多人共用');
    return targets[0];
}
export async function ownerMachineRpcTarget(ownerId: string, machineId: string, method: string) {
    if (!io) throw new AccessError(503, 'machine_offline', '设备连接服务尚未就绪');
    const sockets = await io.in(`rpc:${ownerId}:${machineId}:${method}`).timeout(3000).fetchSockets();
    const targets = sockets.filter(
        socket =>
            socket.data.userId === ownerId
            && socket.data.machineId === machineId
            && socket.data.clientType === 'machine-scoped'
            && socket.data.authKind === 'device',
    );
    if (targets.length === 0) {
        throw new AccessError(503, 'machine_offline', '目标设备当前离线或 Agent 未连接');
    }
    if (targets.length > 1) {
        throw new AccessError(409, 'duplicate_daemon', '目标设备存在重复在线的 Agent 连接，请先排查重复守护进程');
    }
    return targets[0];
}
export async function hasOnlineMachineRpc(ownerId: string, machineId: string, method = 'spawn-happy-session'): Promise<boolean> {
    if (!io) return false;
    try {
        const sockets = await io.in(`rpc:${ownerId}:${machineId}:${method}`).timeout(1500).fetchSockets();
        return sockets.some(
            socket =>
                socket.data.userId === ownerId
                && socket.data.machineId === machineId
                && socket.data.clientType === 'machine-scoped'
                && socket.data.authKind === 'device',
        );
    } catch {
        return false;
    }
}
export async function sharedActionTarget(ownerId: string, sessionId: string, method: string) {
    if (!io) throw new AccessError(409, 'agent_unavailable', 'Agent 尚未连接');
    const sockets = await io.in(`rpc:${ownerId}:${sessionId}:${method}`).timeout(3000).fetchSockets();
    const targets = sockets.filter(socket => socket.data.userId === ownerId && socket.data.sessionId === sessionId && socket.data.clientType === 'session-scoped' && socket.data.collaborationProtocol === 1 && socket.data.authKind !== 'web');
    if (targets.length !== 1) throw new AccessError(409, 'agent_unavailable', 'Agent 未连接、版本不支持或存在重复运行，请先处理');
    return targets[0];
}
export async function ownerSessionRpcTarget(ownerId: string, sessionId: string, method: string) {
    if (!io) throw new AccessError(409, 'session_offline', '会话连接服务尚未就绪');
    const prefixed = `${sessionId}:${method}`;
    const sockets = await io.in(`rpc:${ownerId}:${prefixed}`).timeout(3000).fetchSockets();
    const candidates = sockets.filter(
        socket =>
            socket.data.userId === ownerId
            && socket.data.sessionId === sessionId
            && socket.data.clientType === 'session-scoped'
            && socket.data.authKind !== 'web',
    );
    if (candidates.length === 0) {
        throw new AccessError(409, 'session_offline', '当前会话未在线或已断开');
    }
    let best = candidates[0];
    let bestSeq = (best.data?.rpcRegisteredAt as Record<string, number> | undefined)?.[prefixed] ?? 0;
    for (let i = 1; i < candidates.length; i += 1) {
        const seq = (candidates[i].data?.rpcRegisteredAt as Record<string, number> | undefined)?.[prefixed] ?? 0;
        if (seq >= bestSeq) {
            best = candidates[i];
            bestSeq = seq;
        }
    }
    return best;
}
export async function requireCollaborationAgent(ownerId: string, sessionId: string, retryDelayMs = 1_200) {
    const fetchRunners = async () => {
        const sockets = io ? await io.in(`user:${ownerId}:session:${sessionId}`).timeout(3000).fetchSockets() : [];
        return sockets.filter(socket => socket.data.userId === ownerId && socket.data.clientType === 'session-scoped' && socket.data.authKind !== 'web');
    };
    let runnerSockets = await fetchRunners();
    if (runnerSockets.length === 0 && io && retryDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
        runnerSockets = await fetchRunners();
    }
    if (runnerSockets.length === 0) {
        throw new AccessError(409, 'session_offline', '当前会话已断开，请恢复会话后再发送');
    }
    if (!runnerSockets.some(socket => socket.data.collaborationProtocol === 1)) {
        throw new AccessError(409, 'agent_upgrade_required', '请先连接支持多人协作的新版 Agent');
    }
}
export async function requireSessionAction(tx: Prisma.TransactionClient, actorId: string, sessionId: string, action: string, method?: string) {
    if (!multiAccountEnabled()) throw new AccessError(404, 'not_enabled', '多账号功能尚未启用');
    const [actor, session, policy] = await Promise.all([
        tx.account.findUnique({ where: { id: actorId }, select: { enabled: true, username: true, role: true } }),
        tx.session.findUnique({ where: { id: sessionId } }),
        tx.lmcResourcePolicy.findUnique({ where: { kind_resourceId: { kind: 'session', resourceId: sessionId } }, include: { grants: { where: { accountId: actorId } } } }),
    ]);
    if (!actor?.enabled || !session) throw new AccessError(404, 'not_found', '会话不存在或无权限');
    const grant = policy?.grants[0];
    const toolApproval = action === 'approve' && method === 'permission' && session.tag?.startsWith('specialist:');
    if (toolApproval && !specialistToolApprover(session, actorId, actor.role)) {
        throw new AccessError(403, 'action_forbidden', '当前账号无权审批该数字员工的工具调用');
    }
    if (session.accountId !== actorId && (!policy || policy.ownerAccountId !== session.accountId || !grant?.keyEnvelope || !Array.isArray(grant.actions) || !grant.actions.includes('read') || (!toolApproval && !grant.actions.includes(action)))) {
        throw new AccessError(403, 'action_forbidden', '此操作未获授权或授权已撤销');
    }
    return { session, version: policy?.version ?? 0, actorName: actor.username ?? actorId };
}
