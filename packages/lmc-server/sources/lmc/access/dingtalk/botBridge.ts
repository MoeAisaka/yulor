/**
 * DingTalk robot bridge: turns one inbound robot message into one agent turn on the sender's own
 * Yulor account and streams the answer back.
 *
 * Four rules are enforced here, on the server, before any agent sees a message:
 *   1. Sender: in single chat, a bound, enabled, approved member of the configured organisation, still
 *      employed and holding the company robot permission. In an allowlisted group of the company robot,
 *      any current employee of the organisation, bound to a Yulor account or not.
 *   2. Group: a group chat is served only when groups are allowed and that group is allowlisted. The
 *      company robot keeps one shared session per group, hosted on an admin account, always sandboxed
 *      as a group session and routed by the robot's own defaults; usage is attributed to each speaker.
 *   3. Load: one turn per user (per group for shared sessions) at a time, a per-user cooldown, a
 *      per-group rate window and a global cap.
 *   4. Source: every message carries where it came from, and the model is chosen inside the
 *      member's own interactive policy.
 *
 * Everything that touches the database, the cluster or DingTalk is injected (`DingtalkBotBackend`,
 * `fetch`, the stream factory), so the whole flow is tested offline.
 */

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { SessionObserverEvent } from '@/app/events/eventRouter';
import { assertModelSelectionAllowed, type EffectiveMemberPolicy } from '../memberPolicies';
import { AccessError, type AccountRole } from '../policy';
import { sanitizeDingtalkDisplayName, type FetchLike, type MemberLookup } from './client';
import { BOT_ENGINES, type DingtalkBotEngine, type DingtalkRuntime } from './config';
import { createBotReplySession, replyViaSessionWebhook, type BotReplyTimers } from './botReply';
import { describeBotMediaFailures, downloadBotInboundMedia, extractBotInboundMedia, type BotInboundMedia, type BotMediaFile } from './botMedia';
import type { DingtalkBlockedGroupEntry, DingtalkBotControl, DingtalkBotStatus } from './routes';
import { markBotTurnAttributionEnded, setActiveBotTurnAttribution } from './botTurnAttribution';
import type { AccountDepartmentInfo } from './departments';
import { DINGTALK_USER_ID_RE } from './service';
import { createDingtalkStreamClient, type DingtalkStreamClient, type DingtalkStreamStatus } from './streamClient';

export const BOT_SENT_FROM_DM = 'dingtalk-dm';
export const BOT_SENT_FROM_GROUP = 'dingtalk-group';
export const BOT_MEMBER_RECHECK_MS = 30 * 60_000;
export const BOT_GROUP_REJECTION_COOLDOWN_MS = 5 * 60_000;
export const BOT_BLOCKED_GROUPS_MAX = 20;
/** A turn that shows no sign of life for this long is closed. A group turn never runs longer than this. */
export const BOT_TURN_TIMEOUT_MS = 5 * 60_000;
/** Single chat: a turn that keeps thinking, writing or calling tools may run up to this long. */
export const BOT_DM_HARD_TIMEOUT_MS = 15 * 60_000;
/** The watchdog is pushed back at most this often, however fast the agent streams. */
const WATCHDOG_REARM_MIN_MS = 1_000;
export const BOT_FLUSH_GRACE_MS = 1_200;
export const BOT_MAX_INBOUND_CHARS = 8_000;
export const BOT_PERMISSION_NOTICE_COOLDOWN_MS = 5 * 60_000;
export const BOT_GROUP_BUSY_TEXT = '本群上一条消息还在处理中，请稍后再试。';
export const BOT_GROUP_NOT_EMPLOYEE_TEXT = '仅限本企业当前在职同事使用群机器人。';
export const BOT_GROUP_UNVERIFIED_TEXT = '暂时无法确认你的企业成员身份，请稍后再试。';
export const BOT_GROUP_HOST_UNAVAILABLE_TEXT = '群机器人暂时不可用，请联系管理员。';
/** Live directory answers for employees without a bound account are reused for this long. */
export const BOT_EMPLOYEE_CACHE_TTL_MS = 15 * 60_000;
export const BOT_EMPLOYEE_CACHE_MAX = 500;
export const BOT_COMPANY_ACCESS_DENIED_TEXT = '你的账号尚未开通公司钉钉机器人权限，请联系管理员在「成员与权限」中为你开启。';
export const BOT_PERSONAL_ACCESS_DENIED_TEXT = '你的账号尚未开通个人钉钉机器人权限，请联系管理员在「成员与权限」中为你开启。';
export const BOT_PERSONAL_NOT_OWNER_TEXT = '这是一位成员的个人专属机器人，仅限绑定者本人使用。';
export const BOT_PERSONAL_GROUP_BLOCKED_TEXT = '这个群还没有开通这个个人机器人，请联系管理员在 Yulor 后台将本群加入该机器人的群白名单。';
export const BOT_GROUP_MEDIA_TEXT = '群聊中暂不接收图片和文件，请在与机器人的单聊中发送。';
export const BOT_DM_ONLY_COMMAND_TEXT = '这个命令只能在与机器人的单聊中使用。';
/** What the agent is told when a single-chat message is attachments only. */
export const BOT_MEDIA_ONLY_TEXT = '请查看我发送的附件。';
const NOTICE_INTERVAL_MS = 30_000;
const CONVERSATION_ID_RE = /^[A-Za-z0-9_+=/.-]{4,128}$/;
const MAX_TRACKED_KEYS = 5_000;

/** Keeps a turn from ending on a transition sentence after tools ran. */
export const BOT_COMPLETION_GUARD = '若调用了工具或子代理，完成后务必输出一句清晰的中文结果回复，切勿停留在过渡句或空回复。';
/** Per-turn framing. It tells the agent where this one message came from and how to answer there. */
export const BOT_DM_PREFIX = '[Yulor 消息来源：钉钉单聊 · 离开电脑后的远程续办通道]\n仅本条消息来自钉钉单聊：用户此刻不在电脑前，打不开 Yulor 网页端，也看不到本机文件。请把这件事端到端做完——需要的工具调用、命令、文件修改与验证都执行到位，不要停在计划、过渡句或等待确认上；随后在本次回复里完整交付：先给结论，再把关键结果、数据与必要步骤直接写全，排版适合手机阅读，不要让用户回网页端查看。产出文件时调用 publish_file，并把返回的下载链接写进回复。若后续消息不带此来源标记，说明用户已切回 Yulor 工作台。' + BOT_COMPLETION_GUARD + '\n---\n';
/** Single chat starts at this effort; a group session stays at `low`. */
export const BOT_DM_DEFAULT_EFFORT = 'medium';
export const BOT_DM_EFFORTS = ['low', 'medium', 'high'] as const;
/**
 * Sent once, on the same session, when a turn ran tools and then ended without a word after the
 * last one. It asks for the answer only; it never starts new work.
 */
export const BOT_CONTINUATION_NUDGE = '[Yulor 系统续办提示]\n上一轮的工具调用已经结束，但没有输出任何文字结论。请不要重复已完成的操作，直接基于已有结果用中文给出完整的最终回复：结论、关键结果，以及产出文件的下载链接（如有）。';
export const BOT_CONTINUATION_NUDGE_DISPLAY = '（系统自动追问：请给出最终结论）';
export const BOT_SILENT_TURN_NOTE = '（工具已执行完毕，但这一轮没有生成文字结论；系统已自动追问一次，仍未收到回复。请回复「继续」重试，或稍后到 Yulor 网页端查看完整过程。）';
/**
 * Group framing. Everything personal stays off limits; the one memory source a group turn may read
 * is the shared company knowledge space the runtime bundle names in `groupSafeSharedMemorySpace`.
 */
export const BOT_GROUP_PREFIX = '[Yulor 消息来源：钉钉群聊 · 企业公开群通道]\n仅本条消息来自企业钉钉群聊：请先给结论、简洁得体、响应快、高情商且专业；当前回复将直接发送到企业群聊，严禁读取或提及任何个人私有记忆、本机文件或敏感配置。若本会话挂载了 nowledge-mem，可以检索公司共享的只读知识空间（shared-all）来回答公司公共问题，但只限该共享空间：不得查询或引用任何个人空间，也不得新增或改动任何记忆；除此之外仅基于本条提问与公司公共只读能力作答。' + BOT_COMPLETION_GUARD + '\n---\n';

/** Fast, well-mannered models tried in order when the admin has not fixed one. */
export const BOT_PREFERRED_MODELS: Record<DingtalkBotEngine, readonly string[]> = {
    agy: ['gemini-4-neon', 'gemini-4-carbon'],
    claude: ['claude-sonnet-5-5', 'claude-fable-5-2', 'claude-haiku-5-5'],
    codex: ['gpt-6-luna'],
};
const EFFORT_FALLBACK = ['low', 'medium', 'high'] as const;

// ---------------------------------------------------------------------------------------------
// Inbound message
// ---------------------------------------------------------------------------------------------

