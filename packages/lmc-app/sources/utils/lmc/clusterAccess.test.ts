import { describe, it, expect } from 'vitest';
import {
    buildApprovalClusterPolicy,
    clusterAccessPayload,
    normalizeClusterAccess,
    normalizeClusterPoolOverride,
    setClusterAccessPool,
    sameClusterAccess,
    setClusterAccessEnabled,
    MAX_MEMBER_EXTRA_POOLS,
    setClusterAccessMultiPoolMode,
    toggleClusterAccessEngine,
    toggleClusterAccessExtraPool,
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
        expect(normalizeClusterAccess({ enabled: false, engines: [], poolId: 'design' })).toEqual({ ...off, poolId: 'design' });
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

    it('reads extra pools and the routing mode defensively', () => {
        const raw = { enabled: true, engines: ['claude' as const], poolId: 'design', extraPoolIds: ['ops', 'design', 'ops', 'Bad Id', 'labs'], multiPoolMode: 'weird' as never };
        expect(normalizeClusterAccess(raw)).toEqual({ enabled: true, engines: ['claude'], poolId: 'design', extraPoolIds: ['ops', 'labs'] });
        expect(normalizeClusterAccess({ ...raw, extraPoolIds: null, multiPoolMode: null })).toEqual({ enabled: true, engines: ['claude'], poolId: 'design' });
        const many = Array.from({ length: MAX_MEMBER_EXTRA_POOLS + 4 }, (_, i) => `p${i}`);
        expect(normalizeClusterAccess({ ...raw, extraPoolIds: many }).extraPoolIds).toHaveLength(MAX_MEMBER_EXTRA_POOLS);
    });

    it('keeps the primary pool out of the extra ones, whether picked or inherited', () => {
        const one = { enabled: true, engines: ['claude' as const] };
        const granted = toggleClusterAccessExtraPool(toggleClusterAccessExtraPool(one, 'ops', 'default'), 'design', 'default');
        expect(granted.extraPoolIds).toEqual(['ops', 'design']);
        expect(toggleClusterAccessExtraPool(granted, 'default', 'default')).toBe(granted);
        expect(toggleClusterAccessExtraPool(granted, 'ops', 'default').extraPoolIds).toEqual(['design']);
        expect(setClusterAccessPool(granted, 'ops')).toEqual({ ...one, poolId: 'ops', extraPoolIds: ['design'] });
        expect(setClusterAccessPool(granted, null, 'design')).toEqual({ ...one, extraPoolIds: ['ops'] });
        const full = { ...one, extraPoolIds: Array.from({ length: MAX_MEMBER_EXTRA_POOLS }, (_, i) => `p${i}`) };
        expect(toggleClusterAccessExtraPool(full, 'more', 'default')).toBe(full);
        expect(toggleClusterAccessExtraPool(off, 'ops', 'default')).toBe(off);
    });

    it('keeps pool grants while access is off, and sends explicit nulls only for cleared fields', () => {
        const one = { enabled: true, engines: ['claude' as const] };
        const stored = setClusterAccessMultiPoolMode({ ...one, poolId: 'design', extraPoolIds: ['ops'] }, 'best_fit');
        const disabled = setClusterAccessEnabled(stored, false);
        expect(clusterAccessPayload(disabled, stored)).toEqual({ ...off, poolId: 'design', extraPoolIds: ['ops'], multiPoolMode: 'best_fit' });
        expect(setClusterAccessEnabled(disabled, true)).toEqual({ ...stored, engines: ['claude', 'codex', 'agy'] });
        expect(toggleClusterAccessEngine(stored, 'codex')).toEqual({ ...stored, engines: ['claude', 'codex'] });
        expect(clusterAccessPayload(one, stored)).toEqual({ ...one, poolId: null, extraPoolIds: null, multiPoolMode: null });
        // A server that never reported the fields must not receive them.
        expect(Object.keys(clusterAccessPayload(one, one))).toEqual(['enabled', 'engines']);
        expect(sameClusterAccess(stored, { ...stored, multiPoolMode: null })).toBe(false);
        expect(sameClusterAccess({ ...one, extraPoolIds: ['a', 'b'] }, { ...one, extraPoolIds: ['b', 'a'] })).toBe(true);
        expect(sameClusterAccess({ ...one, extraPoolIds: ['a'] }, one)).toBe(false);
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
