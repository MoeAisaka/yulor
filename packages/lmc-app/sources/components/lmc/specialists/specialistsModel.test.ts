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
import {
    activeTriggers, arrangeRuns, exclusiveScopeSummary, formFor, formProblem, inputFrom, matchesRosterFilter, mayLeadWorkers, memberInputFrom, memberPatchFrom, pickMachine, pickTier, specialistAccessScope,
    specialistErrorText, type FormRules, type SpecialistForm,
} from './specialistsModel';

const run = (id: string, status: SpecialistRun['status'], canApprove = false, specialistId = 'a') => ({ id, status, canApprove, specialistId, pendingApproval: status === 'needs_approval' ? { id: 'p' } : null }) as unknown as SpecialistRun;
const ids = (runs: SpecialistRun[]) => runs.map((item) => item.id);

it('round-trips admin backups, clears the last one with null and excludes them from member writes', () => {
    const form = formFor(null, 'me', '');
    expect(inputFrom(form, null).execution.allowedEngines).toBeNull();
    const saved = { ...inputFrom(form, null), execution: { ...inputFrom(form, null).execution, allowedEngines: ['agy', 'codex', 'claude'] } } as DigitalSpecialist;
    const editing = formFor(saved, 'me', '');
    expect(editing.fallbackEngines).toEqual(['codex', 'claude']);
    expect(inputFrom(editing, saved).execution.allowedEngines).toEqual(['agy', 'codex', 'claude']);
    expect(inputFrom({ ...editing, fallbackEnginesEdited: true, fallbackEngines: [] }, saved).execution.allowedEngines).toBeNull();
    expect(inputFrom({ ...editing, fallbackEngines: [] }, saved).execution.allowedEngines).toEqual(['agy', 'codex', 'claude']);
    expect(memberInputFrom(editing, saved, []).execution).not.toHaveProperty('allowedEngines');
    expect(formFor(saved, 'me', '', true).fallbackEngines).toEqual([]);
});

