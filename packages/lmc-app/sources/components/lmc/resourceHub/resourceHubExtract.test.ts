import { describe, expect, it, vi } from 'vitest';

vi.mock('@/sync/sync', () => ({ sync: { getCredentials: () => null } }));
vi.mock('@/sync/serverConfig', () => ({ getServerUrl: () => 'https://yulor.example' }));

import {
    buildHubPrefill, extractHubTargets, isPrivateHost, newestSameNameFile, prefillDescription, prefillName, prefillType, publishableUrl, replyIdFor, savedFilesForReply, type HubTarget,
} from './resourceHubExtract';

const A = '11111111-1111-4111-8111-111111111111';
const B = '22222222-2222-4222-8222-222222222222';
const C = '33333333-3333-4333-8333-333333333333';
const meta = (id: string, name: string, size = 2048) => ({ id, name, size, messageId: 'tool' });
const fileMessage = (id: string, assetId: string, name: string, size = 2048) => ({ id, kind: 'tool-call', createdAt: 1, children: [], tool: { name: 'file', input: { assetId, name, size } } }) as never;
const text = (id: string, value: string, extra = {}) => ({ id, kind: 'agent-text', createdAt: 1, text: value, ...extra }) as never;
const user = (id: string) => ({ id, kind: 'user-text', createdAt: 1, text: 'go' }) as never;
const link = (url: string, label = ''): HubTarget => ({ kind: 'link', key: url, url, label });

describe('finding what a reply can publish', () => {
    it('takes pages up to 10 MiB and leaves other files alone', () => {
        const targets = extractHubTargets('Done.', [meta(A, 'Weekly.HTML'), meta(B, 'data.csv'), meta(C, 'huge.htm', 10 * 1024 * 1024 + 1)]);
        expect(targets).toEqual([expect.objectContaining({ kind: 'hosted_html', fileId: A, filename: 'Weekly.HTML' })]);
    });

    it('uses the link text of a page once and never lists the saved file as a link', () => {
        const targets = extractHubTargets(`See [Launch report](/saved-files/${A}) or https://yulor.example/saved-files/${A}`, [meta(A, 'launch.html')]);
        expect(targets).toHaveLength(1);
        expect(targets[0]).toMatchObject({ kind: 'hosted_html', label: 'Launch report' });
    });

    it('recognises an older page by its link text', () => {
        expect(extractHubTargets(`[old.html](/saved-files/${B}) and [notes.md](/saved-files/${C})`)).toEqual([expect.objectContaining({ fileId: B, filename: 'old.html', size: 0 })]);
    });

    it('reads links with parentheses, bare links and Chinese punctuation, each once', () => {
        const targets = extractHubTargets('看 [百科](https://wiki.example/a_(b))，再看 https://tool.example/x。\n**https://tool.example/x/**（https://c.example/y）');
        expect(targets.map((t) => t.kind === 'link' && t.url)).toEqual(['https://wiki.example/a_(b)', 'https://tool.example/x', 'https://c.example/y']);
    });

    it('ignores code and pictures but keeps an address alone in backticks', () => {
        const targets = extractHubTargets('```sh\ncurl https://api.example/v1\n```\nrun `curl https://b.example` at `http://10.0.0.8:3000` ![x](https://img.example/a.png)');
        expect(targets.map((t) => t.kind === 'link' && t.url)).toEqual(['http://10.0.0.8:3000/']);
    });

    it.each([
        'https://a.example/x?token=abc', 'https://a.example/x?access_token=abc', 'https://a.example/x?X-Amz-Signature=1', 'https://a.example/x?sig=1&sv=2', 'https://a.example/#access_token=1',
        'https://a.example/x?api_key=1', 'https://user:pw@a.example/', 'http://localhost:8080/', 'http://127.0.0.1/', 'ftp://a.example/x', 'javascript:alert(1)', `https://other.example/saved-files/${A}`,
    ])('refuses %s', (url) => { expect(publishableUrl(url)).toBeNull(); });

    it.each(['https://a.example/x?page=2', 'https://a.example/x?design=1&keyword=sign', 'http://192.168.1.20/board'])('accepts %s', (url) => { expect(publishableUrl(url)).toBe(url); });

    it('tells office addresses from public ones', () => {
        expect(['10.1.2.3', '172.20.0.1', '192.168.0.2', '100.100.1.1', 'wiki.lan', 'intranet', '[fd00::1]'].every(isPrivateHost)).toBe(true);
        expect(['172.32.0.1', '8.8.8.8', 'docs.example.com', '[2001:db8::1]'].some(isPrivateHost)).toBe(false);
    });
});

