import * as React from 'react';
import { Platform, View } from 'react-native';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { uiSettingsFont, uiSpace } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import {
    adminCreateCustomShopItem,
    adminDeleteCustomShopItem,
    adminListShopItems,
    adminSetBuiltinShopItemHidden,
    adminUpdateCustomShopItem,
    SHOP_ASSET_IMAGE_MIMES,
    SHOP_MAX_ASSET_BYTES,
    SHOP_RARITY_TAGS,
    shopTitleStyle,
    type AdminShopItemView,
    type AdminShopResponse,
    type PointsShopItemKind,
    type ShopAssetImageMime,
    type ShopRarityTag,
} from '@/sync/apiHonors';
import { refreshHonorDirectory, refreshMyHonors, useHonorAssetUrl } from '@/sync/useMemberHonors';
import { BubbleStudioFields, bubbleDraftArt, bubbleDraftFrom, type BubbleDraft } from '../honors/BubbleStudio';
import { CUSTOM_FRAME_OFFSET, CUSTOM_FRAME_SCALE } from '../honors/CustomCosmeticImage';
import { honorCopy, honorZh, type HonorCopy } from '../honors/honorCopy';
import { MemberFramedAvatar } from '../honors/MemberFramedAvatar';
import { ProfileBannerArt } from '../honors/ProfileBannerArt';
import { ShopItemPreview } from '../honors/ShopItemPreview';
import { TitleDualPreview, TitleStyleFields, titleStyleDraftFrom, titleStyleOfDraft, type TitleStyleDraft } from '../honors/TitleStyleFields';
import { ShopRarityPill } from '../honors/ShopRarityPill';
import { WorkshopReviewQueue } from '../honors/WorkshopPanels';
import { awaitsWorkshopReview, openWorkshopVersions, VersionBadge, workshopVersionOf } from '../honors/WorkshopVersions';
import { Field, Input, Option } from './AdminSpecialMedalsSection';
import { useOwnTierAvatar } from './holidayFrameState';
import { SettingsBadge, SettingsButton, SettingsCard, useSettingsTokens } from './settingsPrimitives';

const KINDS: readonly PointsShopItemKind[] = ['frame', 'banner', 'bubble', 'title'];

type Run = (action: () => Promise<unknown>) => Promise<boolean>;

