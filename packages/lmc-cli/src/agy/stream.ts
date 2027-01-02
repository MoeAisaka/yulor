import type { spawn } from 'node:child_process';
import type { AgentMessage } from '@/agent/core/AgentBackend';

/** Signature of node's `spawn`, injectable so tests can supply a fake process. */
export type SpawnFn = typeof spawn;

const MAX_STDERR_BUFFER = 16 * 1024;
const STDERR_HEAD_BYTES = 4 * 1024;

export function appendBoundedStderr(current: string, chunk: string, maxChars: number = MAX_STDERR_BUFFER): string {
  if (!chunk) return current;
  const combined = current + chunk;
  if (combined.length <= maxChars) return combined;
  const marker = '\n...\n';
  const headLen = Math.min(STDERR_HEAD_BYTES, Math.floor((maxChars - marker.length) / 2));
  const tailLen = Math.max(0, maxChars - headLen - marker.length);
  return combined.slice(0, headLen) + marker + combined.slice(combined.length - tailLen);
}

export function extractAgyStderrError(stderrText: string): string | null {
  if (!stderrText.trim()) return null;
  if (isAgyContentSafetyError(stderrText)) return AGY_CONTENT_SAFETY_NOTICE;
  for (const rawLine of stderrText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    if (/^AGY_ERROR:\s*/i.test(line)) {
      return line.replace(/^AGY_ERROR:\s*/i, '').trim() || line;
    }
    if (/^\[agy\]\s*print timeout\b/i.test(line)) {
      return line;
    }
    if (/^(?:panic|fatal error):/i.test(line)) {
      return line;
    }
  }
  return null;
}

const object = (v: unknown): Record<string, any> => v !== null && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, any> : {};
const MAX_LINE = 2 * 1024 * 1024;
export const GENERIC_AGY_RESULT_ERROR = 'Antigravity did not complete the turn; check Google login, model access and quota in the native CLI';
export const AGY_STREAM_INTERRUPTED_MESSAGE = 'The stream was interrupted. Please continue the task you were working on.';

export class AgyTurnCancelledError extends Error {
  readonly code = 'AGY_TURN_CANCELLED';

  constructor(message = 'Antigravity turn cancelled') {
    super(message);
    this.name = 'AgyTurnCancelledError';
  }
}

export function isAgyTurnCancelledError(err: unknown): err is AgyTurnCancelledError {
  return (
    err instanceof AgyTurnCancelledError ||
    (err instanceof Error && (err as { code?: unknown }).code === 'AGY_TURN_CANCELLED')
  );
}

export function sanitizeAgyDiagnostic(raw: string): string {
  return raw
    .replace(/^AGY_ERROR:\s*/i, '')
    .replace(/https?:\/\/\S+/gi, '[url]')
    .replace(/\bya29\.[A-Za-z0-9._-]+/g, '[redacted]')
    .replace(/\bAIza[0-9A-Za-z_-]{20,}/g, '[redacted]')
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, '$1[redacted]')
    .replace(/([?&](?:access_token|refresh_token|id_token|token|code|state|key)=)[^&\s]+/gi, '$1[redacted]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 240);
}

export const AGY_CONTENT_SAFETY_NOTICE = '当前回复被模型内容安全策略拦截，请调整表述后重试。';

/** Provider errors can contain nested reason codes. Never match a path or a plugin name. */
export function isAgyContentSafetyError(raw: unknown, depth = 0): boolean {
  if (typeof raw === 'string') {
    const text = raw.trim();
    return text === AGY_CONTENT_SAFETY_NOTICE || /^(?:content_filter|content_safety_refusal)$/i.test(text)
      || /\bresponse (?:attempt )?(?:was|is) blocked by (?:the )?content safety filters?\b/i.test(text);
  }
  if (!raw || typeof raw !== 'object' || depth >= 4) return false;
  const obj = raw as Record<string, unknown>;
  return ['reason', 'code', 'type', 'error', 'refusal', 'message', 'data', 'stopReason', 'finish_reason']
    .some(key => isAgyContentSafetyError(obj[key], depth + 1));
}

export function isAgySafetyBanner(text: string): boolean {
  return /^(?:⚠️?\s*)?(?:the |this )?response (?:attempt )?(?:was|is) blocked by (?:the )?content safety filters?[.!]?$/i.test(text.trim());
}

