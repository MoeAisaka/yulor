import * as React from 'react';
import { ActivityIndicator, Image, Platform, ScrollView, TextInput, View, useWindowDimensions, type LayoutChangeEvent } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { uiTones } from '@/components/ui/tokens';
import { Modal } from '@/modal';
import {
    FEEDBACK_DESCRIPTION_MAX,
    FEEDBACK_IMAGE_TYPES,
    FEEDBACK_MAX_IMAGES,
    FEEDBACK_TITLE_MAX,
    PLAZA_TOPICS,
    applyOptimisticVote,
    createFeedback,
    curateCommunityPost,
    deleteFeedback,
    fetchFeedbackList,
    isFeedbackTitleValid,
    stripDataUrlPrefix,
    toggleFeedbackVote,
    updateFeedback,
    validateFeedbackImage,
    type FeedbackAttachmentView,
    type FeedbackImageType,
    type FeedbackItemView,
    type FeedbackListResponse,
    type FeedbackSort,
    type PlazaTopic,
} from '@/sync/apiFeedback';
import { AttachmentThumb, FEEDBACK_WIDE_BREAKPOINT, feedbackRelativeTime } from '../FeedbackPanel';
import { COMMUNITY_LAYOUT, CommunityCard, CommunityHeader, CommunityPreviewImage as PreviewImage, CommunitySortControl, CommunityVotePill, type CommunitySortOption } from './CommunityChrome';
import { lmcColors } from '../lmcColors';
import { useImagePaste } from '../useImagePaste';
import { communityCopy, type CommunityCopy } from './communityCopy';
import { CommunityAuthorHero, CommunityCommentThread } from './CommunityIdentity';
import { CommunityMarkdown } from './CommunityMarkdown';
import { stripMarkdownExcerpt } from './communityMarkdownExcerpt';


/** Pinned posts first; the server's order is kept within each group. */
export function pinnedFirst<T extends { pinned?: boolean }>(items: readonly T[]): T[] {
    return [...items.filter((item) => item.pinned), ...items.filter((item) => !item.pinned)];
}

const isTopic = (value: string): value is PlazaTopic => (PLAZA_TOPICS as readonly string[]).includes(value);
const font = (size: 11 | 12 | 13 | 14 | 16, weight?: 'semiBold') => ({ fontSize: size, lineHeight: size === 16 ? 24 : size === 14 ? 20 : size === 13 ? 18 : 16, ...Typography.default(weight) });

function Chip({ testID, label, count, active, onPress }: { testID: string; label: string; count?: number; active: boolean; onPress: () => void }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
            accessibilityLabel={count === undefined ? label : `${label} ${count}`}
            onPress={onPress}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 30, paddingHorizontal: 11, borderRadius: 999, borderWidth: 1, borderColor: active ? colors.brand : colors.border, backgroundColor: active ? colors.rowSelected : 'transparent', flexShrink: 0 }}
        >
            <Text numberOfLines={1} style={{ ...font(12, 'semiBold'), color: active ? colors.brandInk : theme.colors.text }}>{label}</Text>
            {count !== undefined ? <Text style={{ ...font(11), color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] }}>{count}</Text> : null}
        </Pressable>
    );
}

function Tag({ label, tone, icon, testID }: { label: string; tone: 'accent' | 'warning' | 'neutral'; icon?: React.ComponentProps<typeof Ionicons>['name']; testID?: string }) {
    const { theme } = useUnistyles();
    const palette = uiTones(theme)[tone];
    return (
        <View testID={testID} style={{ flexDirection: 'row', alignItems: 'center', gap: 3, height: 20, paddingHorizontal: 7, borderRadius: 999, borderWidth: 1, borderColor: palette.border, backgroundColor: palette.bg, flexShrink: 0 }}>
            {icon ? <Ionicons name={icon} size={10} color={palette.fg} /> : null}
            <Text numberOfLines={1} style={{ ...font(11, 'semiBold'), color: palette.fg }}>{label}</Text>
        </View>
    );
}

