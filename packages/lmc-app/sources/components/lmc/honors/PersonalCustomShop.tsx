import * as React from 'react';
import { Platform, TextInput, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { CUSTOM_MEMBER_BANNER_ID, CUSTOM_MEMBER_BUBBLE_COST, CUSTOM_MEMBER_BUBBLE_ID, CUSTOM_MEMBER_TITLE_ID, type MyHonorsResponse, type UpdateMyCosmeticsInput } from '@/sync/apiHonors';
import { purchaseCustomBanner, purchaseCustomBubble, purchaseCustomTitle } from '@/sync/useMemberHonors';
import { BubbleStudioFields, bubbleDraftArt, bubbleDraftFrom, type BubbleDraft } from './BubbleStudio';
import { lmcColors } from '../lmcColors';
import { honorCopy, type HonorCopy } from './honorCopy';
import { SHOP_RARITY_PALETTES } from './honorFramePalettes';
import { HonorTitleBadge } from './HonorTitleBadge';
import { MemberFramedAvatar } from './MemberFramedAvatar';
import { ProfileBannerArt } from './ProfileBannerArt';
import { TitleStyleFields, titleStyleChanged, titleStyleDraftFrom, titleStyleOfDraft, type TitleStyleDraft } from './TitleStyleFields';
import { pickShopImage, type PickedShopImage, type ShopImageProblem } from './shopImagePicker';

export type PersonalCustomKind = 'title' | 'banner' | 'bubble';

type Run = (action: () => Promise<unknown>) => Promise<void>;
type Save = (input: UpdateMyCosmeticsInput) => Promise<void>;

interface CardProps {
    myHonors: MyHonorsResponse;
    copy: HonorCopy;
    run: Run;
    save: Save;
    /** Another purchase or save is running. */
    locked: boolean;
    onBusy: (busy: boolean) => void;
    /** Two columns: the pair side by side, the bubble studio split in two. */
    wide: boolean;
}

/** From this width the studio lays out in two columns. */
export const PERSONAL_WIDE = 720;
/** The title's preview stage; the banner's is at least this tall and fills its card, whose controls are fewer. */
const PREVIEW_STAGE = 160;

/**
 * The two personal slots at the top of the points shop: a title in the member's own words and a
 * card background from their own picture. Each holds one entry; buying again replaces it.
 */
export function PersonalCustomShop({ kinds, width = 0, myHonors, zh, run, save, avatar }: {
    kinds: readonly PersonalCustomKind[];
    /** Room for the cards; 0 until it has been measured, which stacks them. */
    width?: number;
    myHonors: MyHonorsResponse;
    zh: boolean;
    run: Run;
    save: Save;
    avatar: { name: string; avatarUrl?: string | null };
}) {
    const { theme } = useUnistyles();
    const copy = honorCopy(zh);
    const [busy, setBusy] = React.useState(false);
    if (!myHonors.customSlots || kinds.length === 0) return null;
    const wide = width >= PERSONAL_WIDE;
    const shared = { myHonors, copy, run, save, locked: busy, onBusy: setBusy, wide };
    const pair = [
        kinds.includes('title') ? <CustomTitleCard key="title" {...shared} /> : null,
        kinds.includes('banner') ? <CustomBannerCard key="banner" {...shared} avatar={avatar} /> : null,
    ].filter(Boolean);
    return (
        <View testID="community-personal-custom" style={{ gap: 8 }}>
            <View style={{ gap: 2 }}>
                <Text accessibilityRole="header" style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold') }}>{copy.personalCustom}</Text>
                <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() }}>{copy.personalCustomHint}</Text>
            </View>
            <View style={{ gap: 10 }}>
                {/* The two small cards share a row at equal height; the studio, twice their size, has its own. */}
                {pair.length > 0 ? <View testID="community-personal-pair" style={{ flexDirection: wide ? 'row' : 'column', alignItems: 'stretch', gap: 10 }}>{pair}</View> : null}
                {kinds.includes('bubble') ? <CustomBubbleCard {...shared} /> : null}
            </View>
        </View>
    );
}

function useCardTokens() {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return {
        theme,
        colors,
        tint: SHOP_RARITY_PALETTES.collab[theme.dark ? 'dark' : 'light'],
        text: { fontSize: 13, lineHeight: 18, color: theme.colors.text, ...Typography.default() },
        meta: { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default() },
    };
}

