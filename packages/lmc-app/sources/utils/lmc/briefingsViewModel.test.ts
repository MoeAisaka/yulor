import { describe, expect, it } from 'vitest';
import type { BriefingIssue } from '@/sync/apiBriefings';
import {
    adoptionRate, BRIEFING_IMAGE_MAX_BYTES, briefingAddress, briefingDownloadName, briefingForm, briefingFormInput, briefingImageProblem, clampPercent, composeBriefingAsk, filterIssues, formatIssueNumber, highlightAsk, holdsSection, isBriefingsPath, isResourcesPath, issueMonths, loungeGreeting, mergeDraftInput, neighbourIssue, readerImageWidth, resolveLandingRoute, resolveLoungeAskPrompts, resolveLoungeExit, scrollProgress, segmentOffset, shelfIssues, staffAsk, staffOnDuty, turnDirection, wallColumns, withLoungeFacts, zoomSettleScale,
} from './briefingsViewModel';

function issue(over: Partial<BriefingIssue> = {}): BriefingIssue {
    return {
        id: 'issue-3', issueNumber: '3', periodLabel: 'Week 3', title: 'Third issue', status: 'published', kpis: [], digitalStaff: [], highlights: [], askPrompts: [],
        publishedAt: new Date(2026, 2, 20).getTime(), createdAt: 1, updatedAt: 1, isRead: false, readAt: null, ...over,
    };
}
const second = issue({ id: 'issue-2', issueNumber: 'NO. 2', title: 'Second issue', publishedAt: new Date(2026, 2, 13).getTime() });
const first = issue({ id: 'issue-1', issueNumber: '1', title: 'First issue', publishedAt: new Date(2026, 1, 20).getTime() });
const draft = issue({ id: 'draft', issueNumber: '4', status: 'draft', publishedAt: null });

describe('landing', () => {
    it('waits for the account, then sends executives to the lounge and everyone else to a new chat', () => {
        const base = { ready: true, accountLoaded: true, executiveBriefing: false };
        expect(resolveLandingRoute(base)).toBe('/new');
        expect(resolveLandingRoute({ ...base, executiveBriefing: true })).toBe('/briefings');
        expect(resolveLandingRoute({ ...base, accountLoaded: false })).toBeNull();
        expect(resolveLandingRoute({ ...base, accountLoaded: false, waitedOut: true })).toBe('/new');
        expect(resolveLandingRoute({ ...base, ready: false, waitedOut: true })).toBeNull();
    });
    it('matches only the lounge routes', () => {
        expect(['/briefings', '/briefings/issue-1', '/briefings-old', '/new', null].map(isBriefingsPath)).toEqual([true, true, false, false, false]);
        expect(['/resources', '/resources/r1', '/resources-old', '/new', null].map(isResourcesPath)).toEqual([true, true, false, false, false]);
    });
});

describe('shelf', () => {
    const shelf = shelfIssues([first, draft, issue(), second]);
    it('keeps drafts off and puts the newest first', () => expect(shelf.map((item) => item.id)).toEqual(['issue-3', 'issue-2', 'issue-1']));
    it('turns to older and newer neighbours and stops at the ends', () => {
        expect(neighbourIssue(shelf, 'issue-3', 1)?.id).toBe('issue-2');
        expect(neighbourIssue(shelf, 'issue-2', -1)?.id).toBe('issue-3');
        expect(neighbourIssue(shelf, 'issue-3', -1)).toBeNull();
        expect(neighbourIssue(shelf, 'issue-1', 1)).toBeNull();
        expect(neighbourIssue(shelf, 'missing', 1)).toBeNull();
    });
    it('filters by month and by every word', () => {
        expect(issueMonths(shelf, true)).toEqual([{ key: '2026-03', label: '2026 年 3 月' }, { key: '2026-02', label: '2026 年 2 月' }]);
        expect(filterIssues(shelf, '', '2026-02').map((item) => item.id)).toEqual(['issue-1']);
        expect(filterIssues(shelf, 'no. second', null).map((item) => item.id)).toEqual(['issue-2']);
        expect(filterIssues(shelf, 'nothing', null)).toEqual([]);
    });
    it('adds NO. only to a bare number', () => expect(['52', 'NO. 52', 'Spring'].map(formatIssueNumber)).toEqual(['NO. 52', 'NO. 52', 'Spring']));
});

