import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { computeConsensusCatalogModels } from 'lmc-wire';
import { db } from '@/storage/db';
import { log } from '@/utils/log';
import { lmcAuth } from '../auth';
import { decryptResourceJson } from './resourceCrypto';
import { clusterStore } from './clusterStore';
import { memberPolicyStore, POLICY_ENGINES, type PolicyEngine } from './memberPolicies';
import { onboardingStore } from './onboarding';
import { roleProfileStore } from './roleProfiles';
import { sharingChanges } from './resources';
import type { ModelUpgradeChange } from './modelFamilyPolicy';

export type AutoModelUpgradeTrigger = 'catalog_sync' | 'admin_manual';

export interface ModelUpgradeAuditEntry {
    id: string;
    at: number;
    engine: PolicyEngine;
    upgrades: ModelUpgradeChange[];
    updatedAccounts: number;
    onboardingDefaultUpdated: boolean;
    onboardingInvitationsUpdated: number;
    nodeCount: number;
    trigger: AutoModelUpgradeTrigger;
}

export interface EngineConsensusCatalog {
    ready: boolean;
    reason?: 'no_online_nodes' | 'incomplete_or_stale_catalog' | 'empty_consensus';
    nodeCount: number;
    consensusIds: string[];
}

export type TrustedCatalogLoader = (
    engines: readonly PolicyEngine[],
) => Promise<Record<PolicyEngine, EngineConsensusCatalog>>;

export interface ReconcileAutoModelUpgradesResult {
    reconciledAt: number;
    byEngine: Partial<Record<PolicyEngine, {
        ready: boolean;
        reason?: string;
        nodeCount: number;
        consensusCount: number;
        updatedAccounts: number;
        onboardingDefaultUpdated: boolean;
        onboardingInvitationsUpdated: number;
        upgrades: ModelUpgradeChange[];
    }>>;
    totalUpdatedAccounts: number;
    totalOnboardingUpdated: number;
}

const MAX_AUDIT_ENTRIES = 50;
const RECONCILE_DEBOUNCE_MS = 1500;

function auditLogPath(): string {
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-model-upgrade-log.json');
}

function readAuditLog(): ModelUpgradeAuditEntry[] {
    const filePath = auditLogPath();
    if (!existsSync(filePath)) return [];
    try {
        const raw = JSON.parse(readFileSync(filePath, 'utf8'));
        return Array.isArray(raw?.entries) ? raw.entries : [];
    } catch {
        return [];
    }
}

function appendAuditEntries(entries: readonly ModelUpgradeAuditEntry[]): void {
    if (entries.length === 0) return;
    const filePath = auditLogPath();
    const existing = readAuditLog();
    const next = [...entries, ...existing].slice(0, MAX_AUDIT_ENTRIES);
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, entries: next }, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
    } finally {
        if (existsSync(tmp)) {
            try {
                unlinkSync(tmp);
            } catch {}
        }
    }
}

export function listRecentModelUpgrades(limit = 30): ModelUpgradeAuditEntry[] {
    const capped = Math.max(1, Math.min(MAX_AUDIT_ENTRIES, Math.floor(limit) || 30));
    return readAuditLog().slice(0, capped);
}