export function isTransientAgyAuthError(raw: string | null | undefined): boolean {
  if (!raw) return false;
  if (/\bnot logged in\b|\brun\s+agy\s+login\b|\bsign[ -]?in\b|\bregion\b/i.test(raw)) return false;
  return /\bUNAUTHENTICATED\b|\bcode\s*401\b|\binvalid authentication credentials\b/i.test(raw);
}

/**
 * Identify Antigravity ACP `boot.go` silent sign-in failure (`Authentication required` / `auth_required`).
 * Once an ACP server hits a transient OAuth refresh EOF at boot, that specific child process stays
 * latched in `auth_required` until recycled; tearing it down and respawning reloads the keyring token.
 */
export function isAgyAcpAuthRequiredError(raw: string | null | undefined): boolean {
  if (!raw) return false;
  if (/\brun\s+agy\s+login\b|\bregion\b/i.test(raw)) return false;
  return /\bAuthentication required\b|\bauth_required\b/i.test(raw);
}

export function isAgyUnknownModelIdError(raw: string | null | undefined): boolean {
  if (!raw) return false;
  return /\bUnknown model ID\b/i.test(raw);
}

export function isInvalidArgumentAgyError(raw: string | null | undefined): boolean {
  if (!raw) return false;
  return /\bINVALID_ARGUMENT\b|\bcode\s*400\b|\bRequest contains an invalid argument\b/i.test(raw);
}

/**
 * Identify transient upstream gRPC/HTTP2/SSE drops (e.g. `stream idle timeout (5m0s)`,
 * `The stream was interrupted`, `unexpected EOF`, `UNAVAILABLE (code 503)`, `rst_stream`)
 * that are safe to retry automatically on the existing native conversation.
 */
export function isTransientAgyStreamError(raw: string | null | undefined): boolean {
  if (!raw) return false;
  if (isAgyContentSafetyError(raw) || isTransientAgyAuthError(raw) || isAgyAcpAuthRequiredError(raw) || isInvalidArgumentAgyError(raw)) return false;
  if (/\bRESOURCE_EXHAUSTED\b|\bPERMISSION_DENIED\b|\bcode\s*(?:403|429)\b|\bquota\b|\brate[ -]?limit/i.test(raw)) return false;
  return /\bstream idle timeout\b|\bThe stream was interrupted\b|\bunexpected EOF\b|\bECONNRESET\b|\bETIMEDOUT\b|\bhttp2:\s*(?:server sent GOAWAY|client connection lost)\b|\bUNAVAILABLE\b[\s\S]*\bcode\s*503\b|\bINTERNAL\b[\s\S]*\brst_stream\b|\bACP server exited unexpectedly\b/i.test(
    raw,
  );
}

export function formatAgyTurnError(rawError: string | null | undefined, fallback: string = GENERIC_AGY_RESULT_ERROR): string {
  if (isAgyContentSafetyError(rawError)) return AGY_CONTENT_SAFETY_NOTICE;
  const clean = typeof rawError === 'string' ? sanitizeAgyDiagnostic(rawError) : '';
  if (!clean) return fallback;
  if (isTransientAgyAuthError(rawError)) {
    return 'Antigravity OAuth token expired mid-turn (UNAUTHENTICATED 401) and automatic refresh retry did not recover; check Google login in the native CLI or send "继续"';
  }
  if (isAgyAcpAuthRequiredError(rawError)) {
    return 'Antigravity Authentication required (transient OAuth token refresh failed after automatic ACP restart retry); check host network/proxy or Google login and retry';
  }
  if (/\bRESOURCE_EXHAUSTED\b|\bcode\s*429\b|\bquota\b|\brate[ -]?limit/i.test(clean)) {
    return `Antigravity quota or rate limit reached: ${clean}`;
  }
  if (/print timeout after/i.test(clean)) {
    return `Antigravity turn timed out: ${clean}`;
  }
  return `Antigravity did not complete the turn: ${clean}`;
}

/**
 * Format an Antigravity status error line for chat output without duplicating
 * the leading `Antigravity` brand prefix (e.g. `Antigravity: Antigravity did not...`).
 */