function PostTags({ item, copy }: { item: FeedbackItemView; copy: CommunityCopy }) {
    const { theme } = useUnistyles();
    return (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            {item.pinned ? <Tag testID={`plaza-pinned-${item.id}`} tone="accent" icon="pin" label={copy.pinned} /> : null}
            {item.featured ? <Tag testID={`plaza-featured-${item.id}`} tone="warning" icon="sparkles" label={copy.featured} /> : null}
            <View testID={`plaza-type-${item.id}`} style={{ flexDirection: 'row', alignItems: 'center', flexShrink: 0 }}>
                <Text numberOfLines={1} style={{ ...font(11), color: theme.colors.textSecondary }}>{copy.typePlaza}</Text>
            </View>
        </View>
    );
}

function LikeButton({ item, onVote, copy }: { item: FeedbackItemView; onVote: (item: FeedbackItemView) => void; copy: CommunityCopy }) {
    return (
        <CommunityVotePill
            testID={`plaza-like-${item.id}`}
            active={item.votedByMe}
            icon="heart-outline"
            activeIcon="heart"
            label={String(item.voteCount)}
            accessibilityLabel={item.votedByMe ? copy.liked(item.voteCount) : copy.like(item.voteCount)}
            onPress={() => onVote(item)}
        />
    );
}

export const PlazaCard = React.memo(function PlazaCard({ item, selected, onSelect, onVote, copy }: { item: FeedbackItemView; selected: boolean; onSelect: (id: string) => void; onVote: (item: FeedbackItemView) => void; copy: CommunityCopy }) {
    return (
        <CommunityCard
            testID={`plaza-card-${item.id}`}
            pressTestID={`plaza-open-${item.id}`}
            selected={selected}
            onPress={() => onSelect(item.id)}
            title={item.title}
            excerpt={stripMarkdownExcerpt(item.description)}
            author={{ testID: `plaza-author-${item.id}`, accountId: item.authorAccountId, name: item.authorName, department: item.authorDepartment, time: feedbackRelativeTime(item.createdAt) }}
            tags={<PostTags item={item} copy={copy} />}
            attachments={item.attachments}
            moreImagesTestID={`plaza-more-images-${item.id}`}
            moreImagesLabel={copy.moreImages}
            vote={<LikeButton item={item} onVote={onVote} copy={copy} />}
            commentCount={item.commentCount}
            commentsLabel={copy.comments(item.commentCount)}
        />
    );
});

function TextAction({ testID, label, icon, onPress, danger, disabled }: { testID: string; label: string; icon: React.ComponentProps<typeof Ionicons>['name']; onPress: () => void; danger?: boolean; disabled?: boolean }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const ink = danger ? theme.colors.textDestructive : theme.colors.text;
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} disabled={disabled} onPress={onPress} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 30, paddingHorizontal: 10, borderRadius: 8, borderWidth: 1, borderColor: danger ? theme.colors.textDestructive : colors.border, opacity: disabled ? 0.5 : 1 }}>
            <Ionicons name={icon} size={13} color={ink} />
            <Text numberOfLines={1} style={{ ...font(12, 'semiBold'), color: ink }}>{label}</Text>
        </Pressable>
    );
}

