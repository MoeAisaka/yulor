import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { AccessError } from '../access/policy';
import { BOT_GROUP_ID_RE } from '../access/dingtalk/config';
import { isGroupPublicSpecialist } from '../specialists/groupAccess';
import { cleanGroupSummary } from '../specialists/groupReceipt';
import { frameUntrustedSpecialistInput } from '../specialists/inputFrame';
import { SPECIALIST_ID_RE, SPECIALIST_RUN_ID_RE, type DigitalSpecialist, type SpecialistRun } from '../specialists/types';
import type { SpecialistActor } from '../specialists/routes';

const roomId = z.string().regex(/^cr_[a-f0-9]{16}$/);
const member = z.string().regex(SPECIALIST_ID_RE);
const members = z.array(member).min(2).max(6).refine(ids => new Set(ids).size === ids.length);
const text = z.string().trim().min(1).max(2000);
const messageId = z.string().regex(/^cm_[a-f0-9]{16}$/);
const epoch = z.number().int().positive().safe();
const title = z.string().trim().min(1).max(100);
const message = z.object({
    id: messageId, from: member.nullable(), to: member.nullable(), text,
    path: z.array(member).max(6), parent: messageId.nullable(),
});
export const MAX_ROOMS = 200;
export const roomsSchema = z.array(z.object({
    id: roomId, owner: z.string().min(1), groupConversationId: z.string().regex(BOT_GROUP_ID_RE).optional(), title, members, roomEpoch: epoch, stopped: z.boolean(),
    runs: z.array(z.object({ id: z.string().regex(SPECIALIST_RUN_ID_RE), epoch })),
    messages: z.array(message).max(64),
})).max(MAX_ROOMS);
export type Room = z.infer<typeof roomsSchema>[number];

export const command = z.discriminatedUnion('action', [
    z.object({ action: z.literal('create'), title, members }).strict(),
    z.object({ action: z.literal('list') }).strict(),
    z.object({ action: z.literal('read'), roomId }).strict(),
    z.object({ action: z.literal('interrupt'), roomId, text }).strict(),
    z.object({ action: z.literal('stop'), roomId }).strict(),
    z.object({ action: z.literal('send'), roomId, roomEpoch: epoch, parent: messageId, to: member, text }).strict(),
]);
type Command = z.infer<typeof command>;
type Job = { run: SpecialistRun; specialist: DigitalSpecialist };
export interface Draft {
    rooms: Room[];
    specialists: DigitalSpecialist[];
    runs: SpecialistRun[];
    queue: (id: string, title: string, prompt: string) => Job;
    cancel: (id: string) => void;
}

const key = () => randomBytes(8).toString('hex');
const deny = (): never => { throw new AccessError(403, 'room_forbidden', '无权访问该协同房间'); };
const stale = (): never => { throw new AccessError(409, 'room_expired', '房间已停止或此轮协作已过期'); };
const active = (r: SpecialistRun) => ['running', 'queued', 'needs_approval'].includes(r.status);
const summary = (room: Room) => ({
    roomId: room.id, title: room.groupConversationId ? cleanGroupSummary(room.title) : room.title, members: room.members, roomEpoch: room.roomEpoch, stopped: room.stopped,
});

