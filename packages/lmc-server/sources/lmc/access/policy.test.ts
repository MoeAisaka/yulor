import { describe, it, expect } from 'vitest';
import {
    buildSharedMachineCliAvailability,
    canAccess,
    canExecuteMachine,
    canExecuteMachineEngine,
    canManage,
    resolveAllowedMachineEngines,
    validateAccountChange,
    validatePolicyChange,
    type Actor,
    type Policy,
} from './policy';
const owner: Actor = { id: 'a', role: 'member', enabled: true }, member: Actor = { id: 'b', role: 'member', enabled: true }, admin: Actor = { id: 'm', role: 'admin', enabled: true };
const policy: Policy = { ownerAccountId: 'a', version: 4, adminManaged: false, grants: [{ accountId: 'b', actions: ['read'] }] };
describe('unified resource permissions', () => {
    it('distinguishes management from content access', () => {
        expect(canAccess(admin, policy, 'read')).toBe(false);
        expect(canManage(admin, policy)).toBe(true);
        expect(canAccess(member, policy, 'read')).toBe(true);
        expect(canManage(member, policy)).toBe(false);
        expect(canAccess(member, policy, 'write')).toBe(false);
        expect(canAccess({ ...owner, enabled: false }, policy, 'read')).toBe(false);
    });
    it('enforces administrator-managed ACLs and optimistic revisions', () => {
        expect(() => validatePolicyChange(owner, { ...policy, adminManaged: true }, { ...policy, grants: [] }, 'file')).toThrow();
        expect(() => validatePolicyChange(owner, policy, { ...policy, adminManaged: true }, 'file')).toThrow();
        expect(() => validatePolicyChange(admin, policy, { ...policy, version: 3 }, 'file')).toThrow();
        expect(() => validatePolicyChange(owner, policy, { ...policy, grants: [{ accountId: 'b', actions: ['read', 'write'] }] }, 'file')).toThrow();
        expect(() => validatePolicyChange(owner, policy, { ...policy, grants: [] }, 'file')).not.toThrow();
    });
    it('preserves an active administrator', () => {
        expect(() => validateAccountChange(admin, admin, { role: 'member', enabled: true }, 1)).toThrow();
        expect(() => validateAccountChange(admin, admin, { role: 'admin', enabled: false }, 1)).toThrow();
        expect(() => validateAccountChange(admin, member, { role: 'admin', enabled: true }, 1)).not.toThrow();
    });
    it('resolves per-CLI machine execution permissions backward-compatibly', () => {
        expect(resolveAllowedMachineEngines(['read'])).toEqual([]);
        expect(canExecuteMachine(['read'])).toBe(false);
        expect(canExecuteMachineEngine(['read'], 'agy')).toBe(false);

        expect(resolveAllowedMachineEngines(['read', 'execute'])).toEqual(['agy', 'codex', 'claude']);
        expect(canExecuteMachine(['read', 'execute'])).toBe(true);
        expect(canExecuteMachineEngine(['read', 'execute'], 'agy')).toBe(true);
        expect(canExecuteMachineEngine(['read', 'execute'], 'codex')).toBe(true);
        expect(canExecuteMachineEngine(['read', 'execute'], 'claude')).toBe(true);

        expect(resolveAllowedMachineEngines(['read', 'execute', 'execute:agy'])).toEqual(['agy']);
        expect(canExecuteMachine(['read', 'execute', 'execute:agy'])).toBe(true);
        expect(canExecuteMachineEngine(['read', 'execute', 'execute:agy'], 'agy')).toBe(true);
        expect(canExecuteMachineEngine(['read', 'execute', 'execute:agy'], 'codex')).toBe(false);
        expect(canExecuteMachineEngine(['read', 'execute', 'execute:agy'], 'claude')).toBe(false);

        expect(resolveAllowedMachineEngines(['read', 'execute:codex', 'execute:claude'])).toEqual(['codex', 'claude']);
        expect(canExecuteMachineEngine(['read', 'execute:codex', 'execute:claude'], 'agy')).toBe(false);
        expect(canExecuteMachineEngine(['read', 'execute:codex', 'execute:claude'], 'codex')).toBe(true);
        expect(canExecuteMachineEngine(['read', 'execute:codex', 'execute:claude'], 'claude')).toBe(true);

        // Machine policy accepts scoped execute:<engine> actions.
        expect(() => validatePolicyChange(
            owner,
            policy,
            { ...policy, grants: [{ accountId: 'b', actions: ['read', 'execute', 'execute:agy'] }] },
            'machine',
        )).not.toThrow();
        expect(() => validatePolicyChange(
            owner,
            policy,
            { ...policy, grants: [{ accountId: 'b', actions: ['read', 'execute:unknown'] }] },
            'machine',
        )).toThrow();
    });

    it('filters host cliAvailability strictly to authorized engines and preserves Antigravity when granted', () => {
        const hostAvail = { claude: true, codex: true, agy: true, detectedAt: 123456 };
        expect(buildSharedMachineCliAvailability(hostAvail, null, ['read', 'execute', 'execute:agy'], ['agy'])).toEqual({
            agy: true,
            codex: false,
            claude: false,
            detectedAt: 123456,
        });
        expect(buildSharedMachineCliAvailability({ claude: true, codex: true, agy: false }, null, ['read', 'execute', 'execute:agy'], ['agy'])).toEqual({
            agy: false,
            codex: false,
            claude: false,
        });
        expect(buildSharedMachineCliAvailability(null, null, ['read', 'execute', 'execute:agy'], ['agy'])).toEqual({
            agy: true,
            codex: false,
            claude: false,
        });
        expect(buildSharedMachineCliAvailability(hostAvail, null, ['read', 'execute'], ['agy', 'codex', 'claude'])).toEqual({
            agy: true,
            codex: true,
            claude: true,
            detectedAt: 123456,
        });
        expect(buildSharedMachineCliAvailability(hostAvail, null, ['read'], [])).toBeUndefined();
    });
});
