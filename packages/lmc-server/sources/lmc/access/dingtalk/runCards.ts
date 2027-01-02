import { createHash } from 'node:crypto';
import { activeRun, type RunActor, type RunControl, type RunView } from '../../specialists/dingtalkRuns';
import { SPECIALIST_RUN_ID_RE, type SpecialistRun } from '../../specialists/types';
import type { BotPanel } from './botBridge';
import type { BotReplyTimers } from './botReply';

export type RunTarget = {
    staffId: string; accountId: string | null; corpId: string; conversationId: string;
    isGroup: boolean; appKey: string; department?: string;
};
type Live = {
    target: RunTarget; last?: number; track?: string; timer?: unknown; busy?: Promise<void>;
    terminal?: boolean; paused?: 'disabled' | 'visibility'; retries?: number; markdownEnded?: boolean;
};
const retryDelays = [3000, 10_000, 30_000];
const key = (t: RunTarget) => JSON.stringify([t.appKey, t.corpId, t.isGroup, t.conversationId, t.department, t.staffId, t.accountId]);
function badge(r: RunView) {
    switch (r.status) {
        case 'queued': return { icon: '🔄', label: r.retryAt ? '排队重试中' : '排队中' };
        case 'running': return { icon: '🚀', label: '执行中' };
        case 'needs_approval': return { icon: '⏳', label: '等待审批' };
        case 'completed': return { icon: '✅', label: '已完成' };
        case 'failed': return r.partial ? { icon: '⚠️', label: '部分完成已抢救' } : { icon: '❌', label: '执行失败' };
        case 'cancelled': return { icon: '🛑', label: '已中止' };
    }
}

function timing(r: RunView, now: number) {
    const seconds = Math.max(0, Math.floor(((r.ended ?? now) - r.created) / 1000));
    const duration = (seconds >= 60 ? Math.floor(seconds / 60) + '分' : '') + seconds % 60 + '秒';
    const minutes = Math.floor((now - (r.ended ?? r.created)) / 60_000);
    const age = minutes < 1 ? '刚刚' : minutes < 60 ? minutes + '分钟前'
        : minutes < 1440 ? Math.floor(minutes / 60) + '小时前' : Math.floor(minutes / 1440) + '天前';
    return '用时 ' + duration + ' · ' + age;
}

const taskName = (r: RunView) => [r.name, r.title].filter(Boolean).join(' · ');
const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
function clip(text: string, limit: number) {
    if (text.length <= limit) return text;
    let result = '';
    for (const { segment } of graphemes.segment(text)) {
        if (result.length + segment.length >= limit) break;
        result += segment;
    }
    return result.trimEnd() + '…';
}

function boardLabel(r: RunView, number: number) {
    const name = clip(r.name, r.title ? 8 : 16);
    return clip(number + '. ' + name + (r.title ? ' · ' + r.title : ''), 20);
}

const engineNames = new Map([['agy', 'Antigravity'], ['codex', 'Codex'], ['claude', 'Claude']]);
function engineChange(path: string) {
    const engines = path.split('→').map(code => engineNames.get(code.trim()));
    return engines.every(Boolean) && new Set(engines).size > 1 ? '引擎 ' + engines.join(' → ') : '';
}

export function progressPanel(r: RunView, now: number): BotPanel {
    const button = (label: string, action: string) => ({ label, command: '/' + action + ' ' + r.id });
    const { icon, label } = badge(r);
    const details = [
        timing(r, now),
        r.status === 'running' && (r.children ?? 0) > 0 && '在途子节点 ' + r.children,
        engineChange(r.engine),
    ].filter(Boolean).join(' · ');
    const switchNote = /^(?:agy|claude|codex) 暂不可用，转至 (?:agy|claude|codex)$/;
    const updates = activeRun(r) ? [
        r.note && !switchNote.test(r.note) && '当前：' + r.note,
        ...r.milestones.filter(m => m !== r.note && !switchNote.test(m) && !r.stages?.includes(m)).map(m => '- ' + m),
    ] : [r.outcome && '结论：' + r.outcome];
    return {
        title: icon + ' ' + r.name + ' · ' + label,
        body: [
            r.title && '任务：' + r.title,
            details,
            r.stages?.slice(-3).map(stage => '✓ ' + stage).join('  ·  '),
            ...updates,
        ].filter(Boolean).join('\n\n'),
        buttons: activeRun(r) && r.canControl ? [button('刷新进度', 'run'), button('补充要求', 'run-steer'), button('中止任务', 'run-cancel')] : [],
        footer: r.status === 'failed' && r.canControl
            ? [button('基于已有进度续跑', 'run-resume'), button('重新执行', 'run-restart'), ...(r.canSwitch ? [button('换引擎重跑', 'run-switch')] : [])]
            : activeRun(r) ? [] : [{ label: '任务看板', command: '/runs' }],
    };
}