/** Admin only: create, align, price and shelve custom shop items, and curate the built-in ones. */
export function AdminCustomShopSection() {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const zh = honorZh();
    const copy = honorCopy(zh);
    const [data, setData] = React.useState<AdminShopResponse | null>(null);
    const [error, setError] = React.useState<string | null>(null);
    const [busy, setBusy] = React.useState(false);
    const [editing, setEditing] = React.useState<string | null>(null);

    const load = React.useCallback(async () => {
        try {
            setData(await adminListShopItems());
        } catch (cause) {
            setError(cause instanceof Error && cause.message ? cause.message : honorCopy().failed);
        }
    }, []);
    React.useEffect(() => { void load(); }, [load]);

    const run: Run = React.useCallback(async (action) => {
        setBusy(true);
        setError(null);
        try {
            await action();
            await load();
            void refreshHonorDirectory(true);
            void refreshMyHonors();
            return true;
        } catch (cause) {
            setError(cause instanceof Error && cause.message ? cause.message : honorCopy().failed);
            return false;
        } finally {
            setBusy(false);
        }
    }, [load]);

    const own = useOwnTierAvatar();
    // A first submission lives only in the review queue until it is decided. A new version of a live
    // item is queued too, while the live item itself stays in the list below.
    const pending = data?.items.filter(awaitsWorkshopReview) ?? [];
    const custom = data?.items.filter((item) => (item.custom || item.source === 'workshop') && !(item.source === 'workshop' && item.reviewStatus === 'pending')) ?? [];
    const builtin = data?.items.filter((item) => !item.custom && item.source !== 'workshop') ?? [];
    const hidden = new Set(data?.hiddenBuiltinIds ?? []);
    const close = () => setEditing(null);
    const meta = { ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() };
    const heading = { ...uiSettingsFont.item, color: colors.text, ...Typography.default('semiBold') };

    return (
        <View testID="community-shop-studio" style={{ gap: uiSpace.lg }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text accessibilityRole="header" style={heading}>{copy.studio}</Text>
                    <Text style={meta}>{copy.studioHint}</Text>
                </View>
                <SettingsButton testID="shop-studio-new" size="sm" icon="add" label={copy.newShopItem} disabled={busy || !data} onPress={() => setEditing('new')} />
            </View>
            {error ? <Text testID="shop-studio-error" accessibilityRole="alert" style={{ ...uiSettingsFont.body, color: tokens.tones.danger.fg, ...Typography.default() }}>{error}</Text> : null}
            {!data ? (
                error ? <SettingsButton testID="shop-studio-retry" size="sm" label={copy.retry} onPress={() => { setError(null); void load(); }} /> : <Text style={meta}>{copy.loadingPane}</Text>
            ) : null}
            {data ? <WorkshopReviewQueue items={pending} busy={busy} run={run} copy={copy} zh={zh} avatar={{ name: own.fallbackInitial, avatarUrl: own.avatarUrl }} /> : null}
            {editing === 'new' ? <ShopItemForm busy={busy} run={run} copy={copy} onClose={close} /> : null}
            {data && custom.length === 0 && editing !== 'new' ? <Text testID="shop-studio-empty" style={meta}>{copy.studioEmpty}</Text> : null}
            {custom.map((item) => (editing === item.id
                ? <ShopItemForm key={item.id} item={item} busy={busy} run={run} copy={copy} onClose={close} />
                : <CustomItemRow key={item.id} item={item} busy={busy} run={run} copy={copy} zh={zh} onEdit={() => setEditing(item.id)} />))}
            {builtin.length > 0 ? (
                <SettingsCard testID="shop-builtin-shelf">
                    <Text accessibilityRole="header" style={heading}>{copy.builtinShelf}</Text>
                    <Text style={meta}>{copy.builtinShelfHint}</Text>
                    {builtin.map((item) => {
                        const off = hidden.has(item.id);
                        const name = zh ? item.nameZh : item.nameEn;
                        return (
                            <View key={item.id} testID={`shop-builtin-${item.id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                                <Thumbnail item={item} zh={zh} faded={off} />
                                <View style={{ flex: 1, minWidth: 0 }}>
                                    <Text numberOfLines={1} style={{ ...uiSettingsFont.body, color: colors.text, ...Typography.default('semiBold') }}>{name}</Text>
                                    <Text numberOfLines={2} style={meta}>{[off ? copy.hidden : copy.cost(item.cost), copy.owners(item.ownerCount)].join(' · ')}</Text>
                                </View>
                                <Switch
                                    testID={`shop-builtin-switch-${item.id}`}
                                    accessibilityLabel={`${name} ${off ? copy.show : copy.hide}`}
                                    value={!off}
                                    disabled={busy}
                                    onValueChange={(on) => { void run(() => adminSetBuiltinShopItemHidden(item.id, !on)); }}
                                />
                            </View>
                        );
                    })}
                </SettingsCard>
            ) : null}
        </View>
    );
}

function Thumbnail({ item, zh, faded }: { item: AdminShopItemView; zh: boolean; faded?: boolean }) {
    const tokens = useSettingsTokens();
    const own = useOwnTierAvatar();
    return (
        <View style={{ width: 92, flexShrink: 0, borderRadius: tokens.radius.control, overflow: 'hidden', opacity: faded ? 0.5 : 1 }}>
            <ShopItemPreview compact item={item} zh={zh} name={own.fallbackInitial} avatarUrl={own.avatarUrl} />
        </View>
    );
}

function CustomItemRow({ item, busy, run, copy, zh, onEdit }: { item: AdminShopItemView; busy: boolean; run: Run; copy: HonorCopy; zh: boolean; onEdit: () => void }) {
    const { theme: { colors }, tones } = useSettingsTokens();
    const [confirming, setConfirming] = React.useState(false);
    const workshop = item.source === 'workshop';
    return (
        <SettingsCard testID={`shop-custom-${item.id}`}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <Thumbnail item={item} zh={zh} faded={item.hidden} />
                <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        <Text numberOfLines={1} style={{ ...uiSettingsFont.item, color: colors.text, flexShrink: 1, ...Typography.default('semiBold') }}>{zh ? item.nameZh : item.nameEn}</Text>
                        <ShopRarityPill item={item} zh={zh} />
                        {item.hidden ? <SettingsBadge label={copy.hidden} /> : null}
                        {workshop ? <SettingsBadge testID={`shop-workshop-badge-${item.id}`} icon="color-palette-outline" label={copy.shopWorkshop} /> : null}
                        {workshop ? <VersionBadge item={item} copy={copy} testID={`shop-workshop-version-${item.id}`} /> : null}
                        {workshop && item.reviewStatus === 'rejected' ? <SettingsBadge tone="danger" label={copy.workshopStatus.rejected} /> : null}
                    </View>
                    <Text numberOfLines={2} style={{ ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() }}>
                        {[copy.kinds[item.kind], copy.cost(item.cost), copy.owners(item.ownerCount)].join(' · ')}
                    </Text>
                    {workshop ? (
                        <Text testID={`shop-workshop-summary-${item.id}`} numberOfLines={2} style={{ ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() }}>
                            {[item.creatorName || copy.workshopAuthorUnknown, item.creatorDepartment, copy.workshopAdminStats(item.salesCount ?? 0, item.totalRoyaltyPaid ?? 0)].filter(Boolean).join(' · ')}
                        </Text>
                    ) : null}
                </View>
            </View>
            {workshop && confirming ? (
                <Text testID={`shop-workshop-delete-note-${item.id}`} accessibilityRole="alert" style={{ ...uiSettingsFont.meta, color: tones.danger.fg, ...Typography.default() }}>{copy.workshopDeleteNote}</Text>
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                {!workshop ? <SettingsButton testID={`shop-edit-${item.id}`} size="sm" label={copy.edit} disabled={busy} onPress={onEdit} /> : null}
                {workshop && workshopVersionOf(item) !== null ? (
                    <SettingsButton testID={`shop-versions-${item.id}`} size="sm" label={copy.versions} disabled={busy} onPress={() => openWorkshopVersions(item, () => { void run(async () => undefined); })} />
                ) : null}
                {(!workshop || item.reviewStatus === 'published') ? (
                    <SettingsButton testID={`shop-toggle-${item.id}`} size="sm" label={item.hidden ? copy.show : copy.hide} disabled={busy} onPress={() => { void run(() => adminUpdateCustomShopItem(item.id, { hidden: !item.hidden })); }} />
                ) : null}
                <SettingsButton
                    testID={`shop-delete-${item.id}`}
                    size="sm"
                    variant="danger"
                    label={confirming ? (workshop ? copy.confirmDeleteWorkshop(item.ownerCount) : copy.confirmDeleteItem(item.ownerCount)) : copy.remove}
                    disabled={busy}
                    onPress={() => {
                        if (!confirming) { setConfirming(true); return; }
                        setConfirming(false);
                        void run(() => adminDeleteCustomShopItem(item.id));
                    }}
                />
                {confirming ? <SettingsButton testID={`shop-delete-cancel-${item.id}`} size="sm" variant="ghost" label={copy.cancel} onPress={() => setConfirming(false)} /> : null}
            </View>
        </SettingsCard>
    );
}

interface PickedImage {
    mimeType: ShopAssetImageMime;
    base64: string;
    /** Data URL for the preview. */
    src: string;
}

type ImageProblem = 'type' | 'size' | 'read';

/** Splits a data URL and enforces the server's picture rules before anything is sent. */
export function parseShopImage(dataUrl: string): PickedImage | ImageProblem {
    const match = /^data:([a-z]+\/[a-z0-9.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(dataUrl);
    if (!match) return 'read';
    const mimeType = match[1].toLowerCase().replace('image/jpg', 'image/jpeg') as ShopAssetImageMime;
    if (!SHOP_ASSET_IMAGE_MIMES.includes(mimeType)) return 'type';
    const base64 = match[2];
    const bytes = (base64.length / 4) * 3 - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0);
    if (bytes > SHOP_MAX_ASSET_BYTES) return 'size';
    return { mimeType, base64, src: `data:${mimeType};base64,${base64}` };
}

function readFile(file: File): Promise<PickedImage | ImageProblem> {
    if (!SHOP_ASSET_IMAGE_MIMES.includes(file.type as ShopAssetImageMime)) return Promise.resolve('type');
    if (file.size > SHOP_MAX_ASSET_BYTES) return Promise.resolve('size');
    return new Promise((resolve) => {
        const reader = new FileReader();
        reader.onerror = () => resolve('read');
        reader.onload = () => {
            const parsed = parseShopImage(String(reader.result ?? ''));
            if (typeof parsed === 'string') { resolve(parsed); return; }
            // A renamed or damaged file is caught here, not after it reaches the shelf.
            const probe = new window.Image();
            probe.onload = () => resolve(parsed);
            probe.onerror = () => resolve('read');
            probe.src = parsed.src;
        };
        reader.readAsDataURL(file);
    });
}

async function pickShopImage(onPicked: (result: PickedImage | ImageProblem) => void): Promise<void> {
    if (Platform.OS === 'web') {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = SHOP_ASSET_IMAGE_MIMES.join(',');
        input.onchange = () => {
            const file = input.files?.[0];
            if (file) void readFile(file).then(onPicked);
        };
        input.click();
        return;
    }
    try {
        const ImagePicker = await import('expo-image-picker');
        const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (permission.status !== 'granted') return;
        const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], base64: true, quality: 1, exif: false });
        const asset = result.canceled ? null : result.assets[0];
        if (asset) onPicked(asset.base64 ? parseShopImage(`data:${asset.mimeType ?? 'image/png'};base64,${asset.base64}`) : 'read');
    } catch {
        onPicked('read');
    }
}

const wholeNumber = (text: string, min: number, max: number): number | null => {
    const value = /^-?\d+$/.test(text.trim()) ? Number(text) : NaN;
    return value >= min && value <= max ? value : null;
};

function ShopItemForm({ item, busy, run, copy, onClose }: { item?: AdminShopItemView; busy: boolean; run: Run; copy: HonorCopy; onClose: () => void }) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const [kind, setKind] = React.useState<PointsShopItemKind>(item?.kind ?? 'frame');
    const [text, setText] = React.useState(() => ({
        slug: item ? item.id.replace(/^shop_item:custom_/, '') : `item-${Date.now().toString(36)}`,
        nameZh: item?.nameZh ?? '',
        nameEn: item?.nameEn ?? '',
        descriptionZh: item?.descriptionZh ?? '',
        descriptionEn: item?.descriptionEn ?? '',
        titleZh: item?.titleZh ?? '',
        titleEn: item?.titleEn ?? '',
        badgeTextZh: item?.badgeTextZh ?? '',
        badgeTextEn: item?.badgeTextEn ?? '',
        cost: String(item?.cost ?? 200),
        sortOrder: String(item?.sortOrder ?? 100),
    }));
    const [rarityTag, setRarity] = React.useState<ShopRarityTag>(item?.rarityTag ?? 'featured');
    const [hidden, setHidden] = React.useState(Boolean(item?.hidden));
    const [frameScale, setScale] = React.useState<number>(item?.frameScale ?? CUSTOM_FRAME_SCALE.fallback);
    const [frameOffsetY, setOffset] = React.useState<number>(item?.frameOffsetY ?? CUSTOM_FRAME_OFFSET.fallback);
    const [image, setImage] = React.useState<PickedImage | null>(null);
    const [problem, setProblem] = React.useState<ImageProblem | null>(null);
    const saved = useHonorAssetUrl(item?.assetUrl);
    const picks = React.useRef(0);

    const cost = wholeNumber(text.cost, 0, 100_000);
    const sortOrder = wholeNumber(text.sortOrder, -1000, 10_000);
    const needsImage = kind === 'frame' || kind === 'banner';
    const bubbleExisting = item && item.kind === 'bubble' ? { assetUrl: item.assetUrl, stickerAssetUrl: item.stickerAssetUrl, tint: item.bubbleTint, scrim: item.bubbleScrim } : null;
    const [bubble, setBubble] = React.useState<BubbleDraft>(() => bubbleDraftFrom(bubbleExisting));
    const bubbleArt = bubbleDraftArt(bubble, bubbleExisting);
    const titleExisting = item && item.kind === 'title' ? shopTitleStyle(item) : null;
    const [look, setLook] = React.useState<TitleStyleDraft>(() => titleStyleDraftFrom(titleExisting));
    const titleId = item?.cosmeticId ?? 'title:custom_new';
    const titleLabel = (honorZh() ? text.titleZh.trim() || text.nameZh.trim() : text.titleEn.trim() || text.nameEn.trim() || text.nameZh.trim());
    const valid = (Boolean(item) || /^[a-z0-9][a-z0-9_-]{1,39}$/.test(text.slug))
        && text.nameZh.trim().length > 0 && cost !== null && sortOrder !== null
        && (!needsImage || Boolean(image) || Boolean(item?.assetUrl))
        // A bubble needs a background or a sticker, new or kept.
        && (kind !== 'bubble' || bubbleArt.any);

    const pick = () => {
        const turn = ++picks.current;
        void pickShopImage((result) => {
            if (turn !== picks.current) return;
            if (typeof result === 'string') { setProblem(result); return; }
            setProblem(null);
            setImage(result);
        });
    };

    const submit = async () => {
        if (!valid || cost === null || sortOrder === null) return;
        const nameZh = text.nameZh.trim();
        const nameEn = text.nameEn.trim();
        const fields = {
            cost,
            sortOrder,
            rarityTag,
            hidden,
            nameZh,
            // The server fills an omitted English name; it refuses an empty one on edits.
            ...(nameEn ? { nameEn } : {}),
            descriptionZh: text.descriptionZh.trim(),
            descriptionEn: text.descriptionEn.trim(),
            badgeTextZh: text.badgeTextZh.trim() || null,
            badgeTextEn: text.badgeTextEn.trim() || null,
            ...(kind === 'title' ? {
                titleZh: text.titleZh.trim() || nameZh.slice(0, 20),
                titleEn: text.titleEn.trim() || (nameEn || nameZh).slice(0, 32),
                titlePalette: look.palette,
                titleEffect: look.effect,
                titleIconPosition: look.iconPosition,
                ...(look.sticker ? { stickerImage: { mimeType: look.sticker.mimeType, base64: look.sticker.base64 } } : {}),
                ...(item?.stickerAssetUrl && !look.sticker && !look.keepSticker ? { clearSticker: true } : {}),
            } : {}),
            ...(kind === 'frame' ? { frameScale, frameOffsetY } : {}),
            ...(needsImage && image ? { image: { mimeType: image.mimeType, base64: image.base64 } } : {}),
            ...(kind === 'bubble' ? {
                bubbleTint: bubble.tint,
                bubbleScrim: bubble.scrim,
                ...(bubble.background ? { image: { mimeType: bubble.background.mimeType, base64: bubble.background.base64 } } : {}),
                ...(bubble.sticker ? { stickerImage: { mimeType: bubble.sticker.mimeType, base64: bubble.sticker.base64 } } : {}),
                ...(item?.assetUrl && !bubble.background && !bubble.keepBackground ? { clearImage: true } : {}),
                ...(item?.stickerAssetUrl && !bubble.sticker && !bubble.keepSticker ? { clearSticker: true } : {}),
            } : {}),
        };
        const ok = await run(() => (item ? adminUpdateCustomShopItem(item.id, fields) : adminCreateCustomShopItem({ slug: text.slug, kind, ...fields })));
        if (ok) onClose();
    };

    const input = (key: keyof typeof text, label: string, options: { maxLength?: number; numeric?: boolean; editable?: boolean } = {}) => (
        <View style={{ flexGrow: 1, flexShrink: 1, flexBasis: 220, minWidth: 0, gap: 4 }}>
            <Text style={{ ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() }}>{label}</Text>
            <Input testID={`shop-form-${key}`} placeholder="" label={label} value={text[key]} onChangeText={(value) => setText((prev) => ({ ...prev, [key]: value }))} {...options} />
        </View>
    );
    const row = { flexDirection: 'row' as const, flexWrap: 'wrap' as const, gap: 10 };
    const src = image?.src ?? saved;

    return (
        <SettingsCard testID="shop-form">
            {item ? null : (
                <Field label={copy.shopKind}>
                    {KINDS.map((value) => (
                        <Option key={value} testID={`shop-form-kind-${value}`} label={copy.kinds[value]} selected={kind === value} onPress={() => { picks.current += 1; setKind(value); setImage(null); setProblem(null); }} />
                    ))}
                </Field>
            )}
            {kind === 'bubble' ? (
                <BubbleStudioFields idPrefix="shop-form-bubble" draft={bubble} onChange={(patch) => setBubble((prev) => ({ ...prev, ...patch }))} existing={bubbleExisting} copy={copy} disabled={busy} />
            ) : null}
            {needsImage ? (
                <View style={{ gap: 10 }}>
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 10 }}>
                        <SettingsButton testID="shop-form-image" size="sm" icon="image-outline" label={src ? copy.replaceImage : copy.uploadImage} disabled={busy} onPress={pick} />
                        <Text style={{ ...uiSettingsFont.meta, color: colors.textSecondary, flex: 1, minWidth: 200, ...Typography.default() }}>{kind === 'frame' ? copy.imageHintFrame : copy.imageHintBanner}</Text>
                    </View>
                    {problem ? (
                        <Text testID="shop-form-image-error" accessibilityRole="alert" style={{ ...uiSettingsFont.meta, color: tokens.tones.danger.fg, ...Typography.default() }}>
                            {problem === 'type' ? copy.imageType : problem === 'size' ? copy.imageTooLarge : copy.imageUnreadable}
                        </Text>
                    ) : null}
                    {kind === 'frame'
                        ? <FrameAligner src={src} frameScale={frameScale} frameOffsetY={frameOffsetY} onScale={setScale} onOffset={setOffset} copy={copy} />
                        : <BannerPreview src={src} copy={copy} />}
                </View>
            ) : kind === 'title' ? (
                <View style={{ gap: 10 }}>
                    <View style={row}>
                        {input('titleZh', copy.titleTextZh, { maxLength: 20 })}
                        {input('titleEn', copy.titleTextEn, { maxLength: 32 })}
                    </View>
                    <TitleDualPreview testID="shop-form-title-preview" titleId={titleId} label={titleLabel || copy.customTitlePlaceholder} titleStyle={titleStyleOfDraft(look, titleExisting)} />
                    <TitleStyleFields idPrefix="shop-form-title" titleId={titleId} draft={look} onChange={(patch) => setLook((prev) => ({ ...prev, ...patch }))} existing={titleExisting} copy={copy} disabled={busy} />
                </View>
            ) : null}
            <View style={row}>
                {input('nameZh', copy.nameZh, { maxLength: 32 })}
                {input('nameEn', copy.nameEn, { maxLength: 48 })}
            </View>
            <View style={row}>
                {input('descriptionZh', copy.descZh, { maxLength: 160 })}
                {input('descriptionEn', copy.descEn, { maxLength: 200 })}
            </View>
            <View style={row}>
                {input('cost', copy.price, { numeric: true, maxLength: 6 })}
                {input('sortOrder', copy.sortOrder, { maxLength: 5 })}
            </View>
            <Field label={copy.rarityLabel}>
                {SHOP_RARITY_TAGS.map((tag) => (
                    <Option key={tag} testID={`shop-form-rarity-${tag}`} label={copy.rarityTags[tag]} selected={rarityTag === tag} onPress={() => setRarity(tag)} />
                ))}
            </Field>
            <View style={row}>
                {input('badgeTextZh', copy.badgeZh, { maxLength: 16 })}
                {input('badgeTextEn', copy.badgeEn, { maxLength: 24 })}
            </View>
            <View style={row}>{input('slug', copy.slug, { editable: !item, maxLength: 40 })}</View>
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, minHeight: 36 }}>
                <Text style={{ ...uiSettingsFont.body, color: colors.text, flex: 1, ...Typography.default() }}>{copy.hideFromShelf}</Text>
                <Switch testID="shop-form-hidden" accessibilityLabel={copy.hideFromShelf} value={hidden} disabled={busy} onValueChange={setHidden} />
            </View>
            <View style={{ flexDirection: 'row', gap: 8 }}>
                <SettingsButton testID="shop-form-save" variant="primary" size="sm" label={copy.save} loading={busy} disabled={!valid} onPress={() => { void submit(); }} />
                <SettingsButton testID="shop-form-cancel" variant="ghost" size="sm" label={copy.cancel} disabled={busy} onPress={onClose} />
            </View>
        </SettingsCard>
    );
}

/** Real avatars at the three sizes members meet, redrawn as the sliders move. */
function FrameAligner({ src, frameScale, frameOffsetY, onScale, onOffset, copy }: {
    src: string | null;
    frameScale: number;
    frameOffsetY: number;
    onScale: (value: number) => void;
    onOffset: (value: number) => void;
    copy: HonorCopy;
}) {
    const tokens = useSettingsTokens();
    const own = useOwnTierAvatar();
    const preview = src ? { assetSrc: src, frameScale, frameOffsetY } : undefined;
    return (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 16 }}>
            <View testID="shop-frame-preview" style={{ flexGrow: 1, flexBasis: 260, minWidth: 0, height: 216, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-evenly', borderRadius: tokens.radius.card, borderWidth: 1, borderColor: tokens.border, backgroundColor: tokens.inputBg, overflow: 'hidden' }}>
                {[104, 44, 24].map((size) => (
                    <MemberFramedAvatar key={size} name={own.fallbackInitial} avatarUrl={own.avatarUrl} size={size} previewOverride={preview} testID={`shop-frame-preview-${size}`} />
                ))}
            </View>
            <View style={{ flexGrow: 1, flexBasis: 240, minWidth: 0, gap: 12, justifyContent: 'center' }}>
                <Text style={{ ...uiSettingsFont.body, color: tokens.theme.colors.text, ...Typography.default('semiBold') }}>{copy.alignPreview}</Text>
                <RangeControl testID="shop-frame-scale" label={copy.frameScale} value={frameScale} range={CUSTOM_FRAME_SCALE} format={(value) => `${value.toFixed(2)}×`} disabled={!src} onChange={onScale} copy={copy} />
                <RangeControl testID="shop-frame-offset" label={copy.frameOffsetY} value={frameOffsetY} range={CUSTOM_FRAME_OFFSET} format={(value) => `${value > 0 ? '+' : ''}${value.toFixed(2)}`} disabled={!src} onChange={onOffset} copy={copy} />
                <View style={{ flexDirection: 'row' }}>
                    <SettingsButton testID="shop-frame-reset" size="sm" variant="ghost" label={copy.resetAlign} disabled={!src} onPress={() => { onScale(CUSTOM_FRAME_SCALE.fallback); onOffset(CUSTOM_FRAME_OFFSET.fallback); }} />
                </View>
            </View>
        </View>
    );
}

function RangeControl({ testID, label, value, range, format, disabled, onChange, copy }: {
    testID: string;
    label: string;
    value: number;
    range: { min: number; max: number };
    format: (value: number) => string;
    disabled: boolean;
    onChange: (value: number) => void;
    copy: HonorCopy;
}) {
    const tokens = useSettingsTokens();
    const { colors } = tokens.theme;
    const set = (next: number) => onChange(Math.round(Math.max(range.min, Math.min(range.max, next)) * 100) / 100);
    const step = (sign: 1 | -1) => (
        <Option testID={`${testID}-${sign > 0 ? 'more' : 'less'}`} label={sign > 0 ? copy.increase(label) : copy.decrease(label)} selected={false} onPress={() => { if (!disabled) set(value + sign * 0.01); }}>
            <Text style={{ ...uiSettingsFont.item, color: disabled ? colors.textSecondary : colors.text, ...Typography.default('semiBold') }}>{sign > 0 ? '+' : '−'}</Text>
        </Option>
    );
    return (
        <View style={{ gap: 4 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 8 }}>
                <Text style={{ ...uiSettingsFont.meta, color: colors.textSecondary, ...Typography.default() }}>{label}</Text>
                <Text testID={`${testID}-value`} style={{ ...uiSettingsFont.meta, color: colors.text, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{format(value)}</Text>
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                {step(-1)}
                {Platform.OS === 'web' ? React.createElement('input', {
                    type: 'range',
                    'data-testid': testID,
                    'aria-label': label,
                    'aria-valuetext': format(value),
                    min: range.min,
                    max: range.max,
                    step: 0.01,
                    value,
                    disabled,
                    onChange: (event: { target: { value: string } }) => set(Number(event.target.value)),
                    style: { flex: 1, minWidth: 0, height: 32, margin: 0, accentColor: tokens.accent, cursor: disabled ? 'default' : 'pointer', touchAction: 'pan-y' },
                }) : <View style={{ flex: 1 }} />}
                {step(1)}
            </View>
        </View>
    );
}

/** The top of a member card at its real 15:4 (360×96 at full width), with an avatar over the edge. */
function BannerPreview({ src, copy }: { src: string | null; copy: HonorCopy }) {
    const tokens = useSettingsTokens();
    const own = useOwnTierAvatar();
    return (
        <View style={{ gap: 6 }}>
            <Text style={{ ...uiSettingsFont.body, color: tokens.theme.colors.text, ...Typography.default('semiBold') }}>{copy.bannerPreview}</Text>
            <View testID="shop-banner-preview" style={{ width: 360, maxWidth: '100%', borderRadius: 16, borderWidth: 1, borderColor: tokens.border, backgroundColor: tokens.theme.colors.surface, overflow: 'hidden' }}>
                <ProfileBannerArt bannerId="banner:custom_preview" responsive={{ aspectRatio: 15 / 4 }} previewOverride={{ assetSrc: src }} testID="shop-banner-preview-art" />
                <View style={{ marginTop: -24, paddingHorizontal: 16, paddingBottom: 12, flexDirection: 'row' }}>
                    <View style={{ borderRadius: 999, padding: 2, backgroundColor: tokens.theme.colors.surface }}>
                        <MemberFramedAvatar name={own.fallbackInitial} avatarUrl={own.avatarUrl} size={56} />
                    </View>
                </View>
            </View>
        </View>
    );
}
