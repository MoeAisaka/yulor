import { beforeEach, describe, expect, it, vi } from 'vitest';
import axios from 'axios';
import { AgentMailClient, formatIncomingMail } from './agentMail';
import { logger } from '@/ui/logger';
import { encryptWithDataKey, encodeBase64 } from '@/api/encryption';

vi.mock('axios', () => ({ default: { get: vi.fn(), post: vi.fn(), isAxiosError: (e: any) => Boolean(e?.isAxiosError) } }));
vi.mock('@/configuration', () => ({ configuration: { serverUrl: 'https://server.test' } }));
vi.mock('@/ui/logger', () => ({ logger: { debug: vi.fn() } }));

beforeEach(() => {
    vi.mocked(axios.get).mockReset().mockResolvedValue({ data: { key: Buffer.alloc(32).toString('base64'), mailProtocol: 2 } });
    vi.mocked(axios.post).mockReset().mockResolvedValue({ data: { id: 'stored-mail', duplicate: false } });
});

describe('receipt protocol negotiation at the HTTP boundary', () => {
    const body = encodeBase64(encryptWithDataKey({ text: 'hello' }, new Uint8Array(32)));
    it('learns a center upgrade inside a long-lived process, and never steps down', async () => {
        vi.useFakeTimers();
        try {
            let protocol = 2;
            vi.mocked(axios.get).mockImplementation(async () => ({ data: { key: Buffer.alloc(32).toString('base64'), mailProtocol: protocol } }) as any);
            const client = new AgentMailClient('fake-token', 'recipient');
            expect(await client.supportsReceipts()).toBe(false);
            protocol = 3;
            expect(await client.supportsReceipts()).toBe(false); // Not re-asked on every poll.
            vi.advanceTimersByTime(10 * 60_000);
            expect(await client.supportsReceipts()).toBe(true);
            protocol = 2;
            vi.advanceTimersByTime(60 * 60_000);
            expect(await client.supportsReceipts()).toBe(true);
            expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(2);
        } finally { vi.useRealTimers(); }
    });
    it.each([undefined, 1, 2, 3])('negotiates center protocol %s without sending unsupported requests', async protocol => {
        vi.mocked(axios.get).mockImplementation(async (url: any) => ({ data: url.endsWith('channel-key')
            ? { key: Buffer.alloc(32).toString('base64'), ...(protocol ? { mailProtocol: protocol } : {}) }
            : url.endsWith('directory') ? { entries: [] } : { mail: [{ id: 'm', fromSessionId: 'sender', body, hop: 1, createdAt: 1 }] } }) as any);
        const client = new AgentMailClient('fake-token', 'recipient');
        expect(await client.supportsReceipts()).toBe(protocol === 3);
        expect(await client.receive()).toMatchObject([{ id: 'm', text: 'hello' }]);
        const options = vi.mocked(axios.get).mock.calls.find(([url]) => String(url).endsWith('/mail'))![1] as any;
        expect(options.params).toEqual({ sessionId: 'recipient', ...(protocol === 3 ? { mailProtocol: 3 } : {}) });
        vi.mocked(axios.post).mockResolvedValue({ data: { acknowledged: ['m'] } });
        expect(await client.acknowledge(['m'])).toBe(protocol === 3);
        if (protocol !== 3) expect(axios.post).not.toHaveBeenCalled();
        else expect(axios.post).toHaveBeenCalledWith('https://server.test/v1/lmc/agent/mail/ack', { sessionId: 'recipient', ids: ['m'] }, expect.anything());
    });
    it('signals empty only after a successful inbox read', async () => {
        const client = new AgentMailClient('fake', 's');
        const empty = vi.fn();
        vi.mocked(axios.get)
            .mockResolvedValueOnce({ data: { key: Buffer.alloc(32).toString('base64'), mailProtocol: 3 } })
            .mockRejectedValueOnce(new Error('connection failed'))
            .mockResolvedValueOnce({ data: { mail: [] } });
        await client.receive(empty);
        expect(empty).not.toHaveBeenCalled();
        await client.receive(empty);
        expect(empty).toHaveBeenCalledOnce();
    });
    it('warns on a broken send receipt or unexpected acknowledgement without reporting success', async () => {
        vi.mocked(axios.get).mockResolvedValue({ data: { key: Buffer.alloc(32).toString('base64'), mailProtocol: 3 } });
        const warn = vi.fn();
        const client = new AgentMailClient('fake', 's', warn);
        vi.mocked(axios.post).mockResolvedValueOnce({ data: {} }).mockResolvedValueOnce({ data: { acknowledged: ['m', 'x'] } });
        expect((await client.send('worker', 'test', 1)).ok).toBe(false);
        expect(await client.acknowledge(['m'])).toBe(false);
        expect(warn).toHaveBeenCalledTimes(2);
    });
    it('does not treat failed or partial ACK responses as confirmation', async () => {
        vi.mocked(axios.get).mockResolvedValue({ data: { key: Buffer.alloc(32).toString('base64'), mailProtocol: 3 } });
        const client = new AgentMailClient('fake-token', 'recipient');
        vi.mocked(axios.post).mockRejectedValueOnce(new Error('lost response'));
        expect(await client.acknowledge(['m'])).toBe(false);
        vi.mocked(axios.post).mockResolvedValueOnce({ data: { acknowledged: [] } });
        expect(await client.acknowledge(['m'])).toBe(false);
        vi.mocked(axios.post).mockResolvedValueOnce({ data: { acknowledged: ['m'] } });
        expect(await client.acknowledge(['m'])).toBe(true);
    });
    it('retains an invalid ciphertext as a control notice candidate on v3', async () => {
        vi.mocked(axios.get).mockImplementation(async (url: any) => ({ data: url.endsWith('channel-key')
            ? { key: Buffer.alloc(32).toString('base64'), mailProtocol: 3 }
            : url.endsWith('directory') ? { entries: [] } : { mail: [{ id: 'bad', fromSessionId: 'sender', body: 'AAAA', hop: 1, createdAt: 1 }] } }) as any);
        expect(await new AgentMailClient('fake-token', 'recipient').receive()).toMatchObject([{ id: 'bad', invalid: true, text: '' }]);
    });
});