it('preserves explicit engine policies until the backup controls are used', () => {
    const input = inputFrom(formFor(null, 'me', ''), null);
    for (const allowedEngines of [[], ['agy'], ['claude', 'agy']]) {
        const saved = { ...input, execution: { ...input.execution, agent: 'agy', allowedEngines } } as DigitalSpecialist;
        const form = formFor(saved, 'me', '');
        expect(inputFrom({ ...form, name: 'Edited' }, saved).execution.allowedEngines).toEqual(allowedEngines);
        expect(inputFrom({ ...form, fallbackEngines: [], fallbackEnginesEdited: true }, saved).execution.allowedEngines).toBeNull();
        const switched = inputFrom({ ...form, agent: 'codex' }, saved);
        expect(switched.execution.allowedEngines).toEqual(allowedEngines.length ? ['codex', ...form.fallbackEngines] : []);
    }
});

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
        expect(formProblem(filled({ shareTier: 'exclusive' }))).toBeNull();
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
        expect(input).toMatchObject({ name: 'Ana', ownerAccountId: 'me', approverAccountIds: ['you'], accessScope: 'exclusive', memoryScope: 'personal_only', audience: { mode: 'targeted', deptIds: [], accountIds: [] }, triggers: { manualEnabled: true, schedule: null, webhook: null }, execution: { permissionMode: 'yolo' } });
        expect([input.execution.model, input.execution.effort]).toEqual([undefined, undefined]);
        expect(inputFrom(pickTier(filled(), 'public'), null)).toMatchObject({ accessScope: 'public', memoryScope: 'public_shared_only', audience: { mode: 'all' } });
    });

    it('never raises an old record without a permission mode, whoever edits it', () => {
        const { permissionMode: _none, ...execution } = stored.execution;
        const old = { ...stored, name: 'Ana', role: 'QA', duty: 'Checks', description: '', execution } as unknown as DigitalSpecialist;
        const form = formFor(old, 'me', '');
        expect(form.permissionMode).toBe('default');
        expect(inputFrom({ ...form, instructions: 'New' }, old).execution.permissionMode).toBe('default');
        const own = formFor(old, 'o', '', true);
        expect(memberPatchFrom({ ...own, instructions: 'New' }, old, machines).execution!.permissionMode).toBe('default');
        expect(memberPatchFrom(own, old, machines)).toEqual({});
        expect(formFor(null, 'me', '').permissionMode).toBe('yolo');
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

describe('self-service', () => {
    const hosts = [
        { ...machines[0], id: 'pc', ownership: 'personal' as const },
        { ...machines[0], id: 'host', ownership: 'cluster' as const, lockDirectory: true },
    ];
    const rules = (patch: Partial<FormRules> = {}): FormRules => ({ member: true, machines: hosts, ownDepartment: { id: 'd', name: 'D' }, ...patch });
    const mine = { ...stored, name: 'Ana', role: 'QA', duty: 'Checks', description: '', icon: 'shield', enabled: true, shareTier: 'public', memoryScope: 'public_shared_only', businessLine: 'general', samplePrompt: '', execution: { ...stored.execution, machineId: 'host' } } as unknown as DigitalSpecialist;

    it('keeps a shared host to its own folder but leaves the mode alone, and a personal computer to oneself', () => {
        const shared = pickMachine(filled({ machineId: '', directory: '/typed', permissionMode: 'default', useWorktree: true }), 'host', hosts, true);
        expect(shared).toMatchObject({ directory: '/one', permissionMode: 'default', useWorktree: false });
        const input = memberInputFrom(shared, null, hosts);
        expect(input.execution).toMatchObject({ permissionMode: 'default', useWorktree: false });
        expect(input.execution).not.toHaveProperty('directory');
        expect(input.execution).not.toHaveProperty('allowChildWorkers');
        for (const key of ['ownerAccountId', 'audience', 'accessScope']) expect(input).not.toHaveProperty(key);
        const own = pickMachine(pickTier(shared, 'department'), 'pc', hosts, true);
        expect(own).toMatchObject({ shareTier: 'exclusive', memoryScope: 'personal_only' });
        expect(formProblem({ ...own, shareTier: 'public' }, rules())?.field).toBe('audience');
    });

    it('asks for a department and for shareable memory', () => {
        const team = pickTier(filled({ machineId: 'host' }), 'department');
        expect(formProblem(team, rules())).toBeNull();
        expect(formProblem(team, rules({ ownDepartment: null }))?.field).toBe('audience');
        expect(formProblem(team, rules({ member: false }))?.field).toBe('audience');
        expect(formProblem({ ...team, memoryScope: 'personal_only' }, rules())?.field).toBe('memory');
    });

    it('sends only what the owner changed, so a public specialist is not reviewed again for a new name', () => {
        const form = formFor(mine, 'o', '', true);
        expect(memberPatchFrom(form, mine, hosts)).toEqual({});
        expect(memberPatchFrom({ ...form, name: 'Bea', avatarFile: 'a.png' }, mine, hosts)).toEqual({ name: 'Bea', avatarFile: 'a.png' });
        expect(memberPatchFrom({ ...form, manual: false }, mine, hosts)).toEqual({ triggers: { manualEnabled: false } });
        // The server fills gaps in a partial execution with defaults, so it always gets all of it.
        expect(Object.keys(memberPatchFrom({ ...form, instructions: 'New' }, mine, hosts).execution!)).toEqual(expect.arrayContaining(['machineId', 'agent', 'permissionMode', 'systemInstructions']));
    });

    it('shows an owner what they asked for and an administrator what is so', () => {
        const pending = { ...mine, shareTier: 'exclusive', publishReviewStatus: 'pending' } as DigitalSpecialist;
        expect([formFor(pending, 'o', '', true).shareTier, formFor(pending, 'admin', '').shareTier]).toEqual(['public', 'exclusive']);
        expect([matchesRosterFilter(pending, 'review', 'all'), matchesRosterFilter(mine, 'review', 'all'), matchesRosterFilter(mine, 'public', 'overseas')]).toEqual([true, false, false]);
    });

    it('lets only an administrator’s own exclusive specialist lead workers', () => {
        const lead = filled({ allowChildWorkers: true });
        expect(inputFrom(lead, null, 'me').execution.allowChildWorkers).toBe(true);
        expect(inputFrom(lead, null, 'other').execution.allowChildWorkers).toBe(false);
        expect(inputFrom(pickTier(lead, 'public'), null, 'me').execution.allowChildWorkers).toBe(true);
        expect(inputFrom(pickTier(lead, 'department'), null, 'me').execution.allowChildWorkers).toBe(true);
        expect(mayLeadWorkers({ ...lead, memberIds: ['x'] }, 'me', null)).toBe(false);
        // Saving one that leads already, shared with another administrator, must not switch it off.
        const leads = { ...mine, shareTier: 'exclusive', audience: { mode: 'targeted', deptIds: [], accountIds: ['x'], excludeAccountIds: [] }, execution: { ...mine.execution, allowChildWorkers: true } } as unknown as DigitalSpecialist;
        expect(inputFrom(formFor(leads, 'other', ''), leads, 'other').execution.allowChildWorkers).toBe(true);
        expect(inputFrom({ ...formFor(leads, 'other', ''), memberIds: ['x', 'y'] }, leads, 'other').execution.allowChildWorkers).toBe(false);
    });

    it('restricts public specialists strictly to public_shared_only memory', () => {
        expect(formProblem(filled({ shareTier: 'public', memoryScope: 'department_readonly' }))?.field).toBe('memory');
        expect(formProblem(filled({ shareTier: 'public', memoryScope: 'personal_only' }))?.field).toBe('memory');
        expect(formProblem(filled({ shareTier: 'public', memoryScope: 'public_shared_only' }))).toBeNull();
        expect(formProblem(filled({ shareTier: 'department', deptIds: ['d1'], memoryScope: 'department_readonly' }))).toBeNull();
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