export function formatAgyStatusMessageText(detail: string, dingTalk = false): string {
  // Keep provider diagnostics for the retry/usage classifiers. The chat
  // receives only a fixed notice, never an upstream response or identifier.
  if (isAgyContentSafetyError(detail)) return '\n' + AGY_CONTENT_SAFETY_NOTICE + '\n';
  if (dingTalk) {
    if (/conversation not found|session not found|failed to read session|load it with session\/load/i.test(detail)) {
      return '\n原会话已无法继续，请重新发送刚才的消息。\n';
    }
    if (isTransientAgyAuthError(detail) || isAgyAcpAuthRequiredError(detail) || /authentication required|oauth token expired/i.test(detail)) {
      return '\n模型登录状态已失效，请重新登录后重试。\n';
    }
    if (/quota|rate[ -]?limit|resource_exhausted|\b429\b/i.test(detail)) return '\n模型额度不足或请求过于频繁，请稍后重试。\n';
    if (isAgyUnknownModelIdError(detail)) return '\n当前模型不可用，请切换模型后重试。\n';
    if (isTransientAgyStreamError(detail) || /timed? out|timeout|connection reset/i.test(detail)) return '\n模型连接中断或超时，请稍后重试。\n';
    return '\n本轮暂时无法完成，请稍后重新发送刚才的消息。\n';
  }
  const trimmed = detail.trim();
  if (!trimmed) {
    return `\n${GENERIC_AGY_RESULT_ERROR}\n`;
  }
  if (/^Antigravity(?:\b|:)/i.test(trimmed)) {
    return `\n${trimmed}\n`;
  }
  return `\nAntigravity: ${trimmed}\n`;
}

export interface AgyFinishOptions {
  exitCode?: number | null;
  stderrError?: string | null;
  onRecoveredStaleError?: (staleError: string | null) => void;
}

/** Antigravity 1.4.x headless NDJSON. IDs come from this stream, never a cwd cache. */
export class AgyStream {
  private buffer = '';
  private output = false;
  // The print transport may deliver the entire refusal as deltas with an empty result.
  private shortReply: string | null = '';
  private ended = false;
  private initSeen = false;
  private toolSeen = false;
  private resultStatus: string | null = null;
  private resultError: string | null = null;
  private resultFinishedReason: string | null = null;
  private resultResponse = '';
  private readonly usageSteps = new Set<number>();
  private readonly tools = new Map<string, boolean>();
  private conversation: string | null;

  constructor(private emit: (message: AgentMessage) => void, private onConversation: (id: string) => void, expected: string | null = null) {
    this.conversation = expected;
  }

  get hasEnded(): boolean {
    return this.ended;
  }

  get didInit(): boolean {
    return this.initSeen;
  }

  get sawToolActivity(): boolean {
    return this.toolSeen;
  }

  getResultError(): string | null {
    return this.resultError;
  }

  getFinishedReason(): string | null {
    return this.resultFinishedReason;
  }

