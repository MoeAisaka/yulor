import { z } from 'zod';
import { scrubMissionDisplayText } from 'lmc-wire';

export interface MissionToolPort {
    /** Returns the bound missionId if this session is running an Autopilot Mission, else null. */
    getMissionId: () => string | null;
    updateProgress: (input: {
        missionId: string;
        summary: string;
        completedItems?: string[];
        remainingItems?: string[];
        checkpointId?: string;
    }) => Promise<{ ok: boolean; code?: string; message?: string; error?: string }>;
    requestCompletion: (input: {
        missionId: string;
        summary: string;
        verificationEvidence: string;
    }) => Promise<{ ok: boolean; code?: string; completed?: boolean; message?: string; error?: string }>;
}

export const UPDATE_MISSION_PROGRESS_TOOL = {
    description:
        'Report structured milestone progress for the currently bound Autopilot Mission (never self-approves Red-Gate actions).',
    title: 'Update Mission Progress',
    inputSchema: {
        summary: z.string().min(1).max(1000).describe('Concise progress summary of what was completed so far.'),
        completed_items: z.array(z.string().min(1).max(200)).max(20).optional().describe('Completed checklist items.'),
        remaining_items: z.array(z.string().min(1).max(200)).max(20).optional().describe('Remaining items before completion.'),
        checkpoint_id: z.string().max(128).optional().describe('Optional latest checkpoint ID.'),
    },
};

export const REQUEST_MISSION_COMPLETION_TOOL = {
    description:
        'Signal that the currently bound Autopilot Mission has met all acceptance goals and request deterministic onStop verification before closing.',
    title: 'Request Mission Completion',
    inputSchema: {
        summary: z.string().min(1).max(2000).describe('Final delivery summary of what changed and how it was verified.'),
        verification_evidence: z.string().min(1).max(2000).describe('Fresh command/test outputs proving acceptance criteria passed.'),
    },
};

export async function handleUpdateMissionProgress(
    port: MissionToolPort | null,
    args: { summary: string; completed_items?: string[]; remaining_items?: string[]; checkpoint_id?: string },
): Promise<{ isError: boolean; text: string }> {
    const missionId = port?.getMissionId() ?? null;
    if (!port || !missionId) {
        return {
            isError: false,
            text: JSON.stringify({
                ok: false,
                code: 'not_mission_session',
                message: 'This session is not bound to an active Autopilot Mission; progress note ignored.',
            }),
        };
    }
    const res = await port.updateProgress({
        missionId,
        summary: scrubMissionDisplayText(args.summary, 1000),
        completedItems: args.completed_items?.map((s) => scrubMissionDisplayText(s, 200)),
        remainingItems: args.remaining_items?.map((s) => scrubMissionDisplayText(s, 200)),
        checkpointId: args.checkpoint_id?.trim() || undefined,
    });
    return {
        isError: !res.ok,
        text: JSON.stringify(res),
    };
}

export async function handleRequestMissionCompletion(
    port: MissionToolPort | null,
    args: { summary: string; verification_evidence: string },
): Promise<{ isError: boolean; text: string }> {
    const missionId = port?.getMissionId() ?? null;
    if (!port || !missionId) {
        return {
            isError: false,
            text: JSON.stringify({
                ok: false,
                code: 'not_mission_session',
                message: 'This session is not bound to an active Autopilot Mission.',
            }),
        };
    }
    const res = await port.requestCompletion({
        missionId,
        summary: scrubMissionDisplayText(args.summary, 2000),
        verificationEvidence: scrubMissionDisplayText(args.verification_evidence, 2000),
    });
    return {
        isError: !res.ok,
        text: JSON.stringify(res),
    };
}
