import { describe, expect, it } from 'vitest';
import type { SessionCollaborationColleagueItem, SessionCollaborationResponse, SessionCollaborationSpecialistItem } from '@/sync/apiSessionCollaboration';
import {
    buildSessionCollaborationPillModel, colleagueStatusTone, monogram, sessionCollaborationLabels, specialistDetail, specialistStatusTone, usesCollaborationPopover,
} from './sessionCollaboration';

const specialist = (id: string, patch: Partial<SessionCollaborationSpecialistItem> = {}): SessionCollaborationSpecialistItem => ({
    specialistId: id, name: `Spec ${id}`, role: 'Analyst', icon: 'analytics', avatarUrl: null, serviceAccountId: `svc-${id}`, status: 'completed', activeCount: 0, totalRuns: 1,
    latestRunId: `run-${id}`, latestTitle: 'Weekly numbers', progressNote: null, summary: null, error: null, specialistSessionId: null, canOpenSession: false, canApprove: false, pendingApproval: null, updatedAt: 10, ...patch,
});
const colleague = (id: string, patch: Partial<SessionCollaborationColleagueItem> = {}): SessionCollaborationColleagueItem => ({
    accountId: id, displayName: `Peer ${id}`, department: null, avatarUrl: null, direction: 'outbound', status: 'answered', activeCount: 0, requestCount: 1,
    latestRequestId: `req-${id}`, latestSubject: 'Release plan', latestKind: 'readonly_query', updatedAt: 10, ...patch,
});
const answer = (specialists: SessionCollaborationSpecialistItem[], colleagues: SessionCollaborationColleagueItem[]): SessionCollaborationResponse => ({
    sessionId: 's1', summary: { totalParticipants: specialists.length + colleagues.length, activeCount: 0, needsAttentionCount: 0, specialistCount: specialists.length, colleagueCount: colleagues.length }, specialists, colleagues, updatedAt: 1,
});

describe('the collaboration capsule', () => {
    it('shows nothing for a chat on its own, a locked one, an embedded one or an answer that never came', () => {
        expect(buildSessionCollaborationPillModel({ data: null }).visible).toBe(false);
        expect(buildSessionCollaborationPillModel({ data: answer([], []) })).toMatchObject({ visible: false, avatars: [], overflowCount: 0, totalParticipants: 0 });
        const full = answer([specialist('a')], [colleague('b')]);
        expect(buildSessionCollaborationPillModel({ data: full }).visible).toBe(true);
        expect(buildSessionCollaborationPillModel({ data: full, locked: true }).visible).toBe(false);
        expect(buildSessionCollaborationPillModel({ data: full, embedded: true }).visible).toBe(false);
    });

    it('puts whoever waits for a decision first, then those at work, then the latest, and counts the rest', () => {
        const model = buildSessionCollaborationPillModel({
            data: answer(
                [specialist('done', { updatedAt: 90 }), specialist('run', { status: 'running', updatedAt: 5 }), specialist('gate', { status: 'needs_approval', updatedAt: 1 }), specialist('old', { status: 'failed', updatedAt: 2 })],
                [colleague('live', { status: 'active', updatedAt: 50 }), colleague('ask', { status: 'needs_approval', updatedAt: 3 }), colleague('past', { status: 'expired', updatedAt: 80 })],
            ),
        });
        expect(model.avatars.map((avatar) => avatar.key)).toEqual(['colleague:ask', 'specialist:gate', 'colleague:live', 'specialist:run']);
        expect(model.avatars.map((avatar) => avatar.pulse)).toEqual([true, true, true, true]);
        expect([model.overflowCount, model.totalParticipants, model.attentionCount, model.activeCount]).toEqual([3, 7, 2, 4]);
        expect(model.specialists.map((item) => item.specialistId)).toEqual(['gate', 'run', 'done', 'old']);
        expect(model.colleagues.map((item) => item.accountId)).toEqual(['ask', 'live', 'past']);
    });

    it('keeps equals in one fixed order and never pulses a face at rest or one only queued', () => {
        const model = buildSessionCollaborationPillModel({ data: answer([specialist('b'), specialist('a'), specialist('q', { status: 'queued' })], [colleague('a')]) });
        expect(model.avatars.map((avatar) => [avatar.key, avatar.state, avatar.pulse])).toEqual([
            ['specialist:q', 'working', false], ['colleague:a', 'idle', false], ['specialist:a', 'idle', false], ['specialist:b', 'idle', false],
        ]);
        expect(model.overflowCount).toBe(0);
    });

    it('says what matters most, in either language', () => {
        const gate = answer([specialist('a', { status: 'needs_approval' }), specialist('b', { status: 'running' })], [colleague('c')]);
        const work = answer([specialist('a', { status: 'running' })], [colleague('c', { status: 'active' })]);
        const rest = answer([specialist('a'), specialist('b')], [colleague('c')]);
        const said = (data: SessionCollaborationResponse, zh: boolean) => { const model = buildSessionCollaborationPillModel({ data, zh }); return [model.severity, model.headline]; };
        expect([said(gate, true), said(work, true), said(rest, true)]).toEqual([['attention', '待审批 · 1'], ['working', '协同中 · 2'], ['ready', '协同群组 · 3']]);
        expect([said(gate, false), said(work, false), said(rest, false)]).toEqual([['attention', 'Needs approval · 1'], ['working', 'Collaborating · 2'], ['ready', 'Collab group · 3']]);
        expect(buildSessionCollaborationPillModel({ data: rest, zh: true }).subtitle).toBe('数字员工均在独立服务账号下隔离执行');
        expect(sessionCollaborationLabels(false).subtitle).toMatch(/service account/);
        expect(buildSessionCollaborationPillModel({ data: rest, labels: { ...sessionCollaborationLabels(false), group: (count) => `G${count}` } }).headline).toBe('G3');
    });

    it('makes letters for a colleague without a picture', () => {
        expect(['Ada Lovelace', 'ada', 'grace.b.hopper', '王小明', '李雷', ' ', null, 'Émile zola'].map(monogram)).toEqual(['AL', 'AD', 'GH', '小明', '李雷', '?', '?', 'ÉZ']);
    });

    it('tones every status and shows the newest thing known about a task', () => {
        expect((['needs_approval', 'running', 'queued', 'completed', 'failed', 'cancelled'] as const).map(specialistStatusTone)).toEqual(['warning', 'accent', 'neutral', 'success', 'danger', 'neutral']);
        expect((['needs_approval', 'active', 'answered', 'declined', 'expired'] as const).map(colleagueStatusTone)).toEqual(['warning', 'accent', 'success', 'neutral', 'neutral']);
        const gate = { id: 'p', reason: 'Wants to push', proposedAction: 'git push', requestedAt: 1 };
        expect(specialistDetail(specialist('a', { status: 'needs_approval', pendingApproval: gate, progressNote: 'Building' }))).toBe('Wants to push');
        expect(specialistDetail(specialist('a', { status: 'failed', error: 'No host', summary: 'Half done' }))).toBe('No host');
        expect(specialistDetail(specialist('a', { status: 'running', progressNote: ' Building ', summary: 'x' }))).toBe('Building');
        expect(specialistDetail(specialist('a', { summary: 'All green' }))).toBe('All green');
        expect(specialistDetail(specialist('a'))).toBe('');
    });

    it('hangs a panel only under a wide desktop web header', () => {
        expect([[true, true, 760], [true, true, 759], [false, true, 1200], [true, false, 1200]].map(([isTablet, isWeb, paneWidth]) => usesCollaborationPopover({ isTablet, isWeb, paneWidth } as never))).toEqual([true, false, false, false]);
    });
});