  push(chunk: string): void {
    this.buffer += chunk;
    let newline: number;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, newline).trim();
      this.buffer = this.buffer.slice(newline + 1);
      if (line.length > MAX_LINE) throw new Error('Antigravity stream record exceeds the supported limit');
      if (line) this.line(line);
    }
    if (this.buffer.length > MAX_LINE) throw new Error('Antigravity stream record exceeds the supported limit');
  }

  flushPendingLine(): void {
    const pending = this.buffer.trim();
    this.buffer = '';
    if (pending) {
      this.line(pending);
    }
  }

  finish(opts: AgyFinishOptions = {}): void {
    this.flushPendingLine();
    const onlyBanner = !!this.shortReply && isAgySafetyBanner(this.shortReply);
    if (onlyBanner && !this.resultResponse.trim()) {
      throw new Error(AGY_CONTENT_SAFETY_NOTICE);
    }
    if (!this.ended) {
      if (opts.stderrError) throw new Error(formatAgyTurnError(opts.stderrError));
      throw new Error('Antigravity ended without a successful result; retry after checking its login and CLI version');
    }
    const exitCode = opts.exitCode ?? 0;
    const hasResponse = this.output || Boolean(this.resultResponse.trim());
    const recovered = exitCode === 0 && (hasResponse || this.toolSeen)
      && (!this.resultFinishedReason || ['stop', 'end_turn'].includes(this.resultFinishedReason));
    // stderr covers every upstream attempt, including attempts superseded by a good response.
    const stderrError = recovered && isAgyContentSafetyError(opts.stderrError) ? null : opts.stderrError ?? null;
    if (isAgyContentSafetyError(stderrError) || isAgyContentSafetyError(this.resultFinishedReason)
      || this.resultFinishedReason === 'refusal' || isAgySafetyBanner(this.resultResponse)) {
      throw new Error(AGY_CONTENT_SAFETY_NOTICE);
    }
    if (!hasResponse && isAgyContentSafetyError(this.resultError)) throw new Error(AGY_CONTENT_SAFETY_NOTICE);
    if (this.resultStatus !== 'SUCCESS') {
      // agy 1.4.x steps.BuildJSONOutput scans the entire resumed conversation history and leaves
      // result.status="ERROR" on subsequent turns if any earlier step in the conversation failed,
      // even when the current turn completed cleanly (exit 0, no AGY_ERROR marker, response present).
      if (exitCode === 0 && !stderrError && hasResponse) {
        opts.onRecoveredStaleError?.(this.resultError);
      } else {
        throw new Error(formatAgyTurnError(stderrError ?? this.resultError, GENERIC_AGY_RESULT_ERROR));
      }
    }
    if ((!this.output || onlyBanner) && this.resultResponse) {
      this.emit({ type: 'model-output', textDelta: this.resultResponse });
    }
  }

  private identify(value: unknown): void {
    if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(value)) throw new Error('Antigravity returned an invalid conversation ID');
    if (this.conversation && value !== this.conversation) throw new Error('Antigravity returned a different conversation; refusing to mix sessions');
    this.conversation = value;
    this.onConversation(value);
  }

  private line(line: string): void {
    let e: Record<string, any>;
    try { e = object(JSON.parse(line)); } catch { throw new Error('Invalid Antigravity structured output; upgrade the CLI and retry'); }
    if (this.ended) return;
    if (e.event === 'init') {
      this.identify(e.conversation_id);
      this.initSeen = true;
      return;
    }
    if (e.event === 'step_update') {
      const step = object(e.step_update);
      this.identify(step.conversation_id);
      if (step.state === 'DONE' && step.usage && Number.isSafeInteger(step.step_index) && step.step_index >= 0 && !this.usageSteps.has(step.step_index)) {
        this.usageSteps.add(step.step_index);
        this.emit({
          type: 'token-count',
          engine: 'agy',
          usage: step.usage,
          usageKey: `${this.conversation}:${step.step_index}`,
          stepIndex: step.step_index,
          scope: 'step',
        });
      }
      if (step.step_type === 'agent_response') {
        if (typeof step.text_delta === 'string' && step.text_delta) {
          if (this.shortReply !== null) {
            this.shortReply = this.shortReply.length + step.text_delta.length <= 256 ? this.shortReply + step.text_delta : null;
          }
          this.output = true;
          this.emit({ type: 'model-output', textDelta: step.text_delta });
        }
        if (step.state === 'DONE' && this.output) {
          this.emit({ type: 'event', name: 'output-complete', payload: null });
        }
      }
      if (step.step_type === 'tool' || step.tool_info !== undefined || step.tool_name !== undefined) {
        if (this.shortReply && isAgySafetyBanner(this.shortReply)) this.output = false;
        this.shortReply = '';
        this.toolSeen = true;
      }
      if (step.step_type === 'tool' && Number.isSafeInteger(step.step_index) && step.step_index >= 0) {
        const info = object(step.tool_info);
        const toolName = typeof step.tool_name === 'string' ? step.tool_name : typeof info.name === 'string' ? info.name : 'Antigravity tool';
        const callId = `${this.conversation}:${step.step_index}`;
        if (!this.tools.has(callId)) {
          this.tools.set(callId, false);
          this.emit({ type: 'tool-call', toolName, callId, args: object(info.parameters) });
        }
        if (step.state === 'DONE' && !this.tools.get(callId)) {
          this.tools.set(callId, true);
          this.emit({ type: 'tool-result', toolName, callId, result: info.error ? { error: info.error } : info.output ?? '' });
        }
      }
      return;
    }
    if (e.event === 'result') {
      const result = object(e.result);
      this.identify(result.conversation_id);
      if (result.usage && typeof result.usage === 'object') this.emit({ type: 'token-count', engine: 'agy', usage: result.usage });
      this.resultStatus = typeof result.status === 'string' ? result.status : null;
      this.resultError = typeof result.error === 'string' && result.error.trim() ? result.error.trim()
        : result.error && isAgyContentSafetyError(result.error) ? AGY_CONTENT_SAFETY_NOTICE : null;
      this.resultFinishedReason =
        typeof result.finished_reason === 'string' && result.finished_reason.trim()
          ? result.finished_reason.trim()
          : null;
      this.resultResponse = typeof result.response === 'string' ? result.response : '';
      this.ended = true;
    }
  }
}