async function send(text: string, sender = 'worker', recipient = 'hub') {
    const result = await new AgentMailClient('test-token', sender).send(recipient, text, 1);
    expect(result.ok).toBe(true);
    return vi.mocked(axios.post).mock.calls.at(-1)![1] as { idempotencyKey?: string };
}

const report = '[report t1 · attempt 1 · done]\nsummary  fixed\nchanges  commit-a\nverification  passed';

describe('persistent report identity at the actual mail boundary', () => {
    it('keeps identity across client restarts and changing automatic annotations', async () => {
        const first = await send(report + '\ncost  1 call\nmodel  claude-opus-5\ntrace  old tail');
        const retry = await send(report + '\ncost  9 calls\nmodel  gpt-6-astra\ntrace  new tail');
        expect(first.idempotencyKey).toMatch(/^[a-f0-9]{64}$/);
        expect(retry.idempotencyKey).toBe(first.idempotencyKey);
    });

    it('does not swallow new status, attempt, dispatch, commit, verification or explicit evidence', async () => {
        const base = (await send(report)).idempotencyKey;
        expect(base).toBeTruthy();
        for (const text of [report.replace('done]', 'blocked]'), report.replace('attempt 1', 'attempt 2'),
            report + '\ndispatch  second-phase', report.replace('commit-a', 'commit-b'),
            report + '\nverification  another check', report + '\nevidence  probe-sha-2']) {
            expect((await send(text)).idempotencyKey).not.toBe(base);
        }
        expect((await send(report, 'another-worker')).idempotencyKey).not.toBe(base);
        expect((await send(report, 'worker', 'another-hub')).idempotencyKey).not.toBe(base);
    });

    it('hashes full business fields before display truncation', async () => {
        const long = '[report long · attempt 1 · done]\nsummary  ' + 'x'.repeat(1300);
        const first = await send(long + 'A');
        const second = await send(long + 'B');
        expect(first.idempotencyKey).toBeTruthy();
        expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
    });

    it('does not pretend an older server supports safe report retries', async () => {
        vi.mocked(axios.get).mockResolvedValue({ data: { key: Buffer.alloc(32).toString('base64') } });
        const result = await new AgentMailClient('test-token', 'worker').send('hub', report, 1);
        expect(result.ok).toBe(false);
        expect(axios.post).not.toHaveBeenCalled();
    });

    it('leaves ordinary text as distinct user-requested sends', async () => {
        expect((await send('Please look at this')).idempotencyKey).toBeUndefined();
    });
});

