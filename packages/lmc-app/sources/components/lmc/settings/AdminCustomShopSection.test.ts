import * as React from 'react';
// @ts-expect-error local renderer has no declarations
import { act, create } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({ list: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), hide: vi.fn(), review: vi.fn(), show: vi.fn() }));

vi.mock('react-native', () => ({ Image: 'Image', View: 'View', TextInput: 'TextInput', Platform: { OS: 'web' } }));
vi.mock('@expo/vector-icons', () => ({ Ionicons: 'Ionicons' }));
vi.mock('@/components/InteractionPressable', () => ({ InteractionPressable: 'Pressable' }));
vi.mock('@/components/ImagePreviewModal', () => ({ openImagePreview: vi.fn() }));
vi.mock('@/components/StyledText', () => ({ Text: 'Text' }));
vi.mock('@/components/Switch', () => ({ Switch: 'Switch' }));
vi.mock('@/constants/Typography', () => ({ Typography: { default: () => ({}) } }));
vi.mock('@/text', () => ({ getCurrentLanguage: () => 'en' }));
vi.mock('@/components/ui/tokens', () => ({ uiSettingsFont: {}, uiSpace: {} }));
vi.mock('react-native-unistyles', () => ({ useUnistyles: () => ({ theme: { dark: false, colors: {} } }) }));
vi.mock('../lmcColors', () => ({ lmcColors: () => ({}) }));
vi.mock('../honors/shopImagePicker', () => ({ pickShopImage: async (done: (result: unknown) => void) => done({ mimeType: 'image/png', base64: 'AAAA', src: 'data:image/png;base64,AAAA' }) }));
vi.mock('@/sync/apiAccounts', () => ({ accountRequest: vi.fn(), getAccountRequestScopeKey: () => null }));
vi.mock('@/sync/apiHonors', async (load) => ({
    ...(await load<typeof import('@/sync/apiHonors')>()),
    adminListShopItems: api.list,
    adminCreateCustomShopItem: api.create,
    adminUpdateCustomShopItem: api.update,
    adminDeleteCustomShopItem: api.remove,
    adminSetBuiltinShopItemHidden: api.hide,
    adminReviewWorkshopItem: api.review,
    withdrawMyWorkshopItem: vi.fn(),
    isPublicBannerId: (id: unknown) => typeof id === 'string' && id.startsWith('banner:'),
    SHOP_ASSET_IMAGE_MIMES: ['image/png', 'image/webp', 'image/gif', 'image/jpeg'],
    SHOP_MAX_ASSET_BYTES: 12,
    SHOP_RARITY_TAGS: ['common', 'featured', 'limited', 'collab'],
}));
vi.mock('@/sync/useMemberHonors', () => ({ refreshHonorDirectory: vi.fn(), refreshMyHonors: vi.fn(), useHonorAssetUrl: (url: string | null) => (url ? `blob:${url}` : null) }));
vi.mock('../honors/CustomCosmeticImage', () => ({ CUSTOM_FRAME_SCALE: { min: 1, max: 1.75, fallback: 1.32 }, CUSTOM_FRAME_OFFSET: { min: -0.25, max: 0.25, fallback: 0 } }));
vi.mock('../honors/BubbleStudio', () => ({
    BubbleStudioFields: (props: any) => React.createElement('BubbleStudio', props),
    bubbleDraftFrom: (existing: any) => ({ background: null, sticker: null, keepBackground: true, keepSticker: true, tint: existing?.tint ?? 'auto', scrim: existing?.scrim ?? 0.72 }),
    bubbleDraftArt: (draft: any, existing: any) => {
        const background = Boolean(draft.background) || (draft.keepBackground && Boolean(existing?.assetUrl));
        const sticker = Boolean(draft.sticker) || (draft.keepSticker && Boolean(existing?.stickerAssetUrl));
        return { background, sticker, any: background || sticker, changed: true };
    },
}));
vi.mock('../honors/MemberFramedAvatar', () => ({ MemberFramedAvatar: 'MemberFramedAvatar' }));
vi.mock('../honors/ProfileBannerArt', () => ({ ProfileBannerArt: 'ProfileBannerArt' }));
vi.mock('../honors/ShopItemPreview', () => ({ ShopItemPreview: 'ShopItemPreview' }));
vi.mock('../honors/ShopRarityPill', () => ({ ShopRarityPill: 'ShopRarityPill' }));
vi.mock('../honors/HonorTitleBadge', () => ({ HonorTitleBadge: 'HonorTitleBadge', titlePlaqueKey: () => 'plain' }));
vi.mock('../honors/UserMessageBubbleShell', () => ({ UserMessageBubbleShell: 'UserMessageBubbleShell', clampBubbleScrim: (v: number | null | undefined) => v ?? 0.72 }));
vi.mock('../honors/HonorBadgePill', () => ({ honorBadgeInk: () => ({}) }));
vi.mock('./holidayFrameState', () => ({ useOwnTierAvatar: () => ({ avatarUrl: null, fallbackInitial: 'A' }) }));
vi.mock('./settingsPrimitives', () => ({
    SettingsBadge: 'SettingsBadge', SettingsButton: 'SettingsButton', SettingsCard: 'SettingsCard',
    useSettingsTokens: () => ({ theme: { colors: {} }, tones: { accent: {}, danger: {} }, radius: {} }),
}));