export type BotInbound = {
    senderStaffId: string;
    senderNick: string | null;
    senderCorpId: string;
    isGroup: boolean;
    conversationId: string;
    conversationTitle: string | null;
    sessionWebhook: unknown;
    robotCode: string | null;
    /** null: nothing readable (unsupported type or empty). */
    text: string | null;
    unsupported: boolean;
    /** Pictures and files of the message. Only ever downloaded for single chat. */
    media: BotInboundMedia[];
    mediaTruncated: boolean;
};

const asString = (value: unknown, max: number): string | null =>
    typeof value === 'string' && value.length > 0 && value.length <= max ? value : null;

/**
 * Plain text of a robot message: `text.content`, the text runs of a rich-text message, or what
 * DingTalk recognised in a voice message. Pictures and files are read by `extractBotInboundMedia`.
 */
export function extractBotInboundText(payload: Record<string, unknown>): { text: string | null; unsupported: boolean } {
    const msgtype = typeof payload.msgtype === 'string' ? payload.msgtype : '';
    if (msgtype === 'text') {
        const content = (payload.text as { content?: unknown } | null | undefined)?.content;
        const text = typeof content === 'string' ? content.trim() : '';
        return { text: text || null, unsupported: false };
    }
    if (msgtype === 'richText') {
        const runs = (payload.content as { richText?: unknown } | null | undefined)?.richText;
        if (!Array.isArray(runs)) return { text: null, unsupported: false };
        const text = runs
            .map((run) => (run && typeof run === 'object' && typeof (run as { text?: unknown }).text === 'string' ? (run as { text: string }).text : ''))
            .join('')
            .trim();
        return { text: text || null, unsupported: false };
    }
    if (msgtype === 'audio') {
        const recognition = (payload.content as { recognition?: unknown } | null | undefined)?.recognition;
        const text = typeof recognition === 'string' ? recognition.trim() : '';
        return { text: text || null, unsupported: false };
    }
    return { text: null, unsupported: true };
}

/** Structural validation only. Returns null for anything that cannot be a member's message. */
export function parseBotInbound(payload: Record<string, unknown>): BotInbound | null {
    const senderStaffId = asString(payload.senderStaffId, 128);
    if (!senderStaffId || !DINGTALK_USER_ID_RE.test(senderStaffId)) return null;
    const senderCorpId = asString(payload.senderCorpId, 64);
    if (!senderCorpId) return null;
    // The robot never answers itself or another robot.
    if (payload.isBot === true || payload.senderType === 'robot') return null;
    if (typeof payload.senderId === 'string' && payload.senderId && payload.senderId === payload.chatbotUserId) return null;
    const conversationType = payload.conversationType === '2' || payload.conversationType === 2 ? '2'
        : payload.conversationType === '1' || payload.conversationType === 1 ? '1' : null;
    if (!conversationType) return null;
    const conversationId = asString(payload.conversationId, 128);
    if (!conversationId || !CONVERSATION_ID_RE.test(conversationId)) return null;
    const { text, unsupported } = extractBotInboundText(payload);
    const { media, truncated } = extractBotInboundMedia(payload);
    return {
        senderStaffId,
        senderNick: sanitizeDingtalkDisplayName(payload.senderNick),
        senderCorpId,
        isGroup: conversationType === '2',
        conversationId,
        conversationTitle: sanitizeDingtalkDisplayName(payload.conversationTitle),
        sessionWebhook: payload.sessionWebhook,
        robotCode: asString(payload.robotCode, 128),
        text,
        unsupported,
        media,
        mediaTruncated: truncated,
    };
}

// ---------------------------------------------------------------------------------------------
// Source framing and model routing
// ---------------------------------------------------------------------------------------------

export type BotRouting = { engine: DingtalkBotEngine; model: string | null; effort: string | null; fastMode: boolean };

/**
 * Single chat runs unattended: nobody is at a screen to approve a tool call, so the member's own
 * session takes the engine's autonomous mode. Never used for a group session.
 */
export function botAutonomousPermissionMode(engine: DingtalkBotEngine): 'yolo' | 'bypassPermissions' {
    return engine === 'claude' ? 'bypassPermissions' : 'yolo';
}

/** Permission mode of a robot session: autonomous in single chat, nothing at all in a group. */
export function botPermissionMode(isGroup: boolean, engine: DingtalkBotEngine): 'yolo' | 'bypassPermissions' | undefined {
    return isGroup ? undefined : botAutonomousPermissionMode(engine);
}

/** The encrypted user record of one robot turn. `displayText` is exactly what the person typed. */
export function buildBotUserRecord(input: {
    isGroup: boolean;
    text: string;
    routing: BotRouting;
    localKey: string;
    speakerName?: string | null;
    /** Shown instead of `text` in the transcript (internal messages). */
    displayText?: string;
    /** Appended for the agent only: which attachments came with this message. */
    attachmentNote?: string;
}) {
    // A shared group session hears several people: every message says who is speaking.
    const speaker = input.isGroup ? botSpeakerTag(input.speakerName) : '';
    const permissionMode = botPermissionMode(input.isGroup, input.routing.engine);
    return {
        role: 'user' as const,
        localKey: input.localKey,
        content: { type: 'text' as const, text: (input.isGroup ? BOT_GROUP_PREFIX : BOT_DM_PREFIX) + speaker + input.text + (input.attachmentNote ? `\n\n${input.attachmentNote}` : '') },
        meta: {
            sentFrom: input.isGroup ? BOT_SENT_FROM_GROUP : BOT_SENT_FROM_DM,
            displayText: input.displayText ?? speaker + input.text,
            ...(permissionMode ? { permissionMode } : {}),
            ...(input.routing.model ? { model: input.routing.model } : {}),
            ...(input.routing.effort ? { effort: input.routing.effort } : {}),
            ...(input.routing.fastMode ? { fastMode: true } : {}),
        },
    };
}

/** `/sessions` and `/effort ...`: commands that exist in single chat only. */
export function isDmOnlyCommand(command: string): boolean {
    return command === '/sessions' || command === '/effort' || /^\/effort\s/.test(command);
}

/** `[群成员：name] ` with anything that could fake another tag or a new line removed; empty without a usable name. */
export function botSpeakerTag(name: string | null | undefined): string {
    const clean = (sanitizeDingtalkDisplayName(name) ?? '').replace(/[\[\]【】［］：:]/g, ' ').replace(/\s+/g, ' ').trim();
    return clean ? `[群成员：${clean}] ` : '';
}

/**
 * Routing of a unified group session. Nobody in the group chooses anything: it is always the
 * robot's configured default engine / model / effort, falling back to the fast preferred model of
 * the first engine the cluster can run. Fast Mode stays off. Null when no engine is available.
 */
export function selectGroupBotRouting(input: {
    availableEngines: readonly DingtalkBotEngine[];
    defaultEngine: DingtalkBotEngine | null;
    defaultModel: string | null;
    defaultEffort: string | null;
}): BotRouting | null {
    const engine = Array.from(new Set<DingtalkBotEngine>([...(input.defaultEngine ? [input.defaultEngine] : []), ...BOT_ENGINES]))
        .find((candidate) => input.availableEngines.includes(candidate));
    if (!engine) return null;
    const model = input.defaultModel && engine === input.defaultEngine ? input.defaultModel : (BOT_PREFERRED_MODELS[engine][0] ?? null);
    const effort = (EFFORT_FALLBACK as readonly string[]).includes(input.defaultEffort ?? '') ? input.defaultEffort : 'low';
    return { engine, model, effort, fastMode: false };
}

/**
 * Picks engine, model and effort for a robot turn, never outside what the member may choose
 * interactively (model allowlist, worker-only engines and models, per-model effort levels,
 * Fast Mode). Returns null when the member may not use any engine here.
 */
export function selectBotRouting(input: {
    role: AccountRole;
    policy: EffectiveMemberPolicy;
    /** Engines the member may start on the compute cluster. */
    allowedEngines: readonly DingtalkBotEngine[];
    defaultEngine: DingtalkBotEngine | null;
    defaultModel: string | null;
    defaultEffort: string | null;
    /**
     * Single chat. It starts at `medium` (the admin's default counts only when it asks for more),
     * and `effort` is what the member chose with `/effort`, tried first.
     */
    dm?: { effort?: string | null };
}): BotRouting | null {
    const mp = input.policy.modelPolicy;
    const isAdmin = input.role === 'admin';
    const permitted = (engine: DingtalkBotEngine, model: string | null, effort: string | null): boolean => {
        try {
            assertModelSelectionAllowed({ role: input.role, policy: input.policy, engine, modelMode: model, effortLevel: effort, fastMode: null, sessionRole: 'interactive' });
            return true;
        } catch {
            return false;
        }
    };
    const base = input.dm
        ? (input.defaultEffort === 'high' ? 'high' : BOT_DM_DEFAULT_EFFORT)
        : (input.defaultEffort ?? 'low');
    const chosen = input.dm?.effort && (BOT_DM_EFFORTS as readonly string[]).includes(input.dm.effort) ? [input.dm.effort] : [];
    const efforts = Array.from(new Set<string | null>([...chosen, base, ...EFFORT_FALLBACK, null]));
    const engines = Array.from(new Set<DingtalkBotEngine>([...(input.defaultEngine ? [input.defaultEngine] : []), ...BOT_ENGINES]))
        .filter((engine) => input.allowedEngines.includes(engine) && (isAdmin || !mp.workerOnlyEngines.includes(engine)));
    for (const engine of engines) {
        const models = Array.from(new Set<string | null>([
            // The admin's fixed model belongs to the admin's default engine only.
            ...(input.defaultModel && input.defaultEngine !== null && engine === input.defaultEngine ? [input.defaultModel] : []),
            ...BOT_PREFERRED_MODELS[engine],
            ...(mp.allowedModels[engine] ?? []),
            null,
        ]));
        for (const model of models) {
            const effort = efforts.find((candidate) => permitted(engine, model, candidate));
            if (effort === undefined) continue;
            return { engine, model, effort, fastMode: isAdmin || mp.allowFastMode !== false };
        }
    }
    return null;
}

