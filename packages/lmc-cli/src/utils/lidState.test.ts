import { afterEach, describe, expect, it, vi } from 'vitest';

const execFileMock = vi.fn();
vi.mock('child_process', () => ({
    execFile: (...args: unknown[]) => execFileMock(...args),
}));

import {
    __resetLidStateCacheForTest,
    hasExternalDisplay,
    isLidClosed,
    parseExternalDisplayFromSystemProfilerJson,
    shouldReconnect,
} from './lidState';

const APPLE_SILICON_DOCKED_JSON = JSON.stringify({
    SPDisplaysDataType: [
        {
            _name: 'Apple M4',
            spdisplays_ndrvs: [
                { _name: 'Color LCD', spdisplays_connection_type: 'spdisplays_internal' },
                { _name: 'DELL U2723QE', spdisplays_connection_type: 'spdisplays_displayport' },
            ],
        },
    ],
});

const INTERNAL_ONLY_JSON = JSON.stringify({
    SPDisplaysDataType: [
        {
            _name: 'Apple M4',
            spdisplays_ndrvs: [
                { _name: 'Color LCD', spdisplays_connection_type: 'spdisplays_internal', spdisplays_builtin: 'spdisplays_yes' },
            ],
        },
    ],
});

describe('lidState (non-blocking cached Apple Silicon + Intel probe)', () => {
    afterEach(() => {
        execFileMock.mockReset();
        __resetLidStateCacheForTest();
    });

    it('detects external displays accurately on Apple Silicon system_profiler JSON', () => {
        expect(parseExternalDisplayFromSystemProfilerJson(APPLE_SILICON_DOCKED_JSON)).toBe(true);
        expect(parseExternalDisplayFromSystemProfilerJson(INTERNAL_ONLY_JSON)).toBe(false);
        expect(parseExternalDisplayFromSystemProfilerJson('not-json')).toBeNull();
    });

    it('allows reconnect on a closed Apple Silicon MacBook docked to an external monitor', () => {
        const origPlatform = process.platform;
        Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
        try {
            execFileMock.mockImplementation((cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, out: string) => void) => {
                if (cmd === 'ioreg' && args.includes('AppleClamshellState')) {
                    cb(null, '"AppleClamshellState" = Yes');
                } else if (cmd === 'system_profiler') {
                    cb(null, APPLE_SILICON_DOCKED_JSON);
                }
            });
            expect(isLidClosed()).toBe(true);
            expect(hasExternalDisplay()).toBe(true);
            expect(shouldReconnect()).toBe(true);
            // Subsequent calls within TTL reuse cache without spawning new processes
            const callsBefore = execFileMock.mock.calls.length;
            expect(isLidClosed()).toBe(true);
            expect(execFileMock.mock.calls.length).toBe(callsBefore);
        } finally {
            Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
        }
    });

    it('pauses reconnect only when lid is closed and no external display is attached, and fails open on error', () => {
        const origPlatform = process.platform;
        Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
        try {
            execFileMock.mockImplementation((cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, out: string) => void) => {
                if (cmd === 'ioreg' && args.includes('AppleClamshellState')) {
                    cb(null, '"AppleClamshellState" = Yes');
                } else {
                    cb(null, INTERNAL_ONLY_JSON);
                }
            });
            expect(isLidClosed()).toBe(true);
            expect(hasExternalDisplay()).toBe(false);
            expect(shouldReconnect()).toBe(false);

            __resetLidStateCacheForTest();
            execFileMock.mockImplementation((cmd: string, args: string[], _opts: unknown, cb: (err: Error | null, out: string) => void) => {
                if (cmd === 'ioreg' && args.includes('AppleClamshellState')) {
                    cb(null, '"AppleClamshellState" = Yes');
                } else {
                    cb(new Error('timeout'), '');
                }
            });
            expect(isLidClosed()).toBe(true);
            expect(hasExternalDisplay()).toBe(true);
            expect(shouldReconnect()).toBe(true);
        } finally {
            Object.defineProperty(process, 'platform', { value: origPlatform, configurable: true });
        }
    });
});
