import { z } from 'zod';
import { BOT_GROUP_ID_RE } from '../access/dingtalk/config';
import type { DigitalSpecialist, SpecialistRun } from './types';

export const groupReplyTargetSchema = z.object({
    conversationId: z.string().regex(BOT_GROUP_ID_RE),
    senderStaffId: z.string().optional(),
    senderNick: z.string().optional(),
});

export function isGroupPublicSpecialist(spec: DigitalSpecialist): boolean {
    return spec.enabled && spec.audience.mode === 'all' && !spec.isHrSpecialist && !spec.boundContextSessionIds?.length;
}

export function canGroupReadRun(run: SpecialistRun, spec: DigitalSpecialist | undefined, conversationId?: string): boolean {
    if (run.dingtalkGroupReplyTarget) return run.dingtalkGroupReplyTarget.conversationId === conversationId;
    return !!spec && isGroupPublicSpecialist(spec) && run.groupPublicAtDispatch === true;
}
