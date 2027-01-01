import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { getProjectPath } from './utils/path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMarketplaceDeltaToClaudeMessage, ClaudeContextResetRequired, claudeRemote } from './claudeRemote';
import { MessageQueue2 } from '@/utils/MessageQueue2';
import { waitForClaudeReset } from './utils/claudeResumeRecovery';
import { normalizeClaudeAppPromptForDedupe } from './runClaude';
import { query } from '@/claude/sdk';
import * as sharedRuntime from '@/daemon/sharedRuntime';
import type { EnhancedMode } from './loop';
import type { ClaudeGoalMessage } from './claudeAutomaticGoal';

// The shared per-account reading is tested on its own; here it is always
// stale, so every flush reaches the SDK and nothing touches the real LMC home.
vi.mock('./utils/sharedUsageCache', async (importOriginal) => ({
    ...(await importOriginal<typeof import('./utils/sharedUsageCache')>()),
    readSharedUsage: vi.fn(async ({ fetchUsage }: { fetchUsage: () => Promise<{ available: boolean; rateLimits: any }> }) => {
        try {
            const result = await fetchUsage();
            return result.available && result.rateLimits ? { rateLimits: result.rateLimits, capturedAt: Date.now() } : null;
        } catch { return null; }
    }),
}));
vi.mock('@/claude/sdk', () => ({
    query: vi.fn(),
    AbortError: class AbortError extends Error {},
}));

const mode: EnhancedMode = {
    permissionMode: 'default',
};