export function PlazaDetail({ item, canManage, onVote, onEdit, onUpdated, onDeleted, copy }: {
    item: FeedbackItemView;
    canManage: boolean;
    onVote: (item: FeedbackItemView) => void;
    onEdit: (item: FeedbackItemView) => void;
    onUpdated: (item: FeedbackItemView) => void;
    onDeleted: (id: string) => void;
    copy: CommunityCopy;
}) {
    const { theme } = useUnistyles();
    const [busy, setBusy] = React.useState(false);
    const [confirming, setConfirming] = React.useState(false);
    const opened = React.useRef<ReadonlySet<string> | null>(null);
    if (!opened.current) opened.current = new Set(item.comments.map((entry) => entry.id));
    const guard = async (action: () => Promise<void>) => {
        if (busy) return;
        setBusy(true);
        try {
            await action();
        } catch (error) {
            Modal.alert(copy.actionFailed, error instanceof Error && error.message ? error.message : undefined);
        } finally {
            setBusy(false);
        }
    };
    const curate = (input: { pinned?: boolean; featured?: boolean }) => guard(async () => { onUpdated((await curateCommunityPost(item.id, input)).item); });
    return (
        <ScrollView testID="plaza-detail" style={{ flex: 1 }} contentContainerStyle={COMMUNITY_LAYOUT.detailContent}>
            <CommunityAuthorHero accountId={item.authorAccountId} name={item.authorName} department={item.authorDepartment} meta={feedbackRelativeTime(item.createdAt)} />
            <PostTags item={item} copy={copy} />
            <Text selectable accessibilityRole="header" style={{ ...font(16, 'semiBold'), color: theme.colors.text }}>{item.title}</Text>
            {item.description ? <CommunityMarkdown markdown={item.description} testID="plaza-detail-body" /> : null}
            {item.attachments.length > 0 ? (
                <View testID="plaza-gallery" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                    {item.attachments.map((attachment) => <AttachmentThumb key={attachment.id} attachment={attachment} />)}
                </View>
            ) : null}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                <LikeButton item={item} onVote={onVote} copy={copy} />
                <View style={{ flex: 1 }} />
                {canManage ? (
                    <>
                        <TextAction testID="plaza-pin" icon={item.pinned ? 'pin' : 'pin-outline'} label={item.pinned ? copy.unpin : copy.pin} disabled={busy} onPress={() => { void curate({ pinned: !item.pinned }); }} />
                        <TextAction testID="plaza-feature" icon={item.featured ? 'sparkles' : 'sparkles-outline'} label={item.featured ? copy.unfeature : copy.feature} disabled={busy} onPress={() => { void curate({ featured: !item.featured }); }} />
                    </>
                ) : null}
                {item.canEdit === true ? <TextAction testID="plaza-edit" icon="create-outline" label={copy.edit} disabled={busy} onPress={() => onEdit(item)} /> : null}
                {item.canDelete ? (confirming ? (
                    <>
                        <TextAction testID="plaza-delete-confirm" icon="trash-outline" danger label={copy.confirmRemovePost} disabled={busy} onPress={() => { void guard(async () => { await deleteFeedback(item.id); onDeleted(item.id); }); }} />
                        <TextAction testID="plaza-delete-cancel" icon="close-outline" label={copy.cancel} disabled={busy} onPress={() => setConfirming(false)} />
                    </>
                ) : (
                    <TextAction testID="plaza-delete" icon="trash-outline" label={copy.remove} onPress={() => setConfirming(true)} />
                )) : null}
            </View>
            <Text accessibilityRole="header" style={{ ...font(13, 'semiBold'), color: theme.colors.text }}>{copy.commentsTitle(item.commentCount)}</Text>
            <CommunityCommentThread item={item} board="plaza" onUpdated={onUpdated} timeOf={feedbackRelativeTime} opened={opened.current} />
        </ScrollView>
    );
}

interface DraftImage { mimeType: FeedbackImageType; base64: string; src: string }

function readDataUrl(file: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result ?? ''));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
    });
}

