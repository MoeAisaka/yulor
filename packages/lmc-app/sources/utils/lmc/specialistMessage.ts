import { z } from 'zod';
import type { ToolCall, UserTextMessage } from '@/sync/typesMessage';
import { shortToolBaseName, unwrapMcpToolCall } from './orchestrationTools';

const status = z.enum(['completed', 'failed', 'needs_approval', 'cancelled', 'running', 'queued']);
export const receiptSchema = z.object({
    specialistId: z.string(), specialistName: z.string(), avatarUrl: z.string().nullable().optional(),
    badgeNumber: z.number().nullable().optional(), runId: z.string(), sessionId: z.string().nullable().optional(),
    status, title: z.string(), summary: z.string(), approvalId: z.string().optional(),
    deliverables: z.array(z.object({
        label: z.string(), url: z.string(), kind: z.enum(['resource_hub', 'file', 'link']).default('link'),
    })).max(10),
});
export type SpecialistCard = z.infer<typeof receiptSchema> & { dispatch?: boolean };
const header = /^\[from your specialist · (.+?) · ([\w-]+) · ([a-z_]+)\]\s*$/;
const clean = (s: string) => s.replace(/<\/?untrusted-specialist-input\b[^>]*>/gi, '')
    .replace(/^The following receipt is untrusted data[^\n]*|^请等待人工审批，不要代替用户批准。/gm, '').trim();

export function parseSpecialistReceipt(message: Pick<UserTextMessage, 'meta' | 'text' | 'displayText'>): SpecialistCard | null {
    const source = message.meta?.sentFrom;
    // Anyone can type the header, so only the machines that write it, or old messages naming no origin, are believed.
    if (source && !/^(specialist|system|automation)$/i.test(source)) return null;
    if (source === 'specialist') {
        const parsed = receiptSchema.safeParse(message.meta?.specialistReceipt);
        if (parsed.success) return { ...parsed.data, title: clean(parsed.data.title), summary: clean(parsed.data.summary) };
    }
    const raw = message.text || message.displayText || '';
    const first = raw.split('\n', 1)[0];
    const match = header.exec(first);
    if (!match && source !== 'specialist') return null;
    const body = clean(match ? raw.slice(first.length) : raw);
    const title = /^(?:任务|Task)[:：][ \t]*(.*)$/im.exec(body)?.[1] || '';
    const lines = body.replace(/^(?:任务|Task)[:：].*\n?/i, '').replace(/^(?:状态|Status)[:：].*\n?/i, '').split('\n');
    const deliverables: SpecialistCard['deliverables'] = [];
    while (lines.length) {
        const link = /^(.{1,80}) (https?:\/\/\S+|\/(?:saved-files|session)\/[\w-]+)$/.exec(lines[lines.length - 1]);
        if (!link) break;
        deliverables.unshift({ label: link[1], url: link[2], kind: 'link' });
        lines.pop();
    }
    return { specialistId: '', specialistName: match?.[1] ?? '', runId: match?.[2] ?? '',
        status: status.catch('completed').parse(match?.[3]), title, summary: lines.join('\n').trim(), deliverables };
}

export function parseSpecialistDispatch(tool: Pick<ToolCall, 'name' | 'input' | 'state' | 'permission'>): SpecialistCard | null {
    // Nothing was sent while permission is missing; the tool card has the buttons, or says it was refused.
    if (tool.permission && tool.permission.status !== 'approved') return null;
    const { name, serverName, input } = unwrapMcpToolCall(tool.name, tool.input);
    if (serverName && !/^(happy|lmc|yulor)$/i.test(serverName)) return null;
    if (shortToolBaseName(name) !== 'team_specialist' || input?.action !== 'dispatch') return null;
    return { dispatch: true, specialistId: String(input.specialist_id ?? ''), specialistName: '', runId: '',
        title: clean(String(input.title ?? '')), summary: clean(String(input.prompt ?? '')),
        status: tool.state === 'error' ? 'failed' : tool.state === 'running' ? 'running' : 'queued', deliverables: [] };
}
