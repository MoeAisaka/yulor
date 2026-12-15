import { describe, expect, it } from 'vitest';
import {
    findFallbackOnlineLanSshHostId,
    pickPreferredLanSshHostId,
    shouldShowLanSshHostSelector,
    type LanSshHostCandidate,
} from './lanSshHostView';

describe('lanSshHostView', () => {
    describe('shouldShowLanSshHostSelector', () => {
        it('hides the host selector for regular members whose hosts are all portable shared/cluster nodes', () => {
            expect(
                shouldShowLanSshHostSelector({
                    accountLoaded: true,
                    canManageDevices: false,
                    ownedMachineCount: 0,
                    hosts: [{ portable: true }, { portable: true }],
                }),
            ).toBe(false);
        });

        it('fails closed (hidden) before account role loads when user has no owned personal hosts', () => {
            expect(
                shouldShowLanSshHostSelector({
                    accountLoaded: false,
                    canManageDevices: false,
                    ownedMachineCount: 0,
                    hosts: [{ portable: true }],
                }),
            ).toBe(false);
        });

        it('shows the host selector for administrators even with only portable hosts', () => {
            expect(
                shouldShowLanSshHostSelector({
                    accountLoaded: true,
                    canManageDevices: true,
                    ownedMachineCount: 0,
                    hosts: [{ portable: true }, { portable: true }],
                }),
            ).toBe(true);
        });

        it('shows the host selector immediately when the user owns any personal machine', () => {
            expect(
                shouldShowLanSshHostSelector({
                    accountLoaded: false,
                    canManageDevices: false,
                    ownedMachineCount: 1,
                    hosts: [{ portable: true }],
                }),
            ).toBe(true);
        });

        it('shows the host selector when any candidate host is non-portable', () => {
            expect(
                shouldShowLanSshHostSelector({
                    accountLoaded: true,
                    canManageDevices: false,
                    ownedMachineCount: 0,
                    hosts: [{ portable: true }, { portable: false }],
                }),
            ).toBe(true);
        });
    });

    describe('pickPreferredLanSshHostId', () => {
        const hosts: LanSshHostCandidate[] = [
            { id: 'h-offline', active: false, portable: true, synced: true },
            { id: 'h-online-unsynced', active: true, portable: true, synced: false },
            { id: 'h-online-synced', active: true, portable: true, synced: true },
        ];

        it('prefers online synced portable hosts when no host is selected yet', () => {
            expect(pickPreferredLanSshHostId(hosts, '')).toBe('h-online-synced');
        });

        it('keeps an explicitly selected offline host for admin view (autoSwitchWhenOffline=false)', () => {
            expect(
                pickPreferredLanSshHostId(hosts, 'h-offline', { autoSwitchWhenOffline: false }),
            ).toBe('h-offline');
        });

        it('automatically rotates off an offline host in unified member view when an online host exists', () => {
            expect(
                pickPreferredLanSshHostId(hosts, 'h-offline', { autoSwitchWhenOffline: true }),
            ).toBe('h-online-synced');
        });

        it('retains the offline host when all hosts are offline', () => {
            const allOffline: LanSshHostCandidate[] = [
                { id: 'h1', active: false, portable: true, synced: true },
                { id: 'h2', active: false, portable: true, synced: false },
            ];
            expect(
                pickPreferredLanSshHostId(allOffline, 'h1', { autoSwitchWhenOffline: true }),
            ).toBe('h1');
        });

        it('returns empty string for empty host lists', () => {
            expect(pickPreferredLanSshHostId([], 'h1')).toBe('');
        });
    });

    describe('findFallbackOnlineLanSshHostId', () => {
        const hosts: LanSshHostCandidate[] = [
            { id: 'h1', active: true, portable: true, synced: true },
            { id: 'h2', active: false, portable: true, synced: true },
            { id: 'h3', active: true, portable: true, synced: false },
            { id: 'h4', active: true, portable: true, synced: true },
        ];

        it('skips failed and offline hosts and prefers synced portable online fallback', () => {
            expect(findFallbackOnlineLanSshHostId(hosts, new Set(['h1']))).toBe('h4');
            expect(findFallbackOnlineLanSshHostId(hosts, new Set(['h1', 'h4']))).toBe('h3');
            expect(findFallbackOnlineLanSshHostId(hosts, new Set(['h1', 'h4', 'h3']))).toBe('');
        });
    });
});