function Shell({ testID, equipped, preview, children, wide = false, stretchPreview = false }: { testID: string; equipped: boolean; wide?: boolean; /** The preview, not the controls, takes the height a taller neighbour gives this card. */ stretchPreview?: boolean; preview: React.ReactNode; children: React.ReactNode }) {
    const { theme, colors } = useCardTokens();
    return (
        <View
            testID={testID}
            style={{ ...(wide ? { flexGrow: 1, flexShrink: 1, flexBasis: 0 } : null), minWidth: 0, borderRadius: 14, borderWidth: 1, borderColor: equipped ? colors.brand : theme.colors.divider, backgroundColor: theme.colors.surface, overflow: 'hidden' }}
        >
            {preview}
            <View style={{ ...(stretchPreview ? null : { flex: 1 }), gap: 8, padding: 12 }}>{children}</View>
        </View>
    );
}

function Action({ testID, label, onPress, variant = 'plain', disabled = false, icon }: {
    testID: string;
    label: string;
    onPress: () => void;
    variant?: 'primary' | 'plain';
    disabled?: boolean;
    icon?: React.ComponentProps<typeof Ionicons>['name'];
}) {
    const { theme, colors } = useCardTokens();
    const primary = variant === 'primary';
    const ink = primary ? colors.onBrand : theme.colors.text;
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ disabled }}
            disabled={disabled}
            onPress={onPress}
            style={{
                minHeight: 32,
                maxWidth: '100%',
                flexDirection: 'row',
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                paddingHorizontal: 12,
                borderRadius: 8,
                borderWidth: 1,
                borderColor: primary ? colors.brand : theme.colors.divider,
                backgroundColor: primary ? colors.brand : 'transparent',
                opacity: disabled ? 0.5 : 1,
            }}
        >
            {icon ? <Ionicons name={icon} size={14} color={ink} /> : null}
            <Text numberOfLines={1} style={{ fontSize: 12, lineHeight: 16, color: ink, flexShrink: 1, ...Typography.default('semiBold') }}>{label}</Text>
        </Pressable>
    );
}

function Header({ name, description, cost, state }: { name: string; description: string; cost: string; state: string | null }) {
    const { theme, tint, meta } = useCardTokens();
    return (
        <View style={{ gap: 4 }}>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 8, rowGap: 4 }}>
                <Text style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, flexShrink: 1, ...Typography.default('semiBold') }}>{name}</Text>
                <View style={{ paddingHorizontal: 8, paddingVertical: 1, borderRadius: 999, borderWidth: 1, borderColor: tint.border, backgroundColor: tint.bg }}>
                    <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 16, color: tint.ink, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') }}>{cost}</Text>
                </View>
                {state ? <Text style={{ ...meta, ...Typography.default('semiBold') }}>{state}</Text> : null}
            </View>
            <Text style={meta}>{description}</Text>
        </View>
    );
}

/**
 * Buy button that asks once more before points are spent, and says so when it replaces something.
 * `ready` is false until there is a valid draft to buy.
 */
function Purchase({ id, cost, available, ready, replaces, locked, copy, onConfirm }: {
    id: string;
    cost: number;
    available: number;
    ready: boolean;
    replaces: boolean;
    locked: boolean;
    copy: HonorCopy;
    onConfirm: () => Promise<void>;
}) {
    const { theme, meta } = useCardTokens();
    const [confirming, setConfirming] = React.useState(false);
    const short = cost - available;
    React.useEffect(() => { if (!ready) setConfirming(false); }, [ready]);
    if (short > 0) {
        return (
            <View style={{ flexDirection: 'row' }}>
                <Action testID={`${id}-buy`} label={copy.pointsShort(short)} disabled onPress={() => {}} />
            </View>
        );
    }
    if (!confirming) {
        return (
            <View style={{ flexDirection: 'row' }}>
                <Action testID={`${id}-buy`} variant="primary" label={replaces ? copy.customReplace(cost) : copy.customBuy(cost)} disabled={!ready || locked} onPress={() => setConfirming(true)} />
            </View>
        );
    }
    return (
        <View testID={`${id}-confirm`} style={{ gap: 6 }}>
            <Text accessibilityRole="alert" style={{ ...meta, color: replaces ? theme.colors.textDestructive : theme.colors.text }}>
                {replaces ? copy.customReplaceWarning(cost) : copy.customConfirmHint(cost)}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                <Action
                    testID={`${id}-confirm-buy`}
                    variant="primary"
                    label={locked ? copy.redeeming : copy.customConfirm(cost)}
                    disabled={locked || !ready}
                    onPress={() => { void onConfirm().then(() => setConfirming(false)); }}
                />
                <Action testID={`${id}-confirm-cancel`} label={copy.cancel} disabled={locked} onPress={() => setConfirming(false)} />
            </View>
        </View>
    );
}

