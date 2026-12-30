import { describe, expect, it, vi } from 'vitest';

vi.mock('@/sync/apiAccounts', () => ({ accountRequest: vi.fn() }));
vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => null } }));
vi.mock('@/text', () => ({ t: (key: string) => key.split('.').pop() }));
const opened = vi.hoisted(() => ({ file: vi.fn(), web: vi.fn(), hub: vi.fn(), toast: vi.fn(), connected: false }));
vi.mock('@/components/SavedFileDialog', () => ({ openSavedFile: opened.file }));
vi.mock('@/sync/adminSharingOverview', () => ({ getAdminSharingOverviewSnapshot: () => ({ resourceHub: opened.connected }) }));
vi.mock('@/sync/storage', () => ({ storage: { getState: () => ({ sessions: { s1: {} } }) } }));
vi.mock('@/utils/openExternalUrl', () => ({ openExternalUrl: opened.web, isSafeExternalUrl: (url: string) => { try { return ['http:', 'https:'].includes(new URL(url).protocol); } catch { return false; } } }));
vi.mock('../Toast', () => ({ showToast: opened.toast }));
vi.mock('../resourceHub/resourceHubController', () => ({ openHubResource: opened.hub }));

import type { DigitalSpecialist, SpecialistRun } from '@/sync/apiSpecialists';
import { openDeliverable } from './openDeliverable';
import { activeTriggers, arrangeRuns, exclusiveScopeSummary, formFor, formProblem, inputFrom, pickMachine, specialistAccessScope, specialistErrorText, type SpecialistForm } from './specialistsModel';

const run = (id: string, status: SpecialistRun['status'], canApprove = false, specialistId = 'a') => ({ id, status, canApprove, specialistId, pendingApproval: status === 'needs_approval' ? { id: 'p' } : null }) as unknown as SpecialistRun;
const ids = (runs: SpecialistRun[]) => runs.map((item) => item.id);

describe('ledger', () => {
    const runs = [run('1', 'running'), run('2', 'needs_approval', true), run('3', 'completed', true), run('4', 'needs_approval', false, 'b'), run('5', 'failed'), run('6', 'queued')];
    it('puts what waits for me first, and a linked run before that', () => {
        expect(ids(arrangeRuns(runs, 'all', null, null))).toEqual(['2', '1', '3', '4', '5', '6']);
        expect(ids(arrangeRuns(runs, 'all', null, '5'))).toEqual(['5', '2', '1', '3', '4', '6']);
        expect(ids(arrangeRuns(runs, 'mine', null, null))).toEqual(['2']);
        // Someone else's decision is still work under way for me.
        expect(ids(arrangeRuns(runs, 'running', null, null))).toEqual(['1', '4', '6']);
        expect(ids(arrangeRuns(runs, 'done', null, null))).toEqual(['3']);
        expect(ids(arrangeRuns(runs, 'all', 'b', null))).toEqual(['4']);
    });
});

const machines = [{ id: 'm1', name: 'One', online: true, defaultDirectory: '/one', agents: ['agy' as const, 'claude' as const] }, { id: 'm2', name: 'Two', online: false, defaultDirectory: '/two', agents: ['codex' as const] }];
const filled = (patch: Partial<SpecialistForm> = {}): SpecialistForm => ({ ...formFor(null, 'me', 'T'), name: ' Ana ', role: 'QA', duty: 'Checks', machineId: 'm1', directory: '/one', ...patch });
const stored = { ownerAccountId: 'o', approverAccountIds: ['x'], audience: { mode: 'targeted', deptIds: ['d'], accountIds: [], excludeAccountIds: ['e'] }, execution: { machineId: 'm1', directory: '/w', agent: 'agy', model: 'm', effort: 'high', useWorktree: false, permissionMode: 'read-only', allowedMarketplaceItemIds: [], systemInstructions: '' }, triggers: { manualEnabled: true, schedule: { enabled: true, cronExpression: '0 9 * * *', timezone: 'UTC', prompt: 'go' }, webhook: { enabled: true, provider: 'github', webhookUrl: 'u', hasSecret: true, promptTemplate: 'P' } }, delivery: { showInReadingRoom: true, notifyOwnerOnComplete: false } } as unknown as DigitalSpecialist;

