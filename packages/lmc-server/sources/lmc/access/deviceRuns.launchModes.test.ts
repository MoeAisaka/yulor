import { describe, expect, it } from 'vitest';
import { resolveSharedRuntimeLaunchModes } from './deviceRuns';

describe('resolveSharedRuntimeLaunchModes', () => {
    it('prefers live decrypted metadata picks over initial sharedLaunch values on refresh/resume', () => {
        const resolved = resolveSharedRuntimeLaunchModes(
            {
                modelMode: 'gemini-4-neon',
                effortLevel: 'high',
                permissionMode: 'bypassPermissions',
                fastMode: false,
            },
            {
                modelMode: 'gemini-4-argon',
                effortLevel: 'low',
                permissionMode: 'default',
                fastMode: true,
            },
        );
        expect(resolved).toEqual({
            modelMode: 'gemini-4-neon',
            effortLevel: 'high',
            permissionMode: 'bypassPermissions',
            fastMode: false,
        });
    });

    it('falls back to initial sharedLaunch values when metadata has not yet recorded mode fields', () => {
        const resolved = resolveSharedRuntimeLaunchModes(
            { flavor: 'claude', sharedDevice: true },
            {
                modelMode: 'claude-opus-5-5',
                effortLevel: 'max',
                permissionMode: 'default',
                fastMode: true,
            },
        );
        expect(resolved).toEqual({
            modelMode: 'claude-opus-5-5',
            effortLevel: 'max',
            permissionMode: 'default',
            fastMode: true,
        });
    });

    it('honors explicit null resets in metadata instead of resurrecting stale sharedLaunch values', () => {
        const resolved = resolveSharedRuntimeLaunchModes(
            {
                modelMode: 'claude-opus-5-5',
                effortLevel: null,
                fastMode: null,
            },
            {
                modelMode: 'claude-sonnet-5-5',
                effortLevel: 'high',
                fastMode: true,
            },
        );
        expect(resolved).toEqual({
            modelMode: 'claude-opus-5-5',
            fastMode: false,
        });
    });

    it('filters invalid permission modes fail-closed while falling back to valid launch mode', () => {
        const resolved = resolveSharedRuntimeLaunchModes(
            { permissionMode: 'invalid-mode' },
            { permissionMode: 'bypassPermissions' },
        );
        expect(resolved).toEqual({
            permissionMode: 'bypassPermissions',
            fastMode: false,
        });
    });
});
