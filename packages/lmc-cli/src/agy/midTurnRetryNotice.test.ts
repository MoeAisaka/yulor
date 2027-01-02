import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SpawnFn } from './stream';
import type { AgentMessage } from '@/agent/core/AgentBackend';
import { AgyAcpSession } from './AgyAcpSession';
import { createAgyTurnNotificationCoordinator } from './turnNotifications';
import { createNativeScheduleTracker } from '@/modules/orchestration/workerAutoArchive';
import { agyIdleAcpMs, createAgyIdleAcpTimer, formatAgyUpstreamRetryNotice } from './runAgy';

class FakeAcpChild extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly pid = 99123;
  killed = false;
  exitCode: number | null = null;

  kill(): boolean {
    if (!this.killed) {
      this.killed = true;
      this.exitCode = 0;
      this.stdout.end();
      this.stderr.end();
      this.emit('exit', 0, null);
      this.emit('close', 0, null);
    }
    return true;
  }

  sendJson(msg: unknown): void {
    this.stdout.write(`${JSON.stringify(msg)}\n`);
  }
}

describe('Agy mid-turn upstream retry error visibility', () => {
  const tempDirs: string[] = [];

  it('uses shorter idle windows for headless ACP without changing explicit overrides', () => {
    expect(agyIdleAcpMs(false, {})).toBe(15 * 60_000);
    expect(agyIdleAcpMs(true, {})).toBe(5 * 60_000);
    for (const headless of [false, true]) {
      expect(agyIdleAcpMs(headless, { LMC_ACP_IDLE_MS: '70000', LMC_SHARED_ACP_IDLE_MS: '90000' })).toBe(70_000);
      expect(agyIdleAcpMs(headless, { LMC_ACP_IDLE_MS: '0' })).toBe(0);
      expect(agyIdleAcpMs(headless, { LMC_SHARED_ACP_IDLE_MS: '90000' })).toBe(90_000);
    }
  });

  it('waits for both a background command and a subagent, then starts a fresh idle window', () => {
    vi.useFakeTimers();
    const hibernate = vi.fn();
    const idle = agyIdleAcpMs(true, {});
    const coord = createAgyTurnNotificationCoordinator({
      getSession: () => null, isGroupBot: () => false, hasQueuedMessages: () => false,
      onAsyncWorkDrained: () => timer.schedule(),
    });
    const timer = createAgyIdleAcpTimer({ idleMs: () => idle, busy: () => false, hasActiveAsyncWork: coord.hasActiveAsyncWork, hibernate });
    try {
      coord.observeToolCall('run_command', 'a');
      coord.observeToolResult('a', 'Command is running as a background task with task ID task-1');
      coord.observeToolCall('invoke_subagent', 'b');
      coord.observeToolResult('b', { status: 'running', conversationId: 'child' });
      timer.schedule();
      vi.advanceTimersByTime(idle);
      expect(hibernate).not.toHaveBeenCalled();
      coord.onAsyncWorkSettled({ ids: ['task-1'] });
      expect(coord.hasActiveAsyncWork()).toBe(true);
      vi.advanceTimersByTime(idle + 1000);
      coord.onAsyncWorkSettled({ ids: ['child'] });
      expect(coord.hasActiveAsyncWork()).toBe(false);
      vi.advanceTimersByTime(idle - 1);
      expect(hibernate).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(hibernate).toHaveBeenCalledExactlyOnceWith(idle);
    } finally {
      timer.clear();
      coord.stop();
      vi.useRealTimers();
    }
  });

  it('never announces automatic retries for a content refusal', () => {
    const notice = formatAgyUpstreamRetryNotice('The response was blocked by content safety filters');
    expect(notice).toContain('内容安全策略拦截');
    expect(notice).not.toMatch(/自动重试|正在重试/);
  });

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('formats upstream retry errors into clear user-facing Chinese notices', () => {
    const idleNotice = formatAgyUpstreamRetryNotice(
      'API error (attempt 3): request failed: stream idle timeout (5m0s): context deadline exceeded',
    );
    expect(idleNotice).toContain('第 3 次重试');
    expect(idleNotice).toContain('上游流响应超时');

    const eofNotice = formatAgyUpstreamRetryNotice(
      'API error (attempt 5): request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": EOF',
    );
    expect(eofNotice).toContain('第 5 次重试');
    expect(eofNotice).toContain('上游网络连接中断');

    const busyNotice = formatAgyUpstreamRetryNotice(
      'API error (attempt 2): HTTP 503 UNAVAILABLE overloaded',
    );
    expect(busyNotice).toContain('第 2 次重试');
    expect(busyNotice).toContain('繁忙或限流');
  });

  it('emits upstream-retry-error events mid-turn from transcript.jsonl without duplicating history or polluting output', async () => {
    const agyHome = mkdtempSync(join(tmpdir(), 'lmc-agy-retry-watch-'));
    tempDirs.push(agyHome);
    const sessionId = 'conv-retry-watch-001';
    const logsDir = join(agyHome, 'brain', sessionId, '.system_generated', 'logs');
    mkdirSync(logsDir, { recursive: true });
    const transcriptPath = join(logsDir, 'transcript.jsonl');

    // Historical ERROR_MESSAGE written before the turn starts must NOT be re-emitted.
    writeFileSync(
      transcriptPath,
      `${JSON.stringify({
        step_index: 5,
        source: 'SYSTEM',
        type: 'ERROR_MESSAGE',
        status: 'DONE',
        error: 'API error (attempt 1): stale historical error',
      })}\n`,
      'utf8',
    );

    const child = new FakeAcpChild();
    let pendingPromptId: number | null = null;
    let stdinBuf = '';
    child.stdin.on('data', (chunk: Buffer) => {
      stdinBuf += chunk.toString('utf8');
      for (;;) {
        const nl = stdinBuf.indexOf('\n');
        if (nl < 0) break;
        const line = stdinBuf.slice(0, nl).trim();
        stdinBuf = stdinBuf.slice(nl + 1);
        if (!line) continue;
        const req = JSON.parse(line) as { id?: number; method?: string };
        if (req.method === 'initialize') {
          child.sendJson({
            jsonrpc: '2.0',
            id: req.id,
            result: { protocolVersion: 1, agentCapabilities: {} },
          });
        } else if (req.method === 'session/new') {
          child.sendJson({
            jsonrpc: '2.0',
            id: req.id,
            result: {
              sessionId,
              models: { currentModelId: 'gemini-4-neon', availableModels: [{ modelId: 'gemini-4-neon' }] },
              modes: { currentModeId: 'bypassPermissions', availableModes: [{ id: 'bypassPermissions' }] },
            },
          });
        } else if (req.method === 'session/set_mode' || req.method === 'session/set_model') {
          child.sendJson({
            jsonrpc: '2.0',
            id: req.id,
            result: {},
          });
        } else if (req.method === 'session/prompt') {
          pendingPromptId = req.id ?? null;
        }
      }
    });

    const emitted: AgentMessage[] = [];
    let currentConvId: string | null = null;
    const acp = new AgyAcpSession({
      cwd: agyHome,
      spawnFn: (() => child) as unknown as SpawnFn,
      agyHomeDir: agyHome,
      log: () => {},
      emit: (msg) => emitted.push(msg),
      getConversationId: () => currentConvId,
      setConversationId: (id) => {
        currentConvId = id;
      },
      midTurnErrorPollMs: 25,
      autonomousPollMs: 0,
    });

    const turnPromise = acp.runTurn({
      prompt: 'test prompt',
      permissionMode: 'bypassPermissions',
      model: 'gemini-4-neon',
      turnStartedAt: Date.now(),
    });

    // Wait until session/prompt RPC has been dispatched.
    await new Promise<void>((resolve, reject) => {
      const start = Date.now();
      const iv = setInterval(() => {
        if (pendingPromptId !== null) {
          clearInterval(iv);
          resolve();
        } else if (Date.now() - start > 3000) {
          clearInterval(iv);
          reject(new Error('Timed out waiting for session/prompt'));
        }
      }, 10);
    });

    // Append a non-error step followed by two mid-turn ERROR_MESSAGE retries.
    appendFileSync(
      transcriptPath,
      [
        JSON.stringify({ step_index: 6, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: 'test' }),
        JSON.stringify({
          step_index: 7,
          source: 'SYSTEM',
          type: 'ERROR_MESSAGE',
          status: 'DONE',
          error: 'API error (attempt 1): request failed: stream idle timeout (5m0s): context deadline exceeded',
        }),
        JSON.stringify({
          step_index: 8,
          source: 'SYSTEM',
          type: 'ERROR_MESSAGE',
          status: 'DONE',
          error: 'API error (attempt 2): request failed: Post "https://daily-cloudcode-pa.googleapis.com/v1internal:streamGenerateContent?alt=sse": EOF',
        }),
      ].join('\n') + '\n',
      'utf8',
    );

    await new Promise((r) => setTimeout(r, 120));

    const retryEvents = emitted.filter(
      (m): m is Extract<AgentMessage, { type: 'event' }> =>
        m.type === 'event' && m.name === 'upstream-retry-error',
    );
    expect(retryEvents).toHaveLength(2);
    expect((retryEvents[0].payload as any).stepIndex).toBe(7);
    expect((retryEvents[0].payload as any).error).toContain('stream idle timeout (5m0s)');
    expect((retryEvents[1].payload as any).stepIndex).toBe(8);
    expect((retryEvents[1].payload as any).error).toContain('EOF');
    // Must not pollute model-output mid-turn.
    expect(emitted.filter((m) => m.type === 'model-output')).toHaveLength(0);

    // An oversized (>512 KiB) JSONL line must NOT permanently stall transcript tailing.
    appendFileSync(
      transcriptPath,
      [
        JSON.stringify({
          step_index: 81,
          source: 'MODEL',
          type: 'TOOL_OUTPUT',
          status: 'DONE',
          content: 'x'.repeat(700 * 1024),
        }),
        JSON.stringify({
          step_index: 82,
          source: 'SYSTEM',
          type: 'ERROR_MESSAGE',
          status: 'DONE',
          error: 'API error (attempt 3): recovered after 700KiB line',
        }),
      ].join('\n') + '\n',
      'utf8',
    );
    await new Promise((r) => setTimeout(r, 150));
    const retryEventsAfterLarge = emitted.filter(
      (m): m is Extract<AgentMessage, { type: 'event' }> =>
        m.type === 'event' && m.name === 'upstream-retry-error',
    );
    expect(retryEventsAfterLarge).toHaveLength(3);
    expect((retryEventsAfterLarge[2].payload as any).stepIndex).toBe(82);

    // The first refusal is observed by the timer. The second lands between polls.
    const refusal = (step_index: number) => appendFileSync(transcriptPath, JSON.stringify({
      step_index, source: 'SYSTEM', type: 'ERROR_MESSAGE', status: 'DONE',
      error: 'The response attempt was blocked by content safety filters',
    }) + '\n');
    refusal(83);
    await new Promise(r => setTimeout(r, 90));
    refusal(84);
    child.sendJson({ jsonrpc: '2.0', method: 'session/update', params: { sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Recovered answer' } } } });
    // Finish the turn cleanly.
    child.sendJson({
      jsonrpc: '2.0',
      id: pendingPromptId,
      result: { stopReason: 'end_turn', usage: {} },
    });
    const outcome = await turnPromise;
    expect(outcome.ok).toBe(true);

    // Post-turn appends must NOT trigger mid-turn watcher events.
    appendFileSync(
      transcriptPath,
      `${JSON.stringify({
        step_index: 90,
        source: 'SYSTEM',
        type: 'ERROR_MESSAGE',
        status: 'DONE',
        error: 'API error (attempt 9): post-turn noise',
      })}\n`,
      'utf8',
    );
    await new Promise((r) => setTimeout(r, 80));
    const retryEventsAfter = emitted.filter(
      (m) => m.type === 'event' && m.name === 'upstream-retry-error',
    );
    expect(retryEventsAfter).toHaveLength(3);

    await acp.closeProcess({ dispose: true });
  });
});

it('re-arms idle teardown after a one-shot expires without an autonomous turn', () => {
  vi.useFakeTimers();
  const hibernate = vi.fn();
  const tracker = createNativeScheduleTracker({ onChange: state => { if (!state) timer.schedule(); } });
  const timer = createAgyIdleAcpTimer({
    idleMs: () => 60_000, busy: () => false, hasActiveAsyncWork: tracker.hasActiveSchedules, hibernate,
  });
  try {
    tracker.observeToolCall('schedule', { DurationSeconds: 65 }, 'one-shot');
    timer.schedule();
    vi.advanceTimersByTime(75_500);
    expect(tracker.hasActiveSchedules()).toBe(false);
    expect(hibernate).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(hibernate).toHaveBeenCalledOnce();
  } finally { timer.clear(); tracker.dispose(); vi.useRealTimers(); }
});
