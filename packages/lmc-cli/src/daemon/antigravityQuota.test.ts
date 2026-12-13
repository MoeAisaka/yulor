import { afterEach, describe, it, expect, vi } from 'vitest';
import { projectAgyQuota, createAgyQuotaReader, invokeAgyQuotaCommand } from './antigravityQuota';
import { applyQuotaConfiguration, projectAccountQuota } from './accountQuota';
afterEach(() => vi.useRealTimers());
const now = Date.now();
const raw = () => ({ status: 'SUCCESS', num_turns: 0, command: { name: 'usage', data: { project_id: 'SECRET', groups: [
    { name: 'Gemini Models', buckets: [{ window: 'weekly', remaining_fraction: 0, reset_time: '2027-01-01T00:00:00Z' }] },
    { name: 'Claude and GPT models', buckets: [{ window: '5h', remaining_fraction: 0.75, reset_time: '2027-01-01T00:00:00Z' }] },
] } } });
describe('Antigravity quota', () => {
    it('keeps independent pools and true zero; never copies identities', () => {
        const p = projectAgyQuota(raw(), now);
        expect(p.status).toBe('ready'); expect(p.windows).toEqual([]);
        expect(p.groups?.map(g => [g.id, g.windows[0].remaining])).toEqual([['gemini', 0], ['claude_gpt', 75]]);
        expect(JSON.stringify(p)).not.toContain('SECRET');
    });
    it('fails malformed responses and unknown schema closed', () => {
        expect(projectAgyQuota({status:'SUCCESS',response:'100%'}).status).toBe('unavailable');
        const d=raw();d.command.data.groups[0].buckets[0].remaining_fraction=2;
        expect(projectAgyQuota(d).groups?.[0].windows[0].remaining).toBeNull();
        d.num_turns=1; expect(projectAgyQuota(d).status).toBe('unavailable');
    });
    it('reports regional/auth errors without raw messages or manufactured quota', () => {
        const p=projectAgyQuota({status:'ERROR',error:'Eligibility check failed: not available in your location SECRET'});
        expect(p.status).toBe('region_restricted');expect(p.capturedAt).toBeNull();expect(p.groups).toEqual([]);
        expect(JSON.stringify(p)).not.toContain('SECRET');
        expect(projectAgyQuota({status:'ERROR',error:'Please sign in'}).status).toBe('sign_in_required');
    });
    it('hides only explicitly disabled services, not transient failures, and supports reactivation', () => {
        const p=projectAccountQuota(null);p.providers.push(projectAgyQuota(raw()));
        expect(applyQuotaConfiguration(p,{claude:{enabled:false},agy:{enabled:true,plan:'Ultra 20x'}}).providers.map(p=>p.engine)).toEqual(['codex','agy']);
        expect(applyQuotaConfiguration(p,{claude:{enabled:true}}).providers).toHaveLength(3);
    });
    it('coalesces polling and caches unavailable as well as successful responses', async () => {
        const run=vi.fn().mockResolvedValue({status:'ERROR'}), read=createAgyQuotaReader(run);
        await Promise.all([read(),read()]);await read();expect(run).toHaveBeenCalledTimes(1);
    });
});


describe('quota recovery after a transient rejection', () => {
    it.each(['reported', 'thrown', 'malformed'])('retains the last successful pools and sample time after a %s failure', async failure => {
        vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-11T06:00:00Z'));
        let calls = 0;
        const read = createAgyQuotaReader(async () => {
            if (++calls === 1) return raw();
            if (failure === 'thrown') throw new Error('PRIVATE');
            return failure === 'malformed' ? { status: 'SUCCESS', num_turns: 0 } : { status: 'ERROR', error: 'region restricted PRIVATE' };
        });
        const good = await read();
        await vi.advanceTimersByTimeAsync(1000);
        const failed = await read(true);
        expect(failed.groups).toEqual(good.groups);
        expect(failed.capturedAt).toBe(Date.parse('2026-11-11T06:00:00Z'));
        expect(failed.checkedAt).toBe(Date.parse('2026-11-11T06:00:01Z'));
        expect(failed).toMatchObject({ status: failure === 'reported' ? 'region_restricted' : 'unavailable', stale: true, refreshFailed: true });
        expect(JSON.stringify(failed)).not.toContain('PRIVATE');
    });

    it('retains true zero through repeated failures and replaces the sample only on recovery', async () => {
        vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-11T06:00:00Z'));
        const recovered = raw(); recovered.command.data.groups[0].buckets[0].remaining_fraction = 0.42;
        let calls = 0;
        const read = createAgyQuotaReader(async () => ++calls === 1 ? raw() : calls < 4 ? { status: 'ERROR' } : recovered);
        await read(); await vi.advanceTimersByTimeAsync(1000);
        await read(true); await vi.advanceTimersByTimeAsync(30001);
        const failedAgain = await read();
        expect(failedAgain.groups?.[0]?.windows[0]?.remaining).toBe(0);
        expect(failedAgain.capturedAt).toBe(Date.parse('2026-11-11T06:00:00Z'));
        await vi.advanceTimersByTimeAsync(30001);
        expect(await read()).toMatchObject({ status: 'ready', stale: false, refreshFailed: false, capturedAt: Date.parse('2026-11-11T06:01:01.002Z') });
        expect((await read()).groups?.[0].windows[0].remaining).toBe(42);
    });

    it('retries failures after 30 seconds but keeps successful samples for five minutes', async () => {
        vi.useFakeTimers();
        const run = vi.fn().mockResolvedValueOnce({ status: 'ERROR', error: 'region restricted' }).mockResolvedValue(raw());
        const read = createAgyQuotaReader(run);
        expect((await read()).status).toBe('region_restricted');
        await vi.advanceTimersByTimeAsync(29000); await read(); expect(run).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1001); expect((await read()).status).toBe('ready');
        await vi.advanceTimersByTimeAsync(60000); await read(); expect(run).toHaveBeenCalledTimes(2);
    });
    it('lets an explicit refresh bypass a cached failure and remains single-flight', async () => {
        const run = vi.fn().mockResolvedValueOnce({ status: 'ERROR' }).mockResolvedValue(raw());
        const read = createAgyQuotaReader(run);
        await read();
        const results = await Promise.all([(read as any)(true), (read as any)(true)]);
        expect(run).toHaveBeenCalledTimes(2);
        expect(results.every(p => p.status === 'ready')).toBe(true);
    });
});

