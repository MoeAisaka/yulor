import { RpcHandlerManager } from "@/api/rpc/RpcHandlerManager";
import { getSharedRuntime, registerSharedRuntimeShutdown } from "@/daemon/sharedRuntime";
import { logger } from "@/lib";

interface KillSessionRequest {
    // No parameters needed
}

interface KillSessionResponse {
    success: boolean;
    message: string;
}


export function registerKillSessionHandler(
    rpcHandlerManager: RpcHandlerManager,
    killThisHappy: () => Promise<void>
) {
    try {
        if (getSharedRuntime()) {
            registerSharedRuntimeShutdown(killThisHappy);
        }
    } catch {
        // Ignore invalid shared runtime during setup; startup will abort separately.
    }
    rpcHandlerManager.registerHandler<KillSessionRequest, KillSessionResponse>('killSession', async () => {
        logger.debug('Kill session request received');

        // This will start the cleanup process
        void killThisHappy();

        // We should still be able to respond the the client, though they
        // should optimistically assume the session is dead.
        return {
            success: true,
            message: 'Killing happy-cli process'
        };
    });
}
