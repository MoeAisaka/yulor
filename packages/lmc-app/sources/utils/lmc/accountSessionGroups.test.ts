import { vi, describe, expect, it } from 'vitest';
vi.mock('@/sync/persistence', () => ({ loadSettings: () => ({ settings: {} }) }));
import type { Session } from '@/sync/storageTypes';
import { filterAccountGroupsByIdentity, partitionSessionsByAccount, shouldUseMemberSessionsFolder, summarizeAccountSessionGroups } from './accountSessionGroups';

function makeSession(overrides: Partial<Session> & { id: string }): Session {
    return {
        id: overrides.id,
        seq: 1,
        createdAt: overrides.createdAt ?? 1_700_000_000_000,
        updatedAt: overrides.updatedAt ?? 1_700_000_000_000,
        active: overrides.active ?? true,
        activeAt: overrides.activeAt ?? 1_700_000_000_000,
        metadata: overrides.metadata ?? {
            path: '/workspace',
            host: 'MacMini',
            machineId: 'machine-1',
            flavor: 'agy',
            name: overrides.id,
        },
        metadataVersion: 1,
        agentState: overrides.agentState ?? null,
        agentStateVersion: 1,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        ownerAccountId: overrides.ownerAccountId,
        shared: overrides.shared,
        accessActions: overrides.accessActions,
        ...(overrides.identityKind ? { identityKind: overrides.identityKind, specialistId: overrides.specialistId, badgeNumber: overrides.badgeNumber, specialistAvatarUrl: overrides.specialistAvatarUrl, ownerDisplayName: overrides.ownerDisplayName } : {}),
    };
}

