import { existsSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MessageQueue2 } from '@/utils/MessageQueue2';
import { NativeTerminalRelay } from './terminalRelay';
import { renderActiveSpecialistRoster } from '@/modules/marketplace/specialistRoster';
import type { Session } from '../session';
import type { EnhancedMode } from '../loop';
import { LMC_OPTIONS_SYSTEM_PROMPT } from 'lmc-wire';
const fixture = vi.hoisted(() => ({ options: null as any, mcpConfig: null as any, appendSystemPrompt: null as string | null, appendSystemPromptPath: null as string | null, process: null as any, scanner: null as any, refresh: null as any, activate: vi.fn(), diagnostic: { status: 'none', checkedAt: 1 } as any }));
vi.mock('@/modules/diagnostics/systemDiagnostics', async importOriginal => ({ ...await importOriginal<any>(), detectSystemPrompt: async () => fixture.diagnostic, observeToolProcesses: async () => ({ status: 'alive', liveCount: 1, checkedAt: Date.now() }) }));
vi.mock('./interactiveProcess', () => ({
    startNativeInteractiveProcess: vi.fn(async (options: any) => {
        fixture.options = options;
        const args = Array.isArray(options?.args) ? options.args : [];
        const cfgIdx = args.indexOf('--mcp-config');
        fixture.mcpConfig = cfgIdx >= 0 && typeof args[cfgIdx + 1] === 'string'
            ? JSON.parse(readFileSync(args[cfgIdx + 1], 'utf8'))
            : null;
        const promptFileIdx = args.indexOf('--append-system-prompt-file');
        const promptInlineIdx = args.indexOf('--append-system-prompt');
        if (promptFileIdx >= 0 && typeof args[promptFileIdx + 1] === 'string') {
            fixture.appendSystemPromptPath = args[promptFileIdx + 1];
            fixture.appendSystemPrompt = readFileSync(args[promptFileIdx + 1], 'utf8');
        } else if (promptInlineIdx >= 0 && typeof args[promptInlineIdx + 1] === 'string') {
            fixture.appendSystemPromptPath = null;
            fixture.appendSystemPrompt = args[promptInlineIdx + 1];
        } else {
            fixture.appendSystemPromptPath = null;
            fixture.appendSystemPrompt = null;
        }
        return fixture.process;
    }),
}));
vi.mock('@/runtime/managedRuntime', () => ({ claudeExecutable: () => '/fixture/claude', engineCapabilities: () => ({ turnQueue: true }), runtimeVersion: async () => ({ version: '2.1.286' }) }));
vi.mock('../utils/sessionScanner', () => ({ createSessionScanner: vi.fn(async (options: any) => { fixture.scanner = options; return { cleanup: async () => {}, flush: async () => {}, onNewSession: fixture.activate }; }) }));
vi.mock('@/modules/yulor/pushEvent', () => ({ postSessionPushEvent: vi.fn(async () => ({ success: true })) }));
vi.mock('@/modules/orchestration/workerConfig', () => ({ watchSessionConfiguration: () => () => {} }));
vi.mock('./refresh', () => ({ nativeRefresh: (_session: unknown, boundary: unknown) => { (fixture as any).boundary = boundary; return fixture.refresh; } }));
vi.mock('./claudeTrust', () => ({ ensureClaudeOwnerWorkspaceTrusted: vi.fn(() => ({ updated: false, trustedPaths: [] })) }));
vi.mock('../utils/systemPrompt', () => ({ systemPrompt: 'fixture' }));
vi.mock('@/modules/common/attachmentInbox', async importOriginal => ({
    ...await importOriginal<any>(),
    saveAttachmentsToInbox: vi.fn(async (attachments: any[]) => attachments.map(a => ({ name: a.name, path: `/fixture/inbox/${a.name}`, size: a.data.length, isImage: true }))),
}));
import { formatInboxNote, saveAttachmentsToInbox } from '@/modules/common/attachmentInbox';
import { postSessionPushEvent } from '@/modules/yulor/pushEvent';
import { claudeNativeLauncher, supportsNativeSteering, nativeExitConfirmation, nativeHookModel, nativeModelSwitchNotice } from './launcher';
import { ensureClaudeOwnerWorkspaceTrusted } from './claudeTrust';
import { startNativeInteractiveProcess } from './interactiveProcess';
const mode: EnhancedMode = { model: 'sonnet', effort: 'low', permissionMode: 'default' };
let finish: (result: { exitCode: number }) => void;
let running: Promise<unknown>;
beforeEach(() => { vi.useFakeTimers(); fixture.diagnostic = { status: 'none', checkedAt: 1 }; });
afterEach(async () => { finish?.({ exitCode: 0 }); await running; vi.useRealTimers(); vi.unstubAllEnvs(); });
async function setup(
    fresh = false,
    mcpServers: Record<string, unknown> = { happy: {}, 'lmc-computer': { command: '/usr/local/bin/desktop', args: ['mcp'] } },
    catalog: Pick<Session, 'marketplaceCatalogPrompt' | 'readOwnerSpecialistRoster'> = {},
) {
    fixture.activate.mockClear();
    fixture.mcpConfig = null;
    fixture.appendSystemPrompt = null;
    fixture.appendSystemPromptPath = null;
    vi.mocked(postSessionPushEvent).mockClear();
    vi.mocked(ensureClaudeOwnerWorkspaceTrusted).mockClear();
    fixture.refresh = { pending: false, blocksSteering: false, drain: async () => {}, cancel: async () => {}, dispose: () => {} };
    let composer = false;
    let inputLine = '$';
    let screenLines: string[] | undefined;
    const write = vi.fn();
    const relay = new NativeTerminalRelay({ write, screen: () => ({ lines: screenLines ?? [inputLine], cursor: { x: 1, y: screenLines ? screenLines.length - 1 : 0 }, composer }) });
    fixture.process = { relay, write, pid: 99991, settled: async () => {}, exit: new Promise(resolve => { finish = resolve; }) };
    let state: any = {};
    const handlers = new Map<string, (request: any) => any>();
    const client = { getMetadata: () => ({ name: 'Native Session' }), getAuthToken: () => 'fixture-token', sessionId: 'lmc-same', updateAgentState: vi.fn((update: (state: any) => any) => { state = update(state); }), updateMetadata: vi.fn(async (_update: (metadata: any) => any) => {}), sendSessionEvent: vi.fn(), sendClaudeSessionMessageFromLocalTranscript: vi.fn(async () => {}), closeClaudeSessionTurn: vi.fn(), rpcHandlerManager: { registerHandler: (name: string, handler: any) => handlers.set(name, handler), unregisterHandler: (name: string) => handlers.delete(name) } };
    const queue = new MessageQueue2<EnhancedMode>(m => JSON.stringify(m));
    const session = { ...catalog, sessionId: fresh ? null : 'provider-same', path: '/fixture', getNativeMode: () => mode, api: { push: () => ({ sendSessionNotification: vi.fn() }) }, client, queue, mcpServers, onSessionFound: vi.fn(), onThinkingChange: vi.fn() };
    running = claudeNativeLauncher(session as any);
    await vi.advanceTimersByTimeAsync(0);
    const hook = (event: string) => fixture.options.onHook({ event, sessionId: 'provider-same' }, new AbortController().signal);
    const hookEvent = (payload: Record<string, unknown>, signal = new AbortController().signal) =>
        fixture.options.onHook({ sessionId: 'provider-same', ...payload }, signal);
    const screen = (ready: boolean) => { composer = ready; relay.outputChanged(); fixture.options.onScreen(); };
    const rpc = (request: any) => handlers.get('native-computer')!(request);
    return { client, queue, session, write, hook, hookEvent, screen, rpc, relay, handlers, state: () => state,
        setLines: (lines?: string[]) => { screenLines = lines; }, setInput: (text: string) => { inputLine = text; } };
}
describe('native model switch notices', () => {
    it('flags the Claude 2.1.345 safeguard downgrades and the configured fallback, not a chosen model', () => {
        expect(nativeModelSwitchNotice({ model: 'claude-fable-5-2' }, { model: 'claude-fable-5-1' }, {})).toContain('claude-fable-5-1');
        expect(nativeModelSwitchNotice({ model: 'claude-opus-5-5[1m]', contextWindowSize: 1000000 }, { model: 'claude-opus-5', contextWindowSize: 200000 }, {}))
            .toContain('1,000,000 → 200,000');
        expect(nativeModelSwitchNotice({ model: 'claude-opus-5-5' }, { model: 'claude-sonnet-5-5' }, { fallbackModel: 'claude-sonnet-5-5' })).toContain('claude-sonnet-5-5');
        // Another family, an upgrade, the same version in another context size, or the configured model: the person's own choice.
        expect(nativeModelSwitchNotice({ model: 'claude-opus-5-5' }, { model: 'claude-sonnet-5-5' }, {})).toBeUndefined();
        expect(nativeModelSwitchNotice({ model: 'claude-fable-5-1' }, { model: 'claude-fable-5-2' }, {})).toBeUndefined();
        expect(nativeModelSwitchNotice({ model: 'claude-opus-5-5' }, { model: 'claude-opus-5-5[1m]' }, {})).toBeUndefined();
        expect(nativeModelSwitchNotice({ model: 'claude-fable-5-2' }, { model: 'claude-fable-5-1' }, { model: 'claude-fable-5-1' })).toBeUndefined();
        expect(nativeModelSwitchNotice({ model: 'claude-sonnet-4-5-20250929' }, { model: 'claude-sonnet-4-20250514' }, {})).toBeDefined();
        expect(nativeModelSwitchNotice({ model: 'custom-gateway-model' }, { model: 'other-model' }, {})).toBeUndefined();
    });

    it('reads only well-formed main-conversation hook models', () => {
        expect(nativeHookModel({})).toBeUndefined();
        expect(nativeHookModel({ model: 'claude-opus-5', agentId: 'agent-1' })).toBeUndefined();
        expect(nativeHookModel({ model: { id: 'claude-opus-5' } })).toBeUndefined();
        expect(nativeHookModel({ model: 'claude-opus-5\nInjected' })).toBeUndefined();
        expect(nativeHookModel({ model: 'claude-opus-5', contextWindowSize: -1 })).toEqual({ model: 'claude-opus-5' });
        expect(nativeHookModel({ model: 'claude-opus-5', contextWindowSize: 200000 })).toEqual({ model: 'claude-opus-5', contextWindowSize: 200000 });
    });

    it('sends one notice per unexpected mid-session switch and ignores older Claude and subagents', async () => {
        const f = await setup(); f.hook('SessionStart');
        const notices = () => f.client.sendSessionEvent.mock.calls.filter(c => String(c[0].message).includes('自动将模型'));
        await f.hookEvent({ event: 'Stop' });
        await f.hookEvent({ event: 'Stop', model: 'claude-fable-5-2', contextWindowSize: 1000000 });
        await f.hookEvent({ event: 'Stop', model: 'claude-haiku-5-5', agentId: 'explore-1' });
        expect(notices()).toHaveLength(0);
        await f.hookEvent({ event: 'Stop', model: 'claude-fable-5-1', contextWindowSize: 1000000 });
        await f.hookEvent({ event: 'Stop', model: 'claude-fable-5-1' });
        await f.hookEvent({ event: 'Stop', model: 'claude-fable-5-2' });
        await f.hookEvent({ event: 'Stop', model: 'claude-fable-5-1' });
        expect(notices()).toHaveLength(1);
        expect(notices()[0][0]).toEqual({ type: 'message', message: expect.stringContaining('claude-fable-5-2 切换为 claude-fable-5-1') });
    });
});