export function createRunCards(deps: {
    now: () => number; timers: BotReplyTimers;
    control: () => RunControl | undefined;
    actor: (t: RunTarget, retry: boolean) => Promise<RunActor>;
    paint: (t: RunTarget, panel: BotPanel, visible: () => boolean, track?: string, fallback?: boolean) => Promise<string | undefined>;
    groupOwner: (caller: RunTarget, owner: RunTarget) => Promise<RunTarget>;
    retire: (t: RunTarget, track: string, visible: () => boolean) => Promise<void>;
    hint: (t: RunTarget, text: string, visible?: () => boolean) => Promise<void>;
}) {
    const live = new Map<string, Live>();
    const pending = new Map<string, { id: string; until: number }>();
    const inflight = new Set<string>();
    const interval = 3000;
    function clear(state: Live) {
        if (state.timer !== undefined) deps.timers.clearTimeout(state.timer);
        state.timer = undefined;
    }
    async function refresh(id: string, state: Live, terminal: boolean, manual = false, retry = false): Promise<void> {
        while (state.busy) await state.busy;
        if (live.get(id) !== state || state.terminal || state.markdownEnded) return;
        // A pending (or exhausted) terminal write owns the retry budget, even if duplicate events arrive.
        if (manual) state.retries = undefined;
        if (state.retries && !retry) return;
        clear(state);
        const delay = (state.last ?? -Infinity) + interval - deps.now();
        if (!terminal && delay > 0) {
            state.timer = deps.timers.setTimeout(() => { void refresh(id, state, false, manual); }, delay);
            return;
        }
        state.busy = (async () => {
            const actor = await deps.actor(state.target, false);
            const ctrl = deps.control();
            const r = await ctrl?.view(actor, id);
            if (live.get(id) !== state || !ctrl) return;
            const neutral = !r && state.track ? ctrl.closure?.(actor, id) : null;
            if (!neutral && !r?.canControl) return;
            if (neutral && neutral === state.paused) return;
            state.paused = undefined;
            terminal = !r || !activeRun(r);
            // A template-less bot gets one initial Markdown card and, on failure, rescue actions.
            if (!state.track && state.last !== undefined && !manual && r?.status !== 'failed') return;
            const message = neutral === 'visibility' ? '专员可见范围已变更，任务状态请到网页查看'
                : neutral === 'disabled' ? '专员已停用，任务状态请到网页查看' : '任务已结束';
            const panel = r ? progressPanel(r, deps.now())
                : { title: message, body: message, buttons: [], footer: [] };
            const visible = () => live.get(id) === state && (neutral
                ? deps.control()?.closure?.(actor, id) === neutral : deps.control()?.canDisplay(actor, id) === true);
            const lastTry = state.retries === retryDelays.length;
            const written = await deps.paint(state.target, panel, visible, state.track,
                !neutral && (terminal ? lastTry && r?.status === 'failed' : manual));
            if (live.get(id) !== state) return;
            state.last = deps.now();
            if (written) {
                state.track = written;
                state.retries = undefined;
                state.paused = neutral === 'disabled' || neutral === 'visibility' ? neutral : undefined;
                state.terminal = terminal && !state.paused;
            } else if (!state.track && terminal) state.markdownEnded = true;
        })().catch(() => {}).finally(() => {
            state.busy = undefined;
            if (live.get(id) !== state || !terminal || !state.track || state.terminal || state.paused) return;
            const index = state.retries ?? 0;
            state.retries = index + 1;
            if (index < retryDelays.length) {
                state.timer = deps.timers.setTimeout(() => { void refresh(id, state, true, false, true); }, retryDelays[index]);
            }
        });
        await state.busy;
    }
    function track(id: string, target: RunTarget, replace = false) {
        const state = live.get(id);
        if (state && !replace) return state;
        if (state) {
            clear(state);
            live.delete(id);
        }
        if (live.size >= 500) {
            const [old, item] = live.entries().next().value!;
            clear(item);
            live.delete(old);
        }
        const created: Live = { target };
        live.set(id, created);
        return created;
    }
    return {
        async updated(run: SpecialistRun, target?: RunTarget) {
            if (!deps.control() || run.triggerKind !== 'manual') return;
            const state = live.get(run.id) ?? (target && activeRun(run) ? track(run.id, target) : undefined);
            if (state?.terminal && state.track && state.target.isGroup) {
                const actor = await deps.actor(state.target, false);
                if (deps.control()?.closure?.(actor, run.id) === 'visibility') state.terminal = false;
            }
            if (state) await refresh(run.id, state, !activeRun(run));
        },
        async command(t: RunTarget, raw: string, boardTrack?: string, inPlace = false): Promise<boolean> {
            const ctrl = deps.control();
            if (!ctrl) return false;
            const k = key(t);
            const cmd = raw.trim();
            const until = pending.get(k)?.until;
            if (until !== undefined && (until <= deps.now() || /^(?:停止|\/stop)$/i.test(cmd))) pending.delete(k);
            const wait = pending.get(k);
            const reserved = /^\/runs?(?:-|\s|$)/i.test(cmd);
            if (!reserved && (!wait || cmd.startsWith('/'))) return false;
            const hint = (text: string) => deps.hint(t, text);
            // Do not block a cancellation behind a slow refresh or dispatch.
            const operation = k + ':' + (reserved
                ? createHash('sha256').update(cmd.normalize('NFC').replace(/\s+/gu, ' ')).digest('hex') : 'pending');
            if (inflight.has(operation)) return true;
            inflight.add(operation);
            try {
                const board = /^\/runs(?:\s+(\d{1,4}))?$/.exec(cmd);
                if (board) {
                    const actor = await deps.actor(t, false);
                    const snapshot = await ctrl.board?.(actor);
                    const rows = snapshot?.rows ?? await ctrl.list(actor);
                    const stats = snapshot?.overview;
                    const summary = stats ? '近 7 日台账内 ' + stats.totalRuns7d + ' 单'
                        + (snapshot?.truncated ? '（台账超出留存上限已截断）' : '') + ' · 完成率 '
                        + (stats.totalRuns7d ? Math.round(stats.overallCompletionRate * 100) + '%' : '—')
                        + (stats.selfHealedCount > 0 ? ' · 自动自愈 ' + stats.selfHealedCount + ' 次' : '') : '';
                    const page = Math.max(1, Math.min(Number(board[1] || 1), Math.ceil(rows.length / 12)));
                    const offset = (page - 1) * 12;
                    const items = rows.slice(offset, page * 12);
                    const now = deps.now();
                    const entries = items.map((r, i) => {
                        const { icon, label } = badge(r);
                        return (offset + i + 1) + '. ' + icon + ' ' + taskName(r) + '  \n   ' + label + ' · ' + timing(r, now);
                    });
                    await deps.paint(t, {
                        title: t.isGroup ? '本群公开任务' : '我的专员任务',
                        body: [summary, entries.join('\n\n') || '暂无任务'].filter(Boolean).join('\n\n'),
                        buttons: items.map((r, i) => ({ label: boardLabel(r, offset + i + 1), command: '/run ' + r.id })),
                        footer: [page - 1, page + 1].filter(p => p > 0 && p <= Math.ceil(rows.length / 12))
                            .map(p => ({ label: p < page ? '上一页' : '下一页', command: '/runs ' + p })),
                    }, () => (!snapshot || snapshot.visible()) && items.every(r => ctrl.canDisplay(actor, r.id)), boardTrack, true);
                    return true;
                }
                const parsed = /^\/run(?:-(steer|cancel|resume|restart|switch))?\s+(\S+)(?:\s+([\s\S]+))?$/.exec(cmd);
                const id = reserved ? parsed?.[2] : wait?.id;
                const action = reserved ? parsed?.[1] : 'steer';
                const text = reserved ? parsed?.[3] : cmd;
                if (!reserved && wait) {
                    pending.delete(k);
                    if (cmd === '取消') {
                        await hint('已退出补充。');
                        return true;
                    }
                }
                if (!id || !SPECIALIST_RUN_ID_RE.test(id) || (action !== 'steer' && text)) throw new Error();
                const actor = await deps.actor(t, ['resume', 'restart', 'switch'].includes(action ?? ''));
                const view = await ctrl.view(actor, id);
                if (!view) {
                    const existing = live.get(id);
                    if (!existing?.track || !ctrl.closure?.(actor, id)) throw new Error();
                    await refresh(id, existing, true, inPlace);
                    return true;
                }
                if (!view.canControl) {
                    if (!action) await deps.paint(t, progressPanel(view, deps.now()), () => ctrl.canDisplay(actor, id));
                    return true;
                }
                const previous = live.get(id);
                // Keep the original binding while the initiator is active.
                const owner = t.isGroup && (view.groupInitiator ?? previous?.target);
                const target = owner && owner.staffId !== t.staffId
                    ? await deps.groupOwner(t, { ...t, staffId: owner.staffId, accountId: owner.accountId }) : t;
                if (!action) {
                    if (previous?.track && (!inPlace || previous.target.staffId !== target.staffId || previous.target.accountId !== target.accountId)) {
                        // Keep the previous card and its retry timer until the replacement actually exists.
                        const written = await deps.paint(target, progressPanel(view, deps.now()),
                            () => live.get(id) === previous && ctrl.canDisplay(actor, id));
                        if (!written || live.get(id) !== previous) return true;
                        const next = track(id, target, true);
                        next.track = written;
                        next.last = deps.now();
                        next.terminal = !activeRun(view);
                        // A terminal event may have raced the create request.
                        if (!next.terminal && (previous.busy || previous.terminal || previous.retries)) {
                            await refresh(id, next, !!(previous.terminal || previous.retries));
                        }
                        // Let any already-sent PUT finish first so it cannot restore the old controls.
                        await previous.busy;
                        await deps.retire(target, previous.track, () => ctrl.canDisplay(actor, id)).catch(() => {});
                    } else await refresh(id, track(id, target, !inPlace), !activeRun(view), true);
                } else if (action === 'steer' && !activeRun(view)) {
                    await deps.hint(t, '「' + taskName(view) + '」已结束，内容未提交。请发送 /runs 查看结果或续跑。',
                        () => ctrl.canDisplay(actor, id));
                } else if (action === 'steer' && !text) {
                    for (const [who, item] of pending) if (item.until <= deps.now()) pending.delete(who);
                    if (pending.size >= 500) pending.delete(pending.keys().next().value!);
                    pending.set(k, { id, until: deps.now() + 180_000 });
                    await deps.hint(t, '「' + taskName(view) + '」请在 3 分钟内发送补充要求（最多 1000 字），回复「取消」退出。',
                        () => ctrl.canDisplay(actor, id));
                } else {
                    pending.delete(k);
                    actor.onRetry = newId => { track(newId, target); };
                    const result = await ctrl.act(actor, id, action as Parameters<RunControl['act']>[2], text);
                    if (result.id !== id && !live.has(result.id)) await refresh(result.id, track(result.id, target), true);
                    else if (result.message && (action !== 'cancel' || !live.get(id)?.track)) await hint(result.message);
                }
            } catch {
                await hint('操作未完成，请核对任务状态、权限和补充内容，发送 /runs 查看。').catch(() => {});
            } finally { inflight.delete(operation); }
            return true;
        },
        clear() {
            live.forEach(clear);
            live.clear();
            pending.clear();
        },
    };
}