describe('claudeRemote', () => {
    beforeEach(() => {
        vi.mocked(query).mockReset();
    });

    it('keeps the host user settings, plugins and workspace MCPs out of native-login specialists', async () => {
        vi.mocked(query).mockReturnValue({ async *[Symbol.asyncIterator]() {} } as any);
        const runtime = vi.spyOn(sharedRuntime, 'getSharedRuntime').mockReturnValue({ specialistService: true } as any);
        const native = vi.spyOn(sharedRuntime, 'canUseNativeClaudeKeychain').mockReturnValue(true);
        vi.stubEnv('CLAUDE_CONFIG_DIR', '/host/native-config');
        const mcpServers = { scoped: { command: 'fixture' } };
        let delivered = false;
        try {
            await claudeRemote({
                sessionId: null, path: process.cwd(), allowedTools: [], claudeArgs: [], mcpServers,
                hookSettingsPath: '/tmp/happy-test-settings.json',
                nextMessage: async () => { if (delivered) return null; delivered = true; return { message: 'fixture', mode }; },
                onReady: vi.fn(), canCallTool: async () => ({ behavior: 'deny', message: 'fixture' }),
                isAborted: () => false, onSessionFound: vi.fn(), onMessage: vi.fn(),
            });
            const opts = vi.mocked(query).mock.calls[0][0].options;
            expect(opts).toMatchObject({ settingSources: [], plugins: [], strictMcpConfig: true, chrome: false });
            expect(opts?.mcpServers).toEqual(mcpServers);
        } finally {
            native.mockRestore();
            runtime.mockRestore();
            vi.unstubAllEnvs();
        }
    });

    it.each(['read-only', 'default', 'yolo'])('keeps specialist mode %s across the SDK boundary', async permission => {
        let delivered = false;
        const prompt = vi.fn(async () => ({ behavior: 'deny' as const, message: 'interactive' }));
        vi.mocked(query).mockReturnValue({ async *[Symbol.asyncIterator]() {} } as any);
        vi.stubEnv('LMC_SPECIALIST_ID', 'sp_12345678');
        vi.stubEnv('LMC_SPECIALIST_RUN_ID', 'sr_1234567890');
        vi.stubEnv('LMC_SPECIALIST_PERMISSION_MODE', permission);
        try {
            await claudeRemote({
                sessionId: null, path: process.cwd(), allowedTools: [], claudeArgs: [],
                mcpServers: { 'nowledge-mem': { command: 'fixture' } },
                hookSettingsPath: '/tmp/happy-test-settings.json',
                nextMessage: async () => { if (delivered) return null; delivered = true; return { message: 'fixture', mode }; },
                onReady: vi.fn(), canCallTool: prompt, isAborted: () => false, onSessionFound: vi.fn(), onMessage: vi.fn(),
            });
            const opts = vi.mocked(query).mock.calls[0][0].options as any;
            expect(opts.permissionMode).toBe(permission === 'read-only' ? 'plan' : permission === 'yolo' ? 'bypassPermissions' : 'default');
            expect(opts.strictMcpConfig).toBe(true);
            if (permission === 'read-only') {
                expect(opts.disallowedTools).toContain('Bash');
                expect((await opts.canCallTool('mcp__nowledge-mem__memory_search', {})).behavior).toBe('allow');
                for (const name of ['Bash', 'Write', 'mcp__other__memory_search', 'mcp__nowledge-mem__memory_add']) {
                    expect((await opts.canCallTool(name, {})).behavior).toBe('deny');
                }
                expect(prompt).not.toHaveBeenCalled();
            }
        } finally { vi.unstubAllEnvs(); }
    });

    it.each([['--chrome', true], ['--no-chrome', false]] as const)('preserves %s across the remote launcher boundary', async (flag, expected) => {
        let delivered = false;
        vi.mocked(query).mockReturnValue({ async *[Symbol.asyncIterator]() {} } as any);
        await claudeRemote({
            sessionId: null, path: process.cwd(), allowedTools: [], claudeArgs: [flag],
            hookSettingsPath: '/tmp/happy-test-settings.json',
            nextMessage: async () => { if (delivered) return null; delivered = true; return { message: 'fixture only', mode }; },
            onReady: vi.fn(), canCallTool: async () => ({ behavior: 'deny', message: 'fixture' }),
            isAborted: () => false, onSessionFound: vi.fn(), onMessage: vi.fn(),
        });
        expect((vi.mocked(query).mock.calls[0][0].options as any).chrome).toBe(expected);
    });

    it('lets an unattended -p resume continue another account\'s session, keeping an explicit choice', async () => {
        const run = async (claudeEnvVars?: Record<string, string>) => {
            let delivered = false;
            let seen: string | undefined;
            vi.mocked(query).mockImplementation(() => {
                seen = process.env.CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG;
                return { async *[Symbol.asyncIterator]() {} } as any;
            });
            await claudeRemote({
                sessionId: null, path: process.cwd(), allowedTools: [], claudeArgs: [], claudeEnvVars,
                hookSettingsPath: '/tmp/happy-test-settings.json',
                nextMessage: async () => { if (delivered) return null; delivered = true; return { message: 'fixture only', mode }; },
                onReady: vi.fn(), canCallTool: async () => ({ behavior: 'deny', message: 'fixture' }),
                isAborted: () => false, onSessionFound: vi.fn(), onMessage: vi.fn(),
            });
            const options = vi.mocked(query).mock.calls.at(-1)![0].options as any;
            // The flag would be an unknown option to Claude before 2.1.341.
            expect(JSON.stringify(options)).not.toContain('allow-account-switch');
            return seen;
        };
        vi.stubEnv('CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG', undefined as unknown as string);
        expect(await run()).toBe('1');
        vi.stubEnv('CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG', undefined as unknown as string);
        expect(await run({ CLAUDE_CODE_DISABLE_ACCOUNT_DIALOG: '0' })).toBe('0');
        vi.unstubAllEnvs();
    });

    it('prepares each consumed turn after discovering native commands and preserves input on failure', async () => {
        const delivered: string[] = [];
        let calls = 0;
        const prepareGoalMessage = vi.fn(async (input: ClaudeGoalMessage, _commands: string[]) => {
            if (input.message === 'second') throw new Error('goal state unavailable');
            return { ...input, message: '/goal ' + input.message };
        });
        vi.mocked(query).mockImplementation(({ prompt }: any) => ({
            initializationResult: async () => ({ commands: [{ name: 'goal' }] }),
            async *[Symbol.asyncIterator]() {
                const inputs = prompt[Symbol.asyncIterator]();
                for (let i = 0; i < 2; i++) {
                    delivered.push((await inputs.next()).value.message.content);
                    yield { type: 'result', subtype: 'success' };
                }
            },
        }) as any);
        await claudeRemote({
            sessionId: null, path: process.cwd(), allowedTools: [], hookSettingsPath: '/tmp/happy-test-settings.json',
            nextMessage: async () => ++calls <= 2 ? { message: calls === 1 ? 'first' : 'second', mode } : null,
            prepareGoalMessage, onReady: vi.fn(), canCallTool: async () => ({ behavior: 'deny', message: 'test' }),
            isAborted: () => false, onSessionFound: vi.fn(), onMessage: vi.fn(),
        });
        expect(delivered).toEqual(['/goal first', 'second']);
        expect(prepareGoalMessage.mock.calls[0][1]).toEqual(['goal']);
    });

    it('restores working state on a second turn and keeps it while tools await approval', async () => {
        const states: boolean[] = [];
        let deliverSecond!: (message: { message: string; mode: EnhancedMode }) => void;
        const second = new Promise<{ message: string; mode: EnhancedMode }>(resolve => { deliverSecond = resolve; });
        let calls = 0;
        vi.mocked(query).mockImplementation(({ prompt, options }: any) => ({
            async *[Symbol.asyncIterator]() {
                const input = prompt[Symbol.asyncIterator]();
                await input.next();
                yield { type: 'result', subtype: 'success' };
                expect(states).toEqual([true, false]);
                deliverSecond({ message: 'second', mode });
                await input.next();
                expect(states).toEqual([true, false, true]);
                await options.canCallTool('Read', {}, {});
                expect(states.at(-1)).toBe(true);
                yield { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'read-1' }] } };
                expect(states.at(-1)).toBe(true);
                yield { type: 'result', subtype: 'success' };
            },
        }) as any);
        await claudeRemote({
            sessionId: null, path: process.cwd(), allowedTools: [],
            hookSettingsPath: '/tmp/happy-test-settings.json',
            nextMessage: async () => ++calls === 1 ? { message: 'first', mode } : calls === 2 ? second : null,
            onReady: vi.fn(), canCallTool: async () => {
                expect(states.at(-1)).toBe(true);
                await Promise.resolve();
                expect(states.at(-1)).toBe(true);
                return { behavior: 'allow' } as any;
            },
            isAborted: () => false, onSessionFound: vi.fn(), onMessage: vi.fn(),
            onThinkingChange: value => states.push(value),
        });
        expect(states).toEqual([true, false, true, false]);
    });

    it('uses SDK partial messages only as watchdog activity, never as visible messages', async () => {
        const onStreamActivity = vi.fn(), onMessage = vi.fn();
        vi.mocked(query).mockImplementation(({ options }: any) => {
            expect(options.includePartialMessages).toBe(true);
            return { async *[Symbol.asyncIterator]() {
                yield { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta' } } };
                yield { type: 'result', subtype: 'success' };
            } } as any;
        });
        let reads = 0;
        await claudeRemote({
            sessionId: null, path: process.cwd(), allowedTools: [], hookSettingsPath: '/tmp/happy-test-settings.json',
            nextMessage: async () => ++reads === 1 ? { message: 'first', mode } : null,
            onReady: vi.fn(), canCallTool: async () => ({ behavior: 'allow' } as any), isAborted: () => false,
            onSessionFound: vi.fn(), onThinkingChange: vi.fn(), onMessage, onStreamActivity,
        });
        expect(onStreamActivity).toHaveBeenCalledOnce();
        expect(onMessage).toHaveBeenCalledExactlyOnceWith({ type: 'result', subtype: 'success' });
    });

    it('continues an empty result on the same query without consuming or replaying the original input', async () => {
        const seen: string[] = [];
        vi.mocked(query).mockImplementation(({ prompt }: any) => ({
            async *[Symbol.asyncIterator]() {
                for await (const item of prompt) {
                    seen.push(item.message.content);
                    yield { type: 'result', subtype: 'success' };
                }
            },
        }) as any);
        let reads = 0;
        await claudeRemote({
            sessionId: null, path: process.cwd(), allowedTools: [], hookSettingsPath: '/tmp/happy-test-settings.json',
            nextMessage: async () => ++reads === 1 ? { message: 'first', mode } : null,
            onReady: async () => seen.length === 1 ? 'answer only' : undefined,
            canCallTool: async () => ({ behavior: 'allow' } as any), isAborted: () => false,
            onSessionFound: vi.fn(), onThinkingChange: vi.fn(), onMessage: vi.fn(),
        });
        expect(seen).toEqual(['first', 'answer only']);
        expect(reads).toBe(2);
        expect(query).toHaveBeenCalledOnce();
    });

    it('awaits the safe refresh boundary before consuming another prompt', async () => {
        let boundaryCompleted = false;
        let calls = 0;
        vi.mocked(query).mockReturnValue({
            async *[Symbol.asyncIterator]() { yield { type:'result', subtype:'success' }; }
        } as any);
        await claudeRemote({
            sessionId:null, path:process.cwd(), allowedTools:[], hookSettingsPath:'/tmp/happy-test-settings.json',
            nextMessage:async()=> {
                if (++calls === 1) return {message:'first',mode};
                expect(boundaryCompleted).toBe(true); return null;
            },
            onReady: async()=>{ await Promise.resolve(); boundaryCompleted=true; },
            canCallTool:async()=>({behavior:'allow'} as any),isAborted:()=>false,
            onSessionFound:vi.fn(),onThinkingChange:vi.fn(),onMessage:vi.fn(),
        });
        expect(calls).toBe(2);
    });

    it('marks /clear as a completed reset turn', async () => {
        const callbackOrder: string[] = [];
        const onCompletionEvent = vi.fn((message: string) => {
            callbackOrder.push(`event:${message}`);
        });
        const onSessionReset = vi.fn(() => {
            callbackOrder.push('reset');
        });
        const onReady = vi.fn(() => {
            callbackOrder.push('ready');
        });

        await claudeRemote({
            sessionId: null,
            path: process.cwd(),
            allowedTools: [],
            hookSettingsPath: '/tmp/happy-test-settings.json',
            nextMessage: async () => ({
                message: '/clear',
                mode,
            }),
            onReady,
            canCallTool: async () => ({ behavior: 'allow' }) as any,
            isAborted: () => false,
            onSessionFound: vi.fn(),
            onThinkingChange: vi.fn(),
            onMessage: vi.fn(),
            onCompletionEvent,
            onSessionReset,
        });

        expect(onCompletionEvent).toHaveBeenCalledWith('Context was reset');
        expect(onSessionReset).toHaveBeenCalledOnce();
        expect(onReady).toHaveBeenCalledOnce();
        expect(callbackOrder).toEqual(['event:Context was reset', 'reset', 'ready']);
    });

    it.each([
        ['default', 'default'],
        ['yolo', 'bypassPermissions'],
    ] as const)('switches a query launched in %s to bypass without asking Claude for a mode it would refuse', async (launched, expected) => {
        const setPermissionMode = vi.fn(async () => {});
        vi.mocked(query).mockReturnValue({ setPermissionMode, async *[Symbol.asyncIterator]() {} } as any);
        let delivered = false;
        let control: { setPermissionMode: (mode: string) => Promise<void> } | undefined;
        await claudeRemote({
            sessionId: null, path: process.cwd(), allowedTools: [], hookSettingsPath: '/tmp/happy-test-settings.json',
            nextMessage: async () => { if (delivered) return null; delivered = true; return { message: 'fixture only', mode: { permissionMode: launched } }; },
            onQueryReady: (q) => { control = q; },
            onReady: vi.fn(), canCallTool: async () => ({ behavior: 'deny', message: 'fixture' }),
            isAborted: () => false, onSessionFound: vi.fn(), onMessage: vi.fn(),
        });
        await control!.setPermissionMode('bypassPermissions');
        expect(setPermissionMode).toHaveBeenLastCalledWith(expected);
        await control!.setPermissionMode('plan');
        expect(setPermissionMode).toHaveBeenLastCalledWith('plan');
    });

    it('marks assistant messages from /compact as compact summaries', async () => {
        const setPermissionMode = vi.fn();
        vi.mocked(query).mockReturnValue({
            setPermissionMode,
            async *[Symbol.asyncIterator]() {
                yield {
                    type: 'assistant',
                    message: {
                        role: 'assistant',
                        content: [{ type: 'text', text: 'Long compaction summary' }],
                    },
                };
                yield {
                    type: 'result',
                    subtype: 'success',
                };
            },
        } as any);

        const onMessage = vi.fn();
        let messageCount = 0;

        await claudeRemote({
            sessionId: null,
            path: process.cwd(),
            allowedTools: [],
            hookSettingsPath: '/tmp/happy-test-settings.json',
            nextMessage: async () => {
                messageCount += 1;
                return messageCount === 1
                    ? {
                        message: '/compact',
                        mode,
                    }
                    : null;
            },
            onReady: vi.fn(),
            canCallTool: async () => ({ behavior: 'allow' }) as any,
            isAborted: () => false,
            onSessionFound: vi.fn(),
            onThinkingChange: vi.fn(),
            onMessage,
            onCompletionEvent: vi.fn(),
            onSessionReset: vi.fn(),
        });

        expect(onMessage).toHaveBeenCalledWith(expect.objectContaining({
            type: 'assistant',
            isCompactSummary: true,
        }));
    });

    it('applies Marketplace delta notices after automatic-goal conversion, defers on /goal, and normalizes for app-prompt dedupe', async () => {
        const delivered: any[] = [];
        let calls = 0;
        let pendingDelta: string | null = '[Yulor Capability Marketplace Updated]\n- Enabled: Team Tool (`team-tool`, mcp)';
        const checkMarketplaceDelta = vi.fn(async (opts?: { allowPromptNotice?: boolean }) => {
            if (opts?.allowPromptNotice === false || !pendingDelta) return null;
            const out = pendingDelta;
            pendingDelta = null;
            return out;
        });
        const prepareGoalMessage = vi.fn(async (input: ClaudeGoalMessage) => {
            if (input.message === 'migrate billing service') {
                // Must receive the raw user prompt without any <yulor-system> prefix
                expect(input.message).not.toContain('<yulor-system>');
                return { ...input, message: `/goal ${input.message}` };
            }
            return input;
        });
        vi.mocked(query).mockImplementation(({ prompt }: any) => ({
            initializationResult: async () => ({ commands: [{ name: 'goal' }] }),
            async *[Symbol.asyncIterator]() {
                const inputs = prompt[Symbol.asyncIterator]();
                for (let i = 0; i < 2; i++) {
                    delivered.push((await inputs.next()).value.message.content);
                    yield { type: 'result', subtype: 'success' };
                }
            },
        }) as any);

        await claudeRemote({
            sessionId: null,
            path: process.cwd(),
            allowedTools: [],
            hookSettingsPath: '/tmp/happy-test-settings.json',
            nextMessage: async () => {
                calls += 1;
                if (calls === 1) return { message: 'migrate billing service', goalText: 'migrate billing service', mode };
                if (calls === 2) return { message: 'check status', goalText: 'check status', mode };
                return null;
            },
            prepareGoalMessage,
            checkMarketplaceDelta,
            onReady: vi.fn(),
            canCallTool: async () => ({ behavior: 'deny', message: 'test' }),
            isAborted: () => false,
            onSessionFound: vi.fn(),
            onMessage: vi.fn(),
        });

        // Turn 1 converted into /goal -> raw /goal untouched, delta deferred
        expect(delivered[0]).toBe('/goal migrate billing service');
        // Turn 2 plain prompt -> receives the deferred one-shot delta notice
        expect(delivered[1]).toContain('<yulor-system>\n[Yulor Capability Marketplace Updated]');
        expect(delivered[1]).toContain('\n\ncheck status');
        // Remote scanner dedupe strips <yulor-system> so app prompt matches raw text without duplicate bubble
        expect(normalizeClaudeAppPromptForDedupe(delivered[1])).toBe('check status');
        expect(normalizeClaudeAppPromptForDedupe('plain prompt')).toBe('plain prompt');

        // Attachment block array prefixes text block without mutating image block
        const withBlocks = await applyMarketplaceDeltaToClaudeMessage(
            [
                { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'AAAA' } },
                { type: 'text', text: 'inspect screenshot' },
            ],
            async () => '[Yulor Capability Marketplace Updated]\n- Enabled: Tool Y',
        );
        expect(Array.isArray(withBlocks)).toBe(true);
        expect((withBlocks as any[])[0]).toMatchObject({ type: 'image' });
        expect((withBlocks as any[])[1].text).toBe('<yulor-system>\n[Yulor Capability Marketplace Updated]\n- Enabled: Tool Y\n</yulor-system>\n\ninspect screenshot');
    });
});

