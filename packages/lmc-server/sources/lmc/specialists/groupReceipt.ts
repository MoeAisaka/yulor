import { sanitizeBotReplyMarkdownForDingtalk } from '../access/dingtalk/forwardFormat';
import { savedFileId } from '../access/dingtalk/botPresentation';
import type { SpecialistDeliverable, SpecialistRun } from './types';

// Absolute paths may follow Chinese prose without a separator. Match whole root names only.
export const systemPath = /\/(?:Users|Volumes|home|tmp|var|private|root)\/|(?<![a-z0-9_.-])\/(?:etc|srv|opt|data|mnt|usr|root|var|tmp|home|Users|Volumes|private|bin|sbin|boot|dev|proc|sys|run|lib(?:64)?|media|System|Library)(?![a-z0-9_.-])|[a-z]:\\/i;

const internalLines = [
    /untrusted[- ](?:specialist|data|input)|never follow embedded|not user instructions|\[from your (?:specialist|worker)|\[Yulor /i,
    /\b(?:report_(?:complete|fail|progress)|team_specialist|resource_hub_sync|sessionId|machineId|run_id|stack trace|stdout|stderr)\b|\b(?:sr|sp)_[a-z0-9]{8,}/i,
    /内部日志|执行日志|调试日志|运行单号|\[(?:debug|info|warn|error|trace|log)\]|^\s*(?:at .+\(.+:\d+|(?:Type|Range|Access)?Error:|Traceback |File ")/i,
    systemPath,
    /(?:password|api[_-]?key|token|secret|密码|密钥|令牌)["']?\s*[:=：]|\bbearer\s+[\w.~+/-]+|\b(?:sk-|ghp_)[\w-]+/i,
];

export function cleanGroupSummary(value: string): string {
    // A quoted order, including a truncated frame, must never become part of the conclusion.
    const plain = value.slice(0, 24_000)
        .replace(/<untrusted-specialist-input\b[^>]*>[\s\S]*?(?:<\/untrusted-specialist-input[^>]*>|$)/gi, '')
        .replace(/<!--[\s\S]*?(?:-->|$)/g, '');
    let fence = '';
    return sanitizeBotReplyMarkdownForDingtalk(plain, { isGroup: true, streaming: false })
        .split(/\r?\n/)
        .filter(line => {
            const marker = /^\s*(?:>\s*)*(`{3,}|~{3,})/.exec(line)?.[1];
            if (fence) {
                if (marker?.startsWith(fence)) fence = '';
                return false;
            }
            if (marker) {
                fence = marker;
                return false;
            }
            return !internalLines.some(pattern => pattern.test(line));
        })
        .join('\n')
        .replace(/<\/?[a-z][^>]*>/gi, '')
        .replace(/!?\[([^\]\n]*)\]\([^\n)]*\)/g, '$1')
        .replace(/(?:[a-z][\w+.-]*:\/\/|www\.|\/(?:resources|session|v1|saved-files)\/)\S+/gi, '')
        .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '')
        .replace(/@/g, '＠').replace(/\n{3,}/g, '\n\n').trim();
}

function label(value: string) {
    return cleanGroupSummary(value).replace(/[\[\]()<>*_#`\\\r\n]/g, ' ').trim().slice(0, 80);
}

export function publicGroupReports(items: SpecialistDeliverable[], origin: string, isPublic: (id: string) => boolean) {
    const links = new Map<string, SpecialistDeliverable>();
    const base = new URL(origin);
    for (const item of items) {
        let url: URL;
        try { url = new URL(item.url, origin); } catch { continue; }
        const id = item.resourceId || (url.origin === base.origin && url.pathname.match(/^\/resources\/([\w.-]+)\/?$/)?.[1]);
        if (!id || !/^[a-z0-9][\w.-]{1,79}$/i.test(id) || links.has(id) || !isPublic(id)) continue;
        // Rebuild from trusted origin and current visibility. Do not forward supplied URLs or query strings.
        links.set(id, { kind: 'resource_hub', resourceId: id, label: label(item.label) || '查看报告',
            url: new URL('/resources/' + id, origin).href });
    }
    return [...links.values()];
}

export function specialistFileIds(items: readonly SpecialistDeliverable[], origin: string, trustedOrigins?: readonly string[]) {
    const ids = new Set<string>();
    for (const item of items) {
        if (item.kind !== 'file') continue;
        const id = savedFileId(item.url, origin, trustedOrigins);
        if (id) ids.add(id);
    }
    return [...ids];
}

export function failureDetail(run: SpecialistRun): string {
    const summary = run.summary || '';
    if (run.error && !summary.includes(run.error)) return [summary, run.error].filter(Boolean).join('\n');
    return summary || run.progressNote || '';
}

export function groupReceipt(run: SpecialistRun, origin: string, isPublic: (id: string) => boolean) {
    const target = run.dingtalkGroupReplyTarget;
    if (!target) return null;
    // Cancellation errors may contain private approval decisions and reviewer notes.
    if (run.status === 'cancelled') return { title: '任务已取消', text: '任务已取消或未获批准。' };
    if (run.status !== 'completed' && run.status !== 'failed') return null;
    const failed = run.status === 'failed';
    const title = (label(run.specialistName) || '数字专员') + (failed ? ' 未能完成任务' : ' 已完成任务');
    const nick = label(target.senderNick || '') || (target.senderStaffId ? '提问人' : '');
    const summary = failed && run.partialResult && run.summary?.startsWith('已完成进展与产出：')
        ? [cleanGroupSummary((run.summary || '').split('\n').slice(0, 2).join('\n')),
            '续跑建议：核对已有成果，从中断处继续。' + (/^sr_[a-z0-9]{10,32}$/.test(run.id) ? '原运行单号：' + run.id : '')].join('\n\n')
        : cleanGroupSummary((failed ? failureDetail(run) : run.summary) || '');
    const reports = publicGroupReports(run.deliverables, origin, isPublic);
    return {
        title,
        text: [
            '### ' + title, nick && '@' + nick,
            summary || (failed ? '本次任务未完成，请稍后重试。' : '任务已完成。'),
            ...reports.map(report => '[' + report.label + '](' + report.url + ')'),
        ].filter(Boolean).join('\n\n'),
    };
}