describe('page', () => {
    it('greets by the hour', () => {
        expect([3, 8, 12, 15, 20, 23].map((hour) => loungeGreeting(hour, true))).toEqual(['夜深了', '早上好', '中午好', '下午好', '晚上好', '夜深了']);
        expect(loungeGreeting(8, false)).toBe('Good morning');
    });
    it('lays out 4, 2 and 1 columns', () => expect([1200, 700, 350].map(wallColumns)).toEqual([4, 2, 1]));
    it('keeps shares and rates within 0 to 100', () => {
        expect([-5, 40, 140, Number.NaN].map(clampPercent)).toEqual([0, 40, 100, 0]);
        expect(adoptionRate({ totalUsers: 40, activeUsers: 30, departments: [] })).toBe(75);
        expect(adoptionRate({ totalUsers: 0, activeUsers: 0, departments: [] })).toBe(0);
    });
    it('sizes the page for each zoom', () => {
        expect(readerImageWidth('fit', 1264, 1680)).toBe(1080);
        expect(readerImageWidth('fit', 366, 1680)).toBe(366);
        expect(readerImageWidth('100', 366, 1680)).toBe(1680);
        expect(readerImageWidth('130', 366, 1000)).toBe(1300);
    });
    it('names downloads safely', () => {
        expect(briefingDownloadName({ issueNumber: '3', title: 'A/B: results?' }, 'image/webp')).toBe('NO. 3 A B results.webp');
        expect(briefingDownloadName({ issueNumber: '3', title: 'Plain' }, null)).toBe('NO. 3 Plain.png');
    });
});

describe('asking', () => {
    const member = { id: 'one', name: 'Ada', role: 'Tester', duty: 'Checks pages', metricValue: '10', metricUnit: 'runs', status: 'active' as const };
    it('sends the question with the facts it is about', () => {
        const about = issue({ kpis: [{ label: 'Runs', value: '12', unit: 'a day', sub: 'four people' }] });
        expect(composeBriefingAsk(' Why? ', about, false)).toBe('Why?\n\nContext: NO. 3 "Third issue", Week 3\n- Runs: 12 a day (four people)');
        expect(composeBriefingAsk('Why?', about, false, 'Ada')).toBe('Why?\n\nContext: NO. 3 "Third issue", Week 3\n- Ada');
        expect(composeBriefingAsk(' Why? ', null, false)).toBe('Why?');
    });
    it('names the documents behind the issue, and points to shared knowledge only where it can help', () => {
        const about = issue({ linkedResources: [{ name: 'Audit \n of  May' }, { name: 'Plan' }] as any });
        expect(composeBriefingAsk('Why?', about, false)).toBe('Why?\n\nContext: NO. 3 "Third issue", Week 3\nSource documents (resource center): "Audit of May", "Plan"\nIf you can search the team\'s shared knowledge (nmem), take related entries into account.');
        expect(composeBriefingAsk('Why?', about, true)).toContain('关联原件（资源中心）：《Audit of May》《Plan》\n如能检索团队共享知识（nmem）');
        expect(composeBriefingAsk('Why?', issue(), false, undefined, true)).toMatch(/Week 3\nIf you can search/);
        expect(composeBriefingAsk('Why?', issue({ linkedResources: [] }), false)).not.toMatch(/nmem|Source/);
        expect(composeBriefingAsk('Why?', null, false, undefined, true)).toBe('Why?');
    });
    it('has an address to send', () => {
        expect(briefingAddress('https://example.com/', 'a b')).toBe('https://example.com/briefings/a%20b');
    });
    it('uses the editor\'s own question when there is one', () => {
        expect(staffAsk({ ...member, askPrompt: 'What failed?' }, false).question).toBe('What failed?');
        expect(staffAsk(member, false)).toEqual({ question: 'What has Ada been working on, and what needs my attention?', about: 'Ada (Tester): Checks pages, 10 runs' });
        expect(highlightAsk({ id: 'h', title: 'Faster', summary: 'Less waiting', impactTag: '2x' }, false).about).toBe('Faster (2x): Less waiting');
        expect(staffOnDuty([member, { ...member, id: 'two', status: 'idle' }])).toBe(1);
    });
    it('keeps what was already typed', () => {
        expect(mergeDraftInput('Q', '')).toBe('Q');
        expect(mergeDraftInput('Q', 'half a thought')).toBe('Q\n\nhalf a thought');
    });
});

