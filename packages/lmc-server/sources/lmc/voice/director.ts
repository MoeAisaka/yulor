import {
    VoiceCommandActionSchema,
    type VoiceCommandAction,
    type VoiceCommandContext,
    type VoiceCommandRequest,
    type VoiceCommandResponse,
} from 'lmc-wire';
import { AccessError } from '../access/policy';
import { assertSafeResolvedVoiceHost, executePinnedVoicePost, type VoiceDnsLookup } from './store';

const MAX_DIRECTOR_RESPONSE_BYTES = 256 * 1024;

const ABORT_ONLY_RE = /^(?:停一下|停|停止|停下来|停止生成|别跑了|别做了|先停一下|先别跑|先暂停|暂停一下|暂停|取消当前任务|stop|abort|cancel|halt|pause)[！!。.,，\s]*$/i;
const INTERRUPT_PREFIX_RE = /^(?:打断一下|打断|停一下|先停一下|先停|等等|等一下|别这样|不要这样|改一下|换个思路|stop and|wait,?\s*instead|hold on|interrupt)[，,、。\s:：]+(.+)$/i;
const APPROVE_RE = /^(?:确认批准|批准|同意|同意执行|允许|通过|放行|准了|可以执行|approve|allow|confirm approve)[！!。.,，\s]*$/i;
const STRONG_APPROVE_RE = /^(?:确认批准|确认同意|确认允许|confirm approve)[！!。.,，\s]*$/i;
const REJECT_RE = /^(?:拒绝|不同意|驳回|不批准|别执行|不让执行|取消这个操作|reject|deny)(?:[，,。:\s]+(.+))?$/i;
const SWITCH_SESSION_RE = /^(?:切换到|切到|切回|打开|跳转到|转到|去看|看看|switch to|open session|go to)\s*(.+?)(?:\s*(?:那个|这个)?(?:会话|对话|窗口|session))?[！!。.,，\s]*$/i;
const DISPATCH_SPEC_RE = /^(?:让|叫|请|派|交给|呼叫|喊|ask|tell|have)\s*([^\s，,。:：]{2,16})\s*(?:帮我|去|来|查一下|看一下|处理一下|做一下)?\s*(.+)$/i;