describe('partitionSessionsByAccount', () => {
    const memberNameById = {
        admin: 'owner',
        m1: 'alice',
        m2: 'bob',
    };

    it('partitions all 5 sharing cases cleanly with zero duplicates and preserves Hub groups', () => {
        const ownPrivate = makeSession({ id: 'own-1', ownerAccountId: 'admin', createdAt: 100 });
        const ownHubSharedToAlice = makeSession({
            id: 'hub-alice',
            ownerAccountId: 'admin',
            createdAt: 200,
            metadata: {
                path: '/workspace',
                host: 'MacMini',
                machineId: 'machine-1',
                flavor: 'agy',
                name: 'Hub Alice',
                orchestration: {
                    role: 'hub',
                    workers: [{ sessionId: 'worker-alice', boundAt: 200, boundBy: 'manual' }],
                },
            } as any,
        });
        const workerForAliceHub = makeSession({
            id: 'worker-alice',
            ownerAccountId: 'admin',
            createdAt: 210,
            metadata: {
                path: '/workspace',
                host: 'MacMini',
                machineId: 'machine-1',
                flavor: 'agy',
                name: 'Worker Alice',
                orchestration: {
                    role: 'worker',
                    hub: { sessionId: 'hub-alice', boundAt: 200, boundBy: 'manual' },
                },
            } as any,
        });
        const memberCreatedOnSharedDevice = makeSession({
            id: 'alice-shared-dev',
            ownerAccountId: 'm1',
            shared: true,
            accessActions: ['read'],
            createdAt: 300,
            metadata: {
                path: '/shared',
                host: 'MacMini',
                machineId: 'machine-1',
                flavor: 'agy',
                name: 'Alice New Chat',
                sharedDevice: true,
            },
        });
        const memberManuallySharedToAdmin = makeSession({
            id: 'bob-manual-share',
            ownerAccountId: 'm2',
            shared: true,
            accessActions: ['read', 'send'],
            createdAt: 400,
            metadata: {
                path: '/bob',
                host: 'BobMac',
                machineId: 'machine-2',
                flavor: 'claude',
                name: 'Bob Collab Chat',
            },
        });
        const multiRecipientSession = makeSession({
            id: 'team-multi',
            ownerAccountId: 'admin',
            createdAt: 500,
        });

        const result = partitionSessionsByAccount({
            sessions: [
                ownPrivate,
                ownHubSharedToAlice,
                workerForAliceHub,
                memberCreatedOnSharedDevice,
                memberManuallySharedToAdmin,
                multiRecipientSession,
            ],
            isAdmin: true,
            groupByAccount: true,
            currentAccountId: 'admin',
            outboundGrantsBySessionId: {
                'hub-alice': [{ accountId: 'm1', actions: ['read', 'send'] }],
                'team-multi': [
                    { accountId: 'm1', actions: ['read', 'send'] },
                    { accountId: 'm2', actions: ['read'] },
                ],
            },
            memberNameById,
            unknownAccountLabel: 'Other account',
            isArchived: () => false,
        });

        // Case 1: own unshared stays at top
        expect(result.ownHubs).toHaveLength(0);
        expect(result.ownRest.map((s) => s.id)).toEqual(['own-1']);

        // Case 5: multi-recipient moves to dedicated Multi-Shared section
        expect(result.multiShared?.totalCount).toBe(1);
        expect(result.multiShared?.sessions.map((s) => s.id)).toEqual(['team-multi']);
        expect(result.shareLabelBySessionId['team-multi']).toEqual({ kind: 'outbound-multi', count: 2, grouped: true });

        // Cases 2, 3, 4: grouped by member account with zero duplicates
        expect(result.accountGroups.map((g) => g.accountName)).toEqual(['alice', 'bob']);

        const aliceGroup = result.accountGroups[0];
        expect(aliceGroup.hubs).toHaveLength(1);
        expect(aliceGroup.hubs[0].hub.id).toBe('hub-alice');
        expect(aliceGroup.hubs[0].workers.map((w) => w.id)).toEqual(['worker-alice']);
        expect(aliceGroup.sessions.map((s) => s.id)).toEqual(['alice-shared-dev']);
        expect(aliceGroup.totalCount).toBe(3);
        expect(result.shareLabelBySessionId['hub-alice']).toEqual({ kind: 'outbound-collab' });
        expect(result.shareLabelBySessionId['alice-shared-dev']).toEqual({ kind: 'member-device-readonly' });

        const bobGroup = result.accountGroups[1];
        expect(bobGroup.sessions.map((s) => s.id)).toEqual(['bob-manual-share']);
        expect(bobGroup.totalCount).toBe(1);
        expect(result.shareLabelBySessionId['bob-manual-share']).toEqual({ kind: 'inbound-collab' });
    });

    it('falls back to original flat layout with explicit directional labels when groupByAccount is false', () => {
        const ownShared = makeSession({ id: 'own-shared', ownerAccountId: 'admin' });
        const incoming = makeSession({
            id: 'incoming-1',
            ownerAccountId: 'm1',
            shared: true,
            accessActions: ['read'],
        });

        const flatAdmin = partitionSessionsByAccount({
            sessions: [ownShared, incoming],
            isAdmin: true,
            groupByAccount: false,
            currentAccountId: 'admin',
            outboundGrantsBySessionId: {
                'own-shared': [{ accountId: 'm1', actions: ['read'] }],
            },
            memberNameById,
            unknownAccountLabel: 'Other account',
            isArchived: () => false,
        });

        expect(flatAdmin.accountGroups).toHaveLength(0);
        expect(flatAdmin.multiShared).toBeNull();
        expect(flatAdmin.ownRest.map((s) => s.id)).toEqual(['own-shared', 'incoming-1']);
        expect(flatAdmin.shareLabelBySessionId['own-shared']).toEqual({
            kind: 'outbound-flat',
            targetName: 'alice',
            collaborative: false,
        });
        expect(flatAdmin.shareLabelBySessionId['incoming-1']).toEqual({
            kind: 'inbound-from',
            ownerName: 'alice',
            collaborative: false,
        });

        const flatMember = partitionSessionsByAccount({
            sessions: [incoming],
            isAdmin: false,
            groupByAccount: false,
            currentAccountId: 'm2',
            outboundGrantsBySessionId: {},
            memberNameById,
            unknownAccountLabel: 'Other account',
            isArchived: () => false,
        });
        expect(flatMember.accountGroups).toHaveLength(0);
        expect(flatMember.ownRest.map((s) => s.id)).toEqual(['incoming-1']);
        expect(flatMember.shareLabelBySessionId['incoming-1']).toEqual({
            kind: 'inbound-from',
            ownerName: 'alice',
            collaborative: false,
        });
    });

    it('applies unified member partitioning for non-admin members when groupByAccount is true', () => {
        const memberOwnActive = makeSession({ id: 'm1-own-act', ownerAccountId: 'm1', createdAt: 100 });
        const memberOwnArchived = makeSession({ id: 'm1-own-arch', ownerAccountId: 'm1', createdAt: 110 });
        const sharedFromAdmin = makeSession({
            id: 'from-admin',
            ownerAccountId: 'admin',
            shared: true,
            accessActions: ['read', 'send'],
            createdAt: 200,
        });
        const sharedFromBobArchived = makeSession({
            id: 'from-bob-arch',
            ownerAccountId: 'm2',
            shared: true,
            accessActions: ['read'],
            createdAt: 300,
        });

        const archivedIds = new Set(['m1-own-arch', 'from-bob-arch']);
        const res = partitionSessionsByAccount({
            sessions: [memberOwnActive, memberOwnArchived, sharedFromAdmin, sharedFromBobArchived],
            isAdmin: false,
            groupByAccount: true,
            currentAccountId: 'm1',
            outboundGrantsBySessionId: {},
            memberNameById,
            unknownAccountLabel: 'Other account',
            isArchived: (s) => archivedIds.has(s.id),
        });

        expect(res.ownRest.map((s) => s.id)).toEqual(['m1-own-act']);
        expect(res.ownArchived.map((s) => s.id)).toEqual(['m1-own-arch']);
        expect(res.multiShared).toBeNull();
        expect(res.accountGroups.map((g) => g.accountName)).toEqual(['bob', 'owner']);

        const bobGroup = res.accountGroups[0];
        expect(bobGroup.sessions).toEqual([]);
        expect(bobGroup.archived.map((s) => s.id)).toEqual(['from-bob-arch']);
        expect(res.shareLabelBySessionId['from-bob-arch']).toEqual({ kind: 'inbound-readonly' });

        const ownerGroup = res.accountGroups[1];
        expect(ownerGroup.sessions.map((s) => s.id)).toEqual(['from-admin']);
        expect(ownerGroup.archived).toEqual([]);
        expect(res.shareLabelBySessionId['from-admin']).toEqual({ kind: 'inbound-collab' });
    });

    it('routes archived sessions into each owning member account group instead of mixing them into the admin bottom Archived section', () => {
        const ownArchived = makeSession({ id: 'own-arch', ownerAccountId: 'admin', createdAt: 100 });
        const aliceActive = makeSession({ id: 'alice-act', ownerAccountId: 'm1', shared: true, accessActions: ['read', 'send'], createdAt: 200 });
        const aliceArchived = makeSession({ id: 'alice-arch', ownerAccountId: 'm1', shared: true, accessActions: ['read', 'send'], createdAt: 210 });
        const bobArchivedOnly = makeSession({ id: 'bob-arch', ownerAccountId: 'm2', shared: true, accessActions: ['read'], createdAt: 300 });
        const multiArchived = makeSession({ id: 'multi-arch', ownerAccountId: 'admin', createdAt: 400 });

        const archivedIds = new Set(['own-arch', 'alice-arch', 'bob-arch', 'multi-arch']);
        const res = partitionSessionsByAccount({
            sessions: [ownArchived, aliceActive, aliceArchived, bobArchivedOnly, multiArchived],
            isAdmin: true,
            groupByAccount: true,
            currentAccountId: 'admin',
            outboundGrantsBySessionId: {
                'multi-arch': [
                    { accountId: 'm1', actions: ['read'] },
                    { accountId: 'm2', actions: ['read'] },
                ],
            },
            memberNameById,
            unknownAccountLabel: 'Other account',
            isArchived: (s) => archivedIds.has(s.id),
        });

        // Owner bottom archived keeps ONLY owner's own archived sessions
        expect(res.ownArchived.map((s) => s.id)).toEqual(['own-arch']);

        // Multi-shared group keeps its own archived bucket
        expect(res.multiShared?.totalCount).toBe(0);
        expect(res.multiShared?.archived.map((s) => s.id)).toEqual(['multi-arch']);

        // Alice has 1 active + 1 archived under her account section; Bob still appears for his archived session
        expect(res.accountGroups.map((g) => g.accountName)).toEqual(['alice', 'bob']);
        expect(res.accountGroups[0].sessions.map((s) => s.id)).toEqual(['alice-act']);
        expect(res.accountGroups[0].archived.map((s) => s.id)).toEqual(['alice-arch']);
        expect(res.accountGroups[1].sessions).toEqual([]);
        expect(res.accountGroups[1].archived.map((s) => s.id)).toEqual(['bob-arch']);
    });

    it('summarizes member account groups and enables the top-level member folder only for admins with member groups', () => {
        const aliceActive = makeSession({ id: 'alice-act', ownerAccountId: 'm1', shared: true, accessActions: ['read', 'send'], createdAt: 200 });
        const aliceOutboundAttention = makeSession({
            id: 'alice-attn',
            ownerAccountId: 'admin',
            createdAt: 210,
            agentState: { requests: { r1: { tool: 'Bash', arguments: {}, createdAt: 210 } } } as any,
        });
        const bobArchivedOnly = makeSession({ id: 'bob-arch', ownerAccountId: 'm2', shared: true, accessActions: ['read'], createdAt: 300 });

        const res = partitionSessionsByAccount({
            sessions: [aliceActive, aliceOutboundAttention, bobArchivedOnly],
            isAdmin: true,
            groupByAccount: true,
            currentAccountId: 'admin',
            outboundGrantsBySessionId: {
                'alice-attn': [{ accountId: 'm1', actions: ['read', 'send'] }],
            },
            memberNameById,
            unknownAccountLabel: 'Other account',
            isArchived: (s) => s.id === 'bob-arch',
        });

        expect(summarizeAccountSessionGroups(res.accountGroups)).toEqual({
            memberCount: 2,
            humanCount: 2,
            specialistCount: 0,
            activeCount: 2,
            archivedCount: 1,
            attentionCount: 1,
        });
        expect(shouldUseMemberSessionsFolder(true, res.accountGroups)).toBe(true);
        expect(shouldUseMemberSessionsFolder(false, res.accountGroups)).toBe(false);
        expect(shouldUseMemberSessionsFolder(true, [])).toBe(false);
    });

    it('hides pre-warmed empty Quick Ask sessions (seq === 0) until a message is sent', () => {
        const emptyQa = makeSession({
            id: 'qa-empty',
            ownerAccountId: 'admin',
            metadata: { path: '/workspace', host: 'MacMini', machineId: 'm1', flavor: 'agy', name: 'Quick Ask', loungeQuickAsk: { mode: 'quick_ask' } } as any,
        });
        emptyQa.seq = 0;
        const usedQa = makeSession({
            id: 'qa-used',
            ownerAccountId: 'admin',
            metadata: { path: '/workspace', host: 'MacMini', machineId: 'm1', flavor: 'agy', name: 'Quick Ask Used', loungeQuickAsk: { mode: 'quick_ask' } } as any,
        });
        usedQa.seq = 2;
        const res = partitionSessionsByAccount({
            sessions: [emptyQa, usedQa],
            isAdmin: false,
            groupByAccount: false,
            currentAccountId: 'admin',
            outboundGrantsBySessionId: {},
            memberNameById,
            unknownAccountLabel: 'Other account',
            isArchived: () => false,
        });
        expect(res.ownRest.map((s) => s.id)).toEqual(['qa-used']);
    });

    describe('digital staff', () => {
        const run = { path: '/w', host: 'h', specialist: { specialistId: 'sp_1', runId: 'r1' } } as any;
        const staff = (id: string, extra: Partial<Session> = {}) => makeSession({ id, shared: true, ownerAccountId: 'svc', accessActions: ['read'], metadata: run, identityKind: 'specialist', specialistId: 'sp_1', badgeNumber: 7, specialistAvatarUrl: '/a.png', ownerDisplayName: 'Alice', ...extra });
        const human = makeSession({ id: 'h1', shared: true, ownerAccountId: 'm1', accessActions: ['read'], identityKind: 'human' });
        const split = (sessions: Session[], extra = {}) => partitionSessionsByAccount({ sessions, isAdmin: true, groupByAccount: true, currentAccountId: 'admin', outboundGrantsBySessionId: {}, memberNameById, unknownAccountLabel: 'Other account', splitHubs: false, showSpecialists: true, ...extra });

        it('stands in its own group after the people, with its badge, owner and name', () => {
            const { accountGroups, ownRest } = split([staff('s1'), staff('s2'), human], { specialistNameById: { sp_1: 'Ada' } });
            expect(ownRest).toEqual([]);
            expect(accountGroups.map(({ accountName, identityKind, sessions }) => [accountName, identityKind, sessions.length])).toEqual([['alice', undefined, 1], ['Ada', 'specialist', 2]]);
            expect(accountGroups[1]).toMatchObject({ specialistId: 'sp_1', badgeNumber: 7, specialistAvatarUrl: '/a.png', ownerDisplayName: 'Alice' });
            expect(split([staff('s1')]).accountGroups[0].accountName).toBe('AI · NO.0007');
            expect(summarizeAccountSessionGroups(accountGroups)).toMatchObject({ memberCount: 2, humanCount: 1, specialistCount: 1 });
            expect(['all', 'human', 'specialist'].map((filter) => filterAccountGroupsByIdentity(accountGroups, filter as any).map((group) => group.accountName))).toEqual([['alice', 'Ada'], ['alice'], ['Ada']]);
            expect(shouldUseMemberSessionsFolder(false, accountGroups)).toBe(true);
        });

        it('never lands among a person’s own chats, even where it runs under their account', () => {
            const hosted = split([staff('s1', { shared: false, ownerAccountId: 'admin' })]);
            expect([hosted.ownRest.length, hosted.accountGroups[0].identityKind]).toEqual([0, 'specialist']);
        });

        it('stays out of sight for everyone else, and on a server that does not say whose it is', () => {
            expect(split([staff('s1'), human], { showSpecialists: false }).accountGroups.map((group) => group.accountName)).toEqual(['alice']);
            expect(split([makeSession({ id: 'old', shared: true, ownerAccountId: 'svc', metadata: run })]).accountGroups).toEqual([]);
        });
    });
});