vi.mock('../UtilityDialog', () => ({ UtilityDialog: 'UtilityDialog' }));
vi.mock('../Toast', () => ({ showToast: vi.fn() }));
vi.mock('@/modal', () => ({ Modal: { show: api.show } }));

import { AdminCustomShopSection, parseShopImage } from './AdminCustomShopSection';

const mascot = {
    id: 'shop_item:custom_mascot', kind: 'frame', cost: 360, nameZh: '联名萌猫框', nameEn: 'Collab Mascot', descriptionZh: '', descriptionEn: '', cosmeticId: 'shop:custom_frame_mascot',
    custom: true, badgeTextZh: '联名限定', badgeTextEn: null, rarityTag: 'collab', assetUrl: '/a.png', frameScale: 1.4, frameOffsetY: 0, hidden: false, sortOrder: 10, ownerCount: 2,
};
const builtin = { id: 'shop_item:frame_neko_ears', kind: 'frame', cost: 260, nameZh: 'n', nameEn: 'Neko', descriptionZh: '', descriptionEn: '', cosmeticId: 'shop:frame_neko_ears', ownerCount: 1 };

async function render() {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    let tree: any;
    await act(async () => { tree = create(React.createElement(AdminCustomShopSection)); });
    const all = (id: string) => tree.root.findAll((n: any) => typeof n.type === 'string' && (n.props.testID === id || n.props['data-testid'] === id));
    return {
        all,
        press: (id: string) => act(async () => { await all(id)[0].props.onPress(); }),
        type: (id: string, value: string) => act(async () => all(id)[0].props.onChangeText(value)),
        slide: (id: string, value: string) => act(async () => all(id)[0].props.onChange({ target: { value } })),
    };
}

beforeEach(() => {
    vi.clearAllMocks();
    api.list.mockResolvedValue({ communityConfig: {}, hiddenBuiltinIds: [builtin.id], items: [mascot, builtin] });
    for (const spy of [api.create, api.update, api.remove, api.hide, api.review]) spy.mockResolvedValue({ success: true });
});