function normalizeMatch(raw: string): string {
    return raw.toLowerCase().replace(/[\s·\-_/()（）【】「」"'`.,，。！？!?]+/g, '');
}

function similarityScore(query: string, candidate: string): number {
    const q = normalizeMatch(query);
    const c = normalizeMatch(candidate);
    if (!q || !c) return 0;
    if (c === q) return 1.0;
    if (c.includes(q)) return 0.85 + Math.min(0.14, q.length / Math.max(1, c.length) * 0.14);
    if (q.includes(c) && c.length >= 2) return 0.72;
    // Character bigram overlap for Chinese & English fuzzy matching
    if (q.length < 2 || c.length < 2) return 0;
    const qBigrams = new Set<string>();
    for (let i = 0; i < q.length - 1; i++) qBigrams.add(q.slice(i, i + 2));
    let hits = 0;
    for (let i = 0; i < c.length - 1; i++) {
        if (qBigrams.has(c.slice(i, i + 2))) hits += 1;
    }
    return hits / Math.max(qBigrams.size, c.length - 1);
}

function isEnglishLocale(locale?: string): boolean {
    return Boolean(locale && /^en\b/i.test(locale));
}

function cleanSpoken(raw: string, maxLen = 110): string {
    const stripped = raw
        .replace(/```[\s\S]*?```/g, '')
        .replace(/`[^`]*`/g, '')
        .replace(/https?:\/\/\S+/g, '')
        .replace(/[*#_~>[\]]+/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    return stripped.length > maxLen ? `${stripped.slice(0, maxLen - 1)}…` : stripped;
}

export interface FastPathResult {
    matched: boolean;
    highConfidence: boolean;
    action: VoiceCommandAction;
    spokenReply: string;
    requiresConfirm: boolean;
    confidence: number;
}

/**
 * Deterministic sub-2ms Voice Director fast path covering interruption, barge-in steering,
 * safe pending-permission decisions, session/route navigation, and digital specialist dispatch.
 */
export function parseVoiceCommandFastPath(req: VoiceCommandRequest): FastPathResult {
    const text = req.transcript.trim();
    const ctx: VoiceCommandContext = req.context ?? {};
    const en = isEnglishLocale(req.locale);
    const pending = ctx.pendingPermissions ?? [];

    // 1. Immediate abort
    if (ABORT_ONLY_RE.test(text)) {
        if (ctx.activeSessionId) {
            return {
                matched: true,
                highConfidence: true,
                action: { type: 'abort_turn' },
                spokenReply: en ? 'Stopping the current turn.' : '已停止当前生成。',
                requiresConfirm: false,
                confidence: 0.98,
            };
        }
        return {
            matched: true,
            highConfidence: true,
            action: { type: 'noop', reason: en ? 'No active session to stop.' : '当前没有正在运行的会话。' },
            spokenReply: en ? 'No active turn is running.' : '当前没有运行中的任务。',
            requiresConfirm: false,
            confidence: 0.95,
        };
    }

    // 2. Explicit barge-in interrupt & steer
    const interruptMatch = INTERRUPT_PREFIX_RE.exec(text);
    if (interruptMatch?.[1]?.trim() && ctx.activeSessionId) {
        const steerText = interruptMatch[1].trim();
        return {
            matched: true,
            highConfidence: true,
            action: { type: 'interrupt_and_steer', text: steerText },
            spokenReply: en ? 'Interrupting and steering with your new instruction.' : '已打断当前任务，正在按新指令推进。',
            requiresConfirm: false,
            confidence: 0.95,
        };
    }

    // 3. Pending permission approve / reject (safety-gated)
    if (APPROVE_RE.test(text) && pending.length > 0) {
        if (pending.length === 1) {
            const target = pending[0];
            const explicitConfirm = STRONG_APPROVE_RE.test(text);
            return {
                matched: true,
                highConfidence: true,
                action: {
                    type: 'approve_permission',
                    permissionId: target.id,
                    sessionId: target.sessionId,
                },
                spokenReply: explicitConfirm
                    ? (en ? `Approved ${target.toolName}.` : `已批准 ${target.toolName}。`)
                    : (en ? `Ready to approve ${target.toolName}. Please confirm.` : `待确认批准 ${target.toolName}，请点确认或说确认批准。`),
                requiresConfirm: !explicitConfirm,
                confidence: 0.96,
            };
        }
        return {
            matched: true,
            highConfidence: true,
            action: {
                type: 'noop',
                reason: en ? 'Multiple pending approvals; please pick one on screen.' : '当前有多条待审批请求，请在界面指定后再批准。',
            },
            spokenReply: en ? 'There are multiple pending approvals. Please select one on screen.' : '当前有多条待审批请求，请在页面确认。',
            requiresConfirm: false,
            confidence: 0.92,
        };
    }

    const rejectMatch = REJECT_RE.exec(text);
    if (rejectMatch && pending.length > 0) {
        if (pending.length === 1) {
            const target = pending[0];
            const reason = rejectMatch[1]?.trim();
            return {
                matched: true,
                highConfidence: true,
                action: {
                    type: 'reject_permission',
                    permissionId: target.id,
                    sessionId: target.sessionId,
                    ...(reason ? { reason: reason.slice(0, 300) } : {}),
                },
                spokenReply: en ? `Rejected ${target.toolName}.` : `已拒绝 ${target.toolName}。`,
                requiresConfirm: false,
                confidence: 0.95,
            };
        }
        return {
            matched: true,
            highConfidence: true,
            action: {
                type: 'noop',
                reason: en ? 'Multiple pending approvals; please pick one on screen.' : '当前有多条待审批请求，请在界面指定拒绝项。',
            },
            spokenReply: en ? 'Multiple pending approvals found. Please choose on screen.' : '有多条待审批，请在界面选择拒绝。',
            requiresConfirm: false,
            confidence: 0.9,
        };
    }

    // 4. Built-in workspace routes
    if (/^(?:打开|进入|去|看|切到|open|go to)\s*(?:高管|yulor\s*)?(?:决策台|阅览室|周报|战报|executive desk|reading room)[！!。.,，\s]*$/i.test(text)) {
        return {
            matched: true,
            highConfidence: true,
            action: { type: 'open_route', route: 'reading_room' },
            spokenReply: en ? 'Opening Executive Desk.' : '正在打开决策台。',
            requiresConfirm: false,
            confidence: 0.97,
        };
    }
    if (/^(?:打开|进入|去|看|切到|open|go to)\s*(?:资源中心|资料库|resource center|resources)[！!。.,，\s]*$/i.test(text)) {
        return {
            matched: true,
            highConfidence: true,
            action: { type: 'open_route', route: 'resources' },
            spokenReply: en ? 'Opening Resource Center.' : '正在打开资源中心。',
            requiresConfirm: false,
            confidence: 0.97,
        };
    }
    if (/^(?:打开|进入|去|看|切到|open|go to)\s*(?:消息盒|收件箱|通知中心|inbox)[！!。.,，\s]*$/i.test(text)) {
        return {
            matched: true,
            highConfidence: true,
            action: { type: 'open_route', route: 'inbox' },
            spokenReply: en ? 'Opening Inbox.' : '正在打开消息盒。',
            requiresConfirm: false,
            confidence: 0.97,
        };
    }
    if (/^(?:新建会话|开个新会话|开新会话|新建对话|new session|new chat)[！!。.,，\s]*$/i.test(text)) {
        return {
            matched: true,
            highConfidence: true,
            action: { type: 'open_route', route: 'new_session' },
            spokenReply: en ? 'Starting a new session.' : '正在新建会话。',
            requiresConfirm: false,
            confidence: 0.97,
        };
    }

    // 5. Dispatch digital specialist by name
    const specMatch = DISPATCH_SPEC_RE.exec(text);
    const specialists = ctx.specialists ?? [];
    if (specMatch?.[1] && specMatch?.[2] && specialists.length > 0) {
        const spokenName = specMatch[1].trim();
        const taskPrompt = specMatch[2].trim();
        let bestSpec: { id: string; name: string; score: number } | null = null;
        for (const sp of specialists) {
            const score = similarityScore(spokenName, sp.name);
            if (score >= 0.55 && (!bestSpec || score > bestSpec.score)) {
                bestSpec = { id: sp.id, name: sp.name, score };
            }
        }
        if (bestSpec && taskPrompt) {
            return {
                matched: true,
                highConfidence: true,
                action: {
                    type: 'dispatch_specialist',
                    specialistId: bestSpec.id,
                    specialistName: bestSpec.name,
                    prompt: taskPrompt,
                },
                spokenReply: en ? `Handing this to ${bestSpec.name}.` : `已交给${bestSpec.name}处理。`,
                requiresConfirm: false,
                confidence: Math.min(0.95, bestSpec.score),
            };
        }
    }

    // 6. Switch session by title fuzzy match
    const switchMatch = SWITCH_SESSION_RE.exec(text);
    const recent = ctx.recentSessions ?? [];
    if (switchMatch?.[1] && recent.length > 0) {
        const query = switchMatch[1].trim();
        let bestSess: { id: string; title: string; score: number } | null = null;
        for (const sess of recent) {
            const score = similarityScore(query, sess.title);
            if (score >= 0.48 && (!bestSess || score > bestSess.score)) {
                bestSess = { id: sess.id, title: sess.title, score };
            }
        }
        if (bestSess) {
            return {
                matched: true,
                highConfidence: true,
                action: {
                    type: 'switch_session',
                    sessionId: bestSess.id,
                    sessionTitle: bestSess.title,
                },
                spokenReply: en ? `Switching to ${cleanSpoken(bestSess.title, 40)}.` : `已切换到「${cleanSpoken(bestSess.title, 28)}」。`,
                requiresConfirm: false,
                confidence: Math.min(0.94, bestSess.score),
            };
        }
    }

    // 7. Implicit barge-in when active session is currently generating
    if (ctx.activeSessionId && ctx.activeSessionBusy) {
        return {
            matched: false,
            highConfidence: false,
            action: { type: 'interrupt_and_steer', text },
            spokenReply: en ? 'Steering the current run with your update.' : '已切入当前任务并发送补充指令。',
            requiresConfirm: false,
            confidence: 0.72,
        };
    }

    // 8. Reading Room quick-ask default
    if (ctx.inReadingRoom && !ctx.activeSessionId) {
        return {
            matched: false,
            highConfidence: false,
            action: { type: 'reading_room_ask', question: text },
            spokenReply: en ? 'Asking Executive Desk.' : '正在为你查询决策台。',
            requiresConfirm: false,
            confidence: 0.78,
        };
    }

    // 9. Seamless send to active session
    return {
        matched: false,
        highConfidence: false,
        action: {
            type: 'send_to_session',
            text,
            ...(ctx.activeSessionId ? { sessionId: ctx.activeSessionId } : {}),
        },
        spokenReply: en ? 'Sent to session.' : '已发送指令。',
        requiresConfirm: false,
        confidence: 0.75,
    };
}

export function resolveOpenAiChatCompletionsUrl(baseUrl: string): string {
    const clean = baseUrl.replace(/\/+$/, '');
    if (/\/chat\/completions$/i.test(clean)) return clean;
    if (/\/v1$/i.test(clean)) return `${clean}/chat/completions`;
    return `${clean}/v1/chat/completions`;
}

export function resolveOpenAiTtsUrl(baseUrl: string): string {
    const clean = baseUrl.replace(/\/+$/, '');
    if (/\/audio\/speech$/i.test(clean)) return clean;
    if (/\/v1$/i.test(clean)) return `${clean}/audio/speech`;
    return `${clean}/v1/audio/speech`;
}

/**
 * Validates that any IDs emitted by an external Director LLM actually exist in the caller's live context
 * so the model can never hallucinate or cross-reference an unauthorized session/permission/specialist ID.
 */
function groundDirectorAction(action: VoiceCommandAction, ctx: VoiceCommandContext): VoiceCommandAction | null {
    if (action.type === 'switch_session') {
        const hit = (ctx.recentSessions ?? []).find((s) => s.id === action.sessionId);
        return hit ? { type: 'switch_session', sessionId: hit.id, sessionTitle: hit.title } : null;
    }
    if (action.type === 'dispatch_specialist') {
        const hit = (ctx.specialists ?? []).find((s) => s.id === action.specialistId);
        return hit ? { type: 'dispatch_specialist', specialistId: hit.id, specialistName: hit.name, prompt: action.prompt } : null;
    }
    if (action.type === 'approve_permission' || action.type === 'reject_permission') {
        const pending = ctx.pendingPermissions ?? [];
        // Enforce the exact same single-pending-approval safety gate as the deterministic fast path.
        if (pending.length !== 1) return null;
        const only = pending[0];
        if (only.id !== action.permissionId || only.sessionId !== action.sessionId) return null;
        return action;
    }
    if (action.type === 'abort_turn' || action.type === 'interrupt_and_steer') {
        return ctx.activeSessionId ? action : null;
    }
    if (action.type === 'send_to_session') {
        if (action.sessionId) {
            const allowedIds = new Set<string>();
            if (ctx.activeSessionId) allowedIds.add(ctx.activeSessionId);
            for (const s of ctx.recentSessions ?? []) allowedIds.add(s.id);
            if (!allowedIds.has(action.sessionId)) return null;
        }
        return action;
    }
    return action;
}

async function readBoundedResponseText(res: Response, signal: AbortSignal, maxBytes: number): Promise<string> {
    if (res.body && typeof res.body.getReader === 'function') {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        const onAbort = () => { reader.cancel().catch(() => undefined); };
        signal.addEventListener('abort', onAbort, { once: true });
        try {
            while (true) {
                if (signal.aborted) throw new Error('director_timeout');
                const { done, value } = await reader.read();
                if (done) break;
                if (value) {
                    total += value.byteLength;
                    if (total > maxBytes) {
                        await reader.cancel().catch(() => undefined);
                        throw new Error('director_response_too_large');
                    }
                    chunks.push(value);
                }
            }
        } finally {
            signal.removeEventListener('abort', onAbort);
            reader.releaseLock();
        }
        return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8');
    }
    const text = await res.text();
    if (Buffer.byteLength(text, 'utf8') > maxBytes) {
        throw new Error('director_response_too_large');
    }
    return text;
}

export interface VoiceDirectorLlmConfig {
    baseUrl: string;
    model: string;
    apiKey?: string;
    timeoutMs?: number;
}

export async function routeVoiceCommand(
    req: VoiceCommandRequest,
    directorCfg: VoiceDirectorLlmConfig | null,
    fetchImpl?: typeof fetch,
    dnsLookup?: VoiceDnsLookup,
): Promise<VoiceCommandResponse> {
    const fast = parseVoiceCommandFastPath(req);
    // High-confidence deterministic hits return instantly (<2ms) with zero LLM latency.
    if (fast.highConfidence || !directorCfg?.baseUrl?.trim() || !directorCfg?.model?.trim()) {
        return {
            ok: true,
            source: 'fast_path',
            action: fast.action,
            spokenReply: cleanSpoken(fast.spokenReply, 140),
            requiresConfirm: fast.requiresConfirm,
            confidence: fast.confidence,
        };
    }

    // Optional intranet Director LLM fallback with DNS-pinned transport + shared timeout budget
    const endpoint = resolveOpenAiChatCompletionsUrl(directorCfg.baseUrl);
    const timeoutMs = Math.max(2_000, Math.min(15_000, directorCfg.timeoutMs ?? 8_000));
    const deadlineMs = Date.now() + timeoutMs;
    const systemPrompt = [
        'You are a low-latency Voice Command Director for an AI workspace.',
        'Classify the user transcript into ONE JSON action strictly using ONLY IDs present in context.',
        'Allowed action types:',
        '- {"type":"abort_turn"}',
        '- {"type":"interrupt_and_steer","text":"..."}',
        '- {"type":"switch_session","sessionId":"<id from recentSessions>"}',
        '- {"type":"open_route","route":"reading_room|resources|inbox|new_session"}',
        '- {"type":"dispatch_specialist","specialistId":"<id from specialists>","specialistName":"<name>","prompt":"..."}',
        '- {"type":"reading_room_ask","question":"..."}',
        '- {"type":"send_to_session","text":"..."}',
        'Never emit approve_permission unless the user clearly says approve/allow and pendingPermissions has exactly 1 item; always set requiresConfirm=true for approve_permission.',
        'Return strict JSON only: {"action":{...},"spokenReply":"short <=25 words confirmation","requiresConfirm":false,"confidence":0.9}',
    ].join('\n');
    const bodyPayload = JSON.stringify({
        model: directorCfg.model,
        temperature: 0.1,
        max_tokens: 256,
        chat_template_kwargs: { enable_thinking: false },
        messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: JSON.stringify({ transcript: req.transcript, locale: req.locale, context: req.context }) },
        ],
    });
    const reqHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        ...(directorCfg.apiKey ? { Authorization: `Bearer ${directorCfg.apiKey}` } : {}),
    };

    try {
        let rawBodyText: string;
        if (fetchImpl) {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), Math.max(1, deadlineMs - Date.now()));
            try {
                await assertSafeResolvedVoiceHost(endpoint, dnsLookup, Math.max(1, deadlineMs - Date.now()));
                const res = await fetchImpl(endpoint, {
                    method: 'POST',
                    headers: reqHeaders,
                    body: bodyPayload,
                    signal: controller.signal,
                    redirect: 'error',
                });
                if (!res.ok) {
                    throw new AccessError(502, 'director_upstream_error', `Director status ${res.status}`);
                }
                rawBodyText = await readBoundedResponseText(res, controller.signal, MAX_DIRECTOR_RESPONSE_BYTES);
            } finally {
                clearTimeout(timer);
            }
        } else {
            const pinned = await executePinnedVoicePost(endpoint, {
                headers: reqHeaders,
                body: Buffer.from(bodyPayload, 'utf8'),
                timeoutMs,
                maxResponseBytes: MAX_DIRECTOR_RESPONSE_BYTES,
                dnsLookup,
                timeoutCode: 'director_timeout',
                unreachableCode: 'director_unreachable',
                tooLargeCode: 'director_response_too_large',
            });
            if (pinned.status < 200 || pinned.status >= 300) {
                throw new AccessError(502, 'director_upstream_error', `Director status ${pinned.status}`);
            }
            rawBodyText = pinned.body.toString('utf8');
        }
        const json: any = JSON.parse(rawBodyText);
        let content = String(json?.choices?.[0]?.message?.content ?? '').replace(/<think>[\s\S]*?<\/think>/g, '').trim();
        const fenced = /```(?:json)?\s*([\s\S]*?)```/.exec(content);
        if (fenced?.[1]) content = fenced[1].trim();
        const start = content.indexOf('{');
        const end = content.lastIndexOf('}');
        if (start === -1 || end <= start) {
            throw new Error('non-json director output');
        }
        const parsed = JSON.parse(content.slice(start, end + 1));
        const actionCheck = VoiceCommandActionSchema.safeParse(parsed?.action);
        if (!actionCheck.success) {
            throw new Error('invalid director action');
        }
        const grounded = groundDirectorAction(actionCheck.data, req.context);
        if (!grounded) {
            throw new Error('ungrounded director ID');
        }
        const requiresConfirm = grounded.type === 'approve_permission' ? true : Boolean(parsed?.requiresConfirm);
        const spokenReply = cleanSpoken(
            typeof parsed?.spokenReply === 'string' && parsed.spokenReply.trim() ? parsed.spokenReply : fast.spokenReply,
            140,
        );
        const confidence = typeof parsed?.confidence === 'number' && Number.isFinite(parsed.confidence)
            ? Math.max(0, Math.min(1, parsed.confidence))
            : 0.85;
        return {
            ok: true,
            source: 'director_llm',
            action: grounded,
            spokenReply,
            requiresConfirm,
            confidence,
        };
    } catch {
        // Always fail gracefully back to deterministic fast-path so voice steering never stalls.
        return {
            ok: true,
            source: 'fast_path',
            action: fast.action,
            spokenReply: cleanSpoken(fast.spokenReply, 140),
            requiresConfirm: fast.requiresConfirm,
            confidence: fast.confidence,
        };
    }
}