describe('invokeAgyQuotaCommand (agy 1.5.22+ direct usage --json + legacy fallback)', () => {
    it('uses single-shot `agy usage --json` directly without calling `models` or `--print /usage`', async () => {
        const exec = vi.fn().mockResolvedValue({ stdout: JSON.stringify(raw()), stderr: '' });
        const result = await invokeAgyQuotaCommand(exec, '/usr/local/bin/agy');
        expect(exec).toHaveBeenCalledTimes(1);
        expect(exec).toHaveBeenCalledWith('/usr/local/bin/agy', ['usage', '--json'], expect.any(Object));
        expect(projectAgyQuota(result).status).toBe('ready');
    });

    it('preserves structured JSON error returned on stdout when `agy usage --json` exits non-zero', async () => {
        const exec = vi.fn().mockRejectedValue({
            stdout: JSON.stringify({ status: 'ERROR', error: 'Please sign in first' }),
            stderr: '',
        });
        const result = await invokeAgyQuotaCommand(exec, '/usr/local/bin/agy');
        expect(exec).toHaveBeenCalledTimes(1);
        expect(projectAgyQuota(result).status).toBe('sign_in_required');
    });

    it('falls back to legacy `models` + `--print /usage` only when `usage` subcommand is unrecognized', async () => {
        const exec = vi.fn()
            .mockRejectedValueOnce({ stdout: '', stderr: 'Error: unknown command "usage" for "agy"' })
            .mockResolvedValueOnce({ stdout: 'gemini-3.1-pro', stderr: '' })
            .mockResolvedValueOnce({ stdout: JSON.stringify(raw()), stderr: '' });
        const result = await invokeAgyQuotaCommand(exec, '/usr/local/bin/agy');
        expect(exec).toHaveBeenCalledTimes(3);
        expect(exec.mock.calls[0]?.[1]).toEqual(['usage', '--json']);
        expect(exec.mock.calls[1]?.[1]).toEqual(['models']);
        expect(exec.mock.calls[2]?.[1]).toEqual(['--print', '/usage', '--output-format', 'json', '--print-timeout', '15s']);
        expect(projectAgyQuota(result).status).toBe('ready');
    });

    it('classifies signed-out stderr cleanly without falling back to legacy commands', async () => {
        const exec = vi.fn().mockRejectedValue({ stdout: '', stderr: 'Not authenticated. Please sign in.' });
        const result = await invokeAgyQuotaCommand(exec, '/usr/local/bin/agy');
        expect(exec).toHaveBeenCalledTimes(1);
        expect(projectAgyQuota(result).status).toBe('sign_in_required');
    });

    it('uses a 45s timeout for relayed or cellular links and keeps TLS/timeout failures as unavailable rather than region_restricted', async () => {
        const exec = vi.fn().mockRejectedValue({
            stdout: '',
            stderr: 'Eligibility check failed: tls: failed to verify certificate: x509: certificate is valid for mediarouter.home',
        });
        const result = await invokeAgyQuotaCommand(exec, '/usr/local/bin/agy');
        expect(exec).toHaveBeenCalledWith('/usr/local/bin/agy', ['usage', '--json'], expect.objectContaining({ timeout: 45_000 }));
        expect(projectAgyQuota(result).status).toBe('unavailable');
        expect(projectAgyQuota({ status: 'ERROR', error: 'Eligibility check failed: net/http: TLS handshake timeout' }).status).toBe('unavailable');
    });
});
