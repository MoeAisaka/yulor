import { describe, it, expect } from 'vitest';
import {
    buildApprovalClusterPolicy,
    clusterAccessPayload,
    normalizeClusterAccess,
    normalizeClusterPoolOverride,
    setClusterAccessPool,
    sameClusterAccess,
    setClusterAccessEnabled,
    toggleClusterAccessEngine,
} from './clusterAccess';

const off = { enabled: false, engines: [] };
const all = { enabled: true, engines: ['claude', 'codex', 'agy'] as const };

describe('member cluster access', () => {
    it('is closed by default and drops engines while disabled', () => {
        expect(normalizeClusterAccess(undefined)).toEqual(off);
        expect(normalizeClusterAccess({ enabled: false, engines: ['claude'] })).toEqual(off);
    });

    it('enables every engine first and never removes the last one', () => {
        const enabled = setClusterAccessEnabled(off, true);
        expect(enabled).toEqual(all);
        const one = toggleClusterAccessEngine(toggleClusterAccessEngine(enabled, 'codex'), 'agy');
        expect(one).toEqual({ enabled: true, engines: ['claude'] });
        expect(toggleClusterAccessEngine(one, 'claude')).toBe(one);
        expect(toggleClusterAccessEngine(one, 'codex').engines).toEqual(['claude', 'codex']);
        expect(setClusterAccessEnabled(one, false)).toEqual(off);
    });

    it('carries an explicit pool override and inherits by department without one', () => {
        const one = { enabled: true, engines: ['claude' as const] };
        expect(normalizeClusterAccess(one)).not.toHaveProperty('poolId');
        expect(normalizeClusterAccess({ ...one, poolId: null })).not.toHaveProperty('poolId');
        expect(normalizeClusterAccess({ ...one, poolId: 'Not Valid' })).not.toHaveProperty('poolId');
        expect(normalizeClusterAccess({ enabled: false, engines: [], poolId: 'design' })).toEqual(off);
        expect(normalizeClusterPoolOverride('design_1')).toBe('design_1');
        expect(normalizeClusterPoolOverride('')).toBeNull();

        const pinned = setClusterAccessPool(one, 'design');
        expect(pinned).toEqual({ enabled: true, engines: ['claude'], poolId: 'design' });
        expect(toggleClusterAccessEngine(pinned, 'codex')).toEqual({ enabled: true, engines: ['claude', 'codex'], poolId: 'design' });
        expect(setClusterAccessEnabled(pinned, true).poolId).toBe('design');
        expect(setClusterAccessPool(pinned, null)).toEqual(one);
        expect(setClusterAccessPool(off, 'design')).toBe(off);
        expect(sameClusterAccess(pinned, one)).toBe(false);
        expect(sameClusterAccess(pinned, { ...one, poolId: 'design' })).toBe(true);

        // Clearing a stored override is sent as an explicit null; otherwise the field is left out.
        expect(clusterAccessPayload(one, pinned)).toEqual({ enabled: true, engines: ['claude'], poolId: null });
        expect(clusterAccessPayload(one, one)).not.toHaveProperty('poolId');
        expect(clusterAccessPayload(pinned, one)).toEqual(pinned);
    });

    it('compares regardless of engine order', () => {
        expect(sameClusterAccess({ enabled: true, engines: ['codex', 'claude'] }, { enabled: true, engines: ['claude', 'codex'] })).toBe(true);
        expect(sameClusterAccess(undefined, off)).toBe(true);
    });

    it('builds the approval policy without losing preset rules', () => {
        const access = { enabled: true, engines: ['claude' as const] };
        const presetPolicy = { promptReviewLevel: 'none' as const };
        expect(buildApprovalClusterPolicy({ useDefaultPreset: true, presetPolicy, access: off })).toBeUndefined();
        expect(buildApprovalClusterPolicy({ useDefaultPreset: true, presetPolicy, access })).toEqual({ ...presetPolicy, clusterAccess: access });
        expect(buildApprovalClusterPolicy({ useDefaultPreset: false, presetPolicy, access })).toEqual({ clusterAccess: access });
        expect(buildApprovalClusterPolicy({ useDefaultPreset: false, presetPolicy, access: off })).toBeUndefined();
    });
});