describe('native LMC lifecycle', () => {
    it('reports an unresponsive steer with system diagnostics, then clears protection on its late receipt', async () => {
        fixture.diagnostic = { status: 'detected', checkedAt: 10, owners: ['UserNotificationCenter'], windowCount: 1 };
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        f.queue.push('frozen guidance', mode, undefined, { key: 'freeze' });
        const result = f.handlers.get('steer')!({ key: 'freeze' });
        f.relay.inputChanged();
        await vi.advanceTimersByTimeAsync(6000);
        expect(await result).toEqual({ steered: false, reason: 'unresponsive' });
        expect(f.state().engineDiagnostics.delivery).toMatchObject({ reason: 'unresponsive', keys: ['freeze'], systemPrompt: { status: 'detected' } });
        expect(f.client.sendSessionEvent.mock.calls.some(c => c[0].message?.includes('终端缓冲') && c[0].message.includes('屏幕上'))).toBe(true);
        expect(f.queue.size()).toBe(0); expect(f.write).toHaveBeenCalledTimes(2);
        f.queue.push('later', mode, undefined, { key: 'later' });
        expect(await f.handlers.get('steer')!({ key: 'later' })).toEqual({ steered: false, reason: 'refused' });
        fixture.scanner.onQueuedMessage({ text: 'frozen guidance', timestamp: Date.now() });
        expect(f.state().engineDiagnostics.delivery).toBeUndefined();
        const later = f.handlers.get('steer')!({ key: 'later' }); await vi.advanceTimersByTimeAsync(200);
        fixture.scanner.onQueuedMessage({ text: 'later', timestamp: Date.now() }); expect(await later).toEqual({ steered: true });
        expect(f.client.sendSessionEvent.mock.calls.filter(c => c[0].type === 'queue-released' && c[0].keys.includes('freeze'))).toHaveLength(1);
    });
    it('keeps an echoed steer unconfirmed when only its receipt is absent', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        f.queue.push('echoed', mode, undefined, { key: 'echo' });
        const result = f.handlers.get('steer')!({ key: 'echo' }); await vi.advanceTimersByTimeAsync(200);
        f.relay.outputChanged(); await vi.advanceTimersByTimeAsync(6000);
        expect(await result).toEqual({ steered: false, reason: 'unconfirmed' });
        expect(f.state().engineDiagnostics.delivery.reason).toBe('unconfirmed');
        expect(f.queue.size()).toBe(0); expect(f.write).toHaveBeenCalledTimes(2);
    });
    it.each([false, true])('does not resend ordinary native delivery after timeout (echo=%s)', async echo => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        f.queue.push('ordinary', mode, undefined, { key: 'ordinary' }); await vi.advanceTimersByTimeAsync(500);
        if (echo) f.relay.outputChanged();
        await vi.advanceTimersByTimeAsync(6000);
        expect(f.state().engineDiagnostics.delivery).toMatchObject({ kind: 'message', reason: echo ? 'unconfirmed' : 'unresponsive', keys: ['ordinary'] });
        expect(f.queue.size()).toBe(0);
        await vi.advanceTimersByTimeAsync(10000); expect(f.write).toHaveBeenCalledTimes(2);
        fixture.scanner.onQueuedMessage({ text: 'ordinary', timestamp: Date.now() });
        expect(f.state().engineDiagnostics.delivery).toBeUndefined();
        f.hook('UserPromptSubmit');
        expect(f.client.sendSessionEvent.mock.calls.filter(c => c[0].type === 'queue-released')).toEqual([[{ type: 'queue-released', keys: ['ordinary'], dequeued: true }]]);
    });
    it('does not restore ordinary input after a possibly partial PTY write throws', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        f.write.mockImplementationOnce(() => { throw Error('partial PTY write'); });
        f.queue.push('partial ordinary', mode, undefined, { key: 'partial-ordinary' }); await vi.advanceTimersByTimeAsync(500);
        expect(f.queue.size()).toBe(0); expect(f.state().engineDiagnostics.delivery.reason).toBe('unconfirmed');
        await vi.advanceTimersByTimeAsync(10000); expect(f.write).toHaveBeenCalledTimes(1);
    });
    it('publishes no progress once during a busy turn and clears on any real activity', async () => {
        vi.stubEnv('LMC_NO_PROGRESS_TIMEOUT_MS', '5000');
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        await vi.advanceTimersByTimeAsync(6000);
        expect(f.state().engineDiagnostics.noProgress).toMatchObject({ thresholdMs: 5000, toolProcesses: { status: 'alive' } });
        await vi.advanceTimersByTimeAsync(6000);
        // A quiet tool is shown in the session banner only; no chat line.
        const notices = () => f.client.sendSessionEvent.mock.calls.filter(c => c[0].message?.includes('无进展'));
        expect(notices()).toHaveLength(0);
        fixture.options.onOutput(); expect(f.state().engineDiagnostics.noProgress).toBeUndefined();
        const quiet = fixture.diagnostic;
        fixture.diagnostic = { status: 'detected', owners: ['UserNotificationCenter'], windowCount: 1, checkedAt: Date.now() } as any;
        await vi.advanceTimersByTimeAsync(6000); expect(f.state().engineDiagnostics.noProgress).toBeDefined();
        await vi.advanceTimersByTimeAsync(6000);
        expect(notices()).toHaveLength(1);
        fixture.diagnostic = quiet;
        fixture.scanner.onActivity(); expect(f.state().engineDiagnostics.noProgress).toBeUndefined();
        expect(f.write).not.toHaveBeenCalled();
    });
    it('advertises steering only for receipt-capable native versions and clears it on exit', async () => {
        for (const version of [undefined, '', 'unknown', '2.1.285', '2.0.999', '1.9.999', '2.1.286-beta']) expect(supportsNativeSteering(version)).toBe(false);
        for (const version of ['2.1.286', '2.1.287', '2.2.0', '3.0.0']) expect(supportsNativeSteering(version)).toBe(true);
        const f = await setup();
        expect(f.client.updateMetadata.mock.calls[0][0]({})).toMatchObject({ claudeNativeActive: true, sessionCapabilities: { turnSteer: true } });
        finish({ exitCode: 0 }); await running;
        expect(f.client.updateMetadata.mock.calls.at(-1)![0]({ sessionCapabilities: { turnSteer: true } })).toMatchObject({ claudeNativeActive: false, sessionCapabilities: { turnSteer: false } });
    });
    it('steers once through the native queue receipt without interrupting the active turn', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        f.queue.push('additional guidance', mode, undefined, { key: 'steer-one' });
        const result = f.handlers.get('steer')!({ key: 'steer-one' });
        await vi.advanceTimersByTimeAsync(400);
        expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b[200~additional guidance\x1b[201~', '\x1b[13;1u']);
        fixture.scanner.onQueuedMessage({ text: 'additional guidance', timestamp: Date.now() });
        await expect(result).resolves.toEqual({ steered: true });
        expect(f.client.sendSessionEvent.mock.calls.filter(c => c[0].type === 'queue-released')).toEqual([[{ type: 'queue-released', keys: ['steer-one'] }]]);
        await expect(f.handlers.get('steer')!({ key: 'steer-one' })).resolves.toEqual({ steered: false, reason: 'gone' });
        expect(f.client.closeClaudeSessionTurn).not.toHaveBeenCalled();
        expect(f.write).toHaveBeenCalledTimes(2);
    });
    it('hands a worker report to the running turn at once, leaving ordinary prompts queued', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        const wrap = (text: string) => `\n\n<pasted_content id="a7f4">\n${text}\n</pasted_content id="a7f4">\n`;
        const report = ['[from your worker · MacMini · Codex · 【部署】Demo]', 'This is your worker session (W1) reporting.', '',
            '[report deploy-1 · attempt 1 · done]', 'dispatch  d1', 'summary   all checks passed'].join('\n');
        f.queue.push('a follow-up typed while the hub is busy', mode, undefined, { key: 'typed' });
        f.queue.push(report, mode, undefined, { key: 'agent-mail-report' });
        await vi.advanceTimersByTimeAsync(600);
        // Written into the native queue like a manual Steer, without interrupting the turn.
        expect(f.write.mock.calls[0][0]).toContain('[from your worker');
        expect(f.queue.snapshot().map(item => item.key)).toEqual(['typed']);
        fixture.scanner.onQueuedMessage({ text: wrap(report), timestamp: Date.now() });
        await vi.advanceTimersByTimeAsync(400);
        expect(f.client.sendSessionEvent.mock.calls.filter(c => c[0].type === 'queue-released')).toEqual([[{ type: 'queue-released', keys: ['agent-mail-report'] }]]);
        expect(f.client.closeClaudeSessionTurn).not.toHaveBeenCalled();
        // The person's own queued prompt was not steered for them.
        expect(f.queue.snapshot().map(item => item.key)).toEqual(['typed']);
    });
    it('offers a worker report to a running turn once only, and never while the hub is idle', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        const report = ['[from your worker · MacMini · Codex · 【部署】Demo]', 'This is your worker session (W1) reporting.', '',
            '[report deploy-2 · attempt 1 · blocked]', 'dispatch  d2', 'summary   needs a decision'].join('\n');
        f.setInput('$ a draft the person is typing');   // steering is refused while a manual draft is open
        f.queue.push(report, mode, undefined, { key: 'agent-mail-held' });
        await vi.advanceTimersByTimeAsync(800);
        expect(f.write).not.toHaveBeenCalled();
        expect(f.queue.snapshot().map(item => item.key)).toEqual(['agent-mail-held']);
        f.queue.push('unrelated prompt', mode, undefined, { key: 'later' });
        await vi.advanceTimersByTimeAsync(800);
        expect(f.write).not.toHaveBeenCalled();
        expect(f.queue.snapshot().map(item => item.key)).toEqual(['agent-mail-held', 'later']);
    });
    it('recognises a multi-line message Claude recorded inside its paste tag, for chat and for guidance', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        const wrap = (text: string) => `\n\n<pasted_content id="a7f4">\n${text}\n</pasted_content id="a7f4">\n`;
        f.queue.push('first line\n\nsecond line', mode, undefined, { key: 'chat' });
        await vi.advanceTimersByTimeAsync(600);
        f.hook('UserPromptSubmit');
        fixture.scanner.onMessage({ type: 'user', uuid: 'echo', message: { content: wrap('first line\n\nsecond line') } });
        fixture.scanner.onMessage({ type: 'user', uuid: 'manual', message: { content: wrap('typed in the native window') } });
        await vi.advanceTimersByTimeAsync(0);
        expect(f.client.sendClaudeSessionMessageFromLocalTranscript.mock.calls.map((c: any[]) => c[0].message.content)).toEqual(['typed in the native window']);
        f.screen(false);
        f.queue.push('guide\nmore', mode, undefined, { key: 'steer' });
        const result = f.handlers.get('steer')!({ key: 'steer' });
        await vi.advanceTimersByTimeAsync(400);
        fixture.scanner.onQueuedMessage({ text: wrap('guide\nmore'), timestamp: Date.now() });
        await expect(result).resolves.toEqual({ steered: true });
    });
    it('delivers a message pasted with CRLF instead of leaving it stuck in the queue', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        f.queue.push('第一行\r\n第二行', mode, undefined, { key: 'crlf' });
        await vi.advanceTimersByTimeAsync(600);
        expect(f.write.mock.calls[0][0]).toBe('\x1b[200~第一行\n第二行\x1b[201~');
        expect(f.queue.snapshot()).toEqual([]);
        expect(f.client.sendSessionEvent.mock.calls.some(c => String(c[0].message).includes('无法交付'))).toBe(false);
    });
    it('drains a large mail backlog in bounded batches, retaining FIFO and one receipt per message', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        for (let i = 0; i < 7; i++) f.queue.push(String(i).repeat(3000), mode, undefined, { key: `mail_${i}` });
        await vi.advanceTimersByTimeAsync(600);
        expect(f.write.mock.calls[0]?.[0]).toBe('\x1b[200~' + Array.from({ length: 5 }, (_, i) => String(i).repeat(3000)).join('\n\n') + '\x1b[201~');
        expect(f.queue.snapshot().map(i => i.key)).toEqual(['mail_5', 'mail_6']);
        f.hook('UserPromptSubmit'); f.hook('Stop'); f.screen(true);
        await vi.advanceTimersByTimeAsync(600);
        expect(f.write.mock.calls[2]?.[0]).toBe('\x1b[200~' + '5'.repeat(3000) + '\n\n' + '6'.repeat(3000) + '\x1b[201~');
        f.hook('UserPromptSubmit');
        expect(f.client.sendSessionEvent.mock.calls.filter(c => c[0].type === 'queue-released').flatMap(c => c[0].keys)).toEqual(Array.from({ length: 7 }, (_, i) => `mail_${i}`));
        expect(f.queue.size()).toBe(0);
        expect(f.write).toHaveBeenCalledTimes(4);
    });
    it('counts normalized text and separators against the native input limit', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        f.queue.push('\r\n'.repeat(8191), mode, undefined, { key: 'newlines' });
        f.queue.push('b'.repeat(8191), mode, undefined, { key: 'boundary' });
        f.queue.push('c', mode, undefined, { key: 'next' });
        await vi.advanceTimersByTimeAsync(600);
        expect(f.write.mock.calls[0]?.[0]).toBe('\x1b[200~' + '\n'.repeat(8191) + '\n\n' + 'b'.repeat(8191) + '\x1b[201~');
        expect(f.queue.snapshot().map(i => i.key)).toEqual(['next']);
    });
    it('merges attached and plain queued prompts in one turn, preserving each attachment owner', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        const attachment = (name: string) => ({ name, data: new Uint8Array([1]), mimeType: 'image/png' });
        const note = (name: string) => formatInboxNote([{ name, path: `/fixture/inbox/${name}`, size: 1, isImage: true }]);
        f.queue.push('first screenshot', mode, [attachment('first.png')], { key: 'first' });
        f.queue.push('related instruction', mode, undefined, { key: 'text' });
        f.queue.push('second screenshot', mode, [attachment('second.png')], { key: 'second' });
        await vi.advanceTimersByTimeAsync(600);
        expect(f.write.mock.calls.map(c => c[0])).toEqual([
            '\x1b[200~first screenshot' + note('first.png') + '\n\nrelated instruction\n\nsecond screenshot' + note('second.png') + '\x1b[201~', '\x1b[13;1u',
        ]);
        f.hook('UserPromptSubmit');
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-released', keys: ['first', 'text', 'second'], dequeued: true });
        expect(f.queue.size()).toBe(0);
    });
    it('includes attachment notes in the paste limit and reuses saved files on the next batch', async () => {
        vi.mocked(saveAttachmentsToInbox).mockClear();
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        f.queue.push('a'.repeat(16_350), mode, undefined, { key: 'large' });
        f.queue.push('image', mode, [{ name: 'queued.png', data: new Uint8Array([1]), mimeType: 'image/png' }], { key: 'image' });
        f.queue.push('tail', mode, undefined, { key: 'tail' });
        await vi.advanceTimersByTimeAsync(600);
        expect(f.write.mock.calls[0][0]).toBe('\x1b[200~' + 'a'.repeat(16_350) + '\x1b[201~');
        expect(f.queue.snapshot().map(item => item.key)).toEqual(['image', 'tail']);
        f.hook('UserPromptSubmit'); f.hook('Stop'); f.screen(true);
        await vi.advanceTimersByTimeAsync(600);
        expect(f.write.mock.calls[2][0]).toContain('image' + formatInboxNote([{ name: 'queued.png', path: '/fixture/inbox/queued.png', size: 1, isImage: true }]) + '\n\ntail');
        expect(saveAttachmentsToInbox).toHaveBeenCalledTimes(1);
        f.hook('UserPromptSubmit');
        expect(f.client.sendSessionEvent.mock.calls.filter(c => c[0].type === 'queue-released').flatMap(c => c[0].keys)).toEqual(['large', 'image', 'tail']);
    });
    it('says why queued work waits behind a native numbered choice, once, and delivers after it is answered', async () => {
        const f = await setup(); f.hook('SessionStart');
        f.setLines(['Permission Required: Autocompact now defaults to 400k tokens', 'Auto will now compact near 400k tokens.',
            '1. Apply (all models)', '2. Apply (Fable 5.1 only)', '3. Keep 1M', 'Select with numbers [1-3]. Then Enter to submit or Escape to cancel:']);
        f.screen(false);
        f.queue.push('handoff briefing', mode, undefined, { key: 'handoff' });
        await vi.advanceTimersByTimeAsync(600);
        f.screen(false); await vi.advanceTimersByTimeAsync(600);
        const notices = f.client.sendSessionEvent.mock.calls.map(c => c[0].message).filter((m?: string) => m?.includes('选项框'));
        expect(notices).toHaveLength(1);
        expect(notices[0]).toContain('3. Keep 1M');
        expect(notices[0]).toContain('Permission Required: Autocompact now defaults to 400k tokens');
        expect(f.write).not.toHaveBeenCalled();
        expect(f.queue.snapshot().map(item => item.key)).toEqual(['handoff']);
        f.setLines(undefined); f.screen(true); await vi.advanceTimersByTimeAsync(600);
        expect(f.write.mock.calls[0][0]).toBe('\x1b[200~handoff briefing\x1b[201~');
    });
    it('says so when a startup question holds the queue before any session exists, and delivers once it is answered', async () => {
        const f = await setup();
        f.setLines([' Quick safety check: Is this a project you created or one you trust?', '', ' Security guide', '',
            ' ❯ No, exit', '   Yes, I trust this folder', '', ' Enter to confirm · Esc to cancel']);
        f.screen(false);
        f.queue.push('first task', mode, undefined, { key: 'task' });
        await vi.advanceTimersByTimeAsync(600);
        f.screen(false); await vi.advanceTimersByTimeAsync(600);
        const notices = f.client.sendSessionEvent.mock.calls.map(c => c[0].message).filter((m?: string) => m?.includes('启动时'));
        expect(notices).toHaveLength(1);
        expect(notices[0]).toContain('Yes, I trust this folder');
        expect(notices[0]).toContain('方向键');
        expect(f.write).not.toHaveBeenCalled();
        expect(f.queue.snapshot().map(item => item.key)).toEqual(['task']);
        // A person answers in the terminal; the session starts and the queue drains.
        f.hook('SessionStart'); f.setLines(undefined); f.screen(true); await vi.advanceTimersByTimeAsync(600);
        expect(f.write.mock.calls[0][0]).toBe('\x1b[200~first task\x1b[201~');
    });
    it('stays quiet during an ordinary startup with work already queued', async () => {
        const f = await setup();
        f.setLines(['Claude Code v2.1.337', 'Loading…']); f.screen(false);
        f.queue.push('first task', mode, undefined, { key: 'task' });
        await vi.advanceTimersByTimeAsync(600);
        expect(f.client.sendSessionEvent.mock.calls.some(c => c[0].message?.includes('启动时'))).toBe(false);
        expect(f.write).not.toHaveBeenCalled();
    });
    it('does not report a native menu when nothing is queued behind it', async () => {
        const f = await setup(); f.hook('SessionStart');
        f.setLines(['Choose a theme', '1. Dark', '2. Light', 'Enter to confirm · Esc to cancel']); f.screen(false);
        await vi.advanceTimersByTimeAsync(600);
        expect(f.client.sendSessionEvent.mock.calls.some(c => c[0].message?.includes('选项框'))).toBe(false);
    });
    it('drops an empty message instead of blocking, and recovers once an undeliverable one is withdrawn', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        f.queue.push('', mode, undefined, { key: 'empty' });
        await vi.advanceTimersByTimeAsync(600);
        expect(f.write).not.toHaveBeenCalled();
        expect(f.queue.snapshot()).toEqual([]);
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-released', keys: ['empty'] });
        f.queue.push('/' + 'x'.repeat(16385), mode, undefined, { key: 'too_long' });
        f.queue.push('after', mode, undefined, { key: 'after' });
        await vi.advanceTimersByTimeAsync(1000);
        expect(f.write).not.toHaveBeenCalled();
        expect(f.queue.snapshot().map(item => item.key)).toEqual(['too_long', 'after']);
        await expect(f.handlers.get('dequeue')!({ key: 'too_long' })).resolves.toEqual({ removed: true });
        await vi.advanceTimersByTimeAsync(1000);
        expect(f.write.mock.calls[0][0]).toBe('\x1b[200~after\x1b[201~');
    });
    it.each(['draft', 'settings', 'command'])('keeps a refused native steer queued (%s)', async reason => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        if (reason === 'draft') f.setInput('$ unfinished manual draft');
        f.queue.push(reason === 'command' ? '! touch unsafe' : 'guidance', reason === 'settings' ? { ...mode, permissionMode: 'yolo' } : mode,
            undefined, { key: 'refused' });
        const result = f.handlers.get('steer')!({ key: 'refused' });
        await vi.advanceTimersByTimeAsync(500);
        expect(await result).toEqual({ steered: false, reason: reason === 'draft' ? 'refused' : reason });
        expect(f.queue.snapshot().map(item => item.key)).toEqual(['refused']);
        expect(f.write).not.toHaveBeenCalled();
    });
    it('steers a prompt with attachments as text that names the saved files', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        const files = [{ data: new Uint8Array([1]), mimeType: 'image/png', name: 'shot.png' }];
        f.queue.push('look at this', mode, files, { key: 'with-file' });
        const note = formatInboxNote([{ name: 'shot.png', path: '/fixture/inbox/shot.png', size: 1, isImage: true }] as any);
        const result = f.handlers.get('steer')!({ key: 'with-file' });
        await vi.advanceTimersByTimeAsync(400);
        expect(f.write.mock.calls[0][0]).toContain('look at this');
        expect(f.write.mock.calls[0][0]).toContain('/fixture/inbox/shot.png');
        expect(f.write.mock.calls[1][0]).toBe('\x1b[13;1u');
        fixture.scanner.onQueuedMessage({ text: 'look at this' + note, timestamp: Date.now() });
        await expect(result).resolves.toEqual({ steered: true });
    });
    it('names a pending insert instead of calling the turn idle, and frees guidance once Escape goes unanswered', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        await f.handlers.get('abort')!({});
        expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b']);
        f.queue.push('guidance behind an insert', mode, undefined, { key: 'late' });
        await expect(f.handlers.get('steer')!({ key: 'late' })).resolves.toEqual({ steered: false, reason: 'interrupting' });
        expect(f.queue.snapshot().map(item => item.key)).toEqual(['late']);
        // The step keeps running: no idle composer ever appears.
        await vi.advanceTimersByTimeAsync(21_000);
        expect(f.client.sendSessionEvent.mock.calls.some(c => c[0].message?.includes('没有响应中断'))).toBe(true);
        const result = f.handlers.get('steer')!({ key: 'late' });
        await vi.advanceTimersByTimeAsync(400);
        expect(f.write.mock.calls.map(c => c[0]).slice(1)).toEqual(['\x1b[200~guidance behind an insert\x1b[201~', '\x1b[13;1u']);
        fixture.scanner.onQueuedMessage({ text: 'guidance behind an insert', timestamp: Date.now() });
        await expect(result).resolves.toEqual({ steered: true });
        // A second insert may try Escape again after the grace.
        await f.handlers.get('abort')!({});
        expect(f.write.mock.calls.filter(c => c[0] === '\x1b')).toHaveLength(2);
    });
    it.each([false, true])('steers changed model/effort once and keeps them for the next idle boundary (refresh=%s)', async refreshing => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        const selected = { ...mode, model: 'opus', effort: 'high' as const };
        f.session.getNativeMode = () => selected;
        fixture.refresh.pending = refreshing;
        f.queue.push('guidance after model change', selected, undefined, { key: 'model-change' });
        const result = f.handlers.get('steer')!({ key: 'model-change' });
        await vi.advanceTimersByTimeAsync(400);
        expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b[200~guidance after model change\x1b[201~', '\x1b[13;1u']);
        fixture.scanner.onQueuedMessage({ text: 'guidance after model change', timestamp: Date.now() });
        expect(await result).toEqual({ steered: true });
        expect(f.queue.size()).toBe(0);
        expect(f.session.getNativeMode()).toEqual(selected);
        expect(f.client.sendSessionEvent.mock.calls.some(c => c[0].message?.includes('当前运行的模型'))).toBe(true);
        expect(f.client.closeClaudeSessionTurn).not.toHaveBeenCalled();
        f.hook('Stop'); f.screen(true); await vi.advanceTimersByTimeAsync(500);
        expect(f.write.mock.calls.slice(2).map(c => c[0])).toEqual(['\x1b[200~/exit\x1b[201~', '\x1b[13;1u']);
        finish({ exitCode: 0 }); expect(await running).toBe('restart');
    });
    it.each(['selected-policy', 'custom-prompt', 'role', 'handoff'])('preserves the queue when a real boundary change blocks steering (%s)', async reason => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        if (reason === 'selected-policy') f.session.getNativeMode = () => ({ ...mode, permissionMode: 'yolo' });
        if (reason === 'custom-prompt') f.session.getNativeMode = () => ({ ...mode, appendSystemPrompt: 'Only inspect files.' });
        if (reason === 'role') f.client.getMetadata = () => ({ orchestration: { role: 'hub' } } as any);
        if (reason === 'handoff') { fixture.refresh.pending = true; fixture.refresh.blocksSteering = true; }
        f.queue.push('keep queued', mode, undefined, { key: 'boundary' });
        expect(await f.handlers.get('steer')!({ key: 'boundary' })).toEqual({ steered: false, reason: reason === 'handoff' ? 'refreshing' : 'settings' });
        expect(f.queue.snapshot().map(i => i.key)).toEqual(['boundary']);
        expect(f.write).not.toHaveBeenCalled();
    });
    it('does not retry or restore a steer whose native receipt is missing', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        f.queue.push('only once', mode, undefined, { key: 'uncertain' });
        const result = f.handlers.get('steer')!({ key: 'uncertain' });
        await vi.advanceTimersByTimeAsync(6000);
        await expect(result).resolves.toEqual({ steered: false, reason: 'unresponsive' });
        expect(f.queue.size()).toBe(0);
        await vi.advanceTimersByTimeAsync(10000);
        expect(f.write).toHaveBeenCalledTimes(2);
    });
    it('serializes two steers and blocks manual input and interrupt only during paste/Enter', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        f.queue.push('first', mode, undefined, { key: 'one' });
        f.queue.push('second', mode, undefined, { key: 'two' });
        const first = f.handlers.get('steer')!({ key: 'one' });
        await vi.advanceTimersByTimeAsync(50);
        expect(await f.handlers.get('steer')!({ key: 'two' })).toEqual({ steered: false, reason: 'refused' });
        expect(f.queue.snapshot().map(i => i.key)).toEqual(['two']);
        await expect(f.handlers.get('abort')!({})).rejects.toThrow('正在交付');
        const lease = await f.rpc({ action: 'claim', clientId: 'client_fixture' });
        await expect(f.rpc({ action: 'input', clientId: 'client_fixture', epoch: lease.epoch, revision: lease.revision, requestId: 'manual', input: { type: 'text', text: 'draft' } })).rejects.toThrow('正在交付');
        await vi.advanceTimersByTimeAsync(200);
        fixture.scanner.onQueuedMessage({ text: 'first', timestamp: Date.now() });
        expect(await first).toEqual({ steered: true });
        expect(f.write).toHaveBeenCalledTimes(2);
        await expect(f.handlers.get('abort')!({})).resolves.toBeUndefined();
        expect(f.write).toHaveBeenLastCalledWith('\x1b');
    });
    it('rechecks settings after waiting for terminal output, before writing', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        let ready!: () => void;
        fixture.process.settled = () => new Promise<void>(resolve => { ready = resolve; });
        f.queue.push('new policy', mode, undefined, { key: 'policy' });
        const result = f.handlers.get('steer')!({ key: 'policy' });
        f.session.getNativeMode = () => ({ ...mode, permissionMode: 'yolo' });
        ready();
        expect(await result).toEqual({ steered: false, reason: 'settings' });
        expect(f.write).not.toHaveBeenCalled(); expect(f.queue.size()).toBe(1);
    });
    it('leaves an uncertain draft recoverable when the turn ends between paste and Enter', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        f.queue.push('guidance', mode, undefined, { key: 'race' });
        const result = f.handlers.get('steer')!({ key: 'race' });
        await vi.advanceTimersByTimeAsync(50);
        f.setInput('$ guidance'); f.hook('Stop'); f.screen(false);
        await vi.advanceTimersByTimeAsync(400);
        expect(await result).toEqual({ steered: false, reason: 'unconfirmed' });
        expect(f.write).toHaveBeenCalledTimes(1); expect(f.queue.size()).toBe(0);
        f.queue.push('next ordinary prompt', mode, undefined, { key: 'next' });
        await vi.advanceTimersByTimeAsync(6000);
        expect(f.write).toHaveBeenCalledTimes(1);
        // The user clears the draft in the native window. This must not leave
        // the entire session blocked, nor restore/resend the uncertain prompt.
        f.setInput('$'); f.screen(true); await vi.advanceTimersByTimeAsync(500);
        expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b[200~guidance\x1b[201~', '\x1b[200~next ordinary prompt\x1b[201~', '\x1b[13;1u']);
    });
    it('ignores stale/unrelated receipts, accepts a late exact receipt without a duplicate release', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        f.queue.push('exact guidance', mode, undefined, { key: 'late' });
        const started = Date.now();
        const result = f.handlers.get('steer')!({ key: 'late' });
        await vi.advanceTimersByTimeAsync(200);
        fixture.scanner.onQueuedMessage({ text: 'exact guidance', timestamp: started - 1 });
        fixture.scanner.onQueuedMessage({ text: 'unrelated', timestamp: Date.now() });
        await vi.advanceTimersByTimeAsync(6000);
        expect(await result).toEqual({ steered: false, reason: 'unresponsive' });
        fixture.scanner.onQueuedMessage({ text: 'exact guidance', timestamp: started + 200 });
        f.queue.push('another guidance', mode, undefined, { key: 'again' });
        const again = f.handlers.get('steer')!({ key: 'again' });
        await vi.advanceTimersByTimeAsync(200);
        fixture.scanner.onQueuedMessage({ text: 'another guidance', timestamp: Date.now() });
        expect(await again).toEqual({ steered: true });
        expect(f.client.sendSessionEvent.mock.calls.filter(c => c[0].type === 'queue-released')).toEqual([[{ type: 'queue-released', keys: ['late'] }], [{ type: 'queue-released', keys: ['again'] }]]);
    });
    it('never restores after a PTY write throws, which may have partially delivered', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        f.write.mockImplementationOnce(() => { throw Error('partial write'); });
        f.queue.push('partial', mode, undefined, { key: 'partial' });
        expect(await f.handlers.get('steer')!({ key: 'partial' })).toEqual({ steered: false, reason: 'unconfirmed' });
        expect(f.queue.size()).toBe(0); expect(f.write).toHaveBeenCalledTimes(1);
    });
    it('settles an outstanding steer when its native process exits', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        f.queue.push('pending at exit', mode, undefined, { key: 'exit' });
        const result = f.handlers.get('steer')!({ key: 'exit' });
        await vi.advanceTimersByTimeAsync(200);
        finish({ exitCode: 1 }); await running;
        expect(await result).toEqual({ steered: false, reason: 'unconfirmed' });
        expect(f.queue.size()).toBe(0); expect(f.write).toHaveBeenCalledTimes(2);
    });
    it.each([false, true])('delivers app reply-format metadata without restarting (background=%s)', async background => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        expect(fixture.appendSystemPrompt).toContain(LMC_OPTIONS_SYSTEM_PROMPT);
        if (background) fixture.scanner.onMessage({ type: 'user', toolUseResult: { backgroundTaskId: 'task-1' }, message: { content: [] } });
        f.queue.push('check progress', { ...mode, appendSystemPrompt: LMC_OPTIONS_SYSTEM_PROMPT }, undefined, { key: 'app-prompt' });
        await vi.advanceTimersByTimeAsync(500);
        expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b[200~check progress\x1b[201~', '\x1b[13;1u']);
        f.hook('UserPromptSubmit'); f.hook('Stop'); f.screen(true);
        await vi.advanceTimersByTimeAsync(500);
        expect(f.write).toHaveBeenCalledTimes(2);
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-released', keys: ['app-prompt'], dequeued: true });
    });
    it('keeps custom append instructions queued even when they start with the built-in prompt', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        fixture.scanner.onMessage({ type: 'user', toolUseResult: { backgroundTaskId: 'task-1' }, message: { content: [] } });
        f.queue.push('new custom policy', { ...mode, appendSystemPrompt: LMC_OPTIONS_SYSTEM_PROMPT + '\nOnly inspect files.' });
        await vi.advanceTimersByTimeAsync(500);
        expect(f.write).not.toHaveBeenCalled(); expect(f.queue.size()).toBe(1);
    });
    it('releases a promoted message after Escape reaches a fresh idle composer even without a Stop hook', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(false); f.hook('UserPromptSubmit');
        f.queue.push('after interrupt', mode, undefined, { key: 'after-stop' });
        await f.handlers.get('promote')!({ key: 'after-stop' });
        await f.handlers.get('abort')!({});
        await vi.advanceTimersByTimeAsync(500);
        expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b']);
        expect(f.queue.size()).toBe(1);
        f.screen(true); await vi.advanceTimersByTimeAsync(500);
        expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b', '\x1b[200~after interrupt\x1b[201~', '\x1b[13;1u']);
        expect(f.client.closeClaudeSessionTurn).toHaveBeenCalledWith('completed');
    });
    it('clears the prompt Claude restores after an interrupt, then delivers the promoted message', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(false); f.hook('UserPromptSubmit');
        f.queue.push('use this instead', mode, undefined, { key: 'replacement' });
        await f.handlers.get('promote')!({ key: 'replacement' });
        expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b']);
        // Claude ends the turn and puts the interrupted prompt back as a draft.
        f.setInput('$  the interrupted prompt'); f.screen(false);
        await vi.advanceTimersByTimeAsync(500);
        expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b', '\x1b', '\x1b']);
        expect(f.queue.size()).toBe(1);
        f.setInput('$ '); f.screen(true);
        await vi.advanceTimersByTimeAsync(1200);
        expect(f.write.mock.calls.map(c => c[0]).slice(3)).toEqual(['\x1b[200~use this instead\x1b[201~', '\x1b[13;1u']);
        expect(f.client.closeClaudeSessionTurn).toHaveBeenCalledWith('completed');
    });
    it('stops trying to clear a draft that will not go away', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(false); f.hook('UserPromptSubmit');
        await f.handlers.get('abort')!({});
        f.setInput('$  stubborn draft');
        for (let i = 0; i < 6; i++) { f.screen(false); await vi.advanceTimersByTimeAsync(800); }
        expect(f.write.mock.calls.filter(c => c[0] === '\x1b')).toHaveLength(1 + 3 * 2);
    });
    it('marks a native failed turn as failed after its terminal is idle', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit'); f.hook('StopFailure'); f.screen(true);
        await vi.advanceTimersByTimeAsync(500);
        expect(f.client.closeClaudeSessionTurn).toHaveBeenCalledWith('failed');
    });
    it('returns to regular mode if the native child cannot spawn, without changing identity', async () => {
        vi.mocked(startNativeInteractiveProcess).mockRejectedValueOnce(new Error('spawn failed'));
        const f = await setup();
        await expect(running).resolves.toBe('switch');
        expect(f.session.sessionId).toBe('provider-same');
        expect(f.write).not.toHaveBeenCalled();
    });
    it('does not auto-exit after a tool reports background work', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        fixture.scanner.onMessage({ type: 'user', uuid: 'bg', toolUseResult: { backgroundTaskId: 'fixture-task' }, message: { content: [] } });
        const observed = await f.rpc({ action: 'claim', clientId: 'client_fixture' });
        await expect(f.rpc({ action: 'leave', clientId: 'client_fixture', epoch: observed.epoch, revision: observed.revision })).rejects.toThrow('/tasks');
        expect(f.write).not.toHaveBeenCalled();
    });
    it('delivers changed-model chat once while background work keeps running, then applies settings after completion', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        fixture.scanner.onMessage({ type: 'user', toolUseResult: { backgroundTaskId: 'task-1' }, message: { content: [] } });
        f.session.getNativeMode = () => ({ ...mode, model: 'opus', effort: 'high' });
        f.queue.push('keep working', f.session.getNativeMode(), undefined, { key: 'deferred' });
        await vi.advanceTimersByTimeAsync(500);
        expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b[200~keep working\x1b[201~', '\x1b[13;1u']);
        f.hook('UserPromptSubmit'); f.hook('Stop'); f.screen(true);
        await vi.advanceTimersByTimeAsync(500);
        expect(f.write).toHaveBeenCalledTimes(2);
        expect(f.client.sendSessionEvent.mock.calls.filter(c => c[0].type === 'queue-released')).toEqual([[{ type: 'queue-released', keys: ['deferred'], dequeued: true }]]);
        fixture.scanner.onTaskNotification({ taskId: 'task-1' });
        await vi.advanceTimersByTimeAsync(500);
        expect(f.write.mock.calls.slice(2).map(c => c[0])).toEqual(['\x1b[200~/exit\x1b[201~', '\x1b[13;1u']);
        finish({ exitCode: 0 }); await expect(running).resolves.toBe('restart');
    });
    it('keeps changed permissions queued while background work remains', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        // The production SDK queue hash ignores permission changes except plan.
        f.queue.modeHasher = m => JSON.stringify({ model: m.model, effort: m.effort });
        fixture.scanner.onMessage({ type: 'user', toolUseResult: { backgroundTaskId: 'task-1' }, message: { content: [] } });
        f.queue.push('requires new policy', { ...mode, permissionMode: 'yolo' });
        await vi.advanceTimersByTimeAsync(500);
        expect(f.write).not.toHaveBeenCalled(); expect(f.queue.size()).toBe(1);
    });
    it('wakes the idle boundary after a successful TaskStop without a queue notification', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        fixture.scanner.onMessage({ type: 'user', toolUseResult: { backgroundTaskId: 'task-1' }, message: { content: [{ type: 'tool_result', tool_use_id: 'start' }] } });
        f.session.getNativeMode = () => ({ ...mode, model: 'opus', effort: 'high' });
        await vi.advanceTimersByTimeAsync(500);
        expect(f.write).not.toHaveBeenCalled();
        fixture.scanner.onMessage({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'stop', name: 'TaskStop', input: { task_id: 'task-1' } }] } });
        fixture.scanner.onMessage({ type: 'user', toolUseResult: { message: 'Successfully stopped task: task-1', task_id: 'task-1' }, message: { content: [{ type: 'tool_result', tool_use_id: 'stop' }] } });
        await vi.advanceTimersByTimeAsync(500);
        expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b[200~/exit\x1b[201~', '\x1b[13;1u']);
        finish({ exitCode: 0 }); expect(await running).toBe('restart');
    });
    it('wakes an idle native consumer when promoting a deliverable message ahead of a blocked one', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        fixture.scanner.onMessage({ type: 'user', toolUseResult: { backgroundTaskId: 'task-1' }, message: { content: [] } });
        f.queue.push('blocked', { ...mode, permissionMode: 'yolo' });
        f.queue.push('insert now', mode, undefined, { key: 'promoted' });
        await vi.advanceTimersByTimeAsync(500); expect(f.write).not.toHaveBeenCalled();
        await f.handlers.get('promote')!({ key: 'promoted' });
        await vi.advanceTimersByTimeAsync(500);
        expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b[200~insert now\x1b[201~', '\x1b[13;1u']);
    });
    it('does not lose a fresh transcript when the first prompt arrives after the scanner missing-file timeout', async () => {
        const f = await setup(true); f.hook('SessionStart'); f.screen(true);
        await vi.advanceTimersByTimeAsync(70000);
        expect(fixture.activate).not.toHaveBeenCalled();
        f.hook('UserPromptSubmit'); expect(fixture.activate).toHaveBeenCalledWith(fixture.options.sessionId);
    });
    it('holds chat during consent, acknowledges only submit, waits through Stop hooks, keeps provider identity', async () => {
        const f = await setup();
        f.queue.push('one', mode, undefined, { key: 'queue_one' });
        await vi.advanceTimersByTimeAsync(1000); expect(f.write).not.toHaveBeenCalled();
        f.hook('SessionStart'); f.screen(true);
        await vi.advanceTimersByTimeAsync(400);
        expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b[200~one\x1b[201~', '\x1b[13;1u']);
        expect(f.client.sendSessionEvent).not.toHaveBeenCalled();
        f.hook('UserPromptSubmit'); f.screen(false);
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-released', keys: ['queue_one'], dequeued: true });
        f.queue.push('two', mode); f.hook('Stop');
        await vi.advanceTimersByTimeAsync(1000); expect(f.write).toHaveBeenCalledTimes(2);
        f.screen(true); await vi.advanceTimersByTimeAsync(400);
        expect(f.client.closeClaudeSessionTurn).toHaveBeenCalledWith('completed');
        expect(f.write).toHaveBeenCalledTimes(4);
        expect(fixture.options).toMatchObject({ resume: true, sessionId: 'provider-same' });
        expect(fixture.mcpConfig?.mcpServers).toHaveProperty('lmc-computer');
        expect(fixture.appendSystemPrompt).toContain('`lmc-computer`');
        expect(fixture.appendSystemPrompt).not.toContain('Do not silently substitute third-party desktop tools');
    });
    it('never retries unresponsive delivery; explicit terminal input remains available after timeout', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true); f.queue.push('once', mode);
        await vi.advanceTimersByTimeAsync(6000);
        expect(f.write).toHaveBeenCalledTimes(2);
        expect(await f.rpc({ action: 'screen' })).toMatchObject({ phase: 'unresponsive' });
        await vi.advanceTimersByTimeAsync(15000); expect(f.write).toHaveBeenCalledTimes(2);
        const observed = await f.rpc({ action: 'claim', clientId: 'client_fixture' });
        await f.rpc({ action: 'input', clientId: 'client_fixture', epoch: observed.epoch, revision: observed.revision, requestId: 'manual_enter', input: { type: 'key', key: 'enter' } });
        expect(f.write).toHaveBeenCalledTimes(3);
    });
    it('restores invalid unspillable slash command before any PTY input and blocks unsafe leave while queued', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true); f.queue.push('/' + 'x'.repeat(16385), mode, undefined, { key: 'invalid_text' }); // Slash commands cannot be spilled to a file; over-long command must still restore cleanly.
        await vi.advanceTimersByTimeAsync(1000);
        expect(f.write).not.toHaveBeenCalled(); expect(f.queue.snapshot()[0].key).toBe('invalid_text');
        const observed = await f.rpc({ action: 'claim', clientId: 'client_fixture' });
        await expect(f.rpc({ action: 'leave', clientId: 'client_fixture', epoch: observed.epoch, revision: observed.revision })).rejects.toThrow('排队消息');
    });
    it('spills oversized non-command messages (including /* comments and paths) to a 0600 temp file and cleans up on exit', async () => {
        const f = await setup();
        const onTurnStarted = vi.fn();
        (f.session as any).onTurnStarted = onTurnStarted;
        f.hook('SessionStart'); f.screen(true);
        const oversized = '/* header comment */\n' + 'A'.repeat(17000) + '\nTAIL_MARKER';
        f.queue.push(oversized, mode, undefined, { key: 'big_msg' });
        await vi.advanceTimersByTimeAsync(400);
        expect(f.write).toHaveBeenCalledTimes(2);
        const pasted = String(f.write.mock.calls[0][0]);
        expect(pasted).toContain('Read 工具');
        const match = pasted.match(/保存至 ([^\s。]+\.md)/);
        expect(match).toBeTruthy();
        const spillPath = match![1];
        expect(existsSync(spillPath)).toBe(true);
        expect(readFileSync(spillPath, 'utf8')).toBe(oversized);
        expect(onTurnStarted).toHaveBeenCalledWith(oversized);
        f.hook('UserPromptSubmit');
        finish({ exitCode: 0 });
        await running;
        expect(existsSync(spillPath)).toBe(false);
    });
    it('restores rejected non-task worker messages without blaming unrelated tasks, and wakes hub with exact attribution when a hub task fails pre-paste', async () => {
        const f = await setup();
        const onTurnStarted = vi.fn();
        const onTurnFailure = vi.fn();
        (f.session as any).onTurnStarted = onTurnStarted;
        (f.session as any).onTurnFailure = onTurnFailure;
        const origMeta = f.client.getMetadata;
        f.client.getMetadata = () => ({ ...origMeta(), orchestration: { role: 'worker', hub: { sessionId: 'hub-1', boundAt: 1 } } } as any);
        f.hook('SessionStart'); f.screen(true);
        // Non-task oversized slash command: restored to queue like a human message, never calls onTurnFailure.
        f.queue.push('/' + 'x'.repeat(16385), mode, undefined, { key: 'bad_worker_cmd' });
        await vi.advanceTimersByTimeAsync(400);
        expect(f.write).not.toHaveBeenCalled();
        expect(f.queue.snapshot().map(i => i.key)).toEqual(['bad_worker_cmd']);
        expect(onTurnFailure).not.toHaveBeenCalled();
        await f.handlers.get('dequeue')!({ key: 'bad_worker_cmd' });

        // Hub task whose pre-paste attachment save fails: attributes exact task via onTurnStarted before calling onTurnFailure.
        vi.mocked(saveAttachmentsToInbox).mockRejectedValueOnce(new Error('disk full'));
        const taskPrompt = '[task fail-pre · attempt 1]\ndispatch  d1\ngoal      test';
        f.queue.push(taskPrompt, mode, [{ id: 'a1', name: 'x.png', mimeType: 'image/png', data: 'AQ==' }] as any, { key: 'task_pre_fail' });
        await vi.advanceTimersByTimeAsync(400);
        expect(f.queue.size()).toBe(0);
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-released', keys: ['task_pre_fail'] });
        expect(onTurnStarted).toHaveBeenCalledWith(taskPrompt);
        expect(onTurnFailure).toHaveBeenCalledTimes(1);
        expect(onTurnFailure.mock.calls[0][0]).toContain('Native terminal delivery rejected: disk full');
    });
    it('kills frozen PTY and switches to headless fallback on 30s worker delivery stall without pasting next task on top', async () => {
        const f = await setup();
        const onTurnFailure = vi.fn();
        const killSpy = vi.fn(() => finish({ exitCode: 1 }));
        (fixture.process as any).kill = killSpy;
        (f.session as any).onTurnFailure = onTurnFailure;
        const origMeta = f.client.getMetadata;
        f.client.getMetadata = () => ({ ...origMeta(), orchestration: { role: 'worker', hub: { sessionId: 'hub-1', boundAt: 1 } } } as any);
        f.hook('SessionStart'); f.screen(true);
        f.queue.push('[task stall-a · attempt 1]\ndispatch  da\ngoal      first', mode, undefined, { key: 'stall_a' });
        await vi.advanceTimersByTimeAsync(500);
        f.queue.push('[task stall-b · attempt 1]\ndispatch  db\ngoal      second', mode, undefined, { key: 'stall_b' });
        await vi.advanceTimersByTimeAsync(5000);
        expect(onTurnFailure).not.toHaveBeenCalled();
        expect(f.write).toHaveBeenCalledTimes(2); // Only task A pasted + enter.
        await vi.advanceTimersByTimeAsync(31_000);
        const exitOutcome = await running;
        expect(killSpy).toHaveBeenCalledTimes(1);
        expect((f.session as any).nativeFallback).toBe(true);
        expect(exitOutcome).toBe('switch');
        expect(f.write).toHaveBeenCalledTimes(2); // Task B NEVER pasted into frozen PTY!
        expect(f.queue.snapshot().map(i => i.key)).toEqual(['stall_b']); // Task B stays queued for SDK fallback.
        expect(onTurnFailure).toHaveBeenCalledTimes(1);
        expect(onTurnFailure.mock.calls[0][0]).toContain('Native terminal delivery stalled');
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-released', keys: ['stall_a'] });
    });
    it('does not trigger worker delivery stall watchdog on long local !shell or /slash commands, and reports signal kills while pending', async () => {
        const f = await setup();
        const onTurnFailure = vi.fn();
        (f.session as any).onTurnFailure = onTurnFailure;
        const origMeta = f.client.getMetadata;
        f.client.getMetadata = () => ({ ...origMeta(), orchestration: { role: 'worker', hub: { sessionId: 'hub-1', boundAt: 1 } } } as any);
        f.hook('SessionStart'); f.screen(true);
        f.queue.push('! sleep 60', mode, undefined, { key: 'long_bash' });
        await vi.advanceTimersByTimeAsync(45_000);
        expect(onTurnFailure).not.toHaveBeenCalled();
        // Signal termination while pending still wakes hub.
        finish({ exitCode: 0, signal: 9 } as any);
        const exitOutcome = await running;
        expect(exitOutcome).toBe('exit');
        expect(onTurnFailure).toHaveBeenCalledTimes(1);
        expect(onTurnFailure.mock.calls[0][0]).toContain('signal=9');
    });
    it('acknowledges a local goal command from its exact transcript without retrying it', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        f.queue.push('/goal clear', mode, undefined, { key: 'goal_clear' });
        await vi.advanceTimersByTimeAsync(400);
        fixture.scanner.onMessage({ type: 'user', message: { content: '<command-name>/goal</command-name><command-message>goal</command-message><command-args>clear</command-args>' } });
        await vi.advanceTimersByTimeAsync(6000);
        expect(f.write).toHaveBeenCalledTimes(2);
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-released', keys: ['goal_clear'], dequeued: true });
        expect(await f.rpc({ action: 'screen' })).toMatchObject({ phase: 'idle' });
    });
    it.each([false, true])('acknowledges a Bash input receipt and waits for the real turn boundary (late=%s)', async late => {
        const f = await setup(true); f.hook('SessionStart'); f.screen(true);
        f.queue.push('! printf receipt', mode, undefined, { key: 'bash' });
        await vi.advanceTimersByTimeAsync(400);
        expect(fixture.activate).toHaveBeenCalledWith(fixture.options.sessionId);
        f.screen(false);
        if (late) await vi.advanceTimersByTimeAsync(6000);
        f.queue.push('next message', mode, undefined, { key: 'next' });
        fixture.scanner.onMessage({ type: 'user', timestamp: new Date().toISOString(), message: { content: '<bash-input> printf receipt</bash-input>' } });
        await vi.advanceTimersByTimeAsync(6000);
        expect(f.state().engineDiagnostics?.delivery).toBeUndefined();
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-released', keys: ['bash'], dequeued: true });
        expect(f.client.sendClaudeSessionMessageFromLocalTranscript).not.toHaveBeenCalled();
        expect(f.session).toMatchObject({ nativeUnwritten: false });
        expect(await f.rpc({ action: 'screen' })).toMatchObject({ phase: 'busy' });
        expect(f.write).toHaveBeenCalledTimes(2);
        fixture.scanner.onMessage({ type: 'user', message: { content: '<bash-stdout>receipt</bash-stdout><bash-stderr></bash-stderr>' } });
        f.hook('Stop'); f.screen(true); await vi.advanceTimersByTimeAsync(500);
        expect(f.write.mock.calls[2][0]).toBe('\x1b[200~next message\x1b[201~');
        expect(f.client.sendClaudeSessionMessageFromLocalTranscript).toHaveBeenCalledTimes(1);
    });
    it.each(['stale', 'different', 'missing-time', 'malformed'])('does not acknowledge an unrelated Bash record (%s)', async kind => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        const before = Date.now();
        f.queue.push('! printf receipt', mode, undefined, { key: 'bash' });
        await vi.advanceTimersByTimeAsync(500);
        fixture.scanner.onMessage({ type: 'user', timestamp: kind === 'missing-time' ? undefined : new Date(kind === 'stale' ? before : Date.now()).toISOString(),
            message: { content: kind === 'different' ? '<bash-input> printf other</bash-input>' : kind === 'malformed' ? 'quoted <bash-input> printf receipt</bash-input>' : '<bash-input> printf receipt</bash-input>' } });
        await vi.advanceTimersByTimeAsync(6000);
        expect(f.state().engineDiagnostics.delivery.keys).toEqual(['bash']);
        expect(f.client.sendSessionEvent.mock.calls.some(c => c[0].type === 'queue-released')).toBe(false);
        expect(f.write).toHaveBeenCalledTimes(2);
    });
    it.each([false, true])('preserves a Stop boundary that arrived before the Bash receipt (idle=%s)', async idle => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        f.queue.push('! false', mode, undefined, { key: 'bash' });
        await vi.advanceTimersByTimeAsync(500);
        f.hook('Stop');
        expect(fixture.activate).toHaveBeenCalledTimes(2);
        if (idle) await vi.advanceTimersByTimeAsync(500);
        fixture.scanner.onMessage({ type: 'user', timestamp: new Date().toISOString(), message: { content: '<bash-input> false</bash-input>' } });
        await vi.advanceTimersByTimeAsync(500);
        expect(await f.rpc({ action: 'screen' })).toMatchObject({ phase: 'idle' });
        expect(f.state().engineDiagnostics?.delivery).toBeUndefined();
        expect(f.client.sendSessionEvent).toHaveBeenCalledWith({ type: 'queue-released', keys: ['bash'], dequeued: true });
    });
    it.each([['! printf receipt', 'normal text'], ['normal text', '! printf receipt']])('keeps Bash commands separate from adjacent chat (%s)', async (first, second) => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        f.queue.push(first, mode, undefined, { key: 'first' });
        f.queue.push(second, mode, undefined, { key: 'second' });
        await vi.advanceTimersByTimeAsync(500);
        expect(f.write.mock.calls[0][0]).toBe(`\x1b[200~${first}\x1b[201~`);
        expect(f.queue.snapshot().map(item => item.key)).toEqual(['second']);
    });
    it('does not resume an unwritten fresh provider record after a settings restart', async () => {
        const f = await setup(true);
        expect(fixture.options.resume).toBe(false);
        f.hook('SessionStart');
        expect(f.session).toMatchObject({ nativeUnwritten: true });
        f.hook('UserPromptSubmit');
        expect(f.session).toMatchObject({ nativeUnwritten: false });
    });
    it('gracefully restarts changed settings without consuming or resending the queued message', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true); f.queue.push('keep', { ...mode, effort: 'high' });
        await vi.advanceTimersByTimeAsync(1000); expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b[200~/exit\x1b[201~', '\x1b[13;1u']); expect(f.queue.size()).toBe(1);
        finish({ exitCode: 0 }); await expect(running).resolves.toBe('restart');
    });
    it('cancels a late exit confirmation and resumes queued mail only after the composer returns', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        f.queue.push('worker report', { ...mode, effort: 'high' }, undefined, { key: 'report' });
        await vi.advanceTimersByTimeAsync(6000);
        f.setLines(['Background work is running', 'The following will stop when you exit:', '1. Exit and stop tasks', '2. Move to background and exit', '3. Stay', 'Select with numbers [1-3]. Then Enter to submit:']);
        f.screen(false); await vi.advanceTimersByTimeAsync(600);
        expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b[200~/exit\x1b[201~', '\x1b[13;1u', '3\r']);
        expect(f.queue.snapshot().map(i => i.key)).toEqual(['report']);
        await vi.advanceTimersByTimeAsync(1500);
        expect(f.write).toHaveBeenCalledTimes(3);
        f.setLines(undefined); f.screen(true); await vi.advanceTimersByTimeAsync(600);
        expect(f.write.mock.calls[3][0]).toBe('\x1b[200~worker report\x1b[201~');
        f.hook('UserPromptSubmit');
        expect(f.client.sendSessionEvent.mock.calls.filter(c => c[0].type === 'queue-released')).toEqual([[{ type: 'queue-released', keys: ['report'], dequeued: true }]]);
        expect(f.state().engineDiagnostics?.nativeExit).toBeUndefined();
    });
    it('keeps version-checked manual cancel usable after an exit timeout, without replaying mail', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true);
        f.queue.push('retained mail', { ...mode, effort: 'high' }, undefined, { key: 'mail' });
        await vi.advanceTimersByTimeAsync(31_000);
        expect(f.state().engineDiagnostics.nativeExit.since).toBeTypeOf('number');
        const claim = await f.rpc({ action: 'claim', clientId: 'exit-recovery' });
        await expect(f.rpc({ action: 'input', clientId: 'exit-recovery', epoch: claim.epoch, revision: claim.revision,
            requestId: 'cancel-exit', input: { type: 'key', key: 'escape' } })).resolves.toMatchObject({ repeated: false });
        expect(f.queue.snapshot().map(i => i.key)).toEqual(['mail']);
        f.screen(true); await vi.advanceTimersByTimeAsync(600);
        f.hook('UserPromptSubmit');
        expect(f.state().engineDiagnostics.nativeExit).toBeUndefined();
        expect(f.write.mock.calls.filter(c => c[0] === '\x1b[200~retained mail\x1b[201~')).toHaveLength(1);
    });
    it('names the work Claude kept, lifts the hold only for an explicit stop, and then answers "Exit and stop"', async () => {
        const f = await setup(); f.hook('SessionStart'); f.screen(true); await vi.advanceTimersByTimeAsync(200);
        const boundary = (fixture as any).boundary;
        const menu = ['you: /exit', 'Background work is running', 'The following will stop when you exit:', 'scheduled task  · Runs once in 1h · reminder',
            '1. Exit and stop tasks', '2. Move to background and exit', '3. Stay', 'Select with numbers [1-3]. Then Enter to submit:'];
        const refused = boundary.exit(undefined).then(() => 'left', (error: Error) => error.message);
        await vi.advanceTimersByTimeAsync(600);
        f.setLines(menu); f.screen(false); await vi.advanceTimersByTimeAsync(600);
        expect(f.write.mock.calls.map(c => c[0])).toEqual(['\x1b[200~/exit\x1b[201~', '\x1b[13;1u', '3\r']);
        f.setLines(undefined); f.screen(true); await vi.advanceTimersByTimeAsync(600);
        expect(await refused).toContain('scheduled task · Runs once in 1h · reminder');
        // The hold names the work; a wait is not given up on; only a stop lifts it.
        expect(boundary.blocker()).toContain('reminder');
        expect(boundary.blocker('wait')).toContain('reminder');
        expect(boundary.blocker('stop')).toBeNull();
        expect(boundary.blockedWork()).toEqual(['scheduled task · Runs once in 1h · reminder']);
        expect(boundary.standing()).toBe(true); expect(boundary.standing('wait')).toBe(false);
        const stopping = boundary.exit('stop');
        await vi.advanceTimersByTimeAsync(600);
        f.setLines(menu); f.screen(false); await vi.advanceTimersByTimeAsync(600);
        expect(f.write.mock.calls.map(c => c[0]).slice(3)).toEqual(['\x1b[200~/exit\x1b[201~', '\x1b[13;1u', '1\r']);
        finish({ exitCode: 0 }); await stopping;
        await expect(running).resolves.toBe('refresh');
    });
    it('recognises Claude asking before an exit that would stop its own work, and picks Stay', () => {
        const dialog = ['you: /exit', 'Background work is running', 'The following will stop when you exit:', 'scheduled task  · Runs once in 1h · reminder',
            '1. Exit and stop tasks', '2. Move to background and exit', '3. Stay', 'Select with numbers [1-3]. Then Enter to submit:'];
        expect(nativeExitConfirmation(dialog)).toBe(3);
        expect(nativeExitConfirmation(['Background work is running', '1. Stay', '2. Exit and stop tasks'])).toBe(1);
        // Ordinary chat that happens to list the same words is not the question.
        expect(nativeExitConfirmation(['claude: options are', '1. Exit', '3. Stay'])).toBeNull();
        expect(nativeExitConfirmation(['Background work is running', '1. Exit and stop tasks'])).toBeNull();
        expect(nativeExitConfirmation([])).toBeNull();
    });
    it('sends one attention event after 5s for a pending Yulor permission and none when answered in time', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        const answered = f.hookEvent({ event: 'PermissionRequest', toolName: 'Bash', toolInput: { command: 'ls' }, toolUseId: 'perm-fast', requestId: 'req-fast' });
        await vi.advanceTimersByTimeAsync(2000);
        await f.handlers.get('permission')!({ id: 'perm-fast', approved: true });
        await answered;
        await vi.advanceTimersByTimeAsync(5000);
        expect(postSessionPushEvent).not.toHaveBeenCalled();

        const pending = f.hookEvent({ event: 'PermissionRequest', toolName: 'Bash', toolInput: { command: 'pwd' }, toolUseId: 'perm-slow', requestId: 'req-slow' });
        void pending.catch(() => undefined);
        await vi.advanceTimersByTimeAsync(4999);
        expect(postSessionPushEvent).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
        expect(postSessionPushEvent).toHaveBeenCalledWith(expect.objectContaining({
            token: 'fixture-token',
            sessionId: 'lmc-same',
            payload: { kind: 'permission', title: 'Native Session', body: '此会话正在等待工具授权: Bash', data: { requestId: 'perm-slow' } },
        }));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
        await f.handlers.get('permission')!({ id: 'perm-slow', approved: false });
        await pending;
    });
    it('sends a question event after 5s for AskUserQuestion', async () => {
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');
        const pending = f.hookEvent({ event: 'PermissionRequest', toolName: 'AskUserQuestion', toolInput: { questions: [] }, toolUseId: 'ask-1', requestId: 'req-ask' });
        void pending.catch(() => undefined);
        await vi.advanceTimersByTimeAsync(5000);
        expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
        expect(postSessionPushEvent).toHaveBeenCalledWith(expect.objectContaining({
            payload: { kind: 'question', title: 'Native Session', body: '此会话有问题需要您回答', data: { requestId: 'ask-1' } },
        }));
        await f.handlers.get('permission')!({ id: 'ask-1', approved: true });
        await pending;
    });
    it('tells the owner about a desktop-control prompt only while the prompt is really on screen', async () => {
        const prompt = ['tool: Calling computer-use…', 'Claude wants to use Notes', '> Read one note.', '  ◉ Notes (full access)',
            'This approval lasts up to 24 hours.', '1. Deny, and tell Claude what to do differently', '2. Allow for this session (1 app)',
            'Select with numbers [1-2]. Then Enter to submit or Escape to cancel:', 'enter to confirm · esc to cancel'];
        const f = await setup(); f.hook('SessionStart'); f.hook('UserPromptSubmit');

        // Already granted: the tool returns at once, no prompt is shown, nobody is told.
        await f.hookEvent({ event: 'PreToolUse', toolName: 'mcp__computer-use__request_access', toolUseId: 'cu-granted', requestId: 'req-cu-1' });
        await vi.advanceTimersByTimeAsync(6000);
        expect(postSessionPushEvent).not.toHaveBeenCalled();

        // The prompt stays up. A parallel call's hook moments later says nothing about it.
        f.setLines(prompt);
        await f.hookEvent({ event: 'PreToolUse', toolName: 'mcp__computer-use__request_full_control', toolUseId: 'cu-waiting', requestId: 'req-cu-2' });
        await vi.advanceTimersByTimeAsync(200);
        await f.hookEvent({ event: 'PreToolUse', toolName: 'Read', toolUseId: 'read-1', requestId: 'req-read-1' });
        await vi.advanceTimersByTimeAsync(4799);
        expect(postSessionPushEvent).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
        expect(postSessionPushEvent).toHaveBeenCalledWith(expect.objectContaining({
            payload: { kind: 'permission', title: 'Native Session', body: '此会话正在等待桌面控制授权' },
        }));
        await vi.advanceTimersByTimeAsync(20_000);
        expect(postSessionPushEvent).toHaveBeenCalledTimes(1);

        // The turn ends before the delay: nothing more is sent.
        await f.hookEvent({ event: 'PreToolUse', toolName: 'mcp__computer-use__request_access', toolUseId: 'cu-stop', requestId: 'req-cu-3' });
        await vi.advanceTimersByTimeAsync(2000);
        await f.hook('Stop');
        await vi.advanceTimersByTimeAsync(6000);
        expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
    });
    it('sends a done push only after a clean Stop with idle queue (5s debounced), and never after StopFailure or Escape interrupt', async () => {
        const f = await setup();
        f.hook('SessionStart');
        f.hook('UserPromptSubmit');
        f.screen(false);
        f.hook('Stop');
        f.screen(true);
        // Not emitted immediately (5s debounce prevents premature done alerts)
        await vi.advanceTimersByTimeAsync(500);
        expect(postSessionPushEvent).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(5000);
        expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
        expect(postSessionPushEvent).toHaveBeenLastCalledWith(expect.objectContaining({
            sessionId: 'lmc-same',
            payload: expect.objectContaining({ kind: 'done', title: 'Native Session' }),
        }));

        // Resuming a new turn within the 5s window cancels the pending done push.
        vi.mocked(postSessionPushEvent).mockClear();
        f.hook('UserPromptSubmit');
        f.screen(false);
        f.hook('Stop');
        f.screen(true);
        await vi.advanceTimersByTimeAsync(2000);
        f.hook('UserPromptSubmit');
        f.screen(false);
        await vi.advanceTimersByTimeAsync(6000);
        expect(postSessionPushEvent).not.toHaveBeenCalled();

        // StopFailure must never send done.
        f.hook('StopFailure');
        f.screen(true);
        await vi.advanceTimersByTimeAsync(6000);
        expect(postSessionPushEvent).not.toHaveBeenCalled();

        // User Escape interrupt returning to idle composer must never send done.
        f.hook('UserPromptSubmit');
        f.screen(false);
        await f.handlers.get('abort')!({});
        f.screen(true);
        await vi.advanceTimersByTimeAsync(6000);
        expect(postSessionPushEvent).not.toHaveBeenCalled();

        // Active ScheduleWakeup publishes sleepState and suppresses done until cleared.
        vi.mocked(postSessionPushEvent).mockClear();
        f.hook('UserPromptSubmit');
        f.screen(false);
        fixture.scanner.onMessage({
            type: 'assistant',
            message: {
                content: [{ type: 'tool_use', id: 'sw-1', name: 'ScheduleWakeup', input: { delaySeconds: 120, reason: 'check CI build' } }],
            },
        });
        expect(f.state().sleepState).toMatchObject({ kind: 'wakeup', label: 'check CI build' });
        f.hook('Stop');
        f.screen(true);
        await vi.advanceTimersByTimeAsync(6000);
        expect(postSessionPushEvent).not.toHaveBeenCalled();

        // Clearing ScheduleWakeup restores sleepState=null and allows done on the next clean Stop.
        f.hook('UserPromptSubmit');
        f.screen(false);
        fixture.scanner.onMessage({
            type: 'assistant',
            message: {
                content: [{ type: 'tool_use', id: 'sw-2', name: 'ScheduleWakeup', input: { stop: true } }],
            },
        });
        expect(f.state().sleepState).toBeNull();
        f.hook('Stop');
        f.screen(true);
        await vi.advanceTimersByTimeAsync(5500);
        expect(postSessionPushEvent).toHaveBeenCalledTimes(1);
    });
    it('keeps yulor-desktop and lmc-computer MCP tools available and only injects desktop guidance when granted', async () => {
        await setup(false, {
            happy: {},
            'yulor-desktop': { command: '/usr/local/bin/yulor-desktop', args: ['mcp'] },
            'lmc-computer': { command: '/usr/local/bin/desktop', args: ['mcp'] },
        });
        expect(fixture.mcpConfig?.mcpServers).toHaveProperty('yulor-desktop');
        expect(fixture.mcpConfig?.mcpServers).toHaveProperty('lmc-computer');
        expect(fixture.appendSystemPrompt).toContain('`yulor-desktop`');
        expect(fixture.appendSystemPrompt).not.toContain('Do not silently substitute third-party desktop tools');

        finish({ exitCode: 0 });
        await running;

        await setup(false, { happy: {} });
        expect(fixture.mcpConfig?.mcpServers).not.toHaveProperty('yulor-desktop');
        expect(fixture.mcpConfig?.mcpServers).not.toHaveProperty('lmc-computer');
        expect(fixture.appendSystemPrompt).not.toContain('For desktop GUI interaction');
        expect(fixture.appendSystemPrompt).not.toContain('built-in computer-use');
    });
    it('pre-trusts the workspace only for owner bypassPermissions sessions and never for default or shared sessions', async () => {
        // Default mode does not pre-trust.
        await setup();
        expect(ensureClaudeOwnerWorkspaceTrusted).not.toHaveBeenCalled();
        finish({ exitCode: 0 });
        await running;

        // Owner bypassPermissions session pre-trusts session.path before spawning Claude.
        vi.mocked(ensureClaudeOwnerWorkspaceTrusted).mockClear();
        const bypassMode: EnhancedMode = { model: 'sonnet', effort: 'low', permissionMode: 'bypassPermissions' };
        let bypassFinish!: (result: { exitCode: number }) => void;
        const relay = new NativeTerminalRelay({ write: vi.fn(), screen: () => ({ lines: ['$'], cursor: { x: 1, y: 0 }, composer: true }) });
        fixture.process = { relay, write: vi.fn(), pid: 99992, settled: async () => {}, exit: new Promise(resolve => { bypassFinish = resolve; }) };
        const client = { getMetadata: () => ({ name: 'Bypass' }), getAuthToken: () => 't', sessionId: 'lmc-bypass', updateAgentState: vi.fn(), updateMetadata: vi.fn(async () => {}), sendSessionEvent: vi.fn(), sendClaudeSessionMessageFromLocalTranscript: vi.fn(async () => {}), closeClaudeSessionTurn: vi.fn(), rpcHandlerManager: { registerHandler: vi.fn(), unregisterHandler: vi.fn() } };
        const bypassSession = { sessionId: 'p-bypass', path: '/fixture/worktree-1', isSharedAccount: false, getNativeMode: () => bypassMode, api: { push: () => ({ sendSessionNotification: vi.fn() }) }, client, queue: new MessageQueue2<EnhancedMode>(m => JSON.stringify(m)), mcpServers: { happy: {} }, onSessionFound: vi.fn(), onThinkingChange: vi.fn() };
        running = claudeNativeLauncher(bypassSession as any);
        await vi.advanceTimersByTimeAsync(0);
        expect(ensureClaudeOwnerWorkspaceTrusted).toHaveBeenCalledExactlyOnceWith('/fixture/worktree-1');
        bypassFinish({ exitCode: 0 });
        await running;

        // Shared member session exits fail-closed and never touches host ~/.claude.json.
        vi.mocked(ensureClaudeOwnerWorkspaceTrusted).mockClear();
        const sharedSession = { ...bypassSession, isSharedAccount: true, nativeComputer: true, nativeFallback: false };
        const sharedResult = await claudeNativeLauncher(sharedSession as any);
        expect(sharedResult).toBe('switch');
        expect(ensureClaudeOwnerWorkspaceTrusted).not.toHaveBeenCalled();
    });
    it('auto-selects Resume from summary for autonomous workers on Claude 2.1.346 stale-session dialog while warning humans without auto-answering', async () => {
        const staleResumeLines = [
            'Crunched for 2m 12s · done 8:51 AM',
            'This session is 4h 49m old and 904.5k tokens.',
            'Resuming the full session uses a lot of your usage limits. Resuming from a summary uses less.',
            '1. Resume from summary (instant, recommended)',
            '2. Resume full session as-is',
            "3. Don't ask again",
            'Select with numbers [1-3]. Then Enter to submit:',
            'enter to confirm · esc to cancel',
        ];
        // 1. Human session: warns immediately when a message is queued and never auto-writes a choice.
        const human = await setup();
        human.setLines(staleResumeLines);
        await human.hook('SessionStart');
        human.queue.push('continue review', mode, undefined, { key: 'human-q1' });
        await vi.advanceTimersByTimeAsync(500);
        expect(human.write).not.toHaveBeenCalled();
        expect(human.client.sendSessionEvent.mock.calls.some((c: any[]) =>
            String(c[0]?.message ?? '').includes('Resume from summary') && String(c[0]?.message ?? '').includes('原生终端视图'),
        )).toBe(true);
        finish({ exitCode: 0 });
        await running;

        // 2. Autonomous worker session: auto-answers option 1 immediately and delivers the queued task once composer opens.
        let workerComposer = false;
        let workerLines: string[] = staleResumeLines;
        const workerWrite = vi.fn();
        const workerKill = vi.fn();
        let workerFinish!: (result: { exitCode: number }) => void;
        const workerRelay = new NativeTerminalRelay({
            write: workerWrite,
            screen: () => ({ lines: workerLines, cursor: { x: 1, y: workerLines.length - 1 }, composer: workerComposer }),
        });
        fixture.process = {
            relay: workerRelay,
            write: workerWrite,
            kill: workerKill,
            pid: 99993,
            settled: async () => {},
            exit: new Promise(resolve => { workerFinish = resolve; }),
        };
        const workerClient = {
            getMetadata: () => ({ name: 'Worker Reviewer', orchestration: { role: 'worker', hub: { sessionId: 'hub-1' } } }),
            getAuthToken: () => 't',
            sessionId: 'lmc-worker-1',
            updateAgentState: vi.fn(),
            updateMetadata: vi.fn(async () => {}),
            sendSessionEvent: vi.fn(),
            sendClaudeSessionMessageFromLocalTranscript: vi.fn(async () => {}),
            closeClaudeSessionTurn: vi.fn(),
            rpcHandlerManager: { registerHandler: vi.fn(), unregisterHandler: vi.fn() },
        };
        const workerQueue = new MessageQueue2<EnhancedMode>(m => JSON.stringify(m));
        const workerSession = {
            sessionId: 'provider-old',
            path: '/fixture',
            getNativeMode: () => mode,
            api: { push: () => ({ sendSessionNotification: vi.fn() }) },
            client: workerClient,
            queue: workerQueue,
            mcpServers: { happy: {} },
            onSessionFound: vi.fn(),
            onThinkingChange: vi.fn(),
            killNativeProcess: null as (() => void) | null,
            nativeFallback: false,
            nativeUnwritten: false,
        };
        running = claudeNativeLauncher(workerSession as any);
        await vi.advanceTimersByTimeAsync(0);
        expect(typeof workerSession.killNativeProcess).toBe('function');
        await fixture.options.onHook({ event: 'SessionStart', sessionId: 'provider-old' }, new AbortController().signal);
        workerQueue.push('[task cr-1] please review', mode, undefined, { key: 'task-1' });
        await vi.advanceTimersByTimeAsync(300);
        expect(workerWrite).toHaveBeenCalledWith('1\r');
        expect(workerClient.sendSessionEvent.mock.calls.some((c: any[]) => String(c[0]?.message ?? '').includes('从摘要恢复'))).toBe(true);
        // Composer opens after Claude summarizes -> queued task is delivered immediately.
        workerLines = ['$'];
        workerComposer = true;
        workerRelay.outputChanged();
        fixture.options.onScreen();
        await vi.advanceTimersByTimeAsync(500);
        expect(workerWrite.mock.calls.some((c: any[]) => String(c[0]).includes('[task cr-1] please review'))).toBe(true);
        expect(workerKill).not.toHaveBeenCalled();
        workerFinish({ exitCode: 0 });
        await running;
        expect(workerSession.killNativeProcess).toBeNull();
    });
    it('surfaces unknown silent non-composer blockers after 15s and falls back workers to headless SDK after 30s', async () => {
        const unknownLines = ['Claude Code v2.2.0', 'New unexpected onboarding modal', 'Press Space to acknowledge'];
        // 1. Human session: surfaces terminal tail after 15s even with zero new PTY output.
        const human = await setup();
        human.setLines(unknownLines);
        await human.hook('SessionStart');
        human.queue.push('hello', mode, undefined, { key: 'human-stuck' });
        await vi.advanceTimersByTimeAsync(14_500);
        expect(human.client.sendSessionEvent.mock.calls.some((c: any[]) => String(c[0]?.message ?? '').includes('仍未出现输入提示符'))).toBe(false);
        await vi.advanceTimersByTimeAsync(1_000);
        expect(human.client.sendSessionEvent.mock.calls.some((c: any[]) =>
            String(c[0]?.message ?? '').includes('仍未出现输入提示符') && String(c[0]?.message ?? '').includes('New unexpected onboarding modal'),
        )).toBe(true);
        finish({ exitCode: 0 });
        await running;

        // 2. Worker session: kills wedged PTY at 30s and returns 'switch' with nativeFallback=true, keeping queued task intact.
        let workerFinish!: (result: { exitCode: number }) => void;
        const workerKill = vi.fn(() => workerFinish({ exitCode: 137 }));
        const workerRelay = new NativeTerminalRelay({
            write: vi.fn(),
            screen: () => ({ lines: unknownLines, cursor: { x: 0, y: 2 }, composer: false }),
        });
        fixture.process = {
            relay: workerRelay,
            write: vi.fn(),
            kill: workerKill,
            pid: 99994,
            settled: async () => {},
            exit: new Promise(resolve => { workerFinish = resolve; }),
        };
        const workerClient = {
            getMetadata: () => ({ name: 'Worker Stuck', orchestration: { role: 'worker', hub: { sessionId: 'hub-1' } } }),
            getAuthToken: () => 't',
            sessionId: 'lmc-worker-stuck',
            updateAgentState: vi.fn(),
            updateMetadata: vi.fn(async () => {}),
            sendSessionEvent: vi.fn(),
            sendClaudeSessionMessageFromLocalTranscript: vi.fn(async () => {}),
            closeClaudeSessionTurn: vi.fn(),
            rpcHandlerManager: { registerHandler: vi.fn(), unregisterHandler: vi.fn() },
        };
        const workerQueue = new MessageQueue2<EnhancedMode>(m => JSON.stringify(m));
        const workerSession = {
            sessionId: 'provider-stuck',
            path: '/fixture',
            getNativeMode: () => mode,
            api: { push: () => ({ sendSessionNotification: vi.fn() }) },
            client: workerClient,
            queue: workerQueue,
            mcpServers: { happy: {} },
            onSessionFound: vi.fn(),
            onThinkingChange: vi.fn(),
            killNativeProcess: null as (() => void) | null,
            nativeFallback: false,
            nativeUnwritten: false,
        };
        running = claudeNativeLauncher(workerSession as any);
        await vi.advanceTimersByTimeAsync(0);
        await fixture.options.onHook({ event: 'SessionStart', sessionId: 'provider-stuck' }, new AbortController().signal);
        workerQueue.push('[task cr-2] fallback me', mode, undefined, { key: 'task-2' });
        await vi.advanceTimersByTimeAsync(31_000);
        const exitOutcome = await running;
        expect(workerKill).toHaveBeenCalledTimes(1);
        expect(workerSession.nativeFallback).toBe(true);
        expect(exitOutcome).toBe('switch');
        // Queued task remains untouched so claudeRemoteLauncher executes it immediately.
        expect(workerQueue.snapshot().map(i => i.key)).toEqual(['task-2']);
        expect(workerClient.sendSessionEvent.mock.calls.some((c: any[]) => String(c[0]?.message ?? '').includes('切换到后台无头模式'))).toBe(true);
    });
    it('loads the Owner roster on resume and supplies changed duties through the main native submit hook', async () => {
        const sp = { id: 'sp_roster001', name: 'QA', role: 'QA', duty: 'Review forms' };
        let roster = renderActiveSpecialistRoster([sp]);
        const f = await setup(false, {}, { marketplaceCatalogPrompt: roster, readOwnerSpecialistRoster: async () => roster });
        expect(fixture.appendSystemPrompt).toContain('Review forms');
        await f.hook('SessionStart');
        expect(await f.hook('UserPromptSubmit')).toBeUndefined();
        roster = renderActiveSpecialistRoster([{ ...sp, duty: 'Review releases' }]);
        expect(await f.hookEvent({ event: 'UserPromptSubmit', agentId: 'inner' })).toBeUndefined();
        expect(await f.hook('UserPromptSubmit')).toEqual({ hookSpecificOutput: { hookEventName: 'UserPromptSubmit', additionalContext: roster } });
        expect(await f.hook('UserPromptSubmit')).toBeUndefined();
    });

    it('passes large marketplace pinned-context prompts untruncated via --append-system-prompt-file and removes the temp file on exit', async () => {
        fixture.appendSystemPrompt = null;
        fixture.appendSystemPromptPath = null;
        let largeFinish!: (result: { exitCode: number }) => void;
        const relay = new NativeTerminalRelay({ write: vi.fn(), screen: () => ({ lines: ['$'], cursor: { x: 1, y: 0 }, composer: true }) });
        fixture.process = { relay, write: vi.fn(), pid: 99995, settled: async () => {}, exit: new Promise(resolve => { largeFinish = resolve; }) };
        const client = {
            getMetadata: () => ({ name: 'Large Contexts' }),
            getAuthToken: () => 't',
            sessionId: 'lmc-large-ctx',
            updateAgentState: vi.fn(),
            updateMetadata: vi.fn(async () => {}),
            sendSessionEvent: vi.fn(),
            sendClaudeSessionMessageFromLocalTranscript: vi.fn(async () => {}),
            closeClaudeSessionTurn: vi.fn(),
            rpcHandlerManager: { registerHandler: vi.fn(), unregisterHandler: vi.fn() },
        };
        const tailMarker = 'END_OF_35K_PINNED_CONTEXT_MARKER';
        const largeCatalogPrompt = `${'规则内容'.repeat(8800)}\n${tailMarker}`;
        const largeSession = {
            sessionId: 'p-large',
            path: '/fixture',
            getNativeMode: () => mode,
            api: { push: () => ({ sendSessionNotification: vi.fn() }) },
            client,
            queue: new MessageQueue2<EnhancedMode>(m => JSON.stringify(m)),
            mcpServers: { happy: {} },
            marketplaceCatalogPrompt: largeCatalogPrompt,
            onSessionFound: vi.fn(),
            onThinkingChange: vi.fn(),
        };
        running = claudeNativeLauncher(largeSession as any);
        await vi.advanceTimersByTimeAsync(0);
        expect(fixture.options.args).toContain('--append-system-prompt-file');
        expect(fixture.appendSystemPromptPath).toBeTruthy();
        expect(fixture.appendSystemPrompt).toContain(tailMarker);
        expect(fixture.appendSystemPrompt).not.toContain('…(truncated)');
        const promptFile = fixture.appendSystemPromptPath!;
        expect(existsSync(promptFile)).toBe(true);
        largeFinish({ exitCode: 0 });
        await running;
        expect(existsSync(promptFile)).toBe(false);
    });
});