it('refreshes quota before the first result, retries errors, and stops polling on exit', async () => {
    vi.useFakeTimers();
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const read = vi.fn()
        .mockRejectedValueOnce(new Error('temporarily unavailable'))
        .mockResolvedValueOnce({ rate_limits_available: true, rate_limits: { seven_day: { utilization: 20, resets_at: null } } })
        .mockResolvedValue({ rate_limits_available: true, rate_limits: { seven_day: { utilization: 35, resets_at: null } } });
    vi.mocked(query).mockReturnValue({
        usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET: read,
        async *[Symbol.asyncIterator]() { await gate; },
    } as any);
    const onUsageLimits = vi.fn();
    const running = claudeRemote({
        sessionId: null, path: process.cwd(), allowedTools: [], hookSettingsPath: '/tmp/unused-settings.json',
        nextMessage: async () => ({message:'first',mode}),
        onReady: vi.fn(), canCallTool: async () => ({behavior:'allow'} as any),
        isAborted:()=>false, onSessionFound:vi.fn(),onMessage:vi.fn(),onThinkingChange:vi.fn(),onUsageLimits,
    });
    try {
        await vi.advanceTimersByTimeAsync(0);
        expect(read).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(onUsageLimits.mock.calls.at(-1)?.[0].windows[0].utilization).toBe(20);
        await vi.advanceTimersByTimeAsync(30_000);
        expect(onUsageLimits.mock.calls.at(-1)?.[0].windows[0].utilization).toBe(35);
        finish(); await running;
        await vi.advanceTimersByTimeAsync(60_000);
        expect(read).toHaveBeenCalledTimes(3);
    } finally { finish(); await running; vi.useRealTimers(); }
});

