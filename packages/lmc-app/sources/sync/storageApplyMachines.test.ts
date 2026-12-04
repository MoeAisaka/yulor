import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./persistence', () => ({
    loadSettings: () => ({ settings: { viewInline: false }, version: null }),
    saveSettings: vi.fn(),
    loadLocalSettings: () => ({}),
    saveLocalSettings: vi.fn(),
    loadPurchases: () => ({ pro: false }),
    savePurchases: vi.fn(),
    loadProfile: () => ({ id: 'me', timestamp: 0, firstName: null, lastName: null, avatar: null, username: null }),
    saveProfile: vi.fn(),
    loadSessionDrafts: () => ({}),
    saveSessionDrafts: vi.fn(),
    loadSessionLastMessageSentAt: () => ({}),
    saveSessionLastMessageSentAt: vi.fn(),
}));

vi.mock('react-native', () => ({
    Platform: { OS: 'web', select: (choices: Record<string, unknown>) => choices.web ?? choices.default },
}));

vi.mock('@/components/tools/knownTools', () => ({
    isMutableTool: () => false,
}));

vi.mock('./sync', () => ({
    sync: {
        onSessionVisible: vi.fn(),
    },
}));

import { storage } from './storage';
import type { Machine } from './storageTypes';

function makeMachine(overrides: Partial<Machine> = {}): Machine {
    return {
        id: 'm1',
        seq: 1,
        createdAt: 1000,
        updatedAt: 1000,
        active: true,
        activeAt: 10_000,
        metadata: { host: 'macmini', platform: 'darwin', happyCliVersion: '1.2.177', happyHomeDir: '/tmp', homeDir: '/Users/test' },
        metadataVersion: 1,
        daemonState: null,
        daemonStateVersion: 0,
        ...overrides,
    };
}

describe('storage.applyMachines heartbeat deduplication', () => {
    beforeEach(() => {
        storage.getState().applyMachines([], true);
    });

    it('preserves sessionListViewData reference when only activeAt bumps on an online machine', () => {
        const initial = makeMachine({ active: true, activeAt: 10_000 });
        storage.getState().applyMachines([initial], true);
        const listBefore = storage.getState().sessionListViewData;

        // Heartbeat with only activeAt bumped must NOT rebuild sessionListViewData
        storage.getState().applyMachines([{ ...initial, activeAt: 25_000 }], false);
        expect(storage.getState().machines.m1.activeAt).toBe(25_000);
        expect(storage.getState().sessionListViewData).toBe(listBefore);

        // Identical payload must be a complete no-op (preserve machines map reference)
        const machinesBefore = storage.getState().machines;
        storage.getState().applyMachines([{ ...initial, activeAt: 25_000 }], false);
        expect(storage.getState().machines).toBe(machinesBefore);
    });

    it('rebuilds sessionListViewData when machine online state or metadata changes', () => {
        const initial = makeMachine({ active: true, activeAt: 10_000 });
        storage.getState().applyMachines([initial], true);
        const listBefore = storage.getState().sessionListViewData;

        // Online -> offline flip MUST rebuild sessionListViewData
        storage.getState().applyMachines([{ ...initial, active: false, activeAt: 30_000 }], false);
        expect(storage.getState().machines.m1.active).toBe(false);
        expect(storage.getState().sessionListViewData).not.toBe(listBefore);
    });
});