describe('describing it', () => {
    it('prefers a telling link text, then the file name, then the heading or address', () => {
        const page = (label: string, filename = 'q3_growth-report.html'): HubTarget => ({ kind: 'hosted_html', key: 'k', fileId: A, filename, size: 1, label });
        expect(prefillName(page('Growth in Q3'), '# Title', true)).toBe('Growth in Q3');
        expect(prefillName(page('打开'), '# Title', true)).toBe('q3 growth report');
        expect(prefillName(link('https://a.example/board/', 'here'), '# Team board', true)).toBe('Team board');
        expect(prefillName(link('https://a.example/board/'), '# Team board', false)).toBe('a.example/board');
        expect(prefillName(page('长'.repeat(90)), '', true)).toHaveLength(60);
    });

    it('takes the first sentence that says something, within 250 characters', () => {
        expect(prefillDescription('# Report\n\n[open](https://a.example)\n\n| a | b |\n|---|---|\n\nThis **report** compares [three channels](https://b.example).\n\nMore.')).toBe('This report compares three channels.');
        expect(prefillDescription(`${'字'.repeat(249)}😀字`)).toBe('字'.repeat(249));
        expect(prefillDescription('')).toBe('');
    });

    it('picks project and type from the lists the hub offers', () => {
        const base = { markdown: 'Numbers for the Mobile App team, compared by week.', alone: true, projects: ['General', 'App', 'Mobile App'], types: ['Link', 'Report', 'Dashboard'] };
        const page: HubTarget = { kind: 'hosted_html', key: 'k', fileId: A, filename: 'weekly.html', size: 1, label: '' };
        expect(buildHubPrefill({ ...base, target: page })).toMatchObject({ project: 'Mobile App', type: 'Report', lanOnly: '是', accountRequired: '' });
        expect(buildHubPrefill({ ...base, markdown: 'x', lastProject: 'App', target: link('https://a.example/admin/login') })).toMatchObject({ project: 'App', type: 'Link', lanOnly: '', accountRequired: '是' });
        expect(buildHubPrefill({ ...base, markdown: 'x', target: link('http://192.168.1.9/live') })).toMatchObject({ project: 'General', lanOnly: '是' });
        expect(prefillType(page, 'Sales dashboard', base.types)).toBe('Dashboard');
        expect(prefillType(page, 'x', ['其他'])).toBe('其他');
    });
});

describe('files and replies of one turn', () => {
    // Newest first, as the store keeps them.
    const messages = [
        text('r2', `See [weekly.html](/saved-files/${A})`), fileMessage('t2', B, 'weekly.html'), user('u2'),
        text('r1', 'First version'), text('thought', 'hm', { isThinking: true }), fileMessage('t1', A, 'weekly.html'), user('u1'),
    ];

    it('includes unlinked files of the turn and linked files of earlier ones', () => {
        expect(savedFilesForReply(messages, 'r1', 'First version').map((f) => f.id)).toEqual([A]);
        expect(savedFilesForReply(messages, 'r2', `/saved-files/${A}`).map((f) => f.id)).toEqual([B, A]);
        expect(savedFilesForReply(messages, 'gone', '')).toEqual([]);
    });

    it('files a standalone card under the reply that closes its turn', () => {
        expect(replyIdFor(messages, 't1')).toBe('r1');
        expect(replyIdFor(messages, 'r2')).toBe('r2');
        expect(replyIdFor([fileMessage('t', A, 'a.html'), user('u')], 't')).toBe('t');
    });

    it('finds the newest upload under a name', () => {
        expect(newestSameNameFile(messages, 'Weekly.html')?.id).toBe(B);
        expect(newestSameNameFile(messages, 'other.html')).toBeNull();
    });
});