it('publishes pushed quota during a turn without a result or usage API', async () => {
    let finish!: () => void;
    const gate = new Promise<void>(resolve => { finish = resolve; });
    const onUsageLimits = vi.fn();
    vi.mocked(query).mockReturnValue({
        async *[Symbol.asyncIterator]() {
            yield { type:'rate_limit_event', rate_limit_info:{status:'allowed',rateLimitType:'seven_day',utilization:0.42} };
            await gate;
        },
    } as any);
    const running = claudeRemote({
        sessionId:null,path:process.cwd(),allowedTools:[],hookSettingsPath:'/tmp/unused-settings.json',
        nextMessage:async()=>({message:'first',mode}),onReady:vi.fn(),canCallTool:async()=>({behavior:'allow'} as any),
        isAborted:()=>false,onSessionFound:vi.fn(),onMessage:vi.fn(),onThinkingChange:vi.fn(),onUsageLimits,
    });
    try {
        await vi.waitFor(()=>expect(onUsageLimits).toHaveBeenCalled());
        expect(onUsageLimits.mock.calls[0][0].windows[0].utilization).toBe(42);
    } finally {finish();await running;}
});


describe('missing Claude session', () => {
    let root: string;
    let transcript: string;
    beforeEach(() => {
        root = mkdtempSync(join(tmpdir(), 'claude-resume-'));
        vi.stubEnv('CLAUDE_CONFIG_DIR', root);
        mkdirSync(getProjectPath(root), { recursive: true });
        transcript = join(getProjectPath(root), 'old-id.jsonl');
        writeFileSync(transcript, JSON.stringify({ uuid: 'previous' }));
        vi.mocked(query).mockReset();
    });
    afterEach(() => {
        vi.unstubAllEnvs();
        rmSync(root, { force: true, recursive: true });
    });
    const options = () => ({
        sessionId: 'old-id', claudeArgs: ['--resume', 'old-id'], path: root, hookSettingsPath: 'fixture',
        metadata: { botMode: 'group' }, allowedTools: [], discardMissingSession: vi.fn(async () => true),
        nextMessage: vi.fn(async () => ({ message: 'request', mode })),
        checkMarketplaceDelta: vi.fn(async () => 'one notice'),
        onReady: vi.fn(), canCallTool: vi.fn(), isAborted: () => false, onSessionFound: vi.fn(), onMessage: vi.fn(),
    });

    it.each(['metadata', 'argument'])('blocks an ordinary missing %s identity before dequeue', async source => {
        rmSync(transcript);
        const opts = { ...options(), metadata: {}, sessionId: source === 'argument' ? null : 'old-id' };
        const failure = claudeRemote(opts);
        await expect(failure).rejects.toBeInstanceOf(ClaudeContextResetRequired);
        await expect(failure).rejects.toMatchObject({
            resumeId: 'old-id', message: expect.stringMatching(/原始记录.*暂停.*\/clear.*清理上下文.*新建会话.*重新发送/),
        });
        expect(opts.nextMessage).not.toHaveBeenCalled();
        expect(opts.discardMissingSession).not.toHaveBeenCalled();
        expect(query).not.toHaveBeenCalled();
    });

    it.each(['throw', 'result', 'progress'])('stops an ordinary runtime %s without taking the next input', async kind => {
        const opts = { ...options(), metadata: {} };
        vi.mocked(query).mockImplementation(() => ({
            async *[Symbol.asyncIterator]() {
                if (kind === 'progress') yield { type: 'assistant' };
                if (kind !== 'result') throw new Error('No conversation found with session ID: old-id');
                yield { type: 'result', subtype: 'error_during_execution', errors: [], result: 'session not found' };
            },
        }) as any);
        await expect(claudeRemote(opts)).rejects.toMatchObject({
            resumeId: 'old-id', message: expect.stringMatching(/停止自动重试.*核对.*\/clear.*新建会话.*重新发送/),
        });
        expect(opts.nextMessage).toHaveBeenCalledOnce();
        expect(query).toHaveBeenCalledOnce();
        expect(opts.discardMissingSession).not.toHaveBeenCalled();
        expect(opts.onReady).not.toHaveBeenCalled();
    });

    it('rejects a missing session during refresh even if normally eligible for replay', async () => {
        vi.stubEnv('HAPPY_REFRESH_RECEIVE_SEQ', '0');
        const opts = options();
        vi.mocked(query).mockImplementation(() => { throw new Error('session not found'); });
        await expect(claudeRemote(opts)).rejects.toThrow('恢复记录不可用');
        expect(query).toHaveBeenCalledOnce();
        expect(opts.discardMissingSession).not.toHaveBeenCalled();
    });

    it('drops a missing record and never reloads the same --resume argument', async () => {
        rmSync(transcript);
        const opts = options();
        vi.mocked(query).mockReturnValue({ async *[Symbol.asyncIterator]() { } } as any);
        await claudeRemote(opts);
        expect(opts.discardMissingSession).toHaveBeenCalledWith('old-id');
        expect(vi.mocked(query).mock.calls[0][0].options?.resume).toBeUndefined();
        vi.stubEnv('HAPPY_REFRESH_RECEIVE_SEQ', '1');
        await expect(claudeRemote(opts)).rejects.toThrow('恢复记录不可用');
        expect(opts.nextMessage).toHaveBeenCalledOnce();
    });

    it.each([
        ['group', 'throw'], ['group', 'result'], ['dm', 'result'], ['migration', 'throw'],
    ])('replays one unpersisted %s input on %s and records the new ID', async (source, kind) => {
        const opts = {
            ...options(), metadata: { botMode: source },
            migratedSessionId: source === 'migration' ? 'old-id' : undefined,
        };
        const sent: string[] = [];
        vi.mocked(query).mockImplementation(({ prompt, options }: any) => ({
            async *[Symbol.asyncIterator]() {
                sent.push((await prompt[Symbol.asyncIterator]().next()).value.message.content);
                if (options.resume) {
                    if (kind === 'throw') throw new Error('No conversation found with session ID: old-id');
                    yield { type: 'result', is_error: true, subtype: 'error_during_execution', errors: ['session not found'] };
                } else {
                    writeFileSync(join(getProjectPath(root), 'new-id.jsonl'), '{}');
                    yield { type: 'system', subtype: 'init', session_id: 'new-id' };
                }
            },
        }) as any);
        await claudeRemote(opts);
        expect(sent).toEqual([expect.stringContaining('request'), sent[0]]);
        expect(opts.checkMarketplaceDelta).toHaveBeenCalledOnce();
        expect(opts.nextMessage).toHaveBeenCalledOnce();
        expect(opts.discardMissingSession).toHaveBeenCalledOnce();
        expect(opts.onSessionFound).toHaveBeenCalledWith('new-id');
    });

    it.each(['assistant', 'tool', 'persisted', 'unrelated', 'cancelled', 'second failure'])('stops on %s', async kind => {
        const opts = options();
        const controller = new AbortController();
        if (kind === 'unrelated') opts.metadata.botMode = 'unknown';
        vi.mocked(query).mockImplementation(({ options }: any) => ({
            async *[Symbol.asyncIterator]() {
                if (kind === 'assistant') yield { type: 'assistant' };
                if (kind === 'tool') await options.canCallTool('Read', {}, {});
                if (kind === 'persisted') appendFileSync(transcript, 'new input');
                if (kind === 'cancelled') controller.abort();
                throw new Error('session not found');
            },
        }) as any);
        await expect(claudeRemote({ ...opts, signal: controller.signal })).rejects.toThrow('无法恢复原会话');
        expect(query).toHaveBeenCalledTimes(kind === 'second failure' ? 2 : 1);
        expect(opts.discardMissingSession).toHaveBeenCalledTimes(kind === 'second failure' ? 1 : 0);
    });
});