describe('restricted session credential handling (HTTP 401/403)', () => {
    it.each(['Unbound peer', 'Session credential cannot access this resource'])(
        'keeps the channel ready for other recipients after a single send refusal (%s)', async error => {
            const warning = vi.fn();
            const client = new AgentMailClient('fake', 'hub', warning);
            vi.mocked(axios.post).mockRejectedValueOnce({ isAxiosError: true, response: { status: 403, data: { error } } });
            expect(await client.send('retired', 'old', 1)).toEqual({ ok: false, error });
            expect((await client.send('live', 'new', 1)).ok).toBe(true);
            vi.mocked(axios.get).mockResolvedValueOnce({ data: { mail: [] } });
            const empty = vi.fn();
            await client.receive(empty);
            expect(empty).toHaveBeenCalledOnce();
            expect(warning).not.toHaveBeenCalled();
            expect(vi.mocked(axios.get).mock.calls.map(([url]) => url.split('/').pop())).toEqual(['channel-key', 'mail']);
        },
    );

    it('keeps a rejected ACK unconfirmed without blocking other receipts or sends', async () => {
        const warning = vi.fn();
        const client = new AgentMailClient('fake', 'hub', warning);
        vi.mocked(axios.get).mockResolvedValueOnce({ data: { key: Buffer.alloc(32).toString('base64'), mailProtocol: 3 } });
        vi.mocked(axios.post)
            .mockRejectedValueOnce({ isAxiosError: true, response: { status: 403, data: { error: 'Mail does not belong to this recipient' } } })
            .mockResolvedValueOnce({ data: { acknowledged: ['good'] } });
        expect(await client.acknowledge(['missing'])).toBe(false);
        expect(await client.acknowledge(['good'])).toBe(true);
        expect((await client.send('live', 'hello', 1)).ok).toBe(true);
        expect(warning.mock.calls).toEqual([['receipt']]);
        expect(axios.get).toHaveBeenCalledOnce();
    });

    it.each(['directory', 'inbox'])('backs off all traffic after a channel-wide %s denial with a cached key', async source => {
        vi.useFakeTimers();
        try {
            const warning = vi.fn();
            const client = new AgentMailClient('fake', 'hub', warning);
            expect((await client.send('live', 'before', 1)).ok).toBe(true);
            vi.mocked(axios.get).mockRejectedValueOnce({ response: { status: 403 } });
            if (source === 'directory') expect(await client.listChecked()).toEqual({ ok: false });
            else await client.receive();
            expect(warning.mock.calls).toEqual([['forbidden']]);
            expect((await client.send('live', 'blocked', 1)).ok).toBe(false);
            expect(axios.post).toHaveBeenCalledOnce();
            expect(axios.get).toHaveBeenCalledTimes(2);
            vi.advanceTimersByTime(10_000);
            expect((await client.send('live', 'after', 1)).ok).toBe(true);
            expect(axios.get).toHaveBeenLastCalledWith(expect.stringMatching(/channel-key$/), expect.anything());
        } finally { vi.useRealTimers(); }
    });

    it('backs off and revalidates after the first HTTP 403 without logging credentials', async () => {
        vi.useFakeTimers();
        try {
            vi.mocked(logger.debug).mockClear();
            const axiosErr = Object.assign(new Error('Request failed with status code 403'), {
                isAxiosError: true,
                response: { status: 403, data: { error: 'Session credential cannot access this resource' } },
                config: { headers: { Authorization: 'Bearer secret-token' } },
            });
            vi.mocked(axios.get).mockRejectedValueOnce(axiosErr);
            const warning = vi.fn();
            const client = new AgentMailClient('session-token', 'shared-session-1', warning);
            expect(await client.receive()).toEqual([]);
            expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(1);

            expect(warning).toHaveBeenCalledWith('forbidden');
            vi.advanceTimersByTime(9_999);
            expect(await client.list()).toEqual([]);
            expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(1);
            vi.advanceTimersByTime(1);
            vi.mocked(axios.get).mockResolvedValueOnce({ data: { key: Buffer.alloc(32).toString('base64'), mailProtocol: 3 } });
            expect(await client.supportsReceipts()).toBe(true);
            expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(2);

            // Log must be a single concise string with no raw AxiosError object attached.
            expect(vi.mocked(logger.debug)).toHaveBeenCalledTimes(1);
            expect(vi.mocked(logger.debug).mock.calls[0]).toHaveLength(1);
            expect(String(vi.mocked(logger.debug).mock.calls[0][0])).toContain('HTTP 403');
            expect(String(vi.mocked(logger.debug).mock.calls[0][0])).not.toContain('secret-token');
        } finally {
            vi.useRealTimers();
        }
    });

    it('uses exponential backoff on transient HTTP 401 and recovers when server accepts later', async () => {
        vi.useFakeTimers();
        try {
            vi.mocked(logger.debug).mockClear();
            const axiosErr = Object.assign(new Error('Request failed with status code 401'), {
                isAxiosError: true,
                response: { status: 401, data: { error: 'Unauthorized' } },
                config: { headers: { Authorization: 'Bearer secret-token' } },
            });
            vi.mocked(axios.get).mockRejectedValueOnce(axiosErr);

            const client = new AgentMailClient('session-token', 'shared-session-401');
            expect(await client.receive()).toEqual([]);
            expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(1);

            // Inside the 30s initial backoff window, skip immediate retries.
            vi.advanceTimersByTime(10_000);
            expect(await client.receive()).toEqual([]);
            expect(vi.mocked(axios.get)).toHaveBeenCalledTimes(1);

            // After 60s backoff elapses, retries resume and succeed cleanly.
            vi.advanceTimersByTime(65_000);
            vi.mocked(axios.get).mockResolvedValueOnce({ data: { key: Buffer.alloc(32).toString('base64') } });
            vi.mocked(axios.get).mockResolvedValueOnce({ data: { messages: [] } });
            expect(await client.receive()).toEqual([]);
            expect(vi.mocked(axios.get).mock.calls.length).toBeGreaterThanOrEqual(2);
            expect(String(vi.mocked(logger.debug).mock.calls[0][0])).toContain('HTTP 401');
            expect(String(vi.mocked(logger.debug).mock.calls[0][0])).not.toContain('secret-token');
        } finally {
            vi.useRealTimers();
        }
    });
});