function CustomTitleCard({ myHonors, copy, run, save, locked, onBusy, wide }: CardProps) {
    const { theme, tint, meta, text } = useCardTokens();
    const slots = myHonors.customSlots!;
    const current = slots.customTitle?.text ?? '';
    const saved = slots.customTitle;
    const [draft, setDraft] = React.useState('');
    const [look, setLook] = React.useState<TitleStyleDraft>(() => titleStyleDraftFrom(saved));
    const typed = draft.trim().replace(/\s+/g, ' ');
    // An empty field keeps the current words, so a title can be restyled without typing it again.
    const cleaned = typed || current;
    const length = cleaned.length;
    const same = cleaned === current && !titleStyleChanged(look, saved);
    const valid = length >= slots.titleMinLen && length <= slots.titleMaxLen && !same;
    const equipped = Boolean(current) && myHonors.cosmetics.titleId === CUSTOM_MEMBER_TITLE_ID;
    const shown = cleaned || copy.customTitlePlaceholder;

    const busyWhile = async (action: () => Promise<void>) => {
        onBusy(true);
        await action();
        onBusy(false);
    };
    const buy = () => busyWhile(async () => {
        let done = false;
        await run(async () => {
            await purchaseCustomTitle({
                text: cleaned,
                palette: look.palette,
                effect: look.effect,
                iconPosition: look.iconPosition,
                ...(look.sticker ? { stickerImage: { mimeType: look.sticker.mimeType, base64: look.sticker.base64 } } : {}),
                keepExistingSticker: !look.sticker && look.keepSticker && Boolean(saved?.iconUrl),
            });
            done = true;
        });
        if (!done) return;
        setDraft('');
        setLook((prev) => ({ ...prev, sticker: null, keepSticker: true }));
    });

    return (
        <Shell
            testID="community-custom-title"
            wide={wide}
            equipped={equipped}
            preview={(
                <View style={{ height: wide ? PREVIEW_STAGE : 96, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, backgroundColor: tint.bg }}>
                    <HonorTitleBadge titleId={CUSTOM_MEMBER_TITLE_ID} label={shown} size="md" faded={!cleaned} centered wrap titleStyle={titleStyleOfDraft(look, saved)} testID="community-custom-title-preview" />
                </View>
            )}
        >
            <Header name={copy.customTitleName} description={copy.customTitleDesc} cost={copy.cost(slots.titleCost)} state={current ? (equipped ? copy.equipped : copy.owned) : null} />
            <View style={{ gap: 4 }}>
                <TextInput
                    testID="community-custom-title-input"
                    accessibilityLabel={copy.customTitleInput(slots.titleMinLen, slots.titleMaxLen)}
                    placeholder={current ? copy.customTitleKeep(current) : copy.customTitleInput(slots.titleMinLen, slots.titleMaxLen)}
                    placeholderTextColor={theme.colors.textSecondary}
                    value={draft}
                    onChangeText={setDraft}
                    editable={!locked}
                    maxLength={slots.titleMaxLen + 8}
                    autoCapitalize="none"
                    style={{
                        minHeight: 36,
                        minWidth: 0,
                        paddingHorizontal: 10,
                        borderRadius: 8,
                        borderWidth: 1,
                        borderColor: theme.colors.divider,
                        backgroundColor: theme.colors.surface,
                        ...text,
                        ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}),
                    }}
                />
                <Text testID="community-custom-title-count" style={{ ...meta, color: length > slots.titleMaxLen ? theme.colors.textDestructive : theme.colors.textSecondary, fontVariant: ['tabular-nums'] }}>
                    {cleaned && same ? copy.customTitleSame : `${length}/${slots.titleMaxLen}`}
                </Text>
            </View>
            <TitleStyleFields idPrefix="community-custom-title" titleId={CUSTOM_MEMBER_TITLE_ID} draft={look} onChange={(patch) => setLook((prev) => ({ ...prev, ...patch }))} existing={saved} copy={copy} disabled={locked} />
            <View style={{ flex: 1 }} />
            <Purchase id="community-custom-title" cost={slots.titleCost} available={myHonors.wallet.availablePoints} ready={valid} replaces={Boolean(current)} locked={locked} copy={copy} onConfirm={buy} />
            {current ? (
                <View style={{ flexDirection: 'row' }}>
                    <Action
                        testID="community-custom-title-equip"
                        icon={equipped ? 'remove-circle-outline' : 'checkmark-circle-outline'}
                        label={equipped ? copy.unequip : copy.equipFree}
                        disabled={locked}
                        onPress={() => { void busyWhile(() => save({ titleId: equipped ? null : CUSTOM_MEMBER_TITLE_ID })); }}
                    />
                </View>
            ) : null}
        </Shell>
    );
}

