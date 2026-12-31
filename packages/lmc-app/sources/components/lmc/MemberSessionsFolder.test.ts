// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

function dom(tag: string) {
    return ({ children, testID, onPress, accessibilityState }: any) => React.createElement(tag, { 'data-testid': testID, onClick: onPress, 'aria-checked': accessibilityState?.checked }, children);
}
vi.mock('@/sync/persistence', () => ({ loadSettings: () => ({ settings: {} }) }));
vi.mock('react-native', () => ({ Platform: { OS: 'web' }, View: dom('div') }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: () => null }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { colors: {} } }) }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: dom('button') }));
vi.mock('@/components/StyledText', () => ({ Text: dom('span') }));
vi.mock('@/components/ui/tokens', () => ({ lmcColors: () => ({}), uiFont: {}, uiRadius: {} }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ t: (key: string, args?: any) => key.split('.').pop() + (args ? `:${Object.values(args).join()}` : '') }));
vi.mock('./SmoothCollapsible', () => ({ SmoothChevron: () => null, SmoothCollapsible: ({ expanded, children }: any) => (expanded ? children : null) }));

import { MemberSessionsFolder } from './MemberSessionsFolder';

const group = (accountId: string, extra = {}): any => ({ accountId, accountName: accountId, hubs: [], sessions: [], archived: [], totalCount: 2, attentionCount: 0, ...extra });
const people = [group('Bo'), group('Cy')];
const staff = group('Ada', { identityKind: 'specialist', specialistId: 'sp_1', badgeNumber: 7 });
let host: HTMLDivElement;
let root: Root;
const $ = (id: string) => host.querySelector<HTMLElement>(`[data-testid="${id}"]`);
const press = (id: string) => act(async () => { $(id)!.click(); });
const show = (groups: any[], forceExpanded = false) => act(async () => { root.render(React.createElement(MemberSessionsFolder, { groups, forceExpanded, renderGroup: (item: any) => React.createElement('p', {}, item.accountName) })); });
const names = () => Array.from(host.querySelectorAll('p')).map((item) => item.textContent);

beforeEach(() => { vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true); host = document.createElement('div'); document.body.append(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); vi.unstubAllGlobals(); });

describe('the member sessions folder', () => {
    it('counts people and digital staff apart, and shows either on its own', async () => {
        await show([...people, staff]);
        expect([$('member-sessions-counts')!.textContent, names()]).toEqual(['counts:2,1', []]);
        await press('member-sessions-folder-toggle');
        expect(names()).toEqual(['Bo', 'Cy', 'Ada']);
        await press('member-sessions-identity-specialist');
        expect([names(), $('member-sessions-identity-specialist')!.getAttribute('aria-checked')]).toEqual([['Ada'], 'true']);
        await press('member-sessions-identity-human');
        expect(names()).toEqual(['Bo', 'Cy']);
        await show([staff]);
        expect([names(), $('member-sessions-none')!.textContent]).toEqual([[], 'none']);
        await press('member-sessions-identity-all');
        expect(names()).toEqual(['Ada']);
        await press('member-sessions-identity-specialist');
    });

    it('looks as it always did without digital staff, whatever was chosen before', async () => {
        await show(people, true);
        expect([$('member-sessions-counts')!.textContent, $('member-sessions-identity'), names()]).toEqual(['memberSessionsGroupMeta:2,4', null, ['Bo', 'Cy']]);
    });
});
