import { describe, expect, it, vi } from 'vitest';
vi.mock('@/sync/persistence', () => ({ loadSettings: () => ({ settings: {} }) }));
import type { Machine, Session } from '@/sync/storageTypes';
import { collectNeedsAttentionItems } from './needsAttention';

function makeMachine(id: string, displayName: string): Machine {
    return {
        id,
        seq: 1,
        createdAt: 1,
        updatedAt: 1,
        active: true,
        activeAt: 1_000_000,
        metadata: { host: displayName, displayName, platform: 'darwin', happyCliVersion: '1.2.198', happyHomeDir: '/tmp', homeDir: '/tmp' },
        metadataVersion: 1,
        daemonState: null,
        daemonStateVersion: 0,
    };
}

function makeSession(overrides: Partial<Session> & { id: string; title: string; machineId?: string }): Session {
    const { id, title, machineId = 'm1', metadata: metaOverride, ...rest } = overrides;
    const mergedMetadata = {
        path: '/work/demo',
        host: 'MacMini',
        machineId,
        summary: { text: title, updatedAt: 10_000 },
        ...(metaOverride ?? {}),
    };
    return {
        id,
        seq: 1,
        createdAt: 1_000,
        updatedAt: 10_000,
        active: true,
        activeAt: 10_000,
        metadata: mergedMetadata,
        metadataVersion: 1,
        agentState: null,
        agentStateVersion: 0,
        thinking: false,
        thinkingAt: 0,
        presence: 'online',
        ...rest,
    };
}

describe('collectNeedsAttentionItems', () => {
    const machines = [makeMachine('m1', 'MacMini'), makeMachine('m2', 'Yukina-work')];

    it('prioritizes permission & browser handoff above input, task_review, and unread done', () => {
        const sessions: Session[] = [
            makeSession({
                id: 's-done',
                title: 'Finished Task',
                activeAt: 50_000,
                updatedAt: 50_000,
            }),
            makeSession({
                id: 's-review',
                title: 'Hub With Reported Worker',
                activeAt: 40_000,
                updatedAt: 40_000,
                metadata: {
                    path: '/work/hub',
                    host: 'MacMini',
                    machineId: 'm1',
                    orchestration: {
                        role: 'hub',
                        workers: [],
                        board: [
                            {
                                id: 't-1',
                                title: 'Worker task',
                                state: 'blocked',
                                attempt: 1,
                                counterpart: 'w-1',
                                firstAt: 10_000,
                                updatedAt: 40_000,
                            },
                        ],
                    },
                },
            }),
            makeSession({
                id: 's-browser',
                title: 'QR Sign-In Session',
                machineId: 'm2',
                activeAt: 30_000,
                updatedAt: 30_000,
                metadata: {
                    path: '/work/web',
                    host: 'Yukina-work',
                    machineId: 'm2',
                    activeBrowserHandoff: {
                        id: 'bh-1',
                        status: 'awaiting_handoff',
                        url: 'https://login.example.com',
                        title: 'Sign in',
                        reason: '请扫码登录钉钉后台',
                        viewport: { width: 1280, height: 900 },
                        tabCount: 1,
                        updatedAt: 30_000,
                    },
                },
            }),
            makeSession({
                id: 's-perm',
                title: 'Pending Bash Approval',
                activeAt: 20_000,
                updatedAt: 20_000,
                agentState: {
                    requests: {
                        r1: { tool: 'Bash', arguments: { command: 'npm run deploy' }, createdAt: 20_000 },
                    },
                },
            }),
            makeSession({
                id: 's-idle',
                title: 'Idle Already Read',
                activeAt: 60_000,
                updatedAt: 60_000,
            }),
        ];

        const summary = collectNeedsAttentionItems({
            sessions,
            machines,
            unreadSessionIds: new Set(['s-done']),
            now: 70_000,
        });

        expect(summary.urgentCount).toBe(3);
        expect(summary.doneCount).toBe(1);
        expect(summary.items.map((i) => i.sessionId)).toEqual([
            's-browser',
            's-perm',
            's-review',
            's-done',
        ]);
        expect(summary.items[0].kind).toBe('browser');
        expect(summary.items[0].machineName).toBe('Yukina-work');
        expect(summary.items[0].reasonText).toContain('扫码登录');
        expect(summary.items[1].kind).toBe('permission');
        expect(summary.items[2].kind).toBe('task_review');
        expect(summary.items[3].kind).toBe('done');
    });

    it('excludes locked and archived sessions so private/archived chats never leak', () => {
        const sessions: Session[] = [
            makeSession({
                id: 's-locked',
                title: 'Secret Locked',
                agentState: { requests: { r1: { tool: 'Bash', arguments: { command: 'ls' }, createdAt: 100 } } },
            }),
            makeSession({
                id: 's-archived',
                title: 'Manually Archived',
                metadata: {
                    path: '/work/old',
                    host: 'MacMini',
                    machineId: 'm1',
                    lifecycleState: 'archived',
                },
                agentState: { requests: { r1: { tool: 'Bash', arguments: { command: 'ls' }, createdAt: 100 } } },
            }),
        ];

        const summary = collectNeedsAttentionItems({
            sessions,
            machines,
            unreadSessionIds: new Set(['s-locked', 's-archived']),
            lockedSessionIds: ['s-locked'],
            now: 70_000,
        });

        expect(summary.items).toEqual([]);
        expect(summary.urgentCount).toBe(0);
        expect(summary.doneCount).toBe(0);
    });
});