// ---------------------------------------------------------------------------------------------
// Reading the agent's answer
// ---------------------------------------------------------------------------------------------

export type AgentTurnSignal = { texts: string[]; toolHints: string[]; done: boolean };
/** `toolCalls`: tool calls started in this message. `textAfterTool`: visible text follows the last of them. */
export type AgentTurnProgress = AgentTurnSignal & { toolCalls: number; textAfterTool: boolean };

const record = (value: unknown): Record<string, unknown> | null =>
    value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;

/**
 * Visible assistant text, tool hints and the end-of-turn marker from one decrypted message, across
 * the envelopes the engines write: `output` (Claude), `acp`, `codex`, `event` and the session protocol.
 * Thinking, sub-agent output and everything a user wrote are ignored.
 */
export function extractAgentTurnSignal(decrypted: unknown): AgentTurnSignal {
    const { texts, toolHints, done } = extractAgentTurnProgress(decrypted);
    return { texts, toolHints, done };
}

/** `extractAgentTurnSignal` plus what the silent-ending guard needs: tool calls, and whether text came after them. */
export function extractAgentTurnProgress(decrypted: unknown): AgentTurnProgress {
    const out: AgentTurnProgress = { texts: [], toolHints: [], done: false, toolCalls: 0, textAfterTool: false };
    const message = record(decrypted);
    if (!message) return out;
    const content = record(message.content);
    if (!content) return out;
    const pushText = (value: unknown) => {
        if (typeof value !== 'string' || !value.trim()) return;
        out.texts.push(value.trim());
        if (out.toolCalls > 0) out.textAfterTool = true;
    };
    /** A tool call counts whether or not its name is fit to show. */
    const pushHint = (value: unknown) => {
        out.toolCalls += 1;
        out.textAfterTool = false;
        const name = sanitizeDingtalkDisplayName(value);
        if (name) out.toolHints.push(name);
    };
    const readEnvelope = (envelope: Record<string, unknown> | null) => {
        const ev = record(envelope?.ev);
        if (!envelope || !ev || envelope.role !== 'agent' || envelope.subagent) return;
        if (ev.t === 'text' && ev.thinking !== true) pushText(ev.text);
        else if (ev.t === 'tool-call-start') pushHint(ev.title || ev.name);
        else if (ev.t === 'turn-end') out.done = true;
    };

    if (message.role === 'session') {
        readEnvelope(content.type === 'session' ? record(content.data) : content);
        return out;
    }
    if (message.role !== 'agent') return out;
    const data = record(content.data);
    if (content.type === 'session') {
        readEnvelope(data);
    } else if (content.type === 'event') {
        if (data?.type === 'ready') out.done = true;
    } else if (content.type === 'output' && data) {
        if (data.isSidechain === true || data.isMeta === true || data.isCompactSummary === true) return out;
        if (data.type === 'assistant') {
            const blocks = record(data.message)?.content;
            if (Array.isArray(blocks)) {
                for (const block of blocks) {
                    const item = record(block);
                    if (item?.type === 'text') pushText(item.text);
                    else if (item?.type === 'tool_use') pushHint(item.name);
                }
            }
        }
    } else if ((content.type === 'acp' || content.type === 'codex') && data) {
        if (data.type === 'message') pushText(data.message);
        else if (data.type === 'tool-call') pushHint(data.name);
    }
    return out;
}

// ---------------------------------------------------------------------------------------------
// Session memory (which Yulor session continues which chat)
// ---------------------------------------------------------------------------------------------

export type BotSessionEntry = { sessionId: string; engine: DingtalkBotEngine; updatedAt: number };

export const dmSessionKey = (accountId: string) => `dm:${accountId}`;
/** Per-speaker group key: personal robots only (their owner is the only speaker). */
export const groupSessionKey = (conversationId: string, accountId: string) => `group:${conversationId}:${accountId}`;
/** Company robot: one shared session per allowlisted group. */
export const unifiedGroupSessionKey = (conversationId: string) => `group:${conversationId}`;

/** `DATA_DIR/lmc-dingtalk-bot-sessions.json`, mode 0600, replaced atomically. Holds ids only. */
export function createBotSessionStore(filePath: string = join(process.env.DATA_DIR || './data', 'lmc-dingtalk-bot-sessions.json')) {
    let cache: Record<string, BotSessionEntry> | null = null;
    const load = (): Record<string, BotSessionEntry> => {
        if (cache) return cache;
        const sessions: Record<string, BotSessionEntry> = {};
        try {
            if (existsSync(filePath)) {
                const parsed = record(JSON.parse(readFileSync(filePath, 'utf8')));
                for (const [key, value] of Object.entries(record(parsed?.sessions) ?? {})) {
                    const entry = record(value);
                    if (!entry || typeof entry.sessionId !== 'string' || !/^[\w-]{1,191}$/.test(entry.sessionId)) continue;
                    if (!BOT_ENGINES.includes(entry.engine as DingtalkBotEngine)) continue;
                    sessions[key] = { sessionId: entry.sessionId, engine: entry.engine as DingtalkBotEngine, updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0 };
                }
            }
        } catch {
            // An unreadable file only costs chat continuity: every chat starts a fresh session.
        }
        return (cache = sessions);
    };
    const save = (sessions: Record<string, BotSessionEntry>) => {
        const keys = Object.keys(sessions);
        if (keys.length > MAX_TRACKED_KEYS) {
            keys.sort((a, b) => sessions[a].updatedAt - sessions[b].updatedAt);
            for (const key of keys.slice(0, keys.length - MAX_TRACKED_KEYS)) delete sessions[key];
        }
        mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
        const tmp = `${filePath}.${randomUUID()}.tmp`;
        try {
            writeFileSync(tmp, JSON.stringify({ schemaVersion: 1, sessions }, null, 2), { mode: 0o600, flag: 'wx' });
            renameSync(tmp, filePath);
            cache = sessions;
        } finally {
            if (existsSync(tmp)) {
                try { unlinkSync(tmp); } catch { /* best effort */ }
            }
        }
    };
    return {
        get: (key: string): BotSessionEntry | null => load()[key] ?? null,
        set(key: string, entry: BotSessionEntry): void {
            save({ ...load(), [key]: entry });
        },
        delete(key: string): boolean {
            const sessions = { ...load() };
            if (!(key in sessions)) return false;
            delete sessions[key];
            save(sessions);
            return true;
        },
    };
}
export type BotSessionStore = ReturnType<typeof createBotSessionStore>;

// ---------------------------------------------------------------------------------------------
// Bridge
// ---------------------------------------------------------------------------------------------

export type BotSender = {
    accountId: string;
    role: AccountRole;
    enabled: boolean;
    approvalPending: boolean;
    unionId: string;
    offboardedAt: Date | null;
    lastCheckedAt: Date | null;
};

export type BotEmployeeLookup =
    | { kind: 'active'; name: string | null; department: AccountDepartmentInfo | null }
    | { kind: 'gone' }
    | { kind: 'unknown' };

/** Who spoke in a unified group turn; `accountId` is null for an employee without a bound account. */
export type BotGroupSpeaker = { accountId: string | null; staffId: string; name: string | null; department: AccountDepartmentInfo | null };

/** The account a personal robot belongs to, with the DingTalk identity bound to it. */
export type BotOwner = BotSender & { corpId: string; userId: string };