describe('scheduled routine relay metadata and non-impersonating formatting', () => {
    it('round-trips kind=routine through send/receive and formats without unrelated sender attribution', async () => {
        const key = new Uint8Array(32);
        const keyB64 = Buffer.from(key).toString('base64');
        vi.mocked(axios.get).mockResolvedValue({ data: { key: keyB64, mailProtocol: 3 } });

        const sender = new AgentMailClient('tok', 'unrelated-session-1');
        const sent = await sender.send(
            'target-session-2',
            '[定时巡检 · Nightly Patrol]\nRun health checks',
            1,
            { kind: 'routine', routineTitle: 'Nightly Patrol' },
        );
        expect(sent.ok).toBe(true);
        const postedBody = (vi.mocked(axios.post).mock.calls.at(-1)![1] as { body: string }).body;

        vi.mocked(axios.get).mockImplementation(async (url: any) => ({
            data: url.endsWith('channel-key')
                ? { key: keyB64, mailProtocol: 3 }
                : url.endsWith('directory')
                    ? {
                        entries: [{
                            sessionId: 'unrelated-session-1',
                            body: encodeBase64(encryptWithDataKey({ machine: 'HostA', engine: 'Antigravity', title: 'Unrelated Session' }, key)),
                            updatedAt: '2026-12-16T09:00:00Z',
                        }],
                    }
                    : {
                        mail: [{
                            id: 'mail-routine-1',
                            fromSessionId: 'unrelated-session-1',
                            body: postedBody,
                            hop: 1,
                            createdAt: 1000,
                        }],
                    },
        }) as any);

        const receiver = new AgentMailClient('tok', 'target-session-2');
        const received = await receiver.receive();
        expect(received).toHaveLength(1);
        expect(received[0]).toMatchObject({
            id: 'mail-routine-1',
            kind: 'routine',
            routineTitle: 'Nightly Patrol',
        });

        const formatted = formatIncomingMail(received[0]!, 'hub');
        expect(formatted).toContain('[scheduled routine · Nightly Patrol]');
        expect(formatted).toContain('do not reply with send_to_session');
        expect(formatted).not.toContain('Unrelated Session');
        expect(formatted).not.toContain('unrelated-session-1');
        expect(formatted).not.toContain('[agent mail from');
        expect(formatted).not.toContain('[from your hub');
    });
});

