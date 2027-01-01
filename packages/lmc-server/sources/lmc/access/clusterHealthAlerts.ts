import { createHash } from 'node:crypto';
import { clusterBreakers, engineBreakerKey, machineBreakerKey, type ClusterEngine } from './clusterScheduler';
import { SHARED_MACHINE_ENGINES } from './policy';

export interface ClusterHealthEvent {
    machineId: string;
    nodeName?: string;
    key: string;
    engine?: ClusterEngine;
    recovered: boolean;
    until?: number;
}

export interface ClusterHealthHandler {
    (event: ClusterHealthEvent): void;
    observePool?(machineId: string, key: string, until: number): void;
    reconcile?(): void;
    close?(): void;
}

// Use only an operator label or a display name, never a raw host or machine identifier.
export function clusterAlertName(label?: string): string | undefined {
    if (label && /^[\p{L}\p{N} _-]{1,48}$/u.test(label)
        && !/(?:secret|password|token|bearer|api[_ -]?key|sk-|密钥|密码|[a-z0-9_-]{24})/i.test(label)) return label;
    return undefined;
}

type Incident = {
    keys: Set<string>;
    engines: Set<ClusterEngine>;
    recipients: Set<string>;
    lastAlert: number;
    timer?: ReturnType<typeof setTimeout>;
    delivery?: Promise<void>;
    resolving?: boolean;
    name?: string;
};

export function createClusterHealthAlerts(
    listAdmins: () => Promise<string[]>,
    send: (accountId: string, text: string) => Promise<boolean>,
    displayName?: (machineId: string) => Promise<string | undefined>,
    breakers = clusterBreakers,
    alertHoldMs = 45_000,
) {
    const machines = new Map<string, Incident>();
    const cooldown = 30 * 60_000;
    let closed = false;
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let nextExpiry = Infinity;

    // Pool faults need not have a matching recovery signal. Wake once for the
    // earliest deadline and re-read the registry in case a trip was extended.
    function watch(until: number) {
        if (until >= nextExpiry) return;
        clearTimeout(expiry);
        nextExpiry = until;
        expiry = setTimeout(reconcile, Math.max(1, until - Date.now()));
        expiry.unref?.();
    }

    async function deliver(machineId: string, incident: Incident, resolved: boolean) {
        const engines = [...incident.engines].sort().join('、') || '整机';
        incident.name ??= clusterAlertName(await displayName?.(machineId).catch(() => undefined))
            ?? '节点 ' + createHash('sha256').update(machineId).digest('hex').slice(0, 8);
        const text = incident.name + '（' + engines + '）' + (resolved ? '已恢复。' : '运行异常，请查看集群健康状态。');
        const admins = await listAdmins().catch(() => []);
        if (closed || machines.get(machineId) !== incident) return;
        // A fault could have returned while the warning or admin lookup was in flight.
        if (resolved && [...incident.keys].some(key => breakers.isTripped(key))) {
            incident.resolving = false;
            reconcile();
            return;
        }
        if (resolved) {
            // Preserve the cooldown across flaps, but never reuse earlier recipients.
            machines.set(machineId, emptyIncident(incident.lastAlert));
        }
        await Promise.all([...new Set(admins)].map(async id => {
            if (resolved && !incident.recipients.has(id)) return;
            if (await send(id, text).catch(() => false)) incident.recipients.add(id);
        }));
    }

    function emptyIncident(lastAlert: number): Incident {
        return { keys: new Set(), engines: new Set(), recipients: new Set(), lastAlert };
    }

    function alert(machineId: string, incident: Incident) {
        clearTimeout(incident.timer);
        incident.timer = undefined;
        // A newer health snapshot can clear a breaker without emitting a recovery event.
        if (closed || machines.get(machineId) !== incident) return;
        if (![...incident.keys].some(key => breakers.isTripped(key))) {
            machines.set(machineId, emptyIncident(incident.lastAlert));
            return;
        }
        incident.lastAlert = Date.now();
        incident.delivery = deliver(machineId, incident, false);
    }

    function reconcile() {
        if (closed) return;
        clearTimeout(expiry);
        nextExpiry = Infinity;
        const active = new Map(breakers.list().map(entry => [entry.key, entry.until]));
        let earliest = Infinity;
        for (const [machineId, incident] of machines) {
            if (!incident.keys.size || incident.resolving) continue;
            let blocked = false;
            for (const key of incident.keys) {
                const until = active.get(key);
                if (until === undefined) continue;
                blocked = true;
                earliest = Math.min(earliest, until);
            }
            if (blocked) {
                for (const key of incident.keys) {
                    if (key.startsWith('pool:') && !active.has(key)) incident.keys.delete(key);
                }
                continue;
            }
            if (incident.timer) {
                clearTimeout(incident.timer);
                machines.set(machineId, emptyIncident(incident.lastAlert));
                continue;
            }
            if (!incident.delivery) {
                if (incident.lastAlert === -Infinity) machines.delete(machineId);
                else machines.set(machineId, emptyIncident(incident.lastAlert));
                continue;
            }
            incident.resolving = true;
            void incident.delivery.then(() => {
                if (closed || machines.get(machineId) !== incident) return;
                if (incident.recipients.size) return deliver(machineId, incident, true);
                machines.set(machineId, emptyIncident(incident.lastAlert));
            });
        }
        watch(earliest);
    }

    function track(machineId: string, key: string, until?: number) {
        let incident = machines.get(machineId);
        if (!incident) {
            incident = emptyIncident(-Infinity);
            machines.set(machineId, incident);
            if (machines.size > 4096) {
                const oldest = machines.keys().next().value!;
                clearTimeout(machines.get(oldest)?.timer);
                machines.delete(oldest);
            }
        }
        if (!incident.keys.size) {
            // Scheduling and runtime checks can trip these without an alert event.
            incident.keys.add(machineBreakerKey(machineId));
            for (const eng of SHARED_MACHINE_ENGINES) incident.keys.add(engineBreakerKey(machineId, eng));
        }
        incident.keys.add(key);
        if (until !== undefined) watch(until);
        return incident;
    }

    // A validated member report can hold recovery, but cannot initiate a warning.
    function observePool(machineId: string, key: string, until: number) {
        if (!closed) track(machineId, key, until);
    }

    function onHealth(event: ClusterHealthEvent) {
        if (closed) return;
        if (event.recovered) return reconcile();
        const { machineId, key, engine, nodeName, until } = event;
        const incident = track(machineId, key, until);
        incident.name ??= nodeName;
        if (engine) incident.engines.add(engine);
        if (!incident.timer && Date.now() - incident.lastAlert >= cooldown) {
            incident.timer = setTimeout(() => alert(machineId, incident), alertHoldMs);
            incident.timer.unref?.();
        }
    }

    function close() {
        closed = true;
        clearTimeout(expiry);
        for (const incident of machines.values()) clearTimeout(incident.timer);
        machines.clear();
    }

    return Object.assign(onHealth, { observePool, reconcile, close });
}
