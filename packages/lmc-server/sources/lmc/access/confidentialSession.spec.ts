import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    CONFIDENTIAL_SESSION_TAG_PREFIX,
    confidentialScopeFromSessionMetadata,
    createConfidentialSessionTag,
    isConfidentialSessionTag,
} from './confidentialSession';
import {
    allowsRuntimeHttp,
    parseRuntimeScope,
    shouldSyncPortableSshForRun,
    shouldSyncPortableSshForSessionMetadata,
} from './runtimeScope';
import { assertBotScopeNotMutated } from '@/app/api/socket/sessionUpdateHandler';
import { nativeResourceHubStore } from '../resourceHub/nativeStore';
import {
    checkExecutiveCoreResourcesAndAlert,
    hydrateExecutiveHomeConfig,
    isBlockedProbeIp,
    probeUrlSafe,
    resetExecutiveHomeRuntimeForTests,
    validateSafeProbeUrl,
} from '../briefings/executiveHomeRuntime';
import { buildQuickAskContextPack } from '../briefings/quickAskContext';
import { ExecutiveHomeConfigSchema } from '../briefings/store';
import { db } from '@/storage/db';

describe('Executive confidential session isolation & Executive Home runtime', () => {
    let tempDir = '';
    const prevHubPath = process.env.LMC_NATIVE_RESOURCE_HUB_PATH;

    beforeEach(() => {
        tempDir = mkdtempSync(join(tmpdir(), 'yulor-exec-conf-'));
        process.env.LMC_NATIVE_RESOURCE_HUB_PATH = join(tempDir, 'hub.json');
        nativeResourceHubStore.resetCacheForTests();
        resetExecutiveHomeRuntimeForTests();
    });

    afterEach(() => {
        if (prevHubPath === undefined) delete process.env.LMC_NATIVE_RESOURCE_HUB_PATH;
        else process.env.LMC_NATIVE_RESOURCE_HUB_PATH = prevHubPath;
        nativeResourceHubStore.resetCacheForTests();
        resetExecutiveHomeRuntimeForTests();
        vi.restoreAllMocks();
        if (tempDir) rmSync(tempDir, { recursive: true, force: true });
    });

    it('tags and parses confidential sessions and refuses metadata stripping even for admins', () => {
        const tag = createConfidentialSessionTag();
        expect(tag.startsWith(CONFIDENTIAL_SESSION_TAG_PREFIX)).toBe(true);
        expect(isConfidentialSessionTag(tag)).toBe(true);
        expect(isConfidentialSessionTag('regular-tag')).toBe(false);
        expect(confidentialScopeFromSessionMetadata({ confidential: { mode: 'executive' } })).toEqual({ confidential: true });
        expect(confidentialScopeFromSessionMetadata({ confidential: { mode: 'other' } })).toBeUndefined();
        expect(shouldSyncPortableSshForRun(null, null, { mode: 'executive' })).toBe(false);
        expect(shouldSyncPortableSshForSessionMetadata({ confidential: { mode: 'executive' } })).toBe(false);

        expect(parseRuntimeScope({ sessionId: 'sess-c1', machineId: 'm1', confidential: true })).toEqual({
            sessionId: 'sess-c1',
            machineId: 'm1',
            confidential: true,
        });

        // Stripping confidential metadata OR forging it onto an ordinary session must throw 403
        expect(() => assertBotScopeNotMutated({
            storedMeta: { confidential: { mode: 'executive' } },
            nextMeta: { summary: { text: 'hijack' } },
        })).toThrow(/机密专属会话/);
        expect(() => assertBotScopeNotMutated({
            storedMeta: { summary: { text: 'regular' } },
            nextMeta: { confidential: { mode: 'executive' }, summary: { text: 'forged' } },
        })).toThrow(/伪造机密隔离标记/);
        expect(() => assertBotScopeNotMutated({
            storedMeta: { confidential: { mode: 'executive' } },
            nextMeta: { confidential: { mode: 'executive' }, summary: { text: 'ok' } },
        })).not.toThrow();
    });

    it('enforces runtime HTTP isolation for confidential sessions and restricts Quick Ask feedback to private feedback board', async () => {
        const qaScope = { sessionId: 'sess-qa1', machineId: 'm1', quickAsk: true as const, confidential: true as const };
        expect(await allowsRuntimeHttp(qaScope, 'POST', '/v1/lmc/feedback', { title: 't' })).toBe(true);
        expect(await allowsRuntimeHttp(qaScope, 'POST', '/v1/lmc/feedback', { title: 't', board: 'feedback' })).toBe(true);
        expect(await allowsRuntimeHttp(qaScope, 'POST', '/v1/lmc/feedback', { title: 't', board: 'plaza' })).toBe(false);
        expect(await allowsRuntimeHttp(qaScope, 'GET', '/v1/lmc/feedback')).toBe(true);
        expect(await allowsRuntimeHttp(qaScope, 'GET', '/v1/lmc/liaison/directory')).toBe(false);
        expect(await allowsRuntimeHttp(qaScope, 'GET', '/v1/lmc/ssh/profile')).toBe(false);

        const confScope = { sessionId: 'sess-conf1', machineId: 'm1', confidential: true as const };
        expect(await allowsRuntimeHttp(confScope, 'GET', '/v1/lmc/liaison/directory')).toBe(false);
        expect(await allowsRuntimeHttp(confScope, 'PUT', '/v1/lmc/agent/directory', { sessionId: 'sess-conf1' })).toBe(false);
        expect(await allowsRuntimeHttp(confScope, 'POST', '/v1/lmc/resource-hub/agent/create', { sessionId: 'sess-conf1' })).toBe(false);
        expect(await allowsRuntimeHttp(confScope, 'POST', '/v1/lmc/sessions/sess-conf1/spawn-worker', {})).toBe(false);
        expect(await allowsRuntimeHttp(confScope, 'POST', '/v1/lmc/cluster/runs', {})).toBe(false);
        expect(await allowsRuntimeHttp(confScope, 'POST', '/v1/lmc/machines/m1/runs', {})).toBe(false);
        expect(await allowsRuntimeHttp(confScope, 'POST', '/v1/kv', { mutations: [] })).toBe(false);
        expect(await allowsRuntimeHttp(confScope, 'POST', '/v1/lmc/feedback', { title: 't', board: 'plaza' })).toBe(false);
        expect(await allowsRuntimeHttp(confScope, 'POST', '/v1/lmc/feedback', { title: 't', board: 'feedback' })).toBe(true);
        expect(await allowsRuntimeHttp(confScope, 'POST', '/v1/lmc/marketplace/custom', { name: 'leak' })).toBe(false);
        expect(await allowsRuntimeHttp(confScope, 'GET', '/v1/lmc/ssh/profile')).toBe(false);
        expect(await allowsRuntimeHttp(confScope, 'GET', '/v1/lmc/executive/intelligence')).toBe(true);

        // Another normal session on the exact same account MUST NOT read a confidential session's transcript
        vi.spyOn(db.session, 'findUnique').mockResolvedValue({
            accountId: 'acct-boss',
            tag: createConfidentialSessionTag(),
        } as any);
        const otherScope = { sessionId: 'sess-normal', machineId: 'm1' };
        expect(await allowsRuntimeHttp(otherScope, 'GET', '/v3/sessions/sess-conf1/messages', undefined, undefined, 'acct-boss')).toBe(false);
        expect(await allowsRuntimeHttp(otherScope, 'GET', '/v1/lmc/sessions/sess-conf1/transcript', undefined, undefined, 'acct-boss')).toBe(false);
    });

    it('ranks Executive Home resources by personal openCount DESC with cold-start backfill and detects broken core links', async () => {
        const adminActor = { accountId: 'acct-admin', role: 'admin' as const, isExecutive: true, isResourceHubAdmin: true, displayName: 'Admin' };
        const execViewer = { accountId: 'acct-boss', role: 'member' as const, isExecutive: true };
        const r1 = nativeResourceHubStore.createResource({
            id: 'core-a', kind: 'link', name: 'Core Dashboard A', project: 'General', type: 'Dashboard', url: 'https://example.internal/a',
        }, adminActor, 1_000);
        const r2 = nativeResourceHubStore.createResource({
            id: 'core-b', kind: 'link', name: 'Core Admin B', project: 'General', type: 'Tool', url: 'https://example.internal/b',
        }, adminActor, 2_000);
        const r3 = nativeResourceHubStore.createResource({
            id: 'core-c', kind: 'link', name: 'Other Report C', project: 'General', type: 'Report', url: 'https://example.internal/c',
        }, adminActor, 3_000);

        // Cold start: executive has 0 opens -> falls back to configured default order
        const coldDeck = nativeResourceHubStore.buildExecutiveResourceDeck(execViewer, undefined, {
            defaultPinnedResourceIds: [r1.id, r2.id],
        });
        expect(coldDeck.frequentResources?.map((r) => r.id)).toEqual([r1.id, r2.id]);
        expect(coldDeck.defaultCoreResources?.map((r) => r.id)).toEqual([r1.id, r2.id]);

        // After opening r3 three times and r2 once -> r3 rises to #1, r2 #2, r1 backfilled #3
        nativeResourceHubStore.recordView(r3.id, execViewer, 4_000);
        nativeResourceHubStore.recordView(r3.id, execViewer, 5_000);
        nativeResourceHubStore.recordView(r3.id, execViewer, 6_000);
        nativeResourceHubStore.recordView(r2.id, execViewer, 7_000);

        const warmDeck = nativeResourceHubStore.buildExecutiveResourceDeck(execViewer, undefined, {
            defaultPinnedResourceIds: [r1.id, r2.id],
        });
        expect(warmDeck.frequentResources?.map((r) => r.id)).toEqual([r3.id, r2.id, r1.id]);
        expect(warmDeck.frequentResources?.[0]?.myOpenCount).toBe(3);

        // Core resource health watchdog detects missing ID and deduplicates concurrent callers via singleflight + cooldown
        const alerts: Array<{ maintainerAccountId: string; count: number }> = [];
        const cfg = ExecutiveHomeConfigSchema.parse({
            defaultPinnedResourceIds: [r1.id, 'deleted-core-id'],
            resourceMaintainerAccountId: 'acct-maintainer',
        });
        const concurrentRuns = await Promise.all(
            Array.from({ length: 5 }, () => checkExecutiveCoreResourcesAndAlert(cfg, {
                probeExternalLinks: false,
                inspectHealth: (ids) => nativeResourceHubStore.inspectCoreResourceHealth(ids),
                sendMaintainerAlert: async ({ maintainerAccountId, issues }) => {
                    await new Promise((resolve) => setTimeout(resolve, 15));
                    alerts.push({ maintainerAccountId, count: issues.length });
                    return true;
                },
            })),
        );
        expect(concurrentRuns[0]?.issues).toHaveLength(1);
        expect(concurrentRuns[0]?.issues[0]?.id).toBe('deleted-core-id');
        expect(concurrentRuns[0]?.issues[0]?.status).toBe('missing');
        expect(concurrentRuns[0]?.alertSent).toBe(true);
        expect(alerts).toHaveLength(1);

        const second = await checkExecutiveCoreResourcesAndAlert(cfg, {
            probeExternalLinks: false,
            inspectHealth: (ids) => nativeResourceHubStore.inspectCoreResourceHealth(ids),
            sendMaintainerAlert: async ({ maintainerAccountId, issues }) => {
                alerts.push({ maintainerAccountId, count: issues.length });
                return true;
            },
        });
        expect(second.alertSent).toBe(false);
        expect(second.skippedReason).toBe('cooldown');
        expect(alerts).toHaveLength(1);
    });

    it('blocks loopback/link-local/expanded-IPv6 SSRF targets and pins DNS resolution while permitting intranet portals', async () => {
        expect(isBlockedProbeIp('127.0.0.1')).toBe(true);
        expect(isBlockedProbeIp('::1')).toBe(true);
        expect(isBlockedProbeIp('0:0:0:0:0:0:0:1')).toBe(true);
        expect(isBlockedProbeIp('0000::0001')).toBe(true);
        expect(isBlockedProbeIp('0:0:0:0:0:ffff:127.0.0.1')).toBe(true);
        expect(isBlockedProbeIp('::ffff:7f00:1')).toBe(true);
        expect(isBlockedProbeIp('0:0:0:0:0:ffff:169.254.169.254')).toBe(true);
        expect(isBlockedProbeIp('::ffff:100.100.100.200')).toBe(true);
        expect(isBlockedProbeIp('::ffff:0:127.0.0.1')).toBe(true);
        expect(isBlockedProbeIp('64:ff9b::127.0.0.1')).toBe(true);
        expect(isBlockedProbeIp('2002:7f00:0001::1')).toBe(true);
        expect(isBlockedProbeIp('169.254.169.254')).toBe(true);
        expect(isBlockedProbeIp('100.100.100.200')).toBe(true);
        expect(isBlockedProbeIp('fd00:ec2::254')).toBe(true);
        expect(isBlockedProbeIp('fd00:0ec2:0000:0000:0000:0000:0000:0254')).toBe(true);
        expect(isBlockedProbeIp('fe80::1')).toBe(true);
        // Intranet RFC1918 and RFC 6598 overlay (non-IMDS) stay permitted for internal portals
        expect(isBlockedProbeIp('10.20.30.40')).toBe(false);
        expect(isBlockedProbeIp('192.168.10.20')).toBe(false);
        expect(isBlockedProbeIp('::ffff:192.168.10.20')).toBe(false);
        expect(isBlockedProbeIp('100.64.0.10')).toBe(false);

        expect((await validateSafeProbeUrl('http://127.0.0.1:4193/health')).ok).toBe(false);
        expect((await validateSafeProbeUrl('http://localhost:3000/')).ok).toBe(false);
        expect((await validateSafeProbeUrl('http://metadata.google.internal/')).ok).toBe(false);
        expect((await validateSafeProbeUrl('http://169.254.169.254/latest/meta-data')).ok).toBe(false);
        expect((await validateSafeProbeUrl('http://[::1]:8080/')).ok).toBe(false);
        expect((await validateSafeProbeUrl('http://[0:0:0:0:0:0:0:1]:8080/')).ok).toBe(false);
        expect((await validateSafeProbeUrl('http://[0:0:0:0:0:ffff:127.0.0.1]:8080/')).ok).toBe(false);
        expect((await validateSafeProbeUrl('http://evil.example/', async () => [{ address: '127.0.0.1' }])).ok).toBe(false);
        expect((await validateSafeProbeUrl('http://evil6.example/', async () => [{ address: '0:0:0:0:0:ffff:169.254.169.254' }])).ok).toBe(false);
        expect((await validateSafeProbeUrl('http://10.0.0.5:8080/')).ok).toBe(true);
        expect((await validateSafeProbeUrl('http://portal.local:8080/', async () => [{ address: '192.168.10.20' }])).ok).toBe(true);
        expect((await validateSafeProbeUrl('https://portal.example/', async () => [{ address: '203.0.113.10' }])).ok).toBe(true);

        // probeUrlSafe pins resolved IP onto the request, falls back across validated dual-stack addresses,
        // enforces DNS timeout budget, and blocks expanded-IPv6 redirect hops
        const seenPinned: Array<{ host: string; pinnedAddress: string; pinnedFamily: 4 | 6 }> = [];
        const redirectBlocked = await probeUrlSafe(
            'https://portal.example/start',
            2000,
            async () => [{ address: '203.0.113.10' }],
            async (req) => {
                seenPinned.push({ host: req.url.hostname, pinnedAddress: req.pinnedAddress, pinnedFamily: req.pinnedFamily });
                return { status: 302, headers: { location: 'http://[0:0:0:0:0:ffff:127.0.0.1]:9090/metrics' }, body: '' };
            },
        );
        expect(seenPinned).toEqual([{ host: 'portal.example', pinnedAddress: '203.0.113.10', pinnedFamily: 4 }]);
        expect(redirectBlocked.ok).toBe(false);
        expect(redirectBlocked.detail).toContain('受限网段');

        // Dual-stack fallback: first validated IPv6 target fails connect -> succeeds on second validated IPv4 target
        const attemptedIps: string[] = [];
        const fallbackOk = await probeUrlSafe(
            'https://dualstack.example/health',
            2000,
            async () => [{ address: '2001:db8::10' }, { address: '203.0.113.20' }],
            async (req) => {
                attemptedIps.push(`${req.pinnedAddress}:${req.pinnedFamily}`);
                if (req.pinnedFamily === 6) throw new Error('ECONNREFUSED');
                return { status: 200, headers: {}, body: '' };
            },
        );
        expect(fallbackOk.ok).toBe(true);
        expect(attemptedIps).toEqual(['2001:db8::10:6', '203.0.113.20:4']);

        // DNS resolution is bounded by the overall probe timeout
        const dnsStart = Date.now();
        const dnsTimeoutRes = await probeUrlSafe(
            'https://slow-dns.example/',
            250,
            async () => new Promise((resolve) => setTimeout(() => resolve([{ address: '203.0.113.10' }]), 900)),
        );
        expect(dnsTimeoutRes.ok).toBe(false);
        expect(dnsTimeoutRes.detail).toBe('连接超时');
        expect(Date.now() - dnsStart).toBeLessThan(650);
    });

    it('hydrates hourly server telemetry honestly, flags missing machineId as unknown, and injects submit optimize contract', async () => {
        const cfg = ExecutiveHomeConfigSchema.parse({
            defaultPinnedResourceIds: [],
            infraLedger: {
                servers: [
                    { id: 'srv-1', name: 'Node A', role: 'Compute', machineId: 'm-live-1', fallbackCpuPercent: 20, fallbackRamPercent: 30 },
                    { id: 'srv-missing', name: 'Node B', role: 'App', machineId: 'm-missing-2', fallbackCpuPercent: 15, fallbackRamPercent: 25 },
                ],
                projects: [
                    { id: 'p1', name: 'Portal', serverId: 'srv-1', creator: 'Alice', maintainer: 'Bob', status: 'online', repoUrl: null },
                ],
            },
        });
        const baseTime = 3_600_000 * 100 + 60_000;
        const h1 = await hydrateExecutiveHomeConfig(cfg, [{
            machineId: 'm-live-1',
            active: true,
            cpuPercent: 92,
            ramPercent: 61.2,
            diskPercent: 55,
            checkedAt: baseTime,
        }], baseTime);
        // Repeated refresh inside the same hour with lower CPU must keep the hour's worst status ('warn') and exactly 24 hourly buckets
        const h2 = await hydrateExecutiveHomeConfig(cfg, [{
            machineId: 'm-live-1',
            active: true,
            cpuPercent: 42.4,
            ramPercent: 61.2,
            diskPercent: 55,
            checkedAt: baseTime + 30_000,
        }], baseTime + 30_000);
        expect(h1.infraLedger?.servers[0]?.liveStatus).toBe('degraded');
        expect(h2.infraLedger?.servers[0]?.liveStatus).toBe('online');
        expect(h2.infraLedger?.servers[0]?.cpuPercent).toBe(42);
        expect(h2.infraLedger?.servers[0]?.ramPercent).toBe(61);
        expect(h2.infraLedger?.servers[0]?.telemetrySource).toBe('live_agent');
        expect(h2.infraLedger?.servers[0]?.stability24h).toHaveLength(24);
        expect(h2.infraLedger?.servers[0]?.stability24h[23]).toBe('warn');
        // Missing machineId MUST NOT fake online
        expect(h2.infraLedger?.servers[1]?.liveStatus).toBe('unknown');
        expect(h2.infraLedger?.servers[1]?.telemetrySource).toBe('unavailable');
        expect(h2.infraLedger?.servers[1]?.cpuPercent).toBeNull();

        const pack = await buildQuickAskContextPack({
            question: '把首页资源卡片改紧凑一点',
            focusKind: 'optimize',
            viewer: { accountId: 'acct-boss', role: 'member', canViewAllBriefings: true, canManage: false },
            issue: null,
            executiveHome: h2,
        });
        expect(pack.prompt).toContain('manage_feedback');
        expect(pack.prompt).toContain('action="submit"');
        expect(pack.prompt).toContain('board="feedback"');
        expect(pack.prompt).not.toContain('action="create"');
        expect(pack.prompt).toContain('预计 1 天内修改好');
        expect(pack.sourcesUsed).toContain('executive_home');
    });
});