/** Everything the bridge needs from the rest of the server. Production: botBackend.ts. */
export interface DingtalkBotBackend {
    /**
     * Company robot, unified group sessions: the admin account that hosts them and the engines the
     * group's compute pool can run right now. Null when there is no enabled admin.
     */
    resolveGroupHost?(): Promise<{ accountId: string; availableEngines: DingtalkBotEngine[] } | null>;
    /** Live directory answer for an employee without a bound account, with their department when active. */
    lookupEmployee?(staffId: string): Promise<BotEmployeeLookup>;
    /** Effective department of a bound account (override first, then the synced one). */
    resolveDepartment?(accountId: string): Promise<AccountDepartmentInfo | null>;
    /** Personal robots only: the owning account and its DingTalk binding, or null when it has none. */
    findOwner?(accountId: string): Promise<BotOwner | null>;
    /** Binding looked up by organisation + staff id, joined with its account. */
    findSender(corpId: string, userId: string): Promise<BotSender | null>;
    memberStatus(userId: string, unionId: string): Promise<MemberLookup>;
    touchChecked(accountId: string, at: Date): Promise<void>;
    /** Disable the account of someone who left the organisation (admins are never touched). */
    suspendForOffboarding(accountId: string): Promise<void>;
    resolveAccess(accountId: string, role: AccountRole): Promise<{ allowedEngines: DingtalkBotEngine[]; policy: EffectiveMemberPolicy }>;
    /** True when the stored session still belongs to the account, runs this engine and can take a message. */
    isSessionUsable(accountId: string, sessionId: string, engine: DingtalkBotEngine): Promise<boolean>;
    createSession(input: {
        accountId: string;
        role: AccountRole;
        routing: BotRouting;
        title: string;
        botContext: { mode: 'dm' | 'group'; conversationId: string };
        /** Unified group session: scheduled on the shared pool, not on the host's own. */
        sharedGroup?: true;
        /** Single chat only: the engine's autonomous mode. Never set for a group session. */
        permissionMode?: 'yolo' | 'bypassPermissions';
    }): Promise<{ sessionId: string }>;
    /**
     * Single chat only: encrypts each file with the session's blob key, stores it as a session
     * attachment and announces it with an encrypted `file` event. Called before `postUserMessage`.
     */
    postAttachments?(input: { accountId: string; sessionId: string; files: BotMediaFile[] }): Promise<{ count: number }>;
    /** The account's own most recent sessions, running or ended, newest first. */
    listRecentSessions?(accountId: string, limit: number): Promise<BotRecentSession[]>;
    /** Encrypts, runs message governance, then stores and announces the message. Throws AccessError when refused. */
    postUserMessage(input: {
        accountId: string;
        sessionId: string;
        record: ReturnType<typeof buildBotUserRecord>;
        /** Unified group session: the typed text passes the strict prompt review whatever the host account's own level is. */
        strictReview?: { text: string; engine: DingtalkBotEngine };
    }): Promise<{ seq: number }>;
    /** Decrypts this session's messages for the length of one turn. */
    openSessionReader(accountId: string, sessionId: string): Promise<{ decrypt: (ciphertext: string) => unknown; close: () => void }>;
    subscribe(sessionId: string, listener: (event: SessionObserverEvent) => void): () => void;
    getAppToken(): Promise<string>;
}

export type BotRecentSession = { sessionId: string; title: string | null; active: boolean; updatedAt: number };

type TurnOutcome = 'done' | 'idle' | 'timeout' | 'stopped';

