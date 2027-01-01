import { describe, expect, it } from 'vitest';
import { workerBirthFromEnv } from '@/modules/orchestration/workerBirth';
import {
    buildSessionChildEnvironment,
    sanitizeSessionEnvironment,
    SESSION_SCOPED_ENV_KEYS,
    sessionEnvironmentKeysToUnset,
    wrapTmuxCommandWithSessionEnvironmentSanitizer,
} from './sessionEnvironment';

function contaminatedEnvironment(): NodeJS.ProcessEnv {
    return {
        KEEP_ME: 'safe',
        ...Object.fromEntries(SESSION_SCOPED_ENV_KEYS.map((key) => [key, `stale-${key}`])),
    };
}

describe('sessionEnvironment', () => {
    it('removes all inherited session-scoped values without mutating the source', () => {
        const source = contaminatedEnvironment();

        const sanitized = sanitizeSessionEnvironment(source);

        expect(sanitized).toMatchObject({ KEEP_ME: 'safe' });
        for (const key of SESSION_SCOPED_ENV_KEYS) {
            expect(sanitized).not.toHaveProperty(key);
            expect(source[key]).toBe(`stale-${key}`);
        }
    });

    it('never lets one refresh\'s receive cursor reach a session started without one', () => {
        // The daemon was started by a runner that had just been refreshed.
        const daemonEnvironment = { KEEP_ME: 'safe', HAPPY_REFRESH_RECEIVE_SEQ: '4758', HAPPY_REFRESH_ENGINE_SWITCH: '1', HAPPY_EXPLICIT_LAUNCH_OVERRIDES: '{"model":true}' };

        expect(SESSION_SCOPED_ENV_KEYS).toEqual(expect.arrayContaining(['HAPPY_REFRESH_RECEIVE_SEQ', 'HAPPY_REFRESH_ENGINE_SWITCH', 'HAPPY_EXPLICIT_LAUNCH_OVERRIDES']));
        // Spawning the daemon itself, and a recovery that names no cursor.
        expect(sanitizeSessionEnvironment(daemonEnvironment)).toEqual({ KEEP_ME: 'safe' });
        const recovered = buildSessionChildEnvironment(daemonEnvironment, { HAPPY_RECONNECT_SESSION_ID: 'gold', HAPPY_RECONNECT_SEQ: '2273' });
        expect(recovered).not.toHaveProperty('HAPPY_REFRESH_RECEIVE_SEQ');
        expect(recovered).not.toHaveProperty('HAPPY_REFRESH_ENGINE_SWITCH');
        expect(recovered).not.toHaveProperty('HAPPY_EXPLICIT_LAUNCH_OVERRIDES');
        // A real refresh still carries its own cursor.
        expect(buildSessionChildEnvironment(daemonEnvironment, { HAPPY_REFRESH_RECEIVE_SEQ: '11023' }).HAPPY_REFRESH_RECEIVE_SEQ).toBe('11023');
    });

    it('starts an Owner Hub without the previous worker identity and preserves deliberate worker births', () => {
        const inherited = {
            HAPPY_HUB_SESSION_ID: 'old-hub', HAPPY_SESSION_TITLE: 'private-duty',
            LMC_SPECIALIST_ID: 'sp_roster001', LMC_SPECIALIST_ALLOWED_ITEMS: 'private-pack',
        };
        expect(workerBirthFromEnv(sanitizeSessionEnvironment(inherited))).toEqual({});
        expect(sanitizeSessionEnvironment(inherited)).toEqual({});
        const next = { HAPPY_HUB_SESSION_ID: 'new-hub', HAPPY_SESSION_TITLE: 'new-duty' };
        expect(workerBirthFromEnv(buildSessionChildEnvironment(inherited, next))).toMatchObject({
            orchestration: { role: 'worker', hub: { sessionId: 'new-hub' } }, summary: { text: 'new-duty' },
        });
        expect(sessionEnvironmentKeysToUnset()).toEqual(expect.arrayContaining(Object.keys(inherited)));
    });

    it('keeps explicit fork values after removing stale ambient values', () => {
        const childEnv = buildSessionChildEnvironment(contaminatedEnvironment(), {
            HAPPY_FORKED_FROM_SESSION_ID: 'new-parent-session',
            HAPPY_FORKED_FROM_MESSAGE_ID: 'new-parent-message',
            HAPPY_FORK_CODEX_THREAD_ID: 'new-codex-thread',
            HAPPY_SIDE_CHAT: '1',
        });

        expect(childEnv).toMatchObject({
            KEEP_ME: 'safe',
            HAPPY_FORKED_FROM_SESSION_ID: 'new-parent-session',
            HAPPY_FORKED_FROM_MESSAGE_ID: 'new-parent-message',
            HAPPY_FORK_CODEX_THREAD_ID: 'new-codex-thread',
            HAPPY_SIDE_CHAT: '1',
        });
        expect(childEnv).not.toHaveProperty('CODEX_THREAD_ID');
        expect(childEnv).not.toHaveProperty('HAPPY_RECONNECT_SESSION_ID');
    });

    it('replaces stale reconnect state with the values for the resumed session', () => {
        const childEnv = buildSessionChildEnvironment(contaminatedEnvironment(), {
            HAPPY_RECONNECT_SESSION_ID: 'new-session',
            HAPPY_RECONNECT_ENCRYPTION_KEY: 'new-key',
            HAPPY_RECONNECT_ENCRYPTION_VARIANT: 'dataKey',
            HAPPY_RECONNECT_SEQ: '12',
            HAPPY_RECONNECT_METADATA_VERSION: '13',
            HAPPY_RECONNECT_AGENT_STATE_VERSION: '14',
        });

        expect(childEnv).toMatchObject({
            HAPPY_RECONNECT_SESSION_ID: 'new-session',
            HAPPY_RECONNECT_ENCRYPTION_KEY: 'new-key',
            HAPPY_RECONNECT_ENCRYPTION_VARIANT: 'dataKey',
            HAPPY_RECONNECT_SEQ: '12',
            HAPPY_RECONNECT_METADATA_VERSION: '13',
            HAPPY_RECONNECT_AGENT_STATE_VERSION: '14',
        });
        expect(childEnv).not.toHaveProperty('HAPPY_FORK_CODEX_THREAD_ID');
        expect(childEnv).not.toHaveProperty('CODEX_THREAD_ID');
    });

    it('unsets inherited tmux values without removing an explicit fork value', () => {
        const explicitEnv = { HAPPY_FORK_CODEX_THREAD_ID: 'new-codex-thread' };
        const keysToUnset = sessionEnvironmentKeysToUnset(explicitEnv);
        const command = wrapTmuxCommandWithSessionEnvironmentSanitizer('node happy.mjs codex', explicitEnv);

        expect(keysToUnset).not.toContain('HAPPY_FORK_CODEX_THREAD_ID');
        expect(keysToUnset).toContain('CODEX_THREAD_ID');
        expect(command).toMatch(/^unset /);
        expect(command).toContain('CODEX_THREAD_ID');
        expect(command).not.toContain('unset HAPPY_FORK_CODEX_THREAD_ID');
        expect(command).toMatch(/node happy\.mjs codex$/);
    });
});