function CustomBannerCard({ myHonors, copy, run, save, locked, onBusy, wide, avatar }: CardProps & { avatar: { name: string; avatarUrl?: string | null } }) {
    const { theme, tint, meta } = useCardTokens();
    const slots = myHonors.customSlots!;
    const currentUrl = slots.customBanner?.assetUrl ?? null;
    const [image, setImage] = React.useState<PickedShopImage | null>(null);
    const [problem, setProblem] = React.useState<ShopImageProblem | null>(null);
    const picks = React.useRef(0);
    const equipped = Boolean(currentUrl) && myHonors.cosmetics.bannerId === CUSTOM_MEMBER_BANNER_ID;

    const pick = () => {
        const turn = ++picks.current;
        void pickShopImage((result) => {
            if (turn !== picks.current) return;
            if (typeof result === 'string') { setProblem(result); return; }
            setProblem(null);
            setImage(result);
        });
    };
    const busyWhile = async (action: () => Promise<void>) => {
        onBusy(true);
        await action();
        onBusy(false);
    };
    const buy = () => busyWhile(async () => {
        if (!image) return;
        let done = false;
        await run(async () => { await purchaseCustomBanner({ mimeType: image.mimeType, base64: image.base64 }); done = true; });
        if (done) setImage(null);
    });

    return (
        <Shell
            testID="community-custom-banner"
            wide={wide}
            stretchPreview={wide}
            equipped={equipped}
            preview={(
                <View style={{ alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12, ...(wide ? { flex: 1, minHeight: PREVIEW_STAGE, backgroundColor: tint.bg } : { paddingTop: 12 }) }}>
                    <View testID="community-custom-banner-preview" style={{ width: 360, maxWidth: '100%', borderRadius: 14, borderWidth: 1, borderColor: theme.colors.divider, backgroundColor: theme.colors.surface, overflow: 'hidden' }}>
                        <ProfileBannerArt
                            bannerId={CUSTOM_MEMBER_BANNER_ID}
                            responsive={{ aspectRatio: 15 / 4 }}
                            assetUrl={currentUrl}
                            previewOverride={image ? { assetSrc: image.src } : undefined}
                            testID="community-custom-banner-art"
                        />
                        <View style={{ marginTop: -22, paddingHorizontal: 14, paddingBottom: 10, flexDirection: 'row', alignItems: 'flex-end', gap: 10 }}>
                            <View style={{ borderRadius: 999, padding: 2, backgroundColor: theme.colors.surface }}>
                                <MemberFramedAvatar name={avatar.name} avatarUrl={avatar.avatarUrl} level={myHonors.highestTierLevel} size={44} />
                            </View>
                            <Text numberOfLines={1} style={{ ...meta, flex: 1, paddingBottom: 2 }}>{image ? copy.customBannerDraft : currentUrl ? copy.customBannerCurrent : copy.customBannerEmpty}</Text>
                        </View>
                    </View>
                </View>
            )}
        >
            <Header name={copy.customBannerName} description={copy.customBannerDesc} cost={copy.cost(slots.bannerCost)} state={currentUrl ? (equipped ? copy.equipped : copy.owned) : null} />
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <Action testID="community-custom-banner-pick" icon="image-outline" label={image || currentUrl ? copy.replaceImage : copy.uploadImage} disabled={locked} onPress={pick} />
                {image ? <Action testID="community-custom-banner-clear" label={copy.customBannerDiscard} disabled={locked} onPress={() => { picks.current += 1; setImage(null); }} /> : null}
            </View>
            <Text style={meta}>{copy.imageHintBanner}</Text>
            {problem ? (
                <Text testID="community-custom-banner-error" accessibilityRole="alert" style={{ ...meta, color: theme.colors.textDestructive }}>
                    {problem === 'type' ? copy.imageType : problem === 'size' ? copy.imageTooLarge : copy.imageUnreadable}
                </Text>
            ) : null}
            <View style={{ flex: 1 }} />
            <Purchase id="community-custom-banner" cost={slots.bannerCost} available={myHonors.wallet.availablePoints} ready={Boolean(image)} replaces={Boolean(currentUrl)} locked={locked} copy={copy} onConfirm={buy} />
            {currentUrl ? (
                <View style={{ flexDirection: 'row' }}>
                    <Action
                        testID="community-custom-banner-equip"
                        icon={equipped ? 'remove-circle-outline' : 'checkmark-circle-outline'}
                        label={equipped ? copy.unequip : copy.equipFree}
                        disabled={locked}
                        onPress={() => { void busyWhile(() => save({ bannerId: equipped ? null : CUSTOM_MEMBER_BANNER_ID })); }}
                    />
                </View>
            ) : null}
        </Shell>
    );
}

