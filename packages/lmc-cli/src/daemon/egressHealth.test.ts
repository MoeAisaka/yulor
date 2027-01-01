import { mkdtempSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { DaemonEgressHealth } from '@/api/types';
import {
    classifyEgressProbeSample,
    detectEngineShimProxyUrl,
    egressHealthShouldPublish,
    extractProxyFromShimContent,
    probeViaHttpProxy,
    resolveEngineEffectiveProxy,
    sanitizeNetworkErrorCode,
    shouldBypassProxy,
    startEgressHealth,
    summarizeOverallEgress,
    type EgressSignalEvent,
    type RawEndpointProbeResult,
} from './egressHealth';

const tempDirs: string[] = [];
afterEach(() => {
    while (tempDirs.length > 0) {
        const dir = tempDirs.pop()!;
        rmSync(dir, { recursive: true, force: true });
    }
});

describe('egressHealth helpers', () => {
    it('matches NO_PROXY wildcards, domains, and ports accurately', () => {
        expect(shouldBypassProxy('api.anthropic.com', '*')).toBe(true);
        expect(shouldBypassProxy('api.anthropic.com', 'localhost,.anthropic.com')).toBe(true);
        expect(shouldBypassProxy('api.anthropic.com', 'api.anthropic.com:443')).toBe(true);
        expect(shouldBypassProxy('api.anthropic.com', 'anthropic.com')).toBe(true);
        expect(shouldBypassProxy('notanthropic.com', 'anthropic.com')).toBe(false);
        expect(shouldBypassProxy('api.openai.com', 'localhost,127.0.0.1,.example.internal')).toBe(false);
    });

    it('extracts per-CLI shim proxy URLs on POSIX and Windows while ignoring binaries', () => {
        const posixShim = `#!/bin/sh
export HTTP_PROXY=http://127.0.0.1:47336
export HTTPS_PROXY='http://127.0.0.1:47337'
exec '/usr/local/bin/agy' "$@"
`;
        expect(extractProxyFromShimContent(posixShim, 'darwin')).toBe('http://127.0.0.1:47337');
        expect(extractProxyFromShimContent('binary without shebang', 'linux')).toBeNull();

        const winShim = `@echo off
set "HTTPS_PROXY=http://127.0.0.1:7890"
"%~dp0agy.exe" %*
`;
        expect(extractProxyFromShimContent(winShim, 'win32')).toBe('http://127.0.0.1:7890');

        const dir = mkdtempSync(join(tmpdir(), 'lmc-egress-shim-'));
        tempDirs.push(dir);
        const shimPath = join(dir, 'agy');
        writeFileSync(shimPath, posixShim, 'utf8');
        chmodSync(shimPath, 0o755);
        expect(detectEngineShimProxyUrl('agy', { PATH: dir }, 'darwin')).toBe('http://127.0.0.1:47337');

        const binPath = join(dir, 'claude');
        writeFileSync(binPath, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x00, 0x01]));
        expect(detectEngineShimProxyUrl('claude', { PATH: dir }, 'linux')).toBeNull();

        // Real binary earlier on PATH shadows a later shim so probe never adopts an unexecuted shim
        const dirLater = mkdtempSync(join(tmpdir(), 'lmc-egress-later-'));
        tempDirs.push(dirLater);
        writeFileSync(join(dirLater, 'claude'), posixShim, 'utf8');
        chmodSync(join(dirLater, 'claude'), 0o755);
        expect(detectEngineShimProxyUrl('claude', { PATH: `${dir}:${dirLater}` }, 'linux')).toBeNull();
    });

    it('resolves proxy precedence: NO_PROXY bypass -> shim -> host profile -> ambient env', () => {
        expect(resolveEngineEffectiveProxy({
            engine: 'agy',
            targetHost: 'daily-cloudcode-pa.googleapis.com',
            ambientEnv: { HTTPS_PROXY: 'http://127.0.0.1:1000' },
            resolveHostEnv: () => ({ HTTPS_PROXY: 'http://127.0.0.1:2000' }),
            detectShimProxy: () => 'http://127.0.0.1:3000',
        })).toBe('http://127.0.0.1:3000');

        expect(resolveEngineEffectiveProxy({
            engine: 'claude',
            targetHost: 'api.anthropic.com',
            ambientEnv: { HTTPS_PROXY: 'http://127.0.0.1:1000' },
            resolveHostEnv: () => ({ HTTPS_PROXY: 'http://127.0.0.1:2000' }),
            detectShimProxy: () => null,
        })).toBe('http://127.0.0.1:2000');

        expect(resolveEngineEffectiveProxy({
            engine: 'codex',
            targetHost: 'api.openai.com',
            ambientEnv: { HTTPS_PROXY: 'http://127.0.0.1:1000', NO_PROXY: 'api.openai.com' },
            resolveHostEnv: () => ({}),
            detectShimProxy: () => 'http://127.0.0.1:3000',
        })).toBeNull();
    });

    it('classifies HTTP probe responses with 3-strike anti-flap, latency grading, and 451 geo-block', () => {
        // 404/421/200 up to 5000ms => ok
        expect(classifyEgressProbeSample({ ok: true, statusCode: 404, latencyMs: 420 }, 1)).toEqual({
            status: 'ok', latencyMs: 420, statusCode: 404, consecutiveFailures: 0,
        });
        expect(classifyEgressProbeSample({ ok: true, statusCode: 421, latencyMs: 5000 }, 2))
            .toMatchObject({ status: 'ok', consecutiveFailures: 0 });
        expect(classifyEgressProbeSample({ ok: true, statusCode: 421, latencyMs: 5001 }, 0)).toEqual({
            status: 'degraded', latencyMs: 5001, statusCode: 421, consecutiveFailures: 0, error: 'high_latency',
        });
        // HTTP 451 => immediate region_restricted
        expect(classifyEgressProbeSample({ ok: true, statusCode: 451, latencyMs: 250 }, 0)).toEqual({
            status: 'region_restricted', latencyMs: 250, statusCode: 451, consecutiveFailures: 1, error: 'region_restricted',
        });
        // First two failures are provisional
        expect(classifyEgressProbeSample({ ok: false, latencyMs: 5000, error: 'timeout' }, 0)).toEqual({
            status: 'degraded', latencyMs: 5000, consecutiveFailures: 1, error: 'timeout',
        });
        expect(classifyEgressProbeSample({ ok: false, latencyMs: 5000, error: 'timeout' }, 1)).toEqual({
            status: 'degraded', latencyMs: 5000, consecutiveFailures: 2, error: 'timeout',
        });
        // Proxy 502 => treated as failure with 3-strike
        expect(classifyEgressProbeSample({ ok: true, statusCode: 502, latencyMs: 120 }, 2)).toEqual({
            status: 'unreachable', latencyMs: 120, statusCode: 502, consecutiveFailures: 3, error: 'http_502',
        });
    });

    it('summarizes overall egress status and sanitizes error codes without leaking hosts', () => {
        expect(summarizeOverallEgress({
            claude: { status: 'ok' }, codex: { status: 'ok' }, agy: { status: 'ok' },
        })).toBe('ok');
        expect(summarizeOverallEgress({
            claude: { status: 'ok' }, codex: { status: 'unreachable' }, agy: { status: 'ok' },
        })).toBe('degraded');
        expect(summarizeOverallEgress({
            claude: { status: 'unreachable' }, codex: { status: 'region_restricted' },
        })).toBe('unreachable');

        expect(sanitizeNetworkErrorCode(Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:47336'), { code: 'ECONNREFUSED' }), true)).toBe('proxy_refused');
        expect(sanitizeNetworkErrorCode(Object.assign(new Error('getaddrinfo ENOTFOUND api.openai.com'), { code: 'ENOTFOUND' }), false)).toBe('dns_failed');
        expect(sanitizeNetworkErrorCode(new Error('TLS certificate expired'), false)).toBe('tls_error');
    });

    it('reports proxy 502 / 407 cleanly against a real local HTTP proxy socket', async () => {
        const srv: Server = createServer();
        let nextReply = 'HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n';
        srv.on('connect', (_req, socket) => {
            socket.write(nextReply);
            socket.end();
        });
        await new Promise<void>((res) => srv.listen(0, '127.0.0.1', () => res()));
        const port = (srv.address() as { port: number }).port;
        try {
            const badGw = await probeViaHttpProxy(`http://127.0.0.1:${port}`, 'api.anthropic.com', 443, '/', 2000);
            expect(badGw.ok).toBe(false);
            expect(badGw.statusCode).toBe(502);
            expect(badGw.error).toBe('proxy_http_502');

            nextReply = 'HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\n\r\n';
            const authReq = await probeViaHttpProxy(`http://127.0.0.1:${port}`, 'api.anthropic.com', 443, '/', 2000);
            expect(authReq.ok).toBe(false);
            expect(authReq.statusCode).toBe(407);
            expect(authReq.error).toBe('proxy_auth');
        } finally {
            await new Promise<void>((res) => srv.close(() => res()));
        }
    });

    it('throttles publishes unless status changes or heartbeat window elapses', () => {
        const base: DaemonEgressHealth = {
            checkedAt: 1_000_000,
            overall: 'ok',
            proxyConfigured: true,
            engines: { claude: { status: 'ok', latencyMs: 400, consecutiveFailures: 0 } },
        };
        expect(egressHealthShouldPublish(undefined, base, 90_000)).toBe(true);
        expect(egressHealthShouldPublish(base, { ...base, checkedAt: 1_045_000 }, 90_000)).toBe(false);
        expect(egressHealthShouldPublish(base, { ...base, checkedAt: 1_090_000 }, 90_000)).toBe(true);
        expect(egressHealthShouldPublish(base, {
            ...base,
            checkedAt: 1_010_000,
            overall: 'degraded',
            engines: { claude: { status: 'degraded', latencyMs: 5200, consecutiveFailures: 0, error: 'high_latency' } },
        }, 90_000)).toBe(true);
    });
});

describe('startEgressHealth lifecycle', () => {
    it('confirms outage on 2nd fast recheck, emits breaker signal, and sends recovered when healthy again', async () => {
        vi.useFakeTimers();
        try {
            let claudeResult: RawEndpointProbeResult = { ok: false, latencyMs: 500, error: 'proxy_refused' };
            const published: DaemonEgressHealth[] = [];
            const signals: EgressSignalEvent[] = [];
            const timeouts: number[] = [];
            const hook = { fire: () => {} };
            let nowMs = 1_000_000;

            const ctrl = startEgressHealth({
                initialDelayMs: 0,
                intervalMs: 45_000,
                now: () => nowMs,
                engines: () => ['claude', 'codex'],
                resolveProxy: () => 'http://127.0.0.1:47336',
                probeEndpoint: async ({ engine, timeoutMs }) => {
                    timeouts.push(timeoutMs);
                    return engine === 'claude' ? claudeResult : { ok: true, statusCode: 421, latencyMs: 200 };
                },
                publish: (h) => { published.push(h); },
                onSignal: (s) => { signals.push(s); },
                subscribeConfigChange: (cb) => {
                    hook.fire = cb;
                    return () => { hook.fire = () => {}; };
                },
            });

            // 1st probe: claude degraded (consecutiveFailures = 1), no breaker yet, schedules 10s fast recheck
            await vi.advanceTimersByTimeAsync(0);
            expect(timeouts).toEqual([10_000, 10_000]);
            expect(published).toHaveLength(1);
            expect(published[0].engines.claude?.status).toBe('degraded');
            expect(published[0].engines.codex?.status).toBe('ok');
            expect(signals).toEqual([]);

            for (const failures of [2, 3]) {
                await vi.advanceTimersByTimeAsync(9_999);
                expect(published).toHaveLength(failures - 1);
                expect(signals).toEqual([]);
                nowMs += 10_000;
                await vi.advanceTimersByTimeAsync(1);
                expect(published).toHaveLength(failures);
                expect(published[failures - 1].engines.claude).toMatchObject({
                    consecutiveFailures: failures, status: failures === 2 ? 'degraded' : 'unreachable',
                });
            }
            expect(signals).toEqual([{ kind: 'egress_unreachable', engine: 'claude' }]);

            // Admin switches egress => immediate debounced re-probe recovers claude and emits recovered
            claudeResult = { ok: true, statusCode: 404, latencyMs: 300 };
            nowMs += 2_000;
            hook.fire();
            await vi.advanceTimersByTimeAsync(600);
            expect(published).toHaveLength(4);
            expect(published[3].engines.claude).toMatchObject({ status: 'ok', consecutiveFailures: 0 });
            expect(published[3].overall).toBe('ok');
            expect(signals).toEqual([
                { kind: 'egress_unreachable', engine: 'claude' },
                { kind: 'recovered', engine: 'claude', scope: 'engine' },
            ]);

            ctrl.stop();
        } finally {
            vi.useRealTimers();
        }
    });
});