function rec(v: unknown): Record<string, unknown> | null {
    return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function extractFreshCatalogModelIds(rawCatalog: unknown): string[] | null {
    const cat = rec(rawCatalog);
    if (!cat || cat.stale === true) return null;
    if (!Array.isArray(cat.models) || cat.models.length === 0) return null;
    const ids: string[] = [];
    for (const item of cat.models) {
        const row = rec(item);
        const id = typeof row?.id === 'string' ? row.id.trim() : '';
        if (id) ids.push(id);
    }
    return ids.length > 0 ? ids : null;
}

/**
 * Loads live model catalogs from trusted online admin-owned machines.
 * - When compute-cluster nodes are configured, evaluates strictly online admin-owned cluster nodes
 *   so personal/non-cluster hosts never skew company cluster policies.
 * - Otherwise falls back to all online admin-owned machines on this server.
 * - Fails closed for an engine if any participating online node has a stale, missing, or empty catalog.
 */
export async function loadTrustedEngineCatalogs(
    engines: readonly PolicyEngine[] = POLICY_ENGINES,
): Promise<Record<PolicyEngine, EngineConsensusCatalog>> {
    const emptyResult = (): EngineConsensusCatalog => ({
        ready: false,
        reason: 'no_online_nodes',
        nodeCount: 0,
        consensusIds: [],
    });
    const out: Record<PolicyEngine, EngineConsensusCatalog> = {
        claude: emptyResult(),
        codex: emptyResult(),
        agy: emptyResult(),
    };

    const clusterIds = clusterStore.listClusterMachineIds();
    const machines = await db.machine.findMany({
        where: {
            ...(clusterIds.length > 0 ? { id: { in: clusterIds } } : {}),
            active: true,
            dataEncryptionKey: { not: null },
        },
    });
    if (machines.length === 0) return out;

    const ownerIds = Array.from(new Set(machines.map((m) => m.accountId)));
    const adminOwners = new Set(
        (await db.account.findMany({
            where: { id: { in: ownerIds }, role: 'admin', enabled: true },
            select: { id: true },
        })).map((a) => a.id),
    );
    if (adminOwners.size === 0) return out;

    const decryptedMetaList: Record<string, unknown>[] = [];
    let unreadableCount = 0;
    for (const machine of machines) {
        if (!adminOwners.has(machine.accountId) || !machine.dataEncryptionKey) continue;
        try {
            const meta = await db.$transaction((tx) => lmcAuth.withResourceKey(
                tx,
                { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                (key) => decryptResourceJson(key, machine.metadata) as Record<string, unknown>,
            ));
            const obj = rec(meta);
            if (obj) decryptedMetaList.push(obj);
            else unreadableCount += 1;
        } catch {
            // Fail closed: an unreadable online admin/cluster node could still be on an older catalog.
            unreadableCount += 1;
        }
    }

    if (unreadableCount > 0) {
        for (const engine of engines) {
            out[engine] = {
                ready: false,
                reason: 'incomplete_or_stale_catalog',
                nodeCount: decryptedMetaList.length + unreadableCount,
                consensusIds: [],
            };
        }
        return out;
    }

    for (const engine of engines) {
        const nodeLists: string[][] = [];
        let nodeCount = 0;
        let incomplete = false;
        for (const meta of decryptedMetaList) {
            const availability = rec(meta.cliAvailability);
            const catalogs = rec(meta.modelCatalogs);
            const supportsEngine = availability && typeof availability[engine] === 'boolean'
                ? availability[engine] === true
                : Boolean(catalogs?.[engine]);
            if (!supportsEngine) continue;
            nodeCount += 1;
            const ids = extractFreshCatalogModelIds(catalogs?.[engine]);
            if (!ids) {
                incomplete = true;
                break;
            }
            nodeLists.push(ids);
        }
        if (nodeCount === 0) {
            out[engine] = { ready: false, reason: 'no_online_nodes', nodeCount: 0, consensusIds: [] };
        } else if (incomplete) {
            out[engine] = { ready: false, reason: 'incomplete_or_stale_catalog', nodeCount, consensusIds: [] };
        } else {
            const consensusIds = computeConsensusCatalogModels(nodeLists);
            out[engine] = consensusIds.length > 0
                ? { ready: true, nodeCount, consensusIds }
                : { ready: false, reason: 'empty_consensus', nodeCount, consensusIds: [] };
        }
    }

    return out;
}

let reconcileChain: Promise<unknown> = Promise.resolve();

/**
 * Serialized consensus check + atomic same-family policy upgrade across all stored
 * member policies and onboarding presets.
 */
export function reconcileAutoModelUpgrades(opts: {
    engines?: readonly PolicyEngine[];
    trigger?: AutoModelUpgradeTrigger;
    loader?: TrustedCatalogLoader;
} = {}): Promise<ReconcileAutoModelUpgradesResult> {
    const run = async (): Promise<ReconcileAutoModelUpgradesResult> => {
        const engines = opts.engines && opts.engines.length > 0 ? opts.engines : POLICY_ENGINES;
        const trigger: AutoModelUpgradeTrigger = opts.trigger ?? 'catalog_sync';
        const loader = opts.loader ?? loadTrustedEngineCatalogs;
        const catalogs = await loader(engines);
        const now = Date.now();
        const byEngine: ReconcileAutoModelUpgradesResult['byEngine'] = {};
        const auditEntries: ModelUpgradeAuditEntry[] = [];
        let totalUpdatedAccounts = 0;
        let totalOnboardingUpdated = 0;

        for (const engine of engines) {
            const consensus = catalogs[engine];
            if (!consensus || !consensus.ready || consensus.consensusIds.length === 0) {
                byEngine[engine] = {
                    ready: false,
                    reason: consensus?.reason ?? 'no_online_nodes',
                    nodeCount: consensus?.nodeCount ?? 0,
                    consensusCount: 0,
                    updatedAccounts: 0,
                    onboardingDefaultUpdated: false,
                    onboardingInvitationsUpdated: 0,
                    upgrades: [],
                };
                continue;
            }

            const memberRes = memberPolicyStore.applyModelFamilyUpgrades(engine, consensus.consensusIds);
            const onboardingRes = onboardingStore.applyModelFamilyUpgrades(engine, consensus.consensusIds);
            const roleProfileRes = roleProfileStore.applyModelFamilyUpgrades(engine, consensus.consensusIds);

            for (const accountId of memberRes.updatedAccountIds) {
                sharingChanges.emit('change', {
                    kind: 'account',
                    resourceId: accountId,
                    accountIds: [accountId],
                });
            }

            const mergedUpgrades = new Map<string, ModelUpgradeChange>();
            for (const u of [...memberRes.upgrades, ...onboardingRes.upgrades, ...roleProfileRes.upgrades]) {
                mergedUpgrades.set(`${u.from.toLowerCase()}->${u.to.toLowerCase()}`, u);
            }
            const upgrades = Array.from(mergedUpgrades.values());
            totalUpdatedAccounts += memberRes.updatedAccounts;
            totalOnboardingUpdated += (onboardingRes.defaultUpdated ? 1 : 0) + onboardingRes.invitationsUpdated + roleProfileRes.updatedProfiles;

            byEngine[engine] = {
                ready: true,
                nodeCount: consensus.nodeCount,
                consensusCount: consensus.consensusIds.length,
                updatedAccounts: memberRes.updatedAccounts,
                onboardingDefaultUpdated: onboardingRes.defaultUpdated,
                onboardingInvitationsUpdated: onboardingRes.invitationsUpdated,
                upgrades,
            };

            if (upgrades.length > 0 && (memberRes.updatedAccounts > 0 || onboardingRes.defaultUpdated || onboardingRes.invitationsUpdated > 0 || roleProfileRes.updatedProfiles > 0)) {
                auditEntries.push({
                    id: randomUUID(),
                    at: now,
                    engine,
                    upgrades,
                    updatedAccounts: memberRes.updatedAccounts,
                    onboardingDefaultUpdated: onboardingRes.defaultUpdated,
                    onboardingInvitationsUpdated: onboardingRes.invitationsUpdated,
                    nodeCount: consensus.nodeCount,
                    trigger,
                });
                const summary = upgrades.map((u) => `${u.from}->${u.to}`).join(', ');
                log(
                    { module: 'auto-model-upgrade', engine },
                    `Auto-upgraded ${memberRes.updatedAccounts} member policies (onboardingDefault=${onboardingRes.defaultUpdated}, invitations=${onboardingRes.invitationsUpdated}, nodes=${consensus.nodeCount}): ${summary}`,
                );
            }
        }

        if (auditEntries.length > 0) {
            appendAuditEntries(auditEntries);
        }

        return {
            reconciledAt: now,
            byEngine,
            totalUpdatedAccounts,
            totalOnboardingUpdated,
        };
    };

    const next = reconcileChain.then(run, run);
    reconcileChain = next.catch(() => {});
    return next;
}

let pendingTimer: ReturnType<typeof setTimeout> | null = null;
const pendingActors = new Set<string>();

/**
 * Debounced non-blocking hook called after machine metadata updates.
 * Strictly ignores non-admin accounts so regular members can never trigger policy mutations.
 */
export function scheduleAutoModelUpgradeReconcile(opts: { actorAccountId: string }): void {
    const actorId = typeof opts.actorAccountId === 'string' ? opts.actorAccountId.trim() : '';
    if (!actorId) return;
    pendingActors.add(actorId);
    if (pendingTimer) return;
    pendingTimer = setTimeout(() => {
        pendingTimer = null;
        const actors = Array.from(pendingActors);
        pendingActors.clear();
        void (async () => {
            try {
                const adminCount = await db.account.count({
                    where: { id: { in: actors }, role: 'admin', enabled: true },
                });
                if (adminCount === 0) return;
                await reconcileAutoModelUpgrades({ trigger: 'catalog_sync' });
            } catch (error) {
                log({ module: 'auto-model-upgrade', level: 'error' }, `Auto model upgrade reconcile failed: ${error}`);
            }
        })();
    }, RECONCILE_DEBOUNCE_MS);
    pendingTimer.unref?.();
}