function CustomBubbleCard({ myHonors, copy, run, save, locked, onBusy, wide }: CardProps) {
    const slots = myHonors.customSlots!;
    const current = slots.customBubble ?? null;
    const existing = current ? { assetUrl: current.assetUrl, stickerAssetUrl: current.stickerAssetUrl, tint: current.tint, scrim: current.scrim } : null;
    const [draft, setDraft] = React.useState<BubbleDraft>(() => bubbleDraftFrom(existing));
    const cost = slots.bubbleCost ?? CUSTOM_MEMBER_BUBBLE_COST;
    const art = bubbleDraftArt(draft, existing);
    const equipped = Boolean(current) && myHonors.cosmetics.bubbleId === CUSTOM_MEMBER_BUBBLE_ID;

    const busyWhile = async (action: () => Promise<void>) => {
        onBusy(true);
        await action();
        onBusy(false);
    };
    const buy = () => busyWhile(async () => {
        let done = false;
        await run(async () => {
            await purchaseCustomBubble({
                ...(draft.background ? { image: { mimeType: draft.background.mimeType, base64: draft.background.base64 } } : {}),
                ...(draft.sticker ? { stickerImage: { mimeType: draft.sticker.mimeType, base64: draft.sticker.base64 } } : {}),
                keepExistingBackground: !draft.background && draft.keepBackground,
                keepExistingSticker: !draft.sticker && draft.keepSticker,
                tint: draft.tint,
                scrim: draft.scrim,
            });
            done = true;
        });
        if (done) setDraft((prev) => ({ ...prev, background: null, sticker: null, keepBackground: true, keepSticker: true }));
    });

    const checkout = (
        <>
            <Purchase id="personal-custom-bubble" cost={cost} available={myHonors.wallet.availablePoints} ready={art.any && art.changed} replaces={Boolean(current)} locked={locked} copy={copy} onConfirm={buy} />
            {current ? (
                <View style={{ flexDirection: 'row' }}>
                    <Action
                        testID="personal-custom-bubble-equip"
                        icon={equipped ? 'remove-circle-outline' : 'checkmark-circle-outline'}
                        label={equipped ? copy.unequip : copy.equipFree}
                        disabled={locked}
                        onPress={() => { void busyWhile(() => save({ bubbleId: equipped ? null : CUSTOM_MEMBER_BUBBLE_ID })); }}
                    />
                </View>
            ) : null}
        </>
    );
    return (
        <Shell testID="personal-custom-bubble" equipped={equipped} preview={null}>
            <Header name={copy.customBubbleName} description={copy.customBubbleDesc} cost={copy.cost(cost)} state={current ? (equipped ? copy.equipped : copy.owned) : null} />
            <BubbleStudioFields idPrefix="personal-custom-bubble" draft={draft} onChange={(patch) => setDraft((prev) => ({ ...prev, ...patch }))} existing={existing} copy={copy} disabled={locked} split={wide} footer={checkout} />
        </Shell>
    );
}