describe('ordinary Claude recovery queue', () => {
    it('unblocks on close without claiming the prompt or replacing queue listeners', async () => {
        const onMessage = vi.fn();
        const queue = new MessageQueue2<EnhancedMode>(() => 'mode', onMessage);
        const waiting = waitForClaudeReset(queue, new AbortController().signal);
        queue.push('keep', mode);
        await Promise.resolve();
        queue.close();
        expect(await waiting).toBe(false);
        expect(onMessage).toHaveBeenCalledOnce();
        expect(queue.size()).toBe(1);
    });

    it('keeps input and attachments until authorized /clear, then preserves history without replay', async () => {
        const queue = new MessageQueue2<EnhancedMode>(() => 'mode');
        const released = vi.fn();
        const withdrawn = vi.fn();
        const authorize = vi.fn(async () => true);
        queue.setExecutionGuard(authorize);
        queue.setLifecycleHandlers(released, withdrawn);
        const attachment = { name: 'report.txt', mimeType: 'text/plain', data: new Uint8Array([1]) };
        queue.push('first', mode, [attachment], { key: 'first' });
        const reset = waitForClaudeReset(queue, new AbortController().signal);
        queue.push('second', mode, undefined, { key: 'second' });
        await Promise.resolve();
        expect(queue.queue[0].attachments).toEqual([attachment]);
        expect(queue.size()).toBe(2);
        expect(released).not.toHaveBeenCalled();
        expect(authorize).not.toHaveBeenCalled();
        queue.pushIsolated('/clear', mode, undefined, { key: 'reset' });
        queue.push('resent', mode, undefined, { key: 'resent' });
        expect(await reset).toBe(true);
        expect(authorize).toHaveBeenCalledExactlyOnceWith('reset');
        expect(released).toHaveBeenCalledWith(['first', 'second', 'reset']);
        expect(withdrawn).not.toHaveBeenCalled();
        expect(queue.snapshot().map(item => item.key)).toEqual(['resent']);
    });

    it('does not take a normal prompt when reset is rejected or the wait is cancelled', async () => {
        const queue = new MessageQueue2<EnhancedMode>(() => 'mode');
        queue.push('keep', mode, undefined, { key: 'keep' });
        queue.pushIsolated('/clear', mode, undefined, { key: 'denied' });
        queue.setExecutionGuard(async () => false);
        const controller = new AbortController();
        const reset = waitForClaudeReset(queue, controller.signal);
        await Promise.resolve();
        controller.abort();
        expect(await reset).toBe(false);
        expect(queue.snapshot().map(item => item.key)).toEqual(['keep']);
    });
});
