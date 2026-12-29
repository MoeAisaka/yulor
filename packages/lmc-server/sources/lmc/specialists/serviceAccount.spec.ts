import { describe, expect, it } from 'vitest';
import { normalizeAndValidateUsername } from '../auth';
import { allowsRuntimeHttp, parseRuntimeScope } from '../access/runtimeScope';
import {
    HUMAN_ACCOUNT_WHERE,
    isSpecialistServiceUsername,
    specialistIdFromServiceUsername,
    specialistServiceUsername,
    withHumanAccountWhere,
} from './serviceAccount';

describe('specialist non-human service account boundaries', () => {
    it('derives and validates reserved __specialist__ usernames and rejects human registration', () => {
        const username = specialistServiceUsername('sp_xiaoren0001');
        expect(username).toBe('__specialist__sp_xiaoren0001');
        expect(isSpecialistServiceUsername(username)).toBe(true);
        expect(specialistIdFromServiceUsername(username)).toBe('sp_xiaoren0001');
        expect(isSpecialistServiceUsername('alice')).toBe(false);
        expect(isSpecialistServiceUsername(null)).toBe(false);
        expect(specialistIdFromServiceUsername('__specialist__bad!')).toBeNull();
        expect(() => specialistServiceUsername('not-a-specialist')).toThrow();

        // Human username validator must reject reserved specialist prefix
        expect(normalizeAndValidateUsername('__specialist__sp_xiaoren0001')).toBeNull();
        expect(normalizeAndValidateUsername('alice_dev')).toBe('alice_dev');
    });

    it('builds MySQL-NULL-safe HUMAN_ACCOUNT_WHERE filters preserving username=null rows', () => {
        expect(HUMAN_ACCOUNT_WHERE).toEqual({
            OR: [
                { username: null },
                { NOT: { username: { startsWith: '__specialist__' } } },
            ],
        });
        expect(withHumanAccountWhere()).toEqual(HUMAN_ACCOUNT_WHERE);
        expect(withHumanAccountWhere({ enabled: true })).toEqual({
            AND: [{ enabled: true }, HUMAN_ACCOUNT_WHERE],
        });
    });

    it('parses specialistService runtime scope and enforces default-deny HTTP boundaries', async () => {
        const scope = parseRuntimeScope({
            sessionId: 'sess_spec_1',
            machineId: 'mach_1',
            specialistService: true,
            specialistId: 'sp_xiaoren0001',
            specialistRunId: 'sr_run1234567890',
        });
        expect(scope).toEqual({
            sessionId: 'sess_spec_1',
            machineId: 'mach_1',
            specialistService: true,
            specialistId: 'sp_xiaoren0001',
            specialistRunId: 'sr_run1234567890',
        });

        // Allowed: own session lifecycle, own run status & report, Marketplace runtime, read-only Resource Hub
        expect(await allowsRuntimeHttp(scope!, 'GET', '/v1/sessions/sess_spec_1')).toBe(true);
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v3/sessions/sess_spec_1/messages')).toBe(true);
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v1/lmc/runtime/sess_spec_1/authorize')).toBe(true);
        expect(await allowsRuntimeHttp(scope!, 'GET', '/v1/lmc/marketplace/runtime')).toBe(true);
        expect(await allowsRuntimeHttp(scope!, 'GET', '/v1/lmc/specialists/runs/sr_run1234567890')).toBe(true);
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v1/lmc/specialists/runs/sr_run1234567890/report', { sessionId: 'sess_spec_1' })).toBe(true);

        // Strictly denied: recursive dispatch, other run report, other session, liaison, SSH, KV, workers, missions, feedback
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v1/lmc/specialists/sp_xiaorui0002/dispatch')).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v1/lmc/specialists/runs/sr_other9999999/report', { sessionId: 'sess_spec_1' })).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v1/lmc/specialists/runs/sr_run1234567890/report', { sessionId: 'sess_other' })).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'GET', '/v3/sessions/sess_other/messages')).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'GET', '/v1/lmc/liaison/directory')).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v1/lmc/orchestration/spawn-worker', { hubSessionId: 'sess_spec_1' })).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'GET', '/v1/lmc/ssh/profile')).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'GET', '/v1/kv/lmc:routines:v1')).toBe(false);
        expect(await allowsRuntimeHttp(scope!, 'POST', '/v1/lmc/feedback')).toBe(false);
    });
});
