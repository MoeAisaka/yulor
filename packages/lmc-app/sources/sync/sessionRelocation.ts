import { storage } from './storage';
import { sync } from './sync';
import { machineResumeSession } from './ops';
import { applyPendingEngineModel, switchSessionEngine } from './sessionConfiguration';
import { getV21036Copy } from '@/utils/lmc/v21036Copy';
import type { SessionAccessResolution } from '@/utils/lmc/policySessionGuard';
import type { Session } from './storageTypes';

const ENGINE_LANDING_TIMEOUT_MS = 75_000;
const DEVICE_LANDING_TIMEOUT_MS = 20_000;

/**
 * Waits until the store shows the state a relaunch is meant to reach. The
 * server answers an engine switch before the new engine is up, and a message
 * sent in between would still carry the outgoing engine's model.
 */
function waitForSession(sessionId: string, settled: (session: Session) => boolean, timeoutMs: number): Promise<void> {
    return new Promise((resolve, reject) => {
        let done = false;
        const finish = (error?: Error) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            unsubscribe();
            if (error) reject(error); else resolve();
        };
        const check = () => {
            const session = storage.getState().sessions[sessionId];
            if (!session) return;
            try {
                if (settled(session)) finish();
            } catch (error) {
                finish(error instanceof Error ? error : new Error(String(error)));
            }
        };
        const unsubscribe = storage.subscribe(check);
        const timer = setTimeout(() => finish(new Error(getV21036Copy().access.moveTimeout)), timeoutMs);
        check();
    });
}

/**
 * Carries a session to where its member may still run it: another authorized
 * device for the same engine, or another engine. Rejects with a readable reason
 * when it cannot, leaving the session as it was.
 */
export async function continueSessionWhereAllowed(sessionId: string, access: SessionAccessResolution): Promise<void> {
    const copy = getV21036Copy().access;
    switch (access.kind) {
        case 'ok': return;
        case 'blocked_no_device': throw new Error(copy.blockedDevice);
        case 'blocked_no_engine': throw new Error(copy.blockedEngine);
        case 'relocate_device': {
            const previousMachineId = storage.getState().sessions[sessionId]?.metadata?.machineId;
            // The server picks and rebinds the device; the target is only what the notice named.
            const result = await machineResumeSession({ machineId: access.targetMachineId, sessionId });
            if (result.type !== 'success') {
                throw new Error(result.type === 'error' ? result.errorMessage : copy.moveTimeout);
            }
            await sync.refreshSessions();
            // Usually there already. If not, the outbox still retries on its own.
            await waitForSession(sessionId, (session) => session.active && session.metadata?.machineId !== previousMachineId, DEVICE_LANDING_TIMEOUT_MS)
                .catch(() => {});
            return;
        }
        case 'switch_engine': {
            const requestedAt = Date.now();
            await switchSessionEngine(sessionId, access.fallbackEngine, access.fallbackModel);
            let sawProgress = false;
            await waitForSession(sessionId, (session) => {
                const state = session.metadata?.sessionConfigState;
                if (state && state !== 'error' && state !== 'applied') sawProgress = true;
                // An error left over from an earlier refresh is not this switch failing.
                if (state === 'error' && (sawProgress || (session.metadata?.sessionConfigUpdatedAt ?? 0) >= requestedAt)) {
                    throw new Error(session.metadata?.sessionConfigError || copy.moveTimeout);
                }
                return session.metadata?.flavor === access.fallbackEngine && (state === 'applied' || state === undefined);
            }, ENGINE_LANDING_TIMEOUT_MS);
            applyPendingEngineModel(sessionId, access.fallbackEngine);
        }
    }
}