/** All bindings and epochs come from the same draft as the run ledger. No I/O until it commits. */
export function applyRoomCommand(draft: Draft, actor: SpecialistActor, input: Command, visible: (s: DigitalSpecialist) => boolean) {
    const { rooms, specialists, runs } = draft;
    const service = actor.specialistService;
    const group = actor.groupDispatch?.target.conversationId;
    if (actor.groupSessionId && !group) return deny();
    const ownsRoom = (room: Room) => room.owner === actor.id && room.groupConversationId === group;
    const stillPublic = (room: Room) => !room.groupConversationId || room.members.every(id =>
        specialists.some(spec => spec.id === id && isGroupPublicSpecialist(spec)));
    const queued: Job[] = [];
    const cancelled: SpecialistRun[] = [];
    const validate = (ids: string[]) => {
        for (const id of ids) {
            const spec = specialists.find(s => s.id === id);
            if (!spec?.enabled || !spec.triggers.manualEnabled || !visible(spec)) deny();
            if (spec?.boundContextSessionIds?.length && spec.ownerAccountId !== actor.id) deny();
        }
    };
    if (service && input.action !== 'read' && input.action !== 'send') return deny();
    if (input.action === 'list') return { result: rooms.filter(r => ownsRoom(r) && stillPublic(r)).map(summary), queued, cancelled };
    if (input.action === 'create') {
        validate(input.members);
        if (rooms.length >= MAX_ROOMS) {
            const closed = rooms.findIndex(r => r.stopped);
            if (closed >= 0) rooms.splice(closed, 1);
        }
        if (rooms.length >= MAX_ROOMS || rooms.filter(r => ownsRoom(r) && !r.stopped).length >= 10)
            throw new AccessError(429, 'room_limit', '协同房间数量已达上限');
        const room: Room = { id: 'cr_' + key(), owner: actor.id, ...(group ? { groupConversationId: group } : {}), title: input.title, members: input.members,
            roomEpoch: 1, stopped: false, runs: [], messages: [] };
        rooms.push(room);
        return { result: summary(room), queued, cancelled };
    }
    const room = rooms.find(r => r.id === input.roomId);
    if (!room || (!service && !ownsRoom(room)) || !stillPublic(room)) return deny();
    const scoped = actor.specialistScope;
    let sender: string | null = null;
    if (service) {
        const own = runs.find(r => r.id === actor.specialistRunId);
        if (!own || !scoped || scoped.specialistChildWorker || scoped.confidential || scoped.quickAsk || scoped.botMode
            || own.dingtalkGroupReplyTarget?.conversationId !== room.groupConversationId
            || !own.sessionId || own.sessionId !== actor.scopedSessionId || own.specialistId !== scoped.specialistId
            || !room.members.includes(own.specialistId) || !room.runs.some(b => b.id === own.id)
            || !specialists.some(s => s.id === own.specialistId && s.enabled && s.serviceAccountId === actor.id)) return deny();
        if (own.status !== 'running' || room.stopped || !room.runs.some(b => b.id === own.id && b.epoch === room.roomEpoch)) return stale();
        sender = own.specialistId;
    }
    const advanceEpoch = () => {
        room.roomEpoch++;
        // Retain stale bindings for late callbacks only while the run is in the ledger.
        const byId = new Map(runs.map(run => [run.id, run]));
        room.runs = room.runs.filter(binding => byId.has(binding.id));
        for (const binding of room.runs) {
            const run = byId.get(binding.id);
            if (!run || !active(run)) continue;
            // The post-commit stop needs the original session and pending approval.
            cancelled.push(structuredClone(run));
            draft.cancel(run.id);
        }
    };
    const stopping = input.action === 'stop' || (input.action === 'interrupt' && input.text === '/stop');
    if (stopping) {
        if (!room.stopped) {
            advanceEpoch();
            room.stopped = true;
            room.messages = [];
        }
        return { result: { ...summary(room), cancelled: cancelled.length }, queued, cancelled };
    }
    if (input.action === 'read') {
        // Never relay orders, peer messages, progress, errors or raw execution metadata to a group.
        const messages = group ? [] : room.messages.filter(m => !sender || !m.to || m.to === sender || m.from === sender)
            .map(({ text, path, ...m }) => ({ ...m, hop: path.length, data: frameUntrustedSpecialistInput(text, 'room') }));
        const outputs = room.runs.filter(b => b.epoch === room.roomEpoch).flatMap(b => {
            const r = runs.find(r => r.id === b.id);
            if (!r || r.dingtalkGroupReplyTarget?.conversationId !== room.groupConversationId) return [];
            if (group) return [{ runId: r.id, specialistId: r.specialistId, status: r.status,
                data: cleanGroupSummary(r.summary ?? '') }];
            return [{ runId: r.id, specialistId: r.specialistId, status: r.status,
                ...(!service && { data: frameUntrustedSpecialistInput(r.summary || r.error || r.progressNote || '', 'room-result') }) }];
        });
        return { result: { ...summary(room), messages, outputs }, queued, cancelled };
    }
    if (room.stopped) return stale();
    if (input.action === 'interrupt') {
        validate(room.members);
        advanceEpoch(); // Free active slots in this draft before admitting replacements.
        room.messages = [{ id: 'cm_' + key(), from: null, to: null, text: input.text, parent: null, path: [] }];
        for (const id of room.members) {
            const job = draft.queue(id, room.title, input.text);
            queued.push(job);
            room.runs.push({ id: job.run.id, epoch: room.roomEpoch });
        }
    } else if (input.action === 'send') {
        if (!sender || !room.members.includes(input.to) || input.text === '/stop'
            || !specialists.some(s => s.id === input.to && s.enabled)) return deny();
        if (input.roomEpoch !== room.roomEpoch) return stale();
        const parent = room.messages.find(m => m.id === input.parent && (!m.to || m.to === sender));
        if (!parent) return deny();
        const path = [...parent.path, sender];
        if (path.length > 4 || path.includes(input.to) || room.messages.length >= 64 ||
            room.messages.some(m => m.parent === input.parent && m.from === sender && m.to === input.to)) {
            throw new AccessError(409, 'room_loop', '不可重复转发或超出协同跳数限制');
        }
        const target = runs.find(r => r.specialistId === input.to && room.runs.some(b => b.id === r.id && b.epoch === room.roomEpoch));
        if (!target || !['running', 'queued'].includes(target.status)) return stale();
        room.messages.push({ id: 'cm_' + key(), parent: parent.id, path, from: sender, to: input.to, text: input.text });
    }
    return { result: { ...summary(room), messageId: room.messages.at(-1)?.id }, queued, cancelled };
}
