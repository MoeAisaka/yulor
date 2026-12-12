import * as React from 'react';
import type { DeviceEngineAuthStatus, LoginEngine } from 'lmc-wire';
import { deviceEngineLoginStatus } from './engineLogin';

/**
 * Which engines a computer can run for its owner right now.
 *
 * `cliAvailability` only says a CLI is installed. A CLI that is installed but
 * signed out was still offered when starting a session, along with a static
 * list of models it could not serve, and the session then opened straight
 * into a sign-in prompt. The daemon already answers the real question
 * (`engine-login` / `device-status`, the check behind Settings → Devices), so
 * the picker asks it instead of guessing from metadata.
 */
export type DeviceEngineStatuses = Partial<Record<LoginEngine, DeviceEngineAuthStatus>>;

const LOGIN_ENGINES: ReadonlySet<string> = new Set<LoginEngine>(['claude', 'codex', 'agy']);

/**
 * True only when the device has said so for certain. `unknown`, a check that
 * failed, an older daemon and an engine without a sign-in of its own all
 * leave the engine on offer: hiding on doubt would take away a working choice.
 */
export function isEngineSignedOut(statuses: DeviceEngineStatuses | null | undefined, engine: string): boolean {
    if (!statuses || !LOGIN_ENGINES.has(engine)) return false;
    const status = statuses[engine as LoginEngine];
    return status === 'required' || status === 'uninstalled';
}

/**
 * The engines to offer. If the device reports every one of them signed out,
 * the list is left as it was: a person still needs a way in, and the session
 * itself walks them through signing in.
 */
export function filterAgentsBySignIn<T extends { key: string }>(
    agents: readonly T[],
    statuses: DeviceEngineStatuses | null | undefined,
): T[] {
    const signedIn = agents.filter((agent) => !isEngineSignedOut(statuses, agent.key));
    return signedIn.length > 0 ? signedIn : [...agents];
}

type Fetcher = (machineId: string) => Promise<DeviceEngineStatuses | null>;
type Entry = { at: number; statuses: DeviceEngineStatuses | null; pending?: Promise<DeviceEngineStatuses | null> };

/** Signing in elsewhere should show up soon, without asking the daemon on every render. */
export const DEVICE_ENGINE_STATUS_TTL_MS = 45_000;

export function createDeviceEngineStatusCache(fetcher: Fetcher, now: () => number = Date.now) {
    const entries = new Map<string, Entry>();
    return {
        /** The last answer for this machine, however old; null when it has never answered. */
        peek(machineId: string): DeviceEngineStatuses | null {
            return entries.get(machineId)?.statuses ?? null;
        },
        /** A fresh answer, shared between callers that ask at the same time. A failed check keeps the last one. */
        async read(machineId: string): Promise<DeviceEngineStatuses | null> {
            const entry = entries.get(machineId);
            if (entry?.pending) return entry.pending;
            if (entry && entry.statuses && now() - entry.at < DEVICE_ENGINE_STATUS_TTL_MS) return entry.statuses;
            const pending = fetcher(machineId).then(
                (statuses) => {
                    entries.set(machineId, { at: now(), statuses: statuses ?? entry?.statuses ?? null });
                    return statuses ?? entry?.statuses ?? null;
                },
                () => {
                    entries.set(machineId, { at: entry?.at ?? 0, statuses: entry?.statuses ?? null });
                    return entry?.statuses ?? null;
                },
            );
            entries.set(machineId, { at: entry?.at ?? 0, statuses: entry?.statuses ?? null, pending });
            return pending;
        },
    };
}

const sharedCache = createDeviceEngineStatusCache(async (machineId) => {
    const reply = await deviceEngineLoginStatus(machineId);
    return reply.ok ? reply.data.statuses : null;
});

/**
 * Sign-in state of the engines on one of the account's own computers. Null
 * until the daemon answers, and for a machine that cannot be asked.
 * `refreshKey` re-asks, for example each time the picker is opened.
 */
export function useDeviceEngineStatuses(machineId: string | null | undefined, enabled: boolean, refreshKey?: unknown): DeviceEngineStatuses | null {
    const [statuses, setStatuses] = React.useState<DeviceEngineStatuses | null>(() => (machineId ? sharedCache.peek(machineId) : null));
    React.useEffect(() => {
        if (!machineId || !enabled) {
            setStatuses(null);
            return;
        }
        let current = true;
        setStatuses(sharedCache.peek(machineId));
        void sharedCache.read(machineId).then((next) => { if (current) setStatuses(next); });
        return () => { current = false; };
    }, [machineId, enabled, refreshKey]);
    return statuses;
}
