import { z } from 'zod';
import { AgentPersonaIconSchema, sanitizeAgentPersonaText, scrubMissionDisplayText, type AgentPersonaIcon } from 'lmc-wire';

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
    proposeAutopilot?: (input: {
        title: string;
        goal: string;
        agentName?: string | null;
        agentRole?: string | null;
        agentIcon?: AgentPersonaIcon | null;
        autonomyLevel?: 'conservative' | 'balanced';
        maxTurns?: number;
        maxActiveWallMinutes?: number;
        requireCrossModelReview?: boolean;
    }) => Promise<{ ok: boolean; missionId?: string; status?: string; code?: string; message?: string; error?: string }>;
}

export const PROPOSE_AUTOPILOT_TOOL = {
    description:
        'Propose starting In-Chat Autopilot (unattended continuous background advancement) on THIS conversation. Creates a draft confirmation card inline in the user\'s chat; never auto-starts until the user taps Start in Web.',
    title: 'Propose In-Chat Autopilot',
    inputSchema: {
        title: z.string().min(1).max(160).describe('Short concise mission title (e.g. "Finish regression suite & fix failures").'),
        goal: z.string().min(1).max(4000).describe('Concrete goal and verifiable acceptance criteria for continuous advancement.'),
        autonomy_level: z.enum(['conservative', 'balanced']).optional().describe('Autonomy level (default "balanced"; high-risk actions always park for Web Red-Gate approval).'),
        max_turns: z.number().int().min(1).max(500).optional().describe('Optional maximum turn budget (default 40).'),
        max_active_wall_minutes: z.number().int().min(5).max(1440).optional().describe('Optional maximum active minutes budget (default 180).'),
        require_cross_model_review: z.boolean().optional().describe('Whether to require independent cross-model review before completion.'),
        agent_name: z.string().max(32).nullable().optional().describe('Optional cyber-employee display name for this Autopilot run (e.g. "回归值守员").'),
        agent_role: z.string().max(24).nullable().optional().describe('Optional concise cyber-employee role tag (e.g. "研发值守", "发布守卫", "数据哨兵").'),
        agent_icon: AgentPersonaIconSchema.nullable().optional().describe('Optional cyber-employee icon preset (analytics, shield, code, document, radar, sparkles, rocket, megaphone, layers, pulse).'),
    },
};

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

export async function handleProposeAutopilot(
    port: MissionToolPort | null,
    args: {
        title: string;
        goal: string;
        agent_name?: string | null;
        agent_role?: string | null;
        agent_icon?: AgentPersonaIcon | null;
        autonomy_level?: 'conservative' | 'balanced';
        max_turns?: number;
        max_active_wall_minutes?: number;
        require_cross_model_review?: boolean;
    },
): Promise<{ isError: boolean; text: string }> {
    if (!port?.proposeAutopilot) {
        return {
            isError: true,
            text: JSON.stringify({
                ok: false,
                code: 'autopilot_proposal_unavailable',
                error: 'In-chat Autopilot proposal is not available in this session.',
            }),
        };
    }
    const cleanAgentName = args.agent_name === null
        ? null
        : (typeof args.agent_name === 'string' ? (sanitizeAgentPersonaText(args.agent_name, 32) ?? null) : undefined);
    const cleanAgentRole = args.agent_role === null
        ? null
        : (typeof args.agent_role === 'string' ? (sanitizeAgentPersonaText(args.agent_role, 24) ?? null) : undefined);
    const res = await port.proposeAutopilot({
        title: scrubMissionDisplayText(args.title, 160),
        goal: scrubMissionDisplayText(args.goal, 4000),
        ...(cleanAgentName !== undefined ? { agentName: cleanAgentName } : {}),
        ...(cleanAgentRole !== undefined ? { agentRole: cleanAgentRole } : {}),
        ...(args.agent_icon !== undefined ? { agentIcon: args.agent_icon } : {}),
        autonomyLevel: args.autonomy_level,
        maxTurns: args.max_turns,
        maxActiveWallMinutes: args.max_active_wall_minutes,
        requireCrossModelReview: args.require_cross_model_review,
    });
    return {
        isError: !res.ok,
        text: JSON.stringify(res),
    };
}