describe('publisher', () => {
    const staff = { id: 'one', name: 'Ada', role: 'Tester', duty: 'Checks', metricValue: '1', status: 'active' as const, avatarFile: 'a.png' };
    it('round-trips an issue without the addresses the server refuses', () => {
        const source = issue({ kpis: [{ label: 'Runs', value: '1' }], digitalStaff: [{ ...staff, avatarUrl: '/a.png' }], askPrompts: ['One', 'Two'], coverImageFile: 'c.png', coverImageUrl: '/c.png' });
        const result = briefingFormInput(briefingForm(source), 'published');
        expect(result).toEqual({ input: {
            id: 'issue-3', issueNumber: '3', periodLabel: 'Week 3', title: 'Third issue', subtitle: '', kicker: '', editionTag: '', status: 'published', coverImageFile: 'c.png', fullImageFile: null,
            kpis: [{ label: 'Runs', value: '1' }], askPrompts: ['One', 'Two'], audience: 'all', linkedResourceIds: [], productionLine: null, digitalStaff: [staff], highlights: [], adoption: null,
        } });
    });
    it('says what is missing', () => {
        const form = briefingForm(issue());
        expect(briefingFormInput(briefingForm(null), 'draft')).toEqual({ problem: 'issueNumber' });
        expect(briefingFormInput({ ...form, title: ' ' }, 'draft')).toEqual({ problem: 'title' });
        expect(briefingFormInput({ ...form, kpis: [{ label: 'Runs', value: '' }] }, 'draft')).toEqual({ problem: 'kpis' });
        for (const sections of ['{', '[]', '{"other":1}', '{"digitalStaff":{}}']) expect(briefingFormInput({ ...form, sections }, 'draft')).toEqual({ problem: 'sections' });
    });
    it('drops empty rows and lines', () => {
        const result = briefingFormInput({ ...briefingForm(issue()), kpis: [{ label: '', value: '' }], askPrompts: '\n One \n\n' }, 'draft');
        expect('input' in result && [result.input.kpis, result.input.askPrompts, result.input.status]).toEqual([[], ['One'], 'draft']);
    });
    it('keeps who may read it and what it is based on, each document once and twelve at most', () => {
        const linked = Array.from({ length: 14 }, (_, index) => `r${index}`);
        const form = briefingForm(issue({ audience: 'executives', linkedResourceIds: ['a', 'b'] }));
        expect([form.audience, form.linkedResourceIds]).toEqual(['executives', ['a', 'b']]);
        const result = briefingFormInput({ ...form, linkedResourceIds: ['r0', ...linked] }, 'draft');
        expect('input' in result && [result.input.audience, result.input.linkedResourceIds]).toEqual(['executives', linked.slice(0, 12)]);
        expect(briefingForm(null).audience).toBe('all');
    });
    it('takes the pictures the server takes', () => {
        expect(briefingImageProblem({ type: 'image/webp', size: BRIEFING_IMAGE_MAX_BYTES })).toBeNull();
        expect(briefingImageProblem({ type: 'image/png', size: BRIEFING_IMAGE_MAX_BYTES + 1 })).toBe('size');
        expect(briefingImageProblem({ type: 'image/gif', size: 1 })).toBe('type');
    });
});

describe('lounge motion', () => {
    it('measures reading progress without ever leaving 0 to 1', () => {
        expect(scrollProgress(450, 1800, 900)).toBe(0.5);
        expect(scrollProgress(-40, 1800, 900)).toBe(0);
        expect(scrollProgress(2000, 1800, 900)).toBe(1);
        // Nothing to scroll, not laid out yet, and a bad reading.
        expect([scrollProgress(0, 900, 900), scrollProgress(10, 0, 0), scrollProgress(NaN, 1800, 900)]).toEqual([0, 0, 0]);
    });
    it('turns towards the side an issue stands on', () => {
        const shelf = [{ id: 'new' }, { id: 'mid' }, { id: 'old' }];
        expect(turnDirection(shelf, 'mid', 'old')).toBe('next');
        expect(turnDirection(shelf, 'old', 'new')).toBe('prev');
        // The same issue, and a draft that is not on the shelf.
        expect([turnDirection(shelf, 'mid', 'mid'), turnDirection(shelf, 'draft', 'mid'), turnDirection(shelf, 'mid', 'draft')]).toEqual([null, null, null]);
    });
    it('places the zoom thumb and settles a zoomed page from the way it came', () => {
        expect([0, 1, 2].map((index) => segmentOffset(index, 84, 2))).toEqual([0, 86, 172]);
        expect(segmentOffset(-1, 84, 2)).toBe(0);
        expect(zoomSettleScale(1000, 980)).toBeCloseTo(1.02, 2);
        expect([zoomSettleScale(1300, 1000), zoomSettleScale(1000, 1300), zoomSettleScale(0, 1000)]).toEqual([1.04, 0.94, 1]);
    });
    it('keeps a chosen section while the page travels to it and rests there', () => {
        const goal = { y: 1200, until: 1000 };
        expect(holdsSection(null, 0, 2000, 0)).toBe(false);
        expect(holdsSection(goal, 300, 2000, 500)).toBe(true);
        expect(holdsSection(goal, 1201, 2000, 5000)).toBe(true);
        // The page ends before the section reaches the top.
        expect(holdsSection(goal, 900, 900, 5000)).toBe(true);
        expect(holdsSection(goal, 700, 2000, 5000)).toBe(false);
    });
});

