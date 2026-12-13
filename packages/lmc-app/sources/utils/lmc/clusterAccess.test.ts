import { describe, it, expect } from 'vitest';
import {
    buildApprovalClusterPolicy,
    normalizeClusterAccess,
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
