import { z } from 'zod';
import { BOT_GROUP_ID_RE } from '../access/dingtalk/config';
import type { DigitalSpecialist, SpecialistRun } from './types';
import type { SpecialistActor } from './routes';

/** The group session owner supplies infrastructure only, never the speaker's identity. */
export function dispatchSpeaker(actor: SpecialistActor) {
    return actor.groupDispatch
        ? actor.groupDispatch.speaker ?? { id: null, displayName: '钉钉群聊' }
        : actor;
}

export const groupReplyTargetSchema = z.object({
    personalOwnerAccountId: z.string().min(1).max(256).optional(),
    turnId: z.string().uuid().optional(),
    conversationId: z.string().regex(BOT_GROUP_ID_RE),
    senderStaffId: z.string().optional(),
    senderNick: z.string().optional(),
});

export function isCurrentGroupBinding(
    binding: { userId: string | null; corpId: string | null; offboardedAt: Date | null } | null,
    senderStaffId: string | undefined, corpId: string | undefined, pending: boolean,
): boolean {
    return !!binding && !pending && binding.offboardedAt === null && !!senderStaffId && !!corpId
        && binding.userId === senderStaffId && binding.corpId === corpId;
}

export function isGroupPublicSpecialist(spec: DigitalSpecialist): boolean {
    return spec.enabled && spec.audience.mode === 'all' && !spec.boundContextSessionIds?.length;
}

export function canGroupReadRun(run: SpecialistRun, spec: DigitalSpecialist | undefined, conversationId?: string): boolean {
    if (run.dingtalkGroupReplyTarget) return run.dingtalkGroupReplyTarget.conversationId === conversationId;
    return !!spec && isGroupPublicSpecialist(spec) && run.groupPublicAtDispatch === true;
}