export function createDingtalkBotBridge(deps: {
    runtime: () => DingtalkRuntime;
    backend: DingtalkBotBackend;
    fetch: FetchLike;
    /** Public origin of this server, for the "continue on the web" link. */
    origin: string;
    sessions?: BotSessionStore;
    createStream?: typeof createDingtalkStreamClient;
    timers?: BotReplyTimers;
    now?: () => number;
    log?: (message: string) => void;
    turnTimeoutMs?: number;
    /** Upper bound of a single-chat turn that keeps showing activity. */
    dmHardTimeoutMs?: number;
    flushGraceMs?: number;
    /**
     * Personal robot of one account (v2.10.50). Only that account's own bound DingTalk user is
     * served, in single chat and in groups alike, and every turn runs as that account. Absent:
     * the company shared robot.
     */
    personal?: { ownerAccountId: string };
    /** Keeps this robot's chat -> session memory apart from other robots sharing the store. */
    sessionKeyPrefix?: string;
    /** A chat idle for longer starts a fresh session. Null / absent: no limit. */
    sessionTtlMs?: () => number | null;
}): DingtalkBotControl & {
    handleMessage: (payload: Record<string, unknown>) => Promise<void>;
    stop: () => void;
    activeTurns: () => number;
} {
    const now = deps.now ?? Date.now;
    const log = deps.log ?? (() => {});
    const timers: BotReplyTimers = deps.timers ?? {
        setTimeout: (fn, ms) => {
            const handle = setTimeout(fn, ms);
            handle.unref?.();
            return handle;
        },
        clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
    };
    const sessions = deps.sessions ?? createBotSessionStore();
    const createStream = deps.createStream ?? createDingtalkStreamClient;
    const turnTimeoutMs = deps.turnTimeoutMs ?? BOT_TURN_TIMEOUT_MS;
    const dmHardTimeoutMs = deps.dmHardTimeoutMs ?? BOT_DM_HARD_TIMEOUT_MS;
    const flushGraceMs = deps.flushGraceMs ?? BOT_FLUSH_GRACE_MS;
    const origin = deps.origin.replace(/\/+$/, '');
    const personal = deps.personal ?? null;
    const sessionKeyOf = (inbound: BotInbound, accountId: string): string =>
        (deps.sessionKeyPrefix ?? '') + (inbound.isGroup ? groupSessionKey(inbound.conversationId, accountId) : dmSessionKey(accountId));

    let stream: DingtalkStreamClient | null = null;
    let streamKey: string | null = null;
    let streamStatus: DingtalkStreamStatus = { state: 'stopped', connectedAt: null, lastHeartbeatAt: null, lastMessageAt: null, lastError: null };
    const activeUsers = new Set<string>();
    /** Unified group turns in flight, by conversation: one at a time per group. */
    const activeGroups = new Set<string>();
    const employees = new Map<string, { at: number; name: string | null; department: AccountDepartmentInfo | null }>();
    const lastTurnAt = new Map<string, number>();
    const groupWindows = new Map<string, number[]>();
    const noticeAt = new Map<string, number>();
    const blockedGroups = new Map<string, { title: string | null; lastSeenAt: number; lastSenderName: string | null; hitCount: number }>();
    const aborts = new Set<() => void>();
    /** `/effort` choices, by single-chat session key. Kept for the life of the process. */
    const effortChoices = new Map<string, string>();

    const trim = <T>(map: Map<string, T>) => {
        if (map.size <= MAX_TRACKED_KEYS) return;
        for (const key of map.keys()) {
            map.delete(key);
            if (map.size <= MAX_TRACKED_KEYS) break;
        }
    };
    /** True at most once per `intervalMs` for `key`: bounds how often the robot repeats a notice. */
    const once = (key: string, intervalMs: number): boolean => {
        const at = now();
        const previous = noticeAt.get(key);
        if (previous !== undefined && at - previous < intervalMs) return false;
        noticeAt.delete(key);
        noticeAt.set(key, at);
        trim(noticeAt);
        return true;
    };
    const say = async (inbound: BotInbound, text: string): Promise<void> => {
        await replyViaSessionWebhook({ fetch: deps.fetch }, {
            sessionWebhook: inbound.sessionWebhook,
            title: 'Yulor',
            text,
            isGroup: inbound.isGroup,
            senderStaffId: inbound.senderStaffId,
        }).catch(() => false);
    };
    const notice = async (inbound: BotInbound, key: string, text: string, intervalMs = NOTICE_INTERVAL_MS): Promise<void> => {
        if (once(key, intervalMs)) await say(inbound, text);
    };

    function recordBlockedGroup(inbound: BotInbound): void {
        const previous = blockedGroups.get(inbound.conversationId);
        blockedGroups.delete(inbound.conversationId);
        blockedGroups.set(inbound.conversationId, {
            title: inbound.conversationTitle ?? previous?.title ?? null,
            lastSeenAt: now(),
            lastSenderName: inbound.senderNick ?? previous?.lastSenderName ?? null,
            hitCount: (previous?.hitCount ?? 0) + 1,
        });
        while (blockedGroups.size > BOT_BLOCKED_GROUPS_MAX) {
            const oldest = blockedGroups.keys().next().value;
            if (oldest === undefined) break;
            blockedGroups.delete(oldest);
        }
    }

    /** Rule 1. Returns the sender, or null after answering (or silently dropping) the message. */
    async function authenticate(inbound: BotInbound, corpId: string): Promise<BotSender | null> {
        const sender = await deps.backend.findSender(corpId, inbound.senderStaffId);
        if (!sender) {
            await notice(inbound, `unbound:${inbound.senderStaffId}`, '你的钉钉账号还没有绑定 Yulor 账号，请先在 Yulor 网页端完成钉钉绑定后再试。', BOT_GROUP_REJECTION_COOLDOWN_MS);
            return null;
        }
        return verifySender(inbound, sender);
    }

    /**
     * Personal robot: the message must come from the owning account's own bound DingTalk user
     * (same staff id, same organisation, and the configured organisation when one is set).
     * Anyone else gets one polite notice per cooldown and nothing more: no session, no turn.
     */
    async function authenticateOwner(inbound: BotInbound, ownerAccountId: string, configuredCorpId: string): Promise<BotSender | null> {
        const owner = deps.backend.findOwner ? await deps.backend.findOwner(ownerAccountId) : null;
        const isOwner = owner !== null
            && inbound.senderStaffId === owner.userId
            && inbound.senderCorpId === owner.corpId
            && (!configuredCorpId || inbound.senderCorpId === configuredCorpId);
        if (!owner || !isOwner) {
            await notice(inbound, `not-owner:${inbound.senderCorpId}:${inbound.senderStaffId}`, BOT_PERSONAL_NOT_OWNER_TEXT, BOT_GROUP_REJECTION_COOLDOWN_MS);
            return null;
        }
        return verifySender(inbound, owner);
    }

    /** Account state and live membership of an identified sender. */
    async function verifySender(inbound: BotInbound, sender: BotSender): Promise<BotSender | null> {
        const unavailable = async () => {
            await notice(inbound, `unavailable:${sender.accountId}`, '你的 Yulor 账号当前不可用，请联系管理员。', BOT_GROUP_REJECTION_COOLDOWN_MS);
            return null;
        };
        if (!sender.enabled || sender.offboardedAt) return unavailable();
        if (sender.role !== 'admin' && sender.approvalPending) return unavailable();
        // Admins are never tied to the membership check, exactly as at sign-in.
        if (sender.role !== 'admin' && (!sender.lastCheckedAt || now() - sender.lastCheckedAt.getTime() > BOT_MEMBER_RECHECK_MS)) {
            const live = await deps.backend.memberStatus(inbound.senderStaffId, sender.unionId).catch((): MemberLookup => ({ kind: 'unknown' }));
            if (live.kind === 'gone') {
                await deps.backend.suspendForOffboarding(sender.accountId).catch(() => {});
                return unavailable();
            }
            if (live.kind !== 'active') {
                await notice(inbound, `unverified:${sender.accountId}`, '暂时无法确认你的企业成员身份，请稍后再试。');
                return null;
            }
            await deps.backend.touchChecked(sender.accountId, new Date(now())).catch(() => {});
        }
        return sender;
    }

    function agentText(texts: string[]): string {
        return texts.join('\n\n');
    }

    type BotAccess = Awaited<ReturnType<DingtalkBotBackend['resolveAccess']>>;

    function routeFor(inbound: BotInbound, sender: BotSender, runtime: DingtalkRuntime, access: BotAccess, effort?: string | null): BotRouting | null {
        return selectBotRouting({
            role: sender.role,
            policy: access.policy,
            allowedEngines: access.allowedEngines,
            defaultEngine: runtime.botDefaultEngine,
            defaultModel: runtime.botDefaultModel,
            defaultEffort: runtime.botDefaultEffort,
            // A group chat of a personal robot keeps the group defaults.
            ...(inbound.isGroup ? {} : { dm: { effort: effort === undefined ? effortChoices.get(sessionKeyOf(inbound, sender.accountId)) ?? null : effort } }),
        });
    }

    async function runTurn(inbound: BotInbound, sender: BotSender, runtime: DingtalkRuntime, text: string, access: BotAccess): Promise<void> {
        const routing = routeFor(inbound, sender, runtime, access);
        if (!routing) {
            await say(inbound, '你的账号还没有可在这里使用的算力引擎，请联系管理员开通。');
            return;
        }
        await runRoutedTurn(inbound, { accountId: sender.accountId, role: sender.role }, runtime, text, routing, sessionKeyOf(inbound, sender.accountId), null);
    }

    /**
     * One turn of the company robot's shared group session. It runs on the host admin account,
     * always as a `botMode: 'group'` session, with the robot's own default routing: the speaker
     * decides nothing but the text, and the usage of the turn is attributed to the speaker.
     */
    async function runGroupTurn(inbound: BotInbound, speaker: BotGroupSpeaker, runtime: DingtalkRuntime, text: string): Promise<void> {
        const host = deps.backend.resolveGroupHost ? await deps.backend.resolveGroupHost() : null;
        if (!host) {
            await say(inbound, BOT_GROUP_HOST_UNAVAILABLE_TEXT);
            return;
        }
        const routing = selectGroupBotRouting({
            availableEngines: host.availableEngines,
            defaultEngine: runtime.botDefaultEngine,
            defaultModel: runtime.botDefaultModel,
            defaultEffort: runtime.botDefaultEffort,
        });
        if (!routing) {
            await say(inbound, '当前没有可用的算力引擎，请稍后再试或联系管理员。');
            return;
        }
        await runRoutedTurn(inbound, { accountId: host.accountId, role: 'admin' }, runtime, text, routing, unifiedGroupSessionKey(inbound.conversationId), speaker);
    }

    async function runRoutedTurn(
        inbound: BotInbound,
        sender: { accountId: string; role: AccountRole },
        runtime: DingtalkRuntime,
        text: string,
        routing: BotRouting,
        key: string,
        /** Set for a unified group turn: who is speaking. */
        speaker: BotGroupSpeaker | null,
    ): Promise<void> {
        // Autonomous in single chat only; a group session of any robot never gets it.
        const permissionMode = speaker ? undefined : botPermissionMode(inbound.isGroup, routing.engine);
        const ttlMs = deps.sessionTtlMs?.() ?? null;
        const remembered = sessions.get(key);
        const stored = remembered && (ttlMs === null || now() - remembered.updatedAt < ttlMs) ? remembered : null;
        let sessionId = stored && stored.engine === routing.engine && await deps.backend.isSessionUsable(sender.accountId, stored.sessionId, routing.engine).catch(() => false)
            ? stored.sessionId
            : null;
        if (!sessionId) {
            const created = await deps.backend.createSession({
                accountId: sender.accountId,
                role: sender.role,
                routing,
                title: ((personal ? '个人机器人 · ' : '') + (inbound.isGroup ? `钉钉群聊 · ${inbound.conversationTitle ?? '群聊'}` : '钉钉单聊')).slice(0, 80),
                botContext: { mode: inbound.isGroup ? 'group' : 'dm', conversationId: inbound.conversationId },
                ...(speaker ? { sharedGroup: true as const } : {}),
                ...(permissionMode ? { permissionMode } : {}),
            });
            sessionId = created.sessionId;
        }
        sessions.set(key, { sessionId, engine: routing.engine, updatedAt: now() });

        const reply = createBotReplySession({ fetch: deps.fetch, getAppToken: deps.backend.getAppToken, timers, now }, {
            sessionWebhook: inbound.sessionWebhook,
            title: 'Yulor',
            isGroup: inbound.isGroup,
            conversationId: inbound.conversationId,
            senderStaffId: inbound.senderStaffId,
            robotCode: inbound.robotCode ?? runtime.credentials?.appKey ?? '',
            cardTemplateId: runtime.botCardTemplateId,
            cardContentKey: runtime.botCardContentKey,
            // The shared group session belongs to the host account: speakers get no link into it.
            ...(speaker ? {} : { suffix: `[在 Yulor 中查看](${origin}/session/${sessionId})` }),
        });

        const texts: string[] = [];
        let toolHint: string | null = null;
        let sawAgent = false;
        let wasThinking = false;
        /** Silent-ending guard: a tool ran, and no visible text has followed the last one. */
        let sawTool = false;
        let textAfterTool = false;
        let postedSeq: number | null = null;
        const early: SessionObserverEvent[] = [];
        let settle: (outcome: TurnOutcome) => void = () => {};
        const nextOutcome = () => new Promise<TurnOutcome>((resolve) => { settle = resolve; });
        let finishedTurn = nextOutcome();
        // Watchdog. One timer: it closes a turn that shows no activity for `turnTimeoutMs`, and in
        // single chat each sign of life pushes it back, never past `dmHardTimeoutMs` from the start.
        const hardCapMs = inbound.isGroup ? turnTimeoutMs : Math.max(turnTimeoutMs, dmHardTimeoutMs);
        const turnStartedAt = now();
        let watchdog: unknown = null;
        let watchdogArmedAt = turnStartedAt;
        const armWatchdog = (force = false) => {
            const at = now();
            if (!force && (hardCapMs <= turnTimeoutMs || at - watchdogArmedAt < WATCHDOG_REARM_MIN_MS)) return;
            if (watchdog !== null) timers.clearTimeout(watchdog);
            watchdogArmedAt = at;
            watchdog = timers.setTimeout(() => settle('timeout'), Math.max(0, Math.min(turnTimeoutMs, turnStartedAt + hardCapMs - at)));
        };
        let graceTimer: unknown = null;
        const cancelGrace = () => {
            if (graceTimer !== null) timers.clearTimeout(graceTimer);
            graceTimer = null;
        };
        const armGrace = () => {
            cancelGrace();
            // With nothing from the agent yet, a short pause is more likely a slow start than the end.
            graceTimer = timers.setTimeout(() => { graceTimer = null; settle('idle'); }, sawAgent ? flushGraceMs : flushGraceMs * 10);
        };
        let reader: { decrypt: (ciphertext: string) => unknown; close: () => void } | null = null;
        const onEvent = (event: SessionObserverEvent) => {
            if (postedSeq === null) {
                if (early.length < 500) early.push(event);
                return;
            }
            if (event.type === 'activity') {
                if (event.thinking) {
                    wasThinking = true;
                    armWatchdog();
                    cancelGrace();
                } else if (wasThinking || sawAgent) {
                    // The engine stopped working: give trailing messages a moment, then answer.
                    armGrace();
                }
                return;
            }
            const seq = event.message.seq;
            const ciphertext = event.message.content?.c;
            if (typeof seq !== 'number' || seq <= postedSeq || typeof ciphertext !== 'string' || !reader) return;
            let signal: AgentTurnProgress;
            try {
                signal = extractAgentTurnProgress(reader.decrypt(ciphertext));
            } catch {
                return;
            }
            if (signal.texts.length === 0 && signal.toolCalls === 0 && !signal.done) return;
            sawAgent = true;
            armWatchdog();
            if (signal.toolCalls > 0) {
                sawTool = true;
                textAfterTool = signal.textAfterTool;
            } else if (signal.texts.length > 0) {
                textAfterTool = true;
            }
            if (graceTimer !== null) armGrace();
            if (signal.texts.length > 0) {
                texts.push(...signal.texts);
                toolHint = null;
            }
            if (signal.toolHints.length > 0) toolHint = signal.toolHints[signal.toolHints.length - 1];
            if (signal.done) {
                settle('done');
                return;
            }
            reply.update(agentText(texts) + (toolHint ? `${texts.length ? '\n\n' : ''}> 正在处理：${toolHint}` : ''));
        };

        // Listen first, then post: nothing the agent writes can slip through the gap.
        const unsubscribe = deps.backend.subscribe(sessionId, onEvent);
        const abort = () => settle('stopped');
        aborts.add(abort);
        armWatchdog(true);
        let replyOpen = false;
        try {
            reader = await deps.backend.openSessionReader(sender.accountId, sessionId);
            // Single chat only: pictures and files go into the session before the text that refers to them.
            const media = inbound.isGroup || speaker ? [] : inbound.media;
            let mediaNote = '';
            let attachmentNote = '';
            if (media.length > 0) {
                const downloaded = await downloadBotInboundMedia(
                    { fetch: deps.fetch, getAppToken: deps.backend.getAppToken },
                    { media, robotCode: inbound.robotCode ?? runtime.credentials?.appKey ?? '' },
                );
                mediaNote = describeBotMediaFailures(downloaded.failures, inbound.mediaTruncated);
                if (downloaded.files.length > 0) {
                    if (!deps.backend.postAttachments) throw new AccessError(503, 'attachments_unavailable', '当前暂时无法接收附件，请稍后再试。');
                    await deps.backend.postAttachments({ accountId: sender.accountId, sessionId, files: downloaded.files });
                    attachmentNote = `[随本条消息上传了 ${downloaded.files.length} 个附件：${downloaded.files.map((file) => file.name).join('、')}]`;
                } else if (!text) {
                    throw new AccessError(422, 'attachments_unavailable', `附件没有接收成功${mediaNote ? `：${mediaNote}` : ''}。`);
                }
            }
            const turnText = text || BOT_MEDIA_ONLY_TEXT;
            // Usage reported from here on belongs to the speaker, not to the host account.
            if (speaker) {
                setActiveBotTurnAttribution(sessionId, {
                    speakerAccountId: speaker.accountId,
                    speakerStaffId: speaker.staffId,
                    speakerName: speaker.name,
                    department: speaker.department,
                });
            }
            // Governance runs inside: a refused message is never stored, and no card is opened for it.
            const posted = await deps.backend.postUserMessage({
                accountId: sender.accountId,
                sessionId,
                record: buildBotUserRecord({
                    isGroup: inbound.isGroup,
                    text: turnText,
                    routing,
                    localKey: randomUUID(),
                    ...(speaker ? { speakerName: speaker.name } : {}),
                    ...(attachmentNote ? { attachmentNote } : {}),
                }),
                ...(speaker ? { strictReview: { text: turnText, engine: routing.engine } } : {}),
            });
            replyOpen = true;
            await reply.start('正在思考…');
            postedSeq = posted.seq;
            for (const event of early.splice(0)) onEvent(event);
            let outcome = await finishedTurn;
            if (outcome === 'stopped') return;
            let body = agentText(texts);
            let silentNote = '';
            // Tools ran and the turn ended without a word after the last one: keep the card open and
            // ask once, on the same session, for the answer. Never more than once per turn.
            if ((outcome === 'done' || outcome === 'idle') && sawTool && !textAfterTool) {
                const answeredFrom = texts.length;
                const firstTurnSeq = postedSeq;
                cancelGrace();
                sawAgent = false;
                wasThinking = false;
                toolHint = null;
                finishedTurn = nextOutcome();
                // Buffer until the nudge has a sequence number: what is left of the first turn is dropped.
                postedSeq = null;
                reply.update(`${body ? `${body}\n\n` : ''}> 正在整理最终回复…`);
                let nudgeSeq: number | null = null;
                try {
                    nudgeSeq = (await deps.backend.postUserMessage({
                        accountId: sender.accountId,
                        sessionId,
                        record: buildBotUserRecord({ isGroup: inbound.isGroup, text: BOT_CONTINUATION_NUDGE, routing, localKey: randomUUID(), displayText: BOT_CONTINUATION_NUDGE_DISPLAY }),
                    })).seq;
                } catch {
                    nudgeSeq = null;
                }
                if (nudgeSeq === null) {
                    postedSeq = firstTurnSeq;
                    early.length = 0;
                } else {
                    postedSeq = nudgeSeq;
                    armWatchdog(true);
                    for (const event of early.splice(0)) onEvent(event);
                    outcome = await finishedTurn;
                    if (outcome === 'stopped') return;
                }
                const answer = agentText(texts.slice(answeredFrom));
                if (answer) body = answer;
                else silentNote = BOT_SILENT_TURN_NOTE;
            }
            const finalText = (outcome === 'timeout'
                ? `${body ? `${body}\n\n` : ''}（这一轮还在处理中，完整进展请到 Yulor 网页端查看。）`
                : silentNote
                    ? `${body ? `${body}\n\n` : ''}${silentNote}`
                    : body || '（这一轮没有可显示的文字回复，详情请到 Yulor 网页端查看。）')
                + (mediaNote ? `\n\n> 附件提示：${mediaNote}。` : '');
            const channel = await reply.finish(finalText);
            if (!channel) log('DingTalk robot reply could not be delivered');
        } catch (error) {
            if (!replyOpen) throw error;
            // The card (if any) is already on screen: close it with the outcome instead of leaving it spinning.
            log('DingTalk robot turn failed');
            await reply.finish(error instanceof AccessError ? error.message : '处理这条消息时出了点问题，请稍后重试。', { isError: true });
        } finally {
            if (watchdog !== null) timers.clearTimeout(watchdog);
            cancelGrace();
            aborts.delete(abort);
            unsubscribe();
            reader?.close();
            if (speaker) markBotTurnAttributionEnded(sessionId);
        }
    }

    function helpText(isGroup: boolean): string {
        return [
            '**Yulor 机器人**',
            '- 直接发送文字即可提问，回复会同步保存在你的 Yulor 会话中。',
            '- `/new` 开启新的会话上下文',
            ...(isGroup ? [] : [
                '- 单聊中可直接发送图片和文件，机器人会把任务做完并在这里完整回复。',
                '- `/status` 查看当前会话',
                '- `/sessions` 查看最近的会话',
                '- `/effort low|medium|high|reset` 调整思考深度',
            ]),
            '- `/help` 查看本说明',
        ].join('\n');
    }

    const sessionTitle = (title: string | null): string =>
        (title ?? '').replace(/[\[\]()<>`*_~|\\\r\n]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40) || '未命名会话';
    const shortTime = (at: number): string => new Date(at).toISOString().slice(5, 16).replace('T', ' ');

    /** Single chat only (the caller guarantees it): `/effort [low|medium|high|reset]`. */
    async function handleEffortCommand(inbound: BotInbound, sender: BotSender, runtime: DingtalkRuntime, access: BotAccess, argument: string): Promise<void> {
        const key = sessionKeyOf(inbound, sender.accountId);
        if (!argument) {
            const current = routeFor(inbound, sender, runtime, access);
            await say(inbound, `当前思考深度：${current?.effort ?? '默认'}${effortChoices.has(key) ? '' : '（默认）'}\n\n发送 \`/effort low|medium|high\` 调整，\`/effort reset\` 恢复默认。`);
            return;
        }
        if (argument === 'reset') {
            effortChoices.delete(key);
            await say(inbound, `已恢复默认思考深度：${routeFor(inbound, sender, runtime, access)?.effort ?? '默认'}。`);
            return;
        }
        if (!(BOT_DM_EFFORTS as readonly string[]).includes(argument)) {
            await say(inbound, '用法：`/effort low|medium|high|reset`');
            return;
        }
        // Judged against the engine and model this chat would use, by the same rule as the web app.
        const base = routeFor(inbound, sender, runtime, access, null);
        if (!base) {
            await say(inbound, '你的账号还没有可在这里使用的算力引擎，请联系管理员开通。');
            return;
        }
        try {
            assertModelSelectionAllowed({ role: sender.role, policy: access.policy, engine: base.engine, modelMode: base.model, effortLevel: argument, fastMode: null, sessionRole: 'interactive' });
        } catch {
            await say(inbound, `你的账号不能在当前模型上使用 ${argument} 思考深度，已保持原设置。`);
            return;
        }
        effortChoices.delete(key);
        effortChoices.set(key, argument);
        trim(effortChoices);
        await say(inbound, `思考深度已调整为 ${argument}，从下一条消息起生效。`);
    }

    /** Single chat only (the caller guarantees it): the sender's own recent sessions, running or ended. */
    async function handleSessionsCommand(inbound: BotInbound, sender: BotSender): Promise<void> {
        const recent = deps.backend.listRecentSessions
            ? await deps.backend.listRecentSessions(sender.accountId, 8).catch((): BotRecentSession[] | null => null)
            : null;
        if (!recent) {
            await say(inbound, '暂时无法读取会话列表，请稍后再试。');
            return;
        }
        if (recent.length === 0) {
            await say(inbound, '你还没有会话，直接发送消息即可开始。');
            return;
        }
        const current = sessions.get(sessionKeyOf(inbound, sender.accountId))?.sessionId ?? null;
        await say(inbound, [
            '**最近的会话**',
            ...recent.slice(0, 8).map((entry, index) => {
                if (!/^[\w-]{1,191}$/.test(entry.sessionId)) return `${index + 1}. ${sessionTitle(entry.title)}`;
                return `${index + 1}. [${sessionTitle(entry.title)}](${origin}/session/${entry.sessionId}) · ${entry.active ? '进行中' : '已结束'} · ${shortTime(entry.updatedAt)}${entry.sessionId === current ? ' · 当前单聊' : ''}`;
            }),
        ].join('\n'));
    }

    async function handleCommand(inbound: BotInbound, sender: BotSender, command: string): Promise<void> {
        const key = sessionKeyOf(inbound, sender.accountId);
        if (command === '/help') {
            await say(inbound, helpText(inbound.isGroup));
        } else if (command === '/new') {
            sessions.delete(key);
            await say(inbound, '已开启新的会话上下文，下一条消息将从头开始。');
        } else if (command === '/status') {
            const stored = sessions.get(key);
            await say(inbound, stored
                ? `当前会话：[在 Yulor 中查看](${origin}/session/${stored.sessionId})\n\n引擎：${stored.engine}`
                : '当前还没有进行中的会话，直接发送消息即可开始。');
        }
    }

    /**
     * Company robot, allowlisted group: any current employee of the organisation may speak, bound to
     * a Yulor account or not, and without the company robot permission (that one gates single chat).
     * A bound account must be enabled and not offboarded; everyone is checked against the live directory.
     */
    async function authenticateGroupSpeaker(inbound: BotInbound, corpId: string): Promise<BotGroupSpeaker | null> {
        const staffId = inbound.senderStaffId;
        const sender = await deps.backend.findSender(corpId, staffId);
        if (sender) {
            if (!sender.enabled || sender.offboardedAt) {
                await notice(inbound, `unavailable:${sender.accountId}`, '你的 Yulor 账号当前不可用，请联系管理员。', BOT_GROUP_REJECTION_COOLDOWN_MS);
                return null;
            }
            // Admins are never tied to the membership check; pending members are, like everyone else.
            if (sender.role !== 'admin' && (!sender.lastCheckedAt || now() - sender.lastCheckedAt.getTime() > BOT_MEMBER_RECHECK_MS)) {
                const live = await deps.backend.memberStatus(staffId, sender.unionId).catch((): MemberLookup => ({ kind: 'unknown' }));
                if (live.kind === 'gone') {
                    await deps.backend.suspendForOffboarding(sender.accountId).catch(() => {});
                    await notice(inbound, `not-employee:${staffId}`, BOT_GROUP_NOT_EMPLOYEE_TEXT, BOT_GROUP_REJECTION_COOLDOWN_MS);
                    return null;
                }
                if (live.kind !== 'active') {
                    await notice(inbound, `unverified:${sender.accountId}`, BOT_GROUP_UNVERIFIED_TEXT);
                    return null;
                }
                await deps.backend.touchChecked(sender.accountId, new Date(now())).catch(() => {});
            }
            const department = deps.backend.resolveDepartment
                ? await deps.backend.resolveDepartment(sender.accountId).catch(() => null)
                : null;
            return { accountId: sender.accountId, staffId, name: inbound.senderNick, department };
        }

        const cacheKey = `${corpId}:${staffId}`;
        const cached = employees.get(cacheKey);
        if (cached && now() - cached.at < BOT_EMPLOYEE_CACHE_TTL_MS) {
            return { accountId: null, staffId, name: inbound.senderNick ?? cached.name, department: cached.department };
        }
        employees.delete(cacheKey);
        // Without a directory answer nobody is let in: unknown is never treated as employed.
        const live: BotEmployeeLookup = deps.backend.lookupEmployee
            ? await deps.backend.lookupEmployee(staffId).catch((): BotEmployeeLookup => ({ kind: 'unknown' }))
            : { kind: 'unknown' };
        if (live.kind === 'gone') {
            await notice(inbound, `not-employee:${staffId}`, BOT_GROUP_NOT_EMPLOYEE_TEXT, BOT_GROUP_REJECTION_COOLDOWN_MS);
            return null;
        }
        if (live.kind !== 'active') {
            await notice(inbound, `unverified-staff:${staffId}`, BOT_GROUP_UNVERIFIED_TEXT);
            return null;
        }
        employees.set(cacheKey, { at: now(), name: live.name, department: live.department });
        while (employees.size > BOT_EMPLOYEE_CACHE_MAX) {
            const oldest = employees.keys().next().value;
            if (oldest === undefined) break;
            employees.delete(oldest);
        }
        return { accountId: null, staffId, name: inbound.senderNick ?? live.name, department: live.department };
    }

    /** Company robot in an allowlisted group: one shared session, one turn at a time. */
    async function handleUnifiedGroupMessage(inbound: BotInbound, runtime: DingtalkRuntime, corpId: string): Promise<void> {
        const speaker = await authenticateGroupSpeaker(inbound, corpId);
        if (!speaker) return;
        const who = `staff:${speaker.staffId}`;
        const groupId = inbound.conversationId;

        // A group never has its pictures or files fetched: say so once, and go on with the text, if any.
        if (inbound.media.length > 0) {
            await notice(inbound, `group-media:${who}`, BOT_GROUP_MEDIA_TEXT, BOT_GROUP_REJECTION_COOLDOWN_MS);
            if (!inbound.text) return;
        }
        if (inbound.unsupported || !inbound.text) {
            await notice(inbound, `unsupported:${who}`, inbound.unsupported ? '目前只支持文字消息。' : '没有收到文字内容，请直接发送你的问题。');
            return;
        }
        if (inbound.text.length > BOT_MAX_INBOUND_CHARS) {
            await notice(inbound, `too-long:${who}`, '这条消息太长了，请精简后再发，或到 Yulor 网页端继续。');
            return;
        }
        const command = inbound.text.toLowerCase();
        if (isDmOnlyCommand(command)) {
            await notice(inbound, `dm-only:${who}`, BOT_DM_ONLY_COMMAND_TEXT);
            return;
        }
        if (command === '/help' || command === '/new') {
            if (!once(`command:${who}`, 1_000)) return;
            if (command === '/help') {
                await say(inbound, helpText(true));
            } else if (activeGroups.has(groupId)) {
                await say(inbound, BOT_GROUP_BUSY_TEXT);
            } else {
                sessions.delete(unifiedGroupSessionKey(groupId));
                await say(inbound, '已开启新的会话上下文，下一条消息将从头开始。');
            }
            return;
        }

        // One turn per group, a cooldown per speaker, the group window and the global cap: checked and
        // taken together, synchronously, so two messages arriving at once can never both pass.
        if (activeGroups.has(groupId)) {
            await notice(inbound, `group-busy:${groupId}:${who}`, BOT_GROUP_BUSY_TEXT);
            return;
        }
        const at = now();
        const cooldownMs = runtime.botUserCooldownSec * 1_000;
        const previous = lastTurnAt.get(who);
        if (cooldownMs > 0 && previous !== undefined && at - previous < cooldownMs) {
            await notice(inbound, `cooldown:${who}`, '发送得有点快，请稍等几秒再试。');
            return;
        }
        const window = (groupWindows.get(groupId) ?? []).filter((stamp) => at - stamp < 60_000);
        if (window.length >= runtime.botGroupRateLimitPerMin) {
            groupWindows.set(groupId, window);
            await notice(inbound, `group-rate:${groupId}`, '本群提问有点密集，请稍后再试。', 60_000);
            return;
        }
        if (activeUsers.size + activeGroups.size >= runtime.botMaxConcurrent) {
            await notice(inbound, `capacity:${who}`, '当前使用的人较多，请稍后再试。');
            return;
        }
        activeGroups.add(groupId);
        lastTurnAt.delete(who);
        lastTurnAt.set(who, at);
        trim(lastTurnAt);
        window.push(at);
        groupWindows.delete(groupId);
        groupWindows.set(groupId, window);
        trim(groupWindows);
        try {
            await runGroupTurn(inbound, speaker, runtime, inbound.text);
        } catch (error) {
            await say(inbound, error instanceof AccessError ? error.message : '处理这条消息时出了点问题，请稍后重试。');
            if (!(error instanceof AccessError)) log('DingTalk robot turn failed');
        } finally {
            activeGroups.delete(groupId);
        }
    }

    async function handleMessage(payload: Record<string, unknown>): Promise<void> {
        const runtime = deps.runtime();
        if (!runtime.botActive || !runtime.credentials) return;
        const inbound = parseBotInbound(payload);
        if (!inbound) return;
        // Only our own organisation: both the sender and (when stated) the robot's tenant. A personal
        // robot without a configured organisation is bound by its owner's binding instead (below).
        const corpId = runtime.credentials.corpId;
        if (corpId || !personal) {
            if (inbound.senderCorpId !== corpId) return;
            if (typeof payload.chatbotCorpId === 'string' && payload.chatbotCorpId && payload.chatbotCorpId !== corpId) return;
        }

        // Rule 2 comes before any account lookup: a group that is not allowlisted learns nothing.
        if (inbound.isGroup && !(runtime.botAllowGroup && runtime.botAllowedGroups.includes(inbound.conversationId))) {
            recordBlockedGroup(inbound);
            await notice(
                inbound,
                `group-blocked:${inbound.conversationId}`,
                personal ? BOT_PERSONAL_GROUP_BLOCKED_TEXT : '这个群还没有开通 Yulor 机器人，请联系管理员在 Yulor 后台将本群加入白名单。',
                BOT_GROUP_REJECTION_COOLDOWN_MS,
            );
            return;
        }

        // The company robot keeps one shared session per allowlisted group, open to every current employee.
        if (!personal && inbound.isGroup) {
            await handleUnifiedGroupMessage(inbound, runtime, corpId);
            return;
        }

        const sender = personal
            ? await authenticateOwner(inbound, personal.ownerAccountId, corpId)
            : await authenticate(inbound, corpId);
        if (!sender) return;

        // Robot permission, read from the effective member policy: the company robot is on unless an
        // admin revoked it, a personal robot needs an explicit grant. Without it nothing is created
        // or dispatched, and the sender hears so at most once per cooldown.
        const access = await deps.backend.resolveAccess(sender.accountId, sender.role);
        const botAccess = access.policy.dingtalkBotAccess;
        const permitted = sender.role === 'admin' || (personal ? botAccess?.personalBot === true : botAccess?.companyBot === true);
        if (!permitted) {
            await notice(
                inbound,
                `no-bot-access:${sender.accountId}`,
                personal ? BOT_PERSONAL_ACCESS_DENIED_TEXT : BOT_COMPANY_ACCESS_DENIED_TEXT,
                BOT_PERMISSION_NOTICE_COOLDOWN_MS,
            );
            return;
        }

        // Pictures and files are taken in single chat only; a group of a personal robot is still a group.
        if (inbound.isGroup && inbound.media.length > 0) {
            await notice(inbound, `group-media:${sender.accountId}`, BOT_GROUP_MEDIA_TEXT, BOT_GROUP_REJECTION_COOLDOWN_MS);
            if (!inbound.text) return;
        }
        const hasMedia = !inbound.isGroup && inbound.media.length > 0;
        if (!hasMedia && (inbound.unsupported || !inbound.text)) {
            await notice(
                inbound,
                `unsupported:${sender.accountId}`,
                inbound.unsupported ? (inbound.isGroup ? '目前只支持文字消息。' : '目前只支持文字、语音转文字、图片和文件消息。') : '没有收到文字内容，请直接发送你的问题。',
            );
            return;
        }
        const text = inbound.text ?? '';
        if (text.length > BOT_MAX_INBOUND_CHARS) {
            await notice(inbound, `too-long:${sender.accountId}`, '这条消息太长了，请精简后再发，或到 Yulor 网页端继续。');
            return;
        }
        const command = text.toLowerCase();
        if (isDmOnlyCommand(command)) {
            if (inbound.isGroup) {
                await notice(inbound, `dm-only:${sender.accountId}`, BOT_DM_ONLY_COMMAND_TEXT);
            } else if (once(`command:${sender.accountId}`, 1_000)) {
                if (command === '/sessions') await handleSessionsCommand(inbound, sender);
                else await handleEffortCommand(inbound, sender, runtime, access, command.slice('/effort'.length).trim());
            }
            return;
        }
        if (command === '/help' || command === '/new' || (command === '/status' && !inbound.isGroup)) {
            if (once(`command:${sender.accountId}`, 1_000)) await handleCommand(inbound, sender, command);
            return;
        }

        // Rule 3: one turn per user, cooldown, per-group window, global cap. Checked and taken together,
        // synchronously, so two messages arriving at once can never both pass.
        // A personal robot serves one person in several chats: there the turn slot is per chat.
        const turnKey = personal ? `${inbound.isGroup ? 'group' : 'dm'}:${inbound.conversationId}` : sender.accountId;
        if (activeUsers.has(turnKey)) {
            await notice(inbound, `busy:${turnKey}`, '上一条消息还在处理中，请等它回复后再发。');
            return;
        }
        const at = now();
        const cooldownMs = runtime.botUserCooldownSec * 1_000;
        const previous = lastTurnAt.get(turnKey);
        if (cooldownMs > 0 && previous !== undefined && at - previous < cooldownMs) {
            await notice(inbound, `cooldown:${sender.accountId}`, '发送得有点快，请稍等几秒再试。');
            return;
        }
        let window: number[] | null = null;
        if (inbound.isGroup) {
            window = (groupWindows.get(inbound.conversationId) ?? []).filter((stamp) => at - stamp < 60_000);
            if (window.length >= runtime.botGroupRateLimitPerMin) {
                groupWindows.set(inbound.conversationId, window);
                await notice(inbound, `group-rate:${inbound.conversationId}`, '本群提问有点密集，请稍后再试。', 60_000);
                return;
            }
        }
        if (activeUsers.size + activeGroups.size >= runtime.botMaxConcurrent) {
            await notice(inbound, `capacity:${sender.accountId}`, '当前使用的人较多，请稍后再试。');
            return;
        }
        activeUsers.add(turnKey);
        lastTurnAt.delete(turnKey);
        lastTurnAt.set(turnKey, at);
        trim(lastTurnAt);
        if (window) {
            window.push(at);
            groupWindows.delete(inbound.conversationId);
            groupWindows.set(inbound.conversationId, window);
            trim(groupWindows);
        }
        try {
            await runTurn(inbound, sender, runtime, text, access);
        } catch (error) {
            // AccessError messages are written for end users; anything else stays internal.
            await say(inbound, error instanceof AccessError ? error.message : '处理这条消息时出了点问题，请稍后重试。');
            if (!(error instanceof AccessError)) log('DingTalk robot turn failed');
        } finally {
            activeUsers.delete(turnKey);
        }
    }

    const iso = (value: number | null): string | null => (value === null ? null : new Date(value).toISOString());

    function status(): DingtalkBotStatus {
        const runtime = deps.runtime();
        const live = stream ? stream.status() : streamStatus;
        const recentBlockedGroups: DingtalkBlockedGroupEntry[] = [...blockedGroups.entries()]
            .map(([conversationId, entry]) => ({
                conversationId,
                title: entry.title,
                lastSeenAt: new Date(entry.lastSeenAt).toISOString(),
                lastSenderName: entry.lastSenderName,
                hitCount: entry.hitCount,
            }))
            .reverse();
        return {
            enabled: runtime.botEnabled,
            active: runtime.botActive,
            state: stream ? live.state : 'stopped',
            connectedAt: stream ? iso(live.connectedAt) : null,
            lastHeartbeatAt: iso(live.lastHeartbeatAt),
            lastMessageAt: iso(live.lastMessageAt),
            lastError: live.lastError,
            activeTurns: activeUsers.size + activeGroups.size,
            maxConcurrent: runtime.botMaxConcurrent,
            recentBlockedGroups,
        };
    }

    function stopStream(): void {
        if (stream) {
            streamStatus = { ...stream.status(), state: 'stopped', connectedAt: null };
            stream.stop();
        }
        stream = null;
        streamKey = null;
    }

    function reconcile(): void {
        const runtime = deps.runtime();
        const credentials = runtime.botActive ? runtime.credentials : null;
        const key = credentials
            ? createHash('sha256').update(`${credentials.appKey}\u0000${credentials.appSecret}\u0000${credentials.corpId}`).digest('hex')
            : null;
        if (key === streamKey) return;
        stopStream();
        if (!credentials || !key) return;
        streamKey = key;
        stream = createStream({
            credentials: { clientId: credentials.appKey, clientSecret: credentials.appSecret },
            fetch: deps.fetch,
            onChatbotMessage: (payload) => handleMessage(payload),
            log,
        });
        stream.start();
    }

    return {
        status,
        reconcile,
        reconnect(): void {
            if (stream) stream.reconnect();
            else reconcile();
        },
        handleMessage,
        /** Closes the connection and releases every waiting turn; no timer survives. */
        stop(): void {
            stopStream();
            for (const abort of [...aborts]) abort();
        },
        activeTurns: () => activeUsers.size + activeGroups.size,
    };
}