describe('leaving the lounge', () => {
    const chat = (id: string, updatedAt: number, over: object = {}) => ({ id, active: true, updatedAt, metadata: {}, ...over }) as any;
    const leave = (names: Array<string | [string, string]>, sessions: any[] = [], over: object = {}) => resolveLoungeExit({
        history: { index: names.length - 1, routes: names.map((item) => (typeof item === 'string' ? { name: item } : { name: item[0], params: { id: item[1] } })) },
        sessions, lockedSessionIds: [], lockedUnlocked: false, ...over,
    });

    it('goes back over every lounge page at once', () => {
        expect(leave(['new/index', 'briefings/index'])).toEqual({ kind: 'back', count: 1 });
        expect(leave(['settings/index', 'briefings/index', 'briefings/[id]', 'briefings/index'])).toEqual({ kind: 'back', count: 3 });
        expect(leave([['session/[id]', 'a'], 'briefings/index'], [chat('a', 1)])).toEqual({ kind: 'back', count: 1 });
    });
    it('never returns to the landing page, which would lead straight back', () => {
        expect(leave(['index', 'briefings/index'])).toEqual({ kind: 'new' });
        expect(leave(['index', 'briefings/index'], [chat('a', 1), chat('b', 9), chat('c', 3)])).toEqual({ kind: 'session', sessionId: 'b' });
        expect(resolveLoungeExit({ history: undefined, sessions: [], lockedSessionIds: [], lockedUnlocked: false })).toEqual({ kind: 'new' });
    });
    it('opens no chat that is archived, locked, asleep, gone or a worker', () => {
        const shut = [chat('archived', 9, { metadata: { lifecycleState: 'archived' } }), chat('locked', 8), chat('asleep', 7, { active: false }), chat('worker', 6, { metadata: { orchestration: { role: 'worker' } } })];
        const locks = { lockedSessionIds: ['locked'] };
        expect(leave(['briefings/index'], shut, locks)).toEqual({ kind: 'new' });
        expect(leave(['briefings/index'], shut, { ...locks, lockedUnlocked: true })).toEqual({ kind: 'session', sessionId: 'locked' });
        expect(leave(['new/index', ['session/[id]', 'locked'], ['session/[id]', 'gone'], 'briefings/index'], shut, locks)).toEqual({ kind: 'back', count: 3 });
    });
});

describe('the questions under the ask box', () => {
    const words = { pending: 'Pending?', issue: 'Issue?', knowledge: 'Knowledge?', staff: 'Staff?', week: 'Week?', followUp: 'Follow up?', risks: 'Risks?', meeting: 'Meeting?' };
    const ask = (askPrompts: string[] | null, over: object = {}) => resolveLoungeAskPrompts({ latest: askPrompts && { askPrompts }, pendingReviewCount: 0, hasSharedKnowledge: false, hasDigitalStaff: false, words, ...over });
    const texts = (prompts: ReturnType<typeof ask>) => prompts.map((prompt) => prompt.text);

    it('are never fewer than four, even in an empty room', () => {
        expect(texts(ask(null))).toEqual(['Week?', 'Follow up?', 'Risks?', 'Meeting?']);
        expect(texts(ask([]))).toEqual(['Issue?', 'Week?', 'Follow up?', 'Risks?']);
    });
    it('begin with the issue\'s own, each once', () => {
        expect(ask([' One? ', 'one？', '', 'Two?'])).toEqual([{ kind: 'printed', text: 'One?' }, { kind: 'printed', text: 'Two?' }, { kind: 'issue', text: 'Issue?' }, { kind: 'week', text: 'Week?' }]);
        expect(texts(ask(['1', '2', '3', '4', '5', '6'], { pendingReviewCount: 3 }))).toEqual(['1', '2', '3', '4', '5', '6']);
        expect(texts(ask(['week']))).toEqual(['week', 'Issue?', 'Follow up?', 'Risks?']);
    });
    it('are about what the room has today', () => {
        expect(texts(ask([], { pendingReviewCount: 2, hasSharedKnowledge: true, hasDigitalStaff: true }))).toEqual(['Pending?', 'Issue?', 'Knowledge?', 'Staff?']);
        expect(texts(ask(null, { hasDigitalStaff: true }))).toEqual(['Staff?', 'Week?', 'Follow up?', 'Risks?']);
    });
    it('take the facts along, within bounds', () => {
        expect(withLoungeFacts('Q', 'Facts', [' a\n b ', ''])).toBe('Q\n\nFacts\n- a b');
        expect(withLoungeFacts('Q', 'Facts', [])).toBe('Q');
        expect(withLoungeFacts('Q', 'Facts', Array(20).fill('x')).split('\n')).toHaveLength(11);
    });
});
