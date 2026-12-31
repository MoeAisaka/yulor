import { beforeEach, describe, expect, it, vi } from 'vitest';

const requests = vi.hoisted(() => [] as Array<{ path: string; method: string; body: any; answer: (value: unknown) => void; fail: (error: unknown) => void }>);
vi.mock('./apiAccounts', () => ({
    accountRequest: (path: string, init?: any) => new Promise((answer, fail) => requests.push({ path, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body) : undefined, answer, fail })),
    getAccountRequestScopeKey: () => 'server|me',
}));
vi.mock('@/utils/lmc/seasonalSkin', () => ({ isSeasonalSkin: () => false, setSeasonalSkinPreference: vi.fn() }));

import { equippedShellSkinOf, getHonorStoreSnapshot, refreshMyHonors, resetMainShellSkin, resetMemberHonorsStoreForTests, saveMyHonorCosmetics } from './useMemberHonors';

const cosmetics = { frameId: null, bannerId: null, titleId: null, bubbleId: null, featuredBadgeId: null, showcaseBadgeIds: [] };
const palette = (id: string) => ({ light: { id }, dark: { id } });
const item = (id: string) => ({ id: `shop_item:${id}`, kind: 'shell_skin', cosmeticId: `shell_skin:custom_${id}`, owned: true, shellSkinConfig: palette(id) });
const mine = (worn: string | null) => ({ accountId: 'me', cosmetics, communityConfig: {}, shopItems: [item('old'), item('new')], equippedShellSkinId: worn && `shell_skin:custom_${worn}`, equippedShellSkin: worn && palette(worn) });
const settle = async () => { for (let i = 0; i < 12; i += 1) await Promise.resolve(); };
const reads = () => requests.filter((request) => request.method === 'GET' && request.path.startsWith('/v1/lmc/honors/me?'));
const writes = () => requests.filter((request) => request.method === 'PUT');
const worn = () => getHonorStoreSnapshot().myHonors?.equippedShellSkinId ?? null;

beforeEach(() => { requests.length = 0; resetMemberHonorsStoreForTests(); });

describe('saving what the shell wears while one’s honors are loading', () => {
    it('drops an answer asked for before the reset, and asks again', async () => {
        const first = refreshMyHonors();
        reads()[0].answer(mine('old'));
        await first;
        expect(worn()).toBe('shell_skin:custom_old');

        const late = refreshMyHonors();
        const reset = resetMainShellSkin();
        await settle();
        expect(writes()[0].body).toEqual({ shellSkinId: null });
        writes()[0].answer({ cosmetics });
        await reset;
        expect(worn()).toBeNull();
        expect(reads()).toHaveLength(3);

        // The old picture arrives last, and changes nothing. Whoever waited for it gets the new one.
        reads()[1].answer(mine('old'));
        await settle();
        expect(worn()).toBeNull();
        expect(equippedShellSkinOf(getHonorStoreSnapshot().myHonors)).toBeNull();
        reads()[2].answer(mine(null));
        expect((await late)?.equippedShellSkinId).toBeNull();
        expect(worn()).toBeNull();
    });

    it('takes the fresh answer when the first load itself was overtaken', async () => {
        void refreshMyHonors();
        const equip = saveMyHonorCosmetics({ shellSkinId: 'shell_skin:custom_new' });
        await settle();
        writes()[0].answer({ cosmetics });
        await equip;
        reads()[1].answer(mine('new'));
        await settle();
        reads()[0].answer(mine('old'));
        await settle();
        expect(worn()).toBe('shell_skin:custom_new');
    });

    it('does not let the answer to an older save undo a newer one', async () => {
        const first = refreshMyHonors();
        reads()[0].answer(mine(null));
        await first;
        const older = saveMyHonorCosmetics({ shellSkinId: 'shell_skin:custom_old' });
        const newer = saveMyHonorCosmetics({ shellSkinId: 'shell_skin:custom_new' });
        await settle();
        writes()[1].answer({ cosmetics });
        await newer;
        writes()[0].answer({ cosmetics });
        await older;
        expect(worn()).toBe('shell_skin:custom_new');
        reads().at(-1)!.answer(mine('new'));
        await settle();
        expect(worn()).toBe('shell_skin:custom_new');
    });

    it('leaves everything as it was when the save fails', async () => {
        const first = refreshMyHonors();
        reads()[0].answer(mine('old'));
        await first;
        const reset = resetMainShellSkin();
        await settle();
        writes()[0].fail(new Error('SAMPLE_FAILURE'));
        await expect(reset).rejects.toThrow('SAMPLE_FAILURE');
        expect(worn()).toBe('shell_skin:custom_old');
    });
});