describe('the edit form', () => {
    it('fills in the folder of a machine, but not over one that was written by hand', () => {
        const first = pickMachine(filled({ machineId: '', directory: '' }), 'm1', machines);
        expect([first.directory, first.agent]).toEqual(['/one', 'agy']);
        const second = pickMachine(first, 'm2', machines);
        expect([second.directory, second.agent]).toEqual(['/two', 'codex']);
        expect(pickMachine({ ...first, directory: '/mine' }, 'm2', machines).directory).toBe('/mine');
    });

    it('names the first thing that is missing and allows owner/approver-only exclusive specialists', () => {
        expect(formProblem(filled())).toBeNull();
        expect(formProblem(filled({ name: 'A' }))?.field).toBe('name');
        // Exclusive staff with no extra departments/members is valid (restricted to owner, approvers & admins).
        expect(formProblem(filled({ targeted: true }))).toBeNull();
        expect(formProblem(filled({ directory: ' ' }))?.field).toBe('directory');
        expect(formProblem(filled({ scheduled: true, cron: '0 9 * *', schedulePrompt: 'x' }))?.field).toBe('cron');
        expect(formProblem(filled({ scheduled: true }))?.field).toBe('schedulePrompt');
        expect(formProblem(filled({ cron: '' }))).toBeNull();
    });

    it('derives public vs exclusive accessScope and summarizes exclusive authorization', () => {
        expect(specialistAccessScope(stored)).toBe('exclusive');
        expect(specialistAccessScope({ accessScope: 'public', audience: { mode: 'all', deptIds: [], accountIds: [], excludeAccountIds: [] } })).toBe('public');
        expect(exclusiveScopeSummary({ audience: { mode: 'targeted', deptIds: [], accountIds: [], excludeAccountIds: [] } })).toBe('exclusiveOwnerOnly');
        expect(exclusiveScopeSummary({ audience: { mode: 'targeted', deptIds: ['d1'], accountIds: ['m1', 'm2'], excludeAccountIds: [] } })).toBe('exclusiveDeptCount · exclusiveMemberCount');
    });

    it('sends a new specialist without what was never set up', () => {
        const input = inputFrom(filled({ approverIds: ['me', 'you'] }), null);
        expect(input).toMatchObject({ name: 'Ana', ownerAccountId: 'me', approverAccountIds: ['you'], accessScope: 'public', audience: { mode: 'all' }, triggers: { manualEnabled: true, schedule: null, webhook: null }, execution: { permissionMode: 'default' } });
        expect([input.execution.model, input.execution.effort]).toEqual([undefined, undefined]);
    });

    it('switches a trigger off without losing its settings, clears a model or effort, and keeps exclusions', () => {
        const form = { ...formFor(stored, 'me', 'T'), name: 'Ana', role: 'QA', duty: 'Checks', scheduled: false, webhook: false, model: '', effort: '' as const };
        const input = inputFrom(form, stored);
        expect(input.triggers).toEqual({ manualEnabled: true, schedule: { enabled: false, cronExpression: '0 9 * * *', timezone: 'UTC', prompt: 'go' }, webhook: { enabled: false, provider: 'github', promptTemplate: 'P' } });
        expect(input.execution).toMatchObject({ model: '', effort: null });
        expect(input.audience).toEqual({ mode: 'targeted', deptIds: ['d'], accountIds: [], excludeAccountIds: ['e'] });
        expect(activeTriggers(stored)).toEqual(['manual', 'schedule', 'webhook']);
    });

    it('explains known failures and passes the rest on', () => {
        expect(specialistErrorText({ code: 'specialist_busy' })).toBe('errBusy');
        expect(specialistErrorText(Object.assign(new Error('x'), { name: 'TimeoutError' }))).toBe('errTimeout');
        expect(specialistErrorText(new Error('disk full'))).toBe('disk full');
    });
});

describe('deliverables', () => {
    it('opens files, chats and web pages, and nothing else', async () => {
        const chat = vi.fn();
        const id = '3f2b8c1e-1111-4222-8333-444455556666';
        openDeliverable({ url: `/saved-files/${id}`, kind: 'file' }, chat);
        expect(opened.file).toHaveBeenCalledWith(id);
        openDeliverable({ url: '/session/s1', kind: 'link' }, chat);
        openDeliverable({ url: '/session/other', kind: 'link' }, chat);
        expect([chat.mock.calls, opened.toast.mock.calls]).toEqual([[['s1']], [['sessionHidden', 'info']]]);
        for (const url of ['javascript:alert(1)', 'file:///etc/passwd', '//evil.example', '/v1/lmc/accounts']) openDeliverable({ url, kind: 'link' }, chat);
        expect(opened.web).not.toHaveBeenCalled();
        openDeliverable({ url: 'https://example.com/a', kind: 'resource_hub' }, chat);
        expect(opened.web).toHaveBeenCalledWith('https://example.com/a');
        opened.connected = true;
        openDeliverable({ url: 'https://example.com/b', kind: 'resource_hub' }, chat);
        await vi.waitFor(() => expect(opened.hub).toHaveBeenCalledWith('https://example.com/b'));
    });
});