export function PlazaComposer({ editing, onDone, onCancel, copy }: { editing: FeedbackItemView | null; onDone: (item: FeedbackItemView, created: boolean) => void; onCancel: () => void; copy: CommunityCopy }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    // New posts are all everyday chat; an older post keeps the topic it was filed under.
    const topic: PlazaTopic = editing && isTopic(editing.category) ? editing.category : 'lounge';
    const [title, setTitle] = React.useState(editing?.title ?? '');
    const [body, setBody] = React.useState(editing?.description ?? '');
    const [previewing, setPreviewing] = React.useState(false);
    const [kept, setKept] = React.useState<FeedbackAttachmentView[]>(editing?.attachments ?? []);
    const [images, setImages] = React.useState<DraftImage[]>([]);
    const [notice, setNotice] = React.useState<string | null>(null);
    const [sending, setSending] = React.useState(false);
    const total = kept.length + images.length;

    // Pastes can overlap while files are still being read, so the room left is counted from refs.
    const keptRef = React.useRef(kept);
    keptRef.current = kept;
    const imagesRef = React.useRef(images);
    imagesRef.current = images;
    const readingRef = React.useRef(0);
    const sendingRef = React.useRef(false);
    const rootRef = React.useRef<View>(null);

    const addFiles = async (files: File[]) => {
        // Attachments are fixed once a post is on its way.
        if (sendingRef.current) return;
        for (const file of files) {
            if (sendingRef.current) break;
            const rejection = validateFeedbackImage(file, keptRef.current.length + imagesRef.current.length + readingRef.current);
            if (rejection) {
                setNotice(rejection === 'type' ? copy.imageType : rejection === 'size' ? copy.imageSize : copy.imageCount);
                if (rejection === 'count') break;
                continue;
            }
            readingRef.current += 1;
            try {
                const src = await readDataUrl(file);
                if (sendingRef.current) break;
                const next = [...imagesRef.current, { mimeType: file.type as FeedbackImageType, base64: stripDataUrlPrefix(src), src }].slice(0, FEEDBACK_MAX_IMAGES - keptRef.current.length);
                imagesRef.current = next;
                setImages(next);
            } catch { /* An unreadable file is skipped. */ } finally {
                readingRef.current -= 1;
            }
        }
    };
    useImagePaste(rootRef, (files) => { void addFiles(files); });
    const pick = () => {
        if (Platform.OS !== 'web' || typeof document === 'undefined') return;
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = FEEDBACK_IMAGE_TYPES.join(',');
        input.multiple = true;
        input.onchange = () => { void addFiles(Array.from(input.files ?? [])); };
        input.click();
    };
    const submit = async () => {
        if (sending) return;
        if (!isFeedbackTitleValid(title)) { setNotice(copy.titleTooShort); return; }
        sendingRef.current = true;
        setSending(true);
        setNotice(null);
        const attachments = images.map(({ mimeType, base64 }) => ({ mimeType, base64 }));
        try {
            if (editing) {
                const result = await updateFeedback(editing.id, { category: topic, title, description: body, keepAttachmentIds: kept.map((entry) => entry.id), attachments });
                onDone(result.item, false);
            } else {
                const result = await createFeedback({ board: 'plaza', category: topic, title, description: body, attachments });
                onDone(result.item, true);
            }
        } catch (error) {
            setNotice(error instanceof Error && error.message ? error.message : copy.actionFailed);
        } finally {
            sendingRef.current = false;
            setSending(false);
        }
    };
    const input = { paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderColor: colors.border, color: theme.colors.text, ...font(14), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) };
    const scored = body.trim().length >= 30 || total > 0;
    return (
        <View ref={rootRef} style={{ flex: 1, minHeight: 0 }}>
        <ScrollView testID="plaza-composer" style={{ flex: 1 }} contentContainerStyle={{ gap: 12, padding: 16 }} keyboardShouldPersistTaps="handled">
            <Text accessibilityRole="header" style={{ ...font(16, 'semiBold'), color: theme.colors.text }}>{editing ? copy.editTitle : copy.composeTitle}</Text>
            <TextInput testID="plaza-composer-title" value={title} onChangeText={(value) => setTitle(value.slice(0, FEEDBACK_TITLE_MAX))} placeholder={copy.titlePlaceholder} accessibilityLabel={copy.titlePlaceholder} placeholderTextColor={theme.colors.textSecondary} style={input} />
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                <Text style={{ ...font(12), color: theme.colors.textSecondary }}>{copy.markdownHint}</Text>
                <View style={{ flexDirection: 'row', gap: 4 }}>
                    <Pressable testID="plaza-composer-tab-edit" accessibilityRole="tab" accessibilityState={{ selected: !previewing }} onPress={() => setPreviewing(false)} style={{ paddingHorizontal: 10, minHeight: 26, borderRadius: 8, justifyContent: 'center', backgroundColor: !previewing ? colors.rowSelected : 'transparent', borderWidth: 1, borderColor: !previewing ? colors.border : 'transparent' }}>
                        <Text style={{ ...font(12, 'semiBold'), color: !previewing ? theme.colors.text : theme.colors.textSecondary }}>{copy.editTab}</Text>
                    </Pressable>
                    <Pressable testID="plaza-composer-tab-preview" accessibilityRole="tab" accessibilityState={{ selected: previewing }} onPress={() => setPreviewing(true)} style={{ paddingHorizontal: 10, minHeight: 26, borderRadius: 8, justifyContent: 'center', backgroundColor: previewing ? colors.rowSelected : 'transparent', borderWidth: 1, borderColor: previewing ? colors.border : 'transparent' }}>
                        <Text style={{ ...font(12, 'semiBold'), color: previewing ? theme.colors.text : theme.colors.textSecondary }}>{copy.previewTab}</Text>
                    </Pressable>
                </View>
            </View>
            {previewing ? (
                <View testID="plaza-composer-preview" style={{ minHeight: 140, paddingHorizontal: 12, paddingVertical: 10, borderRadius: 10, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle }}>
                    {body.trim() ? <CommunityMarkdown markdown={body} /> : <Text style={{ ...font(13), color: theme.colors.textSecondary }}>{copy.previewEmpty}</Text>}
                </View>
            ) : (
                <TextInput testID="plaza-composer-body" value={body} onChangeText={(value) => setBody(value.slice(0, FEEDBACK_DESCRIPTION_MAX))} placeholder={copy.bodyPlaceholder} accessibilityLabel={copy.bodyPlaceholder} placeholderTextColor={theme.colors.textSecondary} multiline style={[input, { minHeight: 140, textAlignVertical: 'top' }]} />
            )}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <Ionicons name={scored ? 'checkmark-circle' : 'information-circle-outline'} size={13} color={scored ? uiTones(theme).success.fg : theme.colors.textSecondary} />
                <Text testID="plaza-composer-hint" style={{ ...font(12), color: theme.colors.textSecondary, flex: 1 }}>{`${copy.scoreHint} ${body.trim().length}/30`}</Text>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                {kept.map((attachment) => (
                    <View key={attachment.id} style={{ alignItems: 'center', gap: 2 }}>
                        <PreviewImage attachment={attachment} />
                        <Pressable testID={`plaza-composer-drop-${attachment.id}`} accessibilityRole="button" accessibilityLabel={copy.removeImage} onPress={() => setKept((prev) => prev.filter((entry) => entry.id !== attachment.id))} hitSlop={6} style={{ borderRadius: 6, paddingHorizontal: 4 }}>
                            <Ionicons name="close-circle" size={16} color={theme.colors.textSecondary} />
                        </Pressable>
                    </View>
                ))}
                {images.map((image, index) => (
                    <View key={`${index}:${image.base64.length}`} style={{ alignItems: 'center', gap: 2 }}>
                        <Image source={{ uri: image.src }} style={{ width: 72, height: 54, borderRadius: 8 }} resizeMode="cover" />
                        <Pressable testID={`plaza-composer-remove-${index}`} accessibilityRole="button" accessibilityLabel={copy.removeImage} onPress={() => setImages((prev) => prev.filter((_, i) => i !== index))} hitSlop={6} style={{ borderRadius: 6, paddingHorizontal: 4 }}>
                            <Ionicons name="close-circle" size={16} color={theme.colors.textSecondary} />
                        </Pressable>
                    </View>
                ))}
                <TextAction testID="plaza-composer-images" icon="image-outline" label={copy.addImages(total, FEEDBACK_MAX_IMAGES)} disabled={total >= FEEDBACK_MAX_IMAGES || sending} onPress={pick} />
                {Platform.OS === 'web' && total < FEEDBACK_MAX_IMAGES ? <Text testID="plaza-composer-paste-hint" style={{ ...font(12), color: theme.colors.textSecondary }}>{copy.pasteHint}</Text> : null}
            </View>
            {notice ? <Text testID="plaza-composer-notice" accessibilityRole="alert" style={{ ...font(12), color: theme.colors.textDestructive }}>{notice}</Text> : null}
            <View style={{ flexDirection: 'row', gap: 8 }}>
                <Pressable testID="plaza-composer-submit" accessibilityRole="button" accessibilityLabel={editing ? copy.save : copy.publish} accessibilityState={{ busy: sending }} disabled={sending} onPress={submit} style={{ minHeight: 36, paddingHorizontal: 16, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brand, opacity: sending ? 0.6 : 1 }}>
                    <Text style={{ ...font(13, 'semiBold'), color: colors.onBrand }}>{sending ? copy.publishing : editing ? copy.save : copy.publish}</Text>
                </Pressable>
                <TextAction testID="plaza-composer-cancel" icon="close-outline" label={copy.cancel} disabled={sending} onPress={onCancel} />
            </View>
        </ScrollView>
        </View>
    );
}
