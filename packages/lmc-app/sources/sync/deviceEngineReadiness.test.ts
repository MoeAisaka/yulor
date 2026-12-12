import { describe, expect, it, vi } from 'vitest';

vi.mock('./engineLogin', () => ({ deviceEngineLoginStatus: vi.fn() }));

import { createDeviceEngineStatusCache, DEVICE_ENGINE_STATUS_TTL_MS, filterAgentsBySignIn, isEngineSignedOut } from './deviceEngineReadiness';

const agents = [{ key: 'claude' }, { key: 'codex' }, { key: 'agy' }, { key: 'openclaw' }];

describe('engines offered when starting a session', () => {
    it('drops an engine the device reports as signed out or not installed', () => {
        const statuses = { claude: 'required', codex: 'ready', agy: 'uninstalled' } as const;
        expect(filterAgentsBySignIn(agents, statuses).map(a => a.key)).toEqual(['codex', 'openclaw']);
        expect(isEngineSignedOut(statuses, 'claude')).toBe(true);
        expect(isEngineSignedOut(statuses, 'codex')).toBe(false);
    });

    it('keeps an engine whenever the device has not said for certain', () => {
        expect(filterAgentsBySignIn(agents, null).map(a => a.key)).toEqual(['claude', 'codex', 'agy', 'openclaw']);
        expect(filterAgentsBySignIn(agents, { claude: 'unknown', codex: 'ready' }).map(a => a.key)).toEqual(['claude', 'codex', 'agy', 'openclaw']);
        // An engine with no sign-in of its own is never judged by this check.
        expect(isEngineSignedOut({ claude: 'required' }, 'openclaw')).toBe(false);
    });

    it('leaves the list alone when every engine is signed out, so there is still a way in', () => {
        const only = [{ key: 'claude' }, { key: 'codex' }];
        expect(filterAgentsBySignIn(only, { claude: 'required', codex: 'required' }).map(a => a.key)).toEqual(['claude', 'codex']);
    });
});

describe('device engine status cache', () => {
    it('asks once for concurrent readers, reuses a fresh answer and asks again when it is stale', async () => {
        let time = 1_000;
        const fetcher = vi.fn(async () => ({ claude: 'required' as const }));
        const cache = createDeviceEngineStatusCache(fetcher, () => time);
        expect(cache.peek('m')).toBeNull();
        const [a, b] = await Promise.all([cache.read('m'), cache.read('m')]);
        expect(a).toEqual({ claude: 'required' });
        expect(b).toBe(a);
        expect(fetcher).toHaveBeenCalledTimes(1);
        time += DEVICE_ENGINE_STATUS_TTL_MS - 1;
        await cache.read('m');
        expect(fetcher).toHaveBeenCalledTimes(1);
        time += 2;
        fetcher.mockResolvedValueOnce({ claude: 'ready' } as any);
        expect(await cache.read('m')).toEqual({ claude: 'ready' });
        expect(fetcher).toHaveBeenCalledTimes(2);
        expect(cache.peek('m')).toEqual({ claude: 'ready' });
    });

    it('keeps the last answer when a later check fails, and retries next time', async () => {
        let time = 0;
        const fetcher = vi.fn<(id: string) => Promise<any>>().mockResolvedValueOnce({ codex: 'ready' });
        const cache = createDeviceEngineStatusCache(fetcher, () => time);
        await cache.read('m');
        time += DEVICE_ENGINE_STATUS_TTL_MS + 1;
        fetcher.mockRejectedValueOnce(new Error('offline'));
        expect(await cache.read('m')).toEqual({ codex: 'ready' });
        fetcher.mockResolvedValueOnce(null);
        expect(await cache.read('m')).toEqual({ codex: 'ready' });
        expect(fetcher).toHaveBeenCalledTimes(3);
    });
});