describe('AdminCustomShopSection', () => {
    it('shows alignment before saving, and sends only what an edit may change', async () => {
        const ui = await render();
        await ui.press('shop-edit-shop_item:custom_mascot');
        await ui.slide('shop-frame-scale', '1.6');
        await ui.press('shop-frame-scale-more');
        await ui.slide('shop-frame-offset', '-0.9');
        expect(ui.all('shop-frame-preview-104')[0].props.previewOverride).toEqual({ assetSrc: 'blob:/a.png', frameScale: 1.61, frameOffsetY: -0.25 });
        expect(api.update).not.toHaveBeenCalled();
        await ui.type('shop-form-nameEn', ' ');
        await ui.press('shop-form-save');
        const [id, body] = api.update.mock.calls[0];
        expect(id).toBe(mascot.id);
        expect(body).toMatchObject({ frameScale: 1.61, frameOffsetY: -0.25, cost: 360, rarityTag: 'collab', badgeTextZh: '联名限定' });
        for (const key of ['image', 'nameEn', 'slug', 'kind', 'titleZh']) expect(body).not.toHaveProperty(key);
        expect(ui.all('shop-form')).toHaveLength(0);
    });

    it('creates a title without a picture, but never a frame without one', async () => {
        const ui = await render();
        await ui.press('shop-studio-new');
        await ui.type('shop-form-nameZh', '夜航者');
        expect(ui.all('shop-form-save')[0].props.disabled).toBe(true);
        await ui.press('shop-form-kind-title');
        await ui.type('shop-form-cost', '12.5');
        expect(ui.all('shop-form-save')[0].props.disabled).toBe(true);
        await ui.type('shop-form-cost', '120');
        await ui.type('shop-form-slug', 'night-pilot');
        await ui.press('shop-form-save');
        expect(api.create).toHaveBeenCalledWith(expect.objectContaining({ slug: 'night-pilot', kind: 'title', cost: 120, titleZh: '夜航者', titleEn: '夜航者', titlePalette: 'auto', titleEffect: 'none', titleIconPosition: 'left' }));
        for (const key of ['frameScale', 'stickerImage', 'clearSticker']) expect(api.create.mock.calls[0][0]).not.toHaveProperty(key);
    });

    it('dresses a new title and shows it large and small on both themes', async () => {
        const ui = await render();
        await ui.press('shop-studio-new');
        await ui.press('shop-form-kind-title');
        await ui.type('shop-form-nameZh', '夜航者');
        await ui.type('shop-form-nameEn', 'Night pilot');
        await ui.type('shop-form-slug', 'night-pilot');
        for (const id of ['palette-jade_mist', 'effect-metallic', 'icon-pick', 'icon-right']) await ui.press(`shop-form-title-${id}`);
        const badges = ui.all('shop-form-title-preview')[0].findAllByType('HonorTitleBadge' as any);
        expect(badges.map((n: any) => [n.props.forceScheme, n.props.size, n.props.label])).toEqual([['light', 'md', 'Night pilot'], ['light', 'sm', 'Night pilot'], ['dark', 'md', 'Night pilot'], ['dark', 'sm', 'Night pilot']]);
        expect(badges[0].props.titleStyle).toEqual({ palette: 'jade_mist', effect: 'metallic', iconPosition: 'right', iconUrl: 'data:image/png;base64,AAAA' });
        await ui.press('shop-form-save');
        expect(api.create.mock.calls[0][0]).toMatchObject({ kind: 'title', titlePalette: 'jade_mist', titleEffect: 'metallic', titleIconPosition: 'right', stickerImage: { mimeType: 'image/png', base64: 'AAAA' } });
    });

    it('starts from a saved title’s look, and clears its icon only when asked', async () => {
        const saved = { ...mascot, id: 'shop_item:custom_sage', kind: 'title', cosmeticId: 'title:custom_sage', assetUrl: null, titleZh: '智者', titleEn: 'Sage', stickerAssetUrl: '/st.png', titlePalette: 'cyber_violet', titleEffect: 'shimmer', titleIconPosition: 'right' };
        api.list.mockResolvedValue({ communityConfig: {}, hiddenBuiltinIds: [], items: [saved] });
        const ui = await render();
        await ui.press('shop-edit-shop_item:custom_sage');
        await ui.press('shop-form-save');
        expect(api.update.mock.calls[0][1]).toMatchObject({ titlePalette: 'cyber_violet', titleEffect: 'shimmer', titleIconPosition: 'right' });
        for (const key of ['stickerImage', 'clearSticker']) expect(api.update.mock.calls[0][1]).not.toHaveProperty(key);
        await ui.press('shop-edit-shop_item:custom_sage');
        await ui.press('shop-form-title-icon-clear');
        await ui.press('shop-form-title-icon-restore');
        await ui.press('shop-form-title-icon-clear');
        await ui.press('shop-form-save');
        expect(api.update.mock.calls[1][1]).toMatchObject({ clearSticker: true });
    });

    it('keeps the form open and says why when saving fails', async () => {
        api.update.mockRejectedValue(new Error('refused'));
        const ui = await render();
        await ui.press('shop-edit-shop_item:custom_mascot');
        await ui.press('shop-form-save');
        expect(ui.all('shop-form')).toHaveLength(1);
        expect(ui.all('shop-studio-error')[0].props.children).toBe('refused');
    });

    it('asks before deleting, and curates the built-in shelf', async () => {
        const ui = await render();
        await ui.press('shop-delete-shop_item:custom_mascot');
        expect(api.remove).not.toHaveBeenCalled();
        expect(ui.all('shop-delete-shop_item:custom_mascot')[0].props.label).toContain('refund 2');
        await ui.press('shop-delete-shop_item:custom_mascot');
        expect(api.remove).toHaveBeenCalledWith(mascot.id);
        await ui.press('shop-toggle-shop_item:custom_mascot');
        expect(api.update).toHaveBeenCalledWith(mascot.id, { hidden: true });
        const shelf = ui.all(`shop-builtin-switch-${builtin.id}`)[0];
        expect(shelf.props.value).toBe(false);
        await act(async () => shelf.props.onValueChange(true));
        expect(api.hide).toHaveBeenCalledWith(builtin.id, false);
    });

    it('creates a bubble from a sticker alone, with its tint and scrim', async () => {
        const ui = await render();
        await ui.press('shop-studio-new');
        await ui.press('shop-form-kind-bubble');
        await ui.type('shop-form-nameZh', '联名贴纸气泡');
        await ui.type('shop-form-slug', 'sticker-bubble');
        expect(ui.all('shop-form-save')[0].props.disabled).toBe(true);
        const studio = () => ui.all('shop-form')[0].findByType('BubbleStudio' as any);
        await act(async () => studio().props.onChange({ sticker: { mimeType: 'image/png', base64: 'AAAA', src: 'data:image/png;base64,AAAA' }, tint: 'rose', scrim: 0.6 }));
        expect(ui.all('shop-form-save')[0].props.disabled).toBe(false);
        await ui.press('shop-form-save');
        const body = api.create.mock.calls[0][0];
        expect(body).toMatchObject({ slug: 'sticker-bubble', kind: 'bubble', bubbleTint: 'rose', bubbleScrim: 0.6, stickerImage: { mimeType: 'image/png', base64: 'AAAA' } });
        for (const key of ['image', 'clearImage', 'clearSticker', 'frameScale']) expect(body).not.toHaveProperty(key);
    });

    it('clears one saved picture of a bubble, but never both', async () => {
        const saved = { ...mascot, id: 'shop_item:custom_glow', kind: 'bubble', cosmeticId: 'bubble:custom_glow', assetUrl: '/bg.png', stickerAssetUrl: '/st.png', bubbleTint: 'blue', bubbleScrim: 0.8 };
        api.list.mockResolvedValue({ communityConfig: {}, hiddenBuiltinIds: [], items: [saved] });
        const ui = await render();
        await ui.press('shop-edit-shop_item:custom_glow');
        const studio = () => ui.all('shop-form')[0].findByType('BubbleStudio' as any);
        expect(studio().props.existing).toEqual({ assetUrl: '/bg.png', stickerAssetUrl: '/st.png', tint: 'blue', scrim: 0.8 });
        await act(async () => studio().props.onChange({ keepBackground: false, keepSticker: false }));
        expect(ui.all('shop-form-save')[0].props.disabled).toBe(true);
        await act(async () => studio().props.onChange({ keepSticker: true }));
        await ui.press('shop-form-save');
        const body = api.update.mock.calls[0][1];
        expect(body).toMatchObject({ clearImage: true, bubbleTint: 'blue', bubbleScrim: 0.8 });
        expect(body).not.toHaveProperty('clearSticker');
    });

    it('checks type and size before an image is accepted', () => {
        expect(parseShopImage('data:image/png;base64,AAAAAAAAAAAAAAAA')).toMatchObject({ mimeType: 'image/png', base64: 'AAAAAAAAAAAAAAAA' });
        expect(parseShopImage('data:image/jpg;base64,AAAA')).toMatchObject({ mimeType: 'image/jpeg' });
        expect(parseShopImage('data:image/png;base64,AAAAAAAAAAAAAAAAAA==')).toBe('size');
        expect(parseShopImage('data:image/svg+xml;base64,AAAA')).toBe('type');
        expect(parseShopImage('data:text/plain,hi')).toBe('read');
    });

    describe('Creative Workshop', () => {
        const made = (id: string, extra = {}) => ({
            id: `shop_item:ws_${id}`, kind: 'frame', cost: 300, nameZh: id, nameEn: id, descriptionZh: '', descriptionEn: '', cosmeticId: `shop:custom_frame_ws_${id}`,
            custom: true, source: 'workshop', reviewStatus: 'published', creatorName: 'Mika', creatorDepartment: 'Design', royaltyPerSale: 60, salesCount: 0, totalRoyaltyPaid: 0, ownerCount: 0, ...extra,
        });
        const text = (node: any) => [node.props.children].flat().join('');

        it('queues pending submissions at the top, keeps them out of the list below, and reloads after a decision', async () => {
            const waiting = made('fox', { reviewStatus: 'pending', updatedAt: 1735000123456 });
            api.list.mockResolvedValue({ communityConfig: {}, hiddenBuiltinIds: [], pendingWorkshopCount: 1, items: [mascot, waiting, made('owl'), builtin] });
            const ui = await render();
            const queue = ui.all('workshop-review-queue')[0];
            expect(queue.findAllByType('Text').map(text)[0]).toBe('Workshop review queue (1)');
            expect(ui.all('workshop-review-shop_item:ws_fox')).toHaveLength(1);
            // The pending item is decided in the queue, not edited or shelved below.
            expect(ui.all('shop-custom-shop_item:ws_fox')).toHaveLength(0);
            expect(ui.all('shop-custom-shop_item:ws_owl')).toHaveLength(1);
            expect(ui.all('shop-edit-shop_item:ws_owl')).toHaveLength(0);
            expect(ui.all('shop-custom-shop_item:custom_mascot')).toHaveLength(1);
            expect(ui.all('shop-edit-shop_item:custom_mascot')).toHaveLength(1);
            // The queue comes before the studio's own items.
            const order = ui.all('community-shop-studio')[0].findAll((n: any) => typeof n.type === 'string' && /^(workshop-review-queue|shop-custom-)/.test(n.props.testID ?? '')).map((n: any) => n.props.testID);
            expect(order[0]).toBe('workshop-review-queue');

            api.list.mockResolvedValue({ communityConfig: {}, hiddenBuiltinIds: [], items: [mascot, made('fox'), made('owl'), builtin] });
            await ui.press('workshop-approve-shop_item:ws_fox');
            expect(api.review).toHaveBeenCalledWith('shop_item:ws_fox', { decision: 'approve', expectedUpdatedAt: 1735000123456 });
            expect(api.list).toHaveBeenCalledTimes(2);
            expect(ui.all('workshop-review-shop_item:ws_fox')).toHaveLength(0);
            expect(ui.all('workshop-review-empty')).toHaveLength(1);
            expect(ui.all('shop-custom-shop_item:ws_fox')).toHaveLength(1);
        });

        it('queues a new version of a live item while the live item stays manageable, and opens its history', async () => {
            const revision = { nameZh: 'fox2', nameEn: 'fox2', descriptionZh: '', descriptionEn: '', badgeTextZh: null, badgeTextEn: null, rarityTag: 'common', assetUrl: '/new.png', frameScale: 1.4, frameOffsetY: 0, targetVersion: 3, updatedAt: 99, changeNote: 'Softer', reviewStatus: 'pending', rejectionNote: null };
            api.list.mockResolvedValue({ communityConfig: {}, hiddenBuiltinIds: [], items: [
                made('fox', { version: 2, updatedAt: 50, pendingRevision: revision }),
                made('owl', { version: 1, pendingRevision: { ...revision, reviewStatus: 'rejected' } }),
            ] });
            const ui = await render();
            expect(ui.all('workshop-review-queue')[0].findAllByType('Text').map(text)[0]).toBe('Workshop review queue (1)');
            expect(ui.all('shop-custom-shop_item:ws_fox')).toHaveLength(1);
            expect(ui.all('shop-workshop-version-shop_item:ws_fox')[0].props.label).toBe('v2');
            expect(ui.all('workshop-review-shop_item:ws_owl')).toHaveLength(0);
            await ui.press('workshop-approve-shop_item:ws_fox');
            expect(api.review).toHaveBeenCalledWith('shop_item:ws_fox', { decision: 'approve', expectedUpdatedAt: 99 });
            await ui.press('shop-versions-shop_item:ws_fox');
            const { props } = api.show.mock.lastCall![0];
            expect(props.item.id).toBe('shop_item:ws_fox');
            // A rollback made in the dialog reloads this list.
            const before = api.list.mock.calls.length;
            await act(async () => { props.onChanged(); });
            expect(api.list.mock.calls.length).toBe(before + 1);
        });

        it('stays calm with nothing to review', async () => {
            const ui = await render();
            expect(ui.all('workshop-review-queue')[0].findAllByType('Text').map(text)).toEqual(['Workshop review queue (0)', 'No submissions are waiting for review.']);
        });

        it('marks workshop items with their author, sales and royalties, and warns before deleting one', async () => {
            api.list.mockResolvedValue({ communityConfig: {}, hiddenBuiltinIds: [], items: [mascot, made('owl', { salesCount: 3, totalRoyaltyPaid: 180, ownerCount: 3 })] });
            const ui = await render();
            expect(ui.all('shop-workshop-badge-shop_item:ws_owl')[0].props.label).toBe('Workshop');
            expect(text(ui.all('shop-workshop-summary-shop_item:ws_owl')[0])).toBe('Mika · Design · 3 sold · 180 royalties paid');
            expect(ui.all('shop-workshop-badge-shop_item:custom_mascot')).toHaveLength(0);
            expect(ui.all('shop-workshop-delete-note-shop_item:ws_owl')).toHaveLength(0);

            await ui.press('shop-delete-shop_item:ws_owl');
            expect(api.remove).not.toHaveBeenCalled();
            expect(ui.all('shop-delete-shop_item:ws_owl')[0].props.label).toBe('Delete, refund 3 and claw back royalties');
            expect(text(ui.all('shop-workshop-delete-note-shop_item:ws_owl')[0])).toBe('Deleting refunds buyers in full and claws back the royalties the creator earned.');
            await ui.press('shop-delete-shop_item:ws_owl');
            expect(api.remove).toHaveBeenCalledWith('shop_item:ws_owl');

            // An admin-made item keeps its plain confirmation.
            await ui.press('shop-delete-shop_item:custom_mascot');
            expect(ui.all('shop-delete-shop_item:custom_mascot')[0].props.label).toBe('Delete and refund 2');
        });
    });
});