describe('directory visibility of ended sessions', () => {
    const body = encodeBase64(encryptWithDataKey({ machine: 'MacMini', engine: 'agy', title: 'Daytime work' }, new Uint8Array(32)));
    const entry = (sessionId: string, active?: boolean) => ({ sessionId, body, updatedAt: '2026-12-17T03:00:00.000Z', ...(active === undefined ? {} : { active }) });
    const serve = (...entries: unknown[]) => vi.mocked(axios.get).mockImplementation(async (url: any) => ({
        data: String(url).includes('/directory') ? { entries } : { key: Buffer.alloc(32).toString('base64'), mailProtocol: 3 },
    }) as any);
    const directoryUrl = () => String(vi.mocked(axios.get).mock.calls.at(-1)![0]);

    it('asks for ended sessions only on request and reports their state', async () => {
        serve(entry('live', true), entry('ended', false), entry('old-center'), entry('self', true));
        const client = new AgentMailClient('token', 'self');
        expect((await client.list({ includeInactive: true })).map(({ sessionId, active }) => [sessionId, active]))
            .toEqual([['live', true], ['ended', false], ['old-center', true]]);
        expect(directoryUrl()).toBe('https://server.test/v1/lmc/agent/directory?includeInactive=1');
    });

    it('keeps the plain listing live-only, whatever the center returns', async () => {
        serve(entry('live', true), entry('ended', false));
        const client = new AgentMailClient('token', 'self');
        for (const options of [undefined, {}, { includeInactive: false }]) {
            expect((await client.list(options)).map((item) => item.sessionId)).toEqual(['live']);
            expect(directoryUrl()).toBe('https://server.test/v1/lmc/agent/directory');
        }
    });
});

it('backs off deleted-session mail, never treating a skipped poll as a confirmed empty receipt', async () => {
    vi.useFakeTimers();
    try {
        const empty = vi.fn();
        const client = new AgentMailClient('token', 'gone');
        vi.mocked(axios.get).mockResolvedValueOnce({ data: { key: Buffer.alloc(32).toString('base64'), mailProtocol: 3 } });
        await client.supportsReceipts();
        for (const minutes of [1, 2, 4, 8, 15, 15, 60, 60]) {
            const before = vi.mocked(axios.get).mock.calls.length;
            vi.mocked(axios.get).mockRejectedValueOnce({ response: { status: 404 } });
            await client.receive(empty);
            vi.advanceTimersByTime(minutes * 60_000 - 1);
            await client.receive(empty);
            expect(axios.get).toHaveBeenCalledTimes(before + 1);
            vi.advanceTimersByTime(1);
        }
        expect(empty).not.toHaveBeenCalled();
        vi.mocked(axios.get).mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce({ data: { mail: [] } });
        await client.receive(empty);
        await client.receive(empty);
        expect(empty).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
});

it('retries mail immediately on reconnect and restarts the 404 series at one minute', async () => {
    vi.useFakeTimers();
    try {
        const client = new AgentMailClient('token', 's');
        await client.supportsReceipts();
        const missing = { response: { status: 404 } };
        vi.mocked(axios.get).mockRejectedValueOnce(missing).mockRejectedValueOnce(missing)
            .mockRejectedValueOnce(missing).mockResolvedValueOnce({ data: { mail: [] } });
        await client.receive();
        vi.advanceTimersByTime(60_000);
        await client.receive();
        client.onReconnect();
        await client.receive();
        vi.advanceTimersByTime(60_000);
        const empty = vi.fn();
        await client.receive(empty);
        expect(empty).toHaveBeenCalledOnce();
    } finally { vi.useRealTimers(); }
});
