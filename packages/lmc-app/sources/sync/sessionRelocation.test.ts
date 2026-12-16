import { beforeEach, describe, expect, it, vi } from 'vitest';

const { store, resume, switchEngine, applyPending, refreshSessions } = vi.hoisted(() => {
    const listeners = new Set<() => void>();
    let state: any = { sessions: {} };
    return {
        store: {
            getState: () => state,
            subscribe: (listener: () => void) => { listeners.add(listener); return () => listeners.delete(listener); },
            set: (metadata: object, patch: object = {}) => { state = { sessions: { s1: { id: 's1', active: true, ...patch, metadata } } }; [...listeners].forEach((l) => l()); },
            listeners,
        },
        resume: vi.fn(), switchEngine: vi.fn(), applyPending: vi.fn(), refreshSessions: vi.fn(async () => {}),
    };
});
vi.mock('./storage', () => ({ storage: store }));
vi.mock('./sync', () => ({ sync: { refreshSessions } }));
vi.mock('./ops', () => ({ machineResumeSession: resume }));
vi.mock('./sessionConfiguration', () => ({ switchSessionEngine: switchEngine, applyPendingEngineModel: applyPending }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'zh-Hans' }));

import { continueSessionWhereAllowed } from './sessionRelocation';

const relocate = { kind: 'relocate_device', targetMachineId: 'm2', targetMachineName: 'Studio' } as const;
const switchTo = { kind: 'switch_engine', fallbackEngine: 'agy', fallbackModel: 'gemini-4-neon' } as const;

describe('continueSessionWhereAllowed', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        store.set({ flavor: 'codex', machineId: 'm1' });
    });

    it('resumes on another device and waits until the session is there', async () => {
        resume.mockResolvedValue({ type: 'success', sessionId: 's1' });
        let done = false;
        const moving = continueSessionWhereAllowed('s1', relocate).then(() => { done = true; });
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(resume).toHaveBeenCalledWith({ machineId: 'm2', sessionId: 's1' });
        expect(done).toBe(false);
        store.set({ flavor: 'codex', machineId: 'm2' });
        await moving;
        expect(store.listeners.size).toBe(0);
    });

    it('passes on why a device could not take the session', async () => {
        resume.mockResolvedValue({ type: 'error', errorMessage: '会话正在完成当前回合' });
        await expect(continueSessionWhereAllowed('s1', relocate)).rejects.toThrow('会话正在完成当前回合');
    });

    it('holds the message until the new engine is the one running', async () => {
        switchEngine.mockResolvedValue({ status: 'refreshing' });
        let done = false;
        const moving = continueSessionWhereAllowed('s1', switchTo).then(() => { done = true; });
        await new Promise((resolve) => setTimeout(resolve, 5));
        store.set({ flavor: 'agy', machineId: 'm2', sessionConfigState: 'refreshing' });
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(done).toBe(false);
        expect(applyPending).not.toHaveBeenCalled();
        store.set({ flavor: 'agy', machineId: 'm2', sessionConfigState: 'applied' });
        await moving;
        expect(switchEngine).toHaveBeenCalledWith('s1', 'agy', 'gemini-4-neon');
        expect(applyPending).toHaveBeenCalledWith('s1', 'agy');
    });

    it('fails on this switch failing, not on an error left from before', async () => {
        switchEngine.mockResolvedValue({ status: 'refreshing' });
        store.set({ flavor: 'codex', sessionConfigState: 'error', sessionConfigError: 'old', sessionConfigUpdatedAt: 1 });
        const moving = continueSessionWhereAllowed('s1', switchTo);
        const outcome = expect(moving).rejects.toThrow('new');
        await new Promise((resolve) => setTimeout(resolve, 5));
        store.set({ flavor: 'codex', sessionConfigState: 'refreshing' });
        store.set({ flavor: 'codex', sessionConfigState: 'error', sessionConfigError: 'new', sessionConfigUpdatedAt: 1 });
        await outcome;
    });

    it('does nothing when nothing is wrong and explains a dead end', async () => {
        await continueSessionWhereAllowed('s1', { kind: 'ok' });
        await expect(continueSessionWhereAllowed('s1', { kind: 'blocked_no_device' })).rejects.toThrow('草稿已保留');
        expect(resume).not.toHaveBeenCalled();
        expect(switchEngine).not.toHaveBeenCalled();
    });
});
