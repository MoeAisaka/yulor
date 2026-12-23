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
import { AttachmentThumb, FEEDBACK_WIDE_BREAKPOINT, feedbackRelativeTime, useFeedbackAttachmentUrl } from '../FeedbackPanel';
import { lmcColors } from '../lmcColors';
import { communityCopy, type CommunityCopy } from './communityCopy';
import { CommunityAuthor, CommunityAuthorHero, CommunityCommentThread } from './CommunityIdentity';

export const PLAZA_FILTERS = ['all', 'featured', 'mine'] as const;
export type PlazaFilter = (typeof PLAZA_FILTERS)[number];
const SORTS: readonly FeedbackSort[] = ['newest', 'votes', 'updated'];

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
    return (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            {item.pinned ? <Tag testID={`plaza-pinned-${item.id}`} tone="accent" icon="pin" label={copy.pinned} /> : null}
            {item.featured ? <Tag testID={`plaza-featured-${item.id}`} tone="warning" icon="sparkles" label={copy.featured} /> : null}
            {isTopic(item.category) ? <Tag tone="neutral" label={copy.topics[item.category]} /> : null}
        </View>
    );
}

function LikeButton({ item, onVote, copy }: { item: FeedbackItemView; onVote: (item: FeedbackItemView) => void; copy: CommunityCopy }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <Pressable
            testID={`plaza-like-${item.id}`}
            accessibilityRole="button"
            accessibilityState={{ selected: item.votedByMe }}
            accessibilityLabel={item.votedByMe ? copy.liked(item.voteCount) : copy.like(item.voteCount)}
            onPress={(event) => { event?.stopPropagation?.(); onVote(item); }}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 30, paddingHorizontal: 10, borderRadius: 999, borderWidth: 1, borderColor: item.votedByMe ? colors.brand : colors.border, backgroundColor: item.votedByMe ? colors.rowSelected : 'transparent' }}
        >
            <Ionicons name={item.votedByMe ? 'heart' : 'heart-outline'} size={14} color={item.votedByMe ? colors.brandInk : theme.colors.textSecondary} />
            <Text style={{ ...font(12, 'semiBold'), color: item.votedByMe ? colors.brandInk : theme.colors.text, fontVariant: ['tabular-nums'] }}>{item.voteCount}</Text>
        </Pressable>
    );
}

function PreviewImage({ attachment }: { attachment: FeedbackAttachmentView }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const { blobUrl } = useFeedbackAttachmentUrl(attachment.url);
    return (
        <View style={{ width: 72, height: 54, borderRadius: 8, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.subtle, overflow: 'hidden', alignItems: 'center', justifyContent: 'center' }}>
            {blobUrl ? <Image source={{ uri: blobUrl }} style={{ width: 72, height: 54 }} resizeMode="cover" accessibilityLabel={attachment.fileName} /> : <Ionicons name="image-outline" size={16} color={theme.colors.textSecondary} />}
        </View>
    );
}

/**
 * A feed card. The card's own press target is a layer under the content, so the author button
 * and the like button are its siblings and never buttons inside a button.
 */
const PlazaCard = React.memo(function PlazaCard({ item, selected, onSelect, onVote, copy }: { item: FeedbackItemView; selected: boolean; onSelect: (id: string) => void; onVote: (item: FeedbackItemView) => void; copy: CommunityCopy }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const extra = item.attachments.length - 3;
    return (
        <View testID={`plaza-card-${item.id}`} style={{ borderRadius: 14, borderWidth: 1, borderColor: selected ? colors.brand : colors.border, backgroundColor: selected ? colors.rowSelected : theme.colors.surface }}>
            <Pressable
                testID={`plaza-open-${item.id}`}
                accessibilityRole="button"
                accessibilityLabel={item.title}
                onPress={() => onSelect(item.id)}
                style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, borderRadius: 14 }}
            />
            <View pointerEvents="box-none" style={{ gap: 8, padding: 12 }}>
                <View pointerEvents="box-none" style={{ flexDirection: 'row' }}>
                    <CommunityAuthor accountId={item.authorAccountId} name={item.authorName} department={item.authorDepartment} meta={feedbackRelativeTime(item.createdAt)} testID={`plaza-author-${item.id}`} />
                </View>
                <View pointerEvents="none" style={{ gap: 6 }}>
                    <PostTags item={item} copy={copy} />
                    <Text numberOfLines={2} style={{ ...font(14, 'semiBold'), color: theme.colors.text }}>{item.title}</Text>
                    {item.description ? <Text numberOfLines={3} style={{ ...font(13), color: theme.colors.textSecondary }}>{item.description}</Text> : null}
                    {item.attachments.length > 0 ? (
                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                            {item.attachments.slice(0, 3).map((attachment) => <PreviewImage key={attachment.id} attachment={attachment} />)}
                            {extra > 0 ? <Text testID={`plaza-more-images-${item.id}`} accessibilityLabel={copy.moreImages(extra)} style={{ ...font(12, 'semiBold'), color: theme.colors.textSecondary }}>{`+${extra}`}</Text> : null}
                        </View>
                    ) : null}
                </View>
                <View pointerEvents="box-none" style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                    <LikeButton item={item} onVote={onVote} copy={copy} />
                    <View pointerEvents="none" accessibilityLabel={copy.comments(item.commentCount)} style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <Ionicons name="chatbubble-outline" size={13} color={theme.colors.textSecondary} />
                        <Text style={{ ...font(12), color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] }}>{item.commentCount}</Text>
                    </View>
                </View>
            </View>
        </View>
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

function PlazaDetail({ item, canManage, onVote, onEdit, onUpdated, onDeleted, copy }: {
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
        <ScrollView testID="plaza-detail" style={{ flex: 1 }} contentContainerStyle={{ gap: 12, padding: 16 }}>
            <CommunityAuthorHero accountId={item.authorAccountId} name={item.authorName} department={item.authorDepartment} meta={feedbackRelativeTime(item.createdAt)} />
            <PostTags item={item} copy={copy} />
            <Text selectable accessibilityRole="header" style={{ ...font(16, 'semiBold'), color: theme.colors.text }}>{item.title}</Text>
            {item.description ? <Text selectable style={{ fontSize: 14, lineHeight: 22, color: theme.colors.text, ...Typography.default() }}>{item.description}</Text> : null}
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

function PlazaComposer({ editing, onDone, onCancel, copy }: { editing: FeedbackItemView | null; onDone: (item: FeedbackItemView, created: boolean) => void; onCancel: () => void; copy: CommunityCopy }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [topic, setTopic] = React.useState<PlazaTopic>(editing && isTopic(editing.category) ? editing.category : 'share');
    const [title, setTitle] = React.useState(editing?.title ?? '');
    const [body, setBody] = React.useState(editing?.description ?? '');
    const [kept, setKept] = React.useState<FeedbackAttachmentView[]>(editing?.attachments ?? []);
    const [images, setImages] = React.useState<DraftImage[]>([]);
    const [notice, setNotice] = React.useState<string | null>(null);
    const [sending, setSending] = React.useState(false);
    const total = kept.length + images.length;

    const addFiles = async (files: File[]) => {
        let count = total;
        const next: DraftImage[] = [];
        for (const file of files) {
            const rejection = validateFeedbackImage(file, count);
            if (rejection) { setNotice(rejection === 'type' ? copy.imageType : rejection === 'size' ? copy.imageSize : copy.imageCount); continue; }
            try {
                const src = await readDataUrl(file);
                next.push({ mimeType: file.type as FeedbackImageType, base64: stripDataUrlPrefix(src), src });
                count += 1;
            } catch { /* An unreadable file is skipped. */ }
        }
        if (next.length) setImages((prev) => [...prev, ...next].slice(0, FEEDBACK_MAX_IMAGES - kept.length));
    };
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
            setSending(false);
        }
    };
    const input = { paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10, borderWidth: 1, borderColor: colors.border, color: theme.colors.text, ...font(14), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) };
    const scored = body.trim().length >= 30 || total > 0;
    return (
        <ScrollView testID="plaza-composer" style={{ flex: 1 }} contentContainerStyle={{ gap: 12, padding: 16 }} keyboardShouldPersistTaps="handled">
            <Text accessibilityRole="header" style={{ ...font(16, 'semiBold'), color: theme.colors.text }}>{editing ? copy.editTitle : copy.composeTitle}</Text>
            <View accessibilityLabel={copy.topic} style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                {PLAZA_TOPICS.map((value) => <Chip key={value} testID={`plaza-composer-topic-${value}`} label={copy.topics[value]} active={topic === value} onPress={() => setTopic(value)} />)}
            </View>
            <TextInput testID="plaza-composer-title" value={title} onChangeText={(value) => setTitle(value.slice(0, FEEDBACK_TITLE_MAX))} placeholder={copy.titlePlaceholder} accessibilityLabel={copy.titlePlaceholder} placeholderTextColor={theme.colors.textSecondary} style={input} />
            <TextInput testID="plaza-composer-body" value={body} onChangeText={(value) => setBody(value.slice(0, FEEDBACK_DESCRIPTION_MAX))} placeholder={copy.bodyPlaceholder} accessibilityLabel={copy.bodyPlaceholder} placeholderTextColor={theme.colors.textSecondary} multiline style={[input, { minHeight: 140, textAlignVertical: 'top' }]} />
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
            </View>
            {notice ? <Text testID="plaza-composer-notice" accessibilityRole="alert" style={{ ...font(12), color: theme.colors.textDestructive }}>{notice}</Text> : null}
            <View style={{ flexDirection: 'row', gap: 8 }}>
                <Pressable testID="plaza-composer-submit" accessibilityRole="button" accessibilityLabel={editing ? copy.save : copy.publish} accessibilityState={{ busy: sending }} disabled={sending} onPress={submit} style={{ minHeight: 36, paddingHorizontal: 16, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brand, opacity: sending ? 0.6 : 1 }}>
                    <Text style={{ ...font(13, 'semiBold'), color: colors.onBrand }}>{sending ? copy.publishing : editing ? copy.save : copy.publish}</Text>
                </Pressable>
                <TextAction testID="plaza-composer-cancel" icon="close-outline" label={copy.cancel} disabled={sending} onPress={onCancel} />
            </View>
        </ScrollView>
    );
}

type View_ = 'list' | 'detail' | 'compose' | 'edit';

/** The member plaza: topic feed, post detail with the author's identity card, and the post editor. */
export function PlazaBoard() {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const copy = communityCopy();
    const { width: windowWidth } = useWindowDimensions();
    const [measured, setMeasured] = React.useState<number | null>(null);
    const wide = (measured ?? windowWidth) >= FEEDBACK_WIDE_BREAKPOINT;
    const [filter, setFilter] = React.useState<PlazaFilter>('all');
    const [topic, setTopic] = React.useState<PlazaTopic | null>(null);
    const [sort, setSort] = React.useState<FeedbackSort>('newest');
    const [search, setSearch] = React.useState('');
    const [query, setQuery] = React.useState('');
    const [data, setData] = React.useState<FeedbackListResponse | null>(null);
    const [loading, setLoading] = React.useState(true);
    const [failed, setFailed] = React.useState(false);
    const [nonce, setNonce] = React.useState(0);
    const [selectedId, setSelectedId] = React.useState<string | null>(null);
    const [view, setView] = React.useState<View_>('list');
    const [editing, setEditing] = React.useState<FeedbackItemView | null>(null);

    React.useEffect(() => {
        const timer = setTimeout(() => setQuery(search), 250);
        return () => clearTimeout(timer);
    }, [search]);

    React.useEffect(() => {
        let cancelled = false;
        setLoading(true);
        setFailed(false);
        fetchFeedbackList({ board: 'plaza', category: topic, featured: filter === 'featured', mine: filter === 'mine', sort, q: query })
            .then((result) => { if (!cancelled) setData(result); })
            .catch(() => { if (!cancelled) setFailed(true); })
            .finally(() => { if (!cancelled) setLoading(false); });
        return () => { cancelled = true; };
    }, [filter, topic, sort, query, nonce]);

    const items = React.useMemo(() => pinnedFirst(data?.items ?? []), [data]);
    const selected = items.find((item) => item.id === selectedId) ?? null;
    const replace = React.useCallback((next: FeedbackItemView) => {
        setData((prev) => (prev ? { ...prev, items: prev.items.map((item) => (item.id === next.id ? next : item)) } : prev));
    }, []);
    const vote = React.useCallback(async (item: FeedbackItemView) => {
        replace(applyOptimisticVote(item));
        try {
            const result = await toggleFeedbackVote(item.id);
            setData((prev) => (prev ? { ...prev, items: prev.items.map((row) => (row.id === result.id ? { ...row, votedByMe: result.votedByMe, voteCount: result.voteCount } : row)) } : prev));
        } catch (error) {
            replace(item);
            Modal.alert(communityCopy().actionFailed, error instanceof Error && error.message ? error.message : undefined);
        }
    }, [replace]);
    const select = React.useCallback((id: string) => { setSelectedId(id); setView('detail'); }, []);
    const onDone = (item: FeedbackItemView, created: boolean) => {
        if (created) setData((prev) => (prev ? { ...prev, items: [item, ...prev.items.filter((row) => row.id !== item.id)] } : prev));
        else replace(item);
        setSelectedId(item.id);
        setView('detail');
        if (created) setNonce((n) => n + 1);
    };
    const onDeleted = (id: string) => {
        setData((prev) => (prev ? { ...prev, items: prev.items.filter((row) => row.id !== id) } : prev));
        setSelectedId(null);
        setView('list');
        setNonce((n) => n + 1);
    };
    const onLayout = (event: LayoutChangeEvent) => {
        const next = Math.round(event.nativeEvent.layout.width);
        if (next > 0) setMeasured(next);
    };

    const counts = data?.counts;
    const filterLabel: Record<PlazaFilter, string> = { all: copy.filterAll, featured: copy.filterFeatured, mine: copy.filterMine };
    const filterCount: Record<PlazaFilter, number | undefined> = { all: counts?.plazaTotal, featured: counts?.plazaFeatured, mine: counts?.plazaMine };
    const sortLabel: Record<FeedbackSort, string> = { newest: copy.sortNewest, votes: copy.sortVotes, updated: copy.sortUpdated };
    const filtered = filter !== 'all' || topic !== null || query.trim().length > 0;

    const header = (
        <View testID="plaza-header" style={{ gap: 8, paddingHorizontal: 16, paddingTop: 12, paddingBottom: 10, borderBottomWidth: 1, borderBottomColor: theme.colors.divider }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 36, paddingHorizontal: 10, borderRadius: 10, borderWidth: 1, borderColor: colors.border }}>
                    <Ionicons name="search" size={14} color={theme.colors.textSecondary} />
                    <TextInput testID="plaza-search" value={search} onChangeText={setSearch} placeholder={copy.search} accessibilityLabel={copy.search} placeholderTextColor={theme.colors.textSecondary} style={{ flex: 1, minWidth: 0, color: theme.colors.text, ...font(13), ...(Platform.OS === 'web' ? ({ outlineStyle: 'none' } as object) : {}) }} />
                </View>
                <Pressable testID="plaza-compose" accessibilityRole="button" accessibilityLabel={copy.newPost} onPress={() => { setEditing(null); setView('compose'); }} style={{ flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 36, paddingHorizontal: 12, borderRadius: 10, backgroundColor: colors.brand, flexShrink: 0 }}>
                    <Ionicons name="create-outline" size={14} color={colors.onBrand} />
                    <Text style={{ ...font(13, 'semiBold'), color: colors.onBrand }}>{copy.newPost}</Text>
                </Pressable>
            </View>
            <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ gap: 6, alignItems: 'center' }}>
                {PLAZA_FILTERS.map((value) => <Chip key={value} testID={`plaza-filter-${value}`} label={filterLabel[value]} count={filterCount[value]} active={filter === value} onPress={() => setFilter(value)} />)}
                <View style={{ width: 1, height: 18, backgroundColor: theme.colors.divider, marginHorizontal: 2 }} />
                {PLAZA_TOPICS.map((value) => <Chip key={value} testID={`plaza-topic-${value}`} label={copy.topics[value]} count={counts?.byTopic?.[value] ?? 0} active={topic === value} onPress={() => setTopic(topic === value ? null : value)} />)}
            </ScrollView>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                {SORTS.map((value) => (
                    <Pressable key={value} testID={`plaza-sort-${value}`} accessibilityRole="button" accessibilityState={{ selected: sort === value }} accessibilityLabel={sortLabel[value]} onPress={() => setSort(value)} style={{ minHeight: 26, paddingHorizontal: 8, borderRadius: 6, justifyContent: 'center', backgroundColor: sort === value ? colors.subtle : 'transparent' }}>
                        <Text style={{ ...font(12, sort === value ? 'semiBold' : undefined), color: sort === value ? theme.colors.text : theme.colors.textSecondary }}>{sortLabel[value]}</Text>
                    </Pressable>
                ))}
            </View>
        </View>
    );

    const list = (
        <ScrollView testID="plaza-list" style={{ flex: 1 }} contentContainerStyle={{ gap: 10, padding: 12 }}>
            {loading && !data ? <ActivityIndicator size="small" color={theme.colors.textSecondary} style={{ marginTop: 24 }} /> : null}
            {failed && !data ? (
                <View style={{ alignItems: 'center', gap: 8, paddingTop: 24 }}>
                    <Text style={{ ...font(13), color: theme.colors.textSecondary }}>{copy.loadFailed}</Text>
                    <TextAction testID="plaza-retry" icon="refresh" label={copy.retry} onPress={() => setNonce((n) => n + 1)} />
                </View>
            ) : null}
            {data && items.length === 0 ? <Text testID="plaza-empty" style={{ ...font(13), color: theme.colors.textSecondary, textAlign: 'center', paddingTop: 24 }}>{filtered ? copy.emptyFiltered : copy.empty}</Text> : null}
            {items.map((item) => <PlazaCard key={item.id} item={item} selected={wide && item.id === selectedId} onSelect={select} onVote={vote} copy={copy} />)}
        </ScrollView>
    );

    const composing = view === 'compose' || (view === 'edit' && editing !== null);
    const pane = composing
        ? <PlazaComposer key={editing ? `edit:${editing.id}` : 'new'} editing={view === 'edit' ? editing : null} onDone={onDone} onCancel={() => setView(selected ? 'detail' : 'list')} copy={copy} />
        : selected
            ? <PlazaDetail key={selected.id} item={selected} canManage={data?.viewer.canManage === true} onVote={vote} onEdit={(item) => { setEditing(item); setView('edit'); }} onUpdated={replace} onDeleted={onDeleted} copy={copy} />
            : null;

    if (wide) {
        return (
            <View testID="plaza-board" style={{ flex: 1, minHeight: 0 }} onLayout={onLayout}>
                {header}
                <View style={{ flex: 1, minHeight: 0, flexDirection: 'row' }}>
                    <View style={{ width: '42%', minWidth: 320, maxWidth: 460, borderRightWidth: 1, borderRightColor: theme.colors.divider }}>{list}</View>
                    <View style={{ flex: 1, minWidth: 0 }}>
                        {pane ?? (
                            <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8 }}>
                                <Ionicons name="chatbubbles-outline" size={28} color={theme.colors.textSecondary} />
                                <Text style={{ ...font(13), color: theme.colors.textSecondary }}>{copy.selectHint}</Text>
                            </View>
                        )}
                    </View>
                </View>
            </View>
        );
    }
    return (
        <View testID="plaza-board" style={{ flex: 1, minHeight: 0 }} onLayout={onLayout}>
            {pane && view !== 'list' ? (
                <>
                    <View style={{ borderBottomWidth: 1, borderBottomColor: theme.colors.divider, paddingHorizontal: 8, paddingVertical: 4 }}>
                        <Pressable testID="plaza-back" accessibilityRole="button" accessibilityLabel={copy.back} onPress={() => setView('list')} style={{ flexDirection: 'row', alignItems: 'center', gap: 2, alignSelf: 'flex-start', minHeight: 36, paddingHorizontal: 8, borderRadius: 8 }}>
                            <Ionicons name="chevron-back" size={18} color={theme.colors.text} />
                            <Text style={{ ...font(14), color: theme.colors.text }}>{copy.back}</Text>
                        </Pressable>
                    </View>
                    {pane}
                </>
            ) : (
                <>
                    {header}
                    {list}
                </>
            )}
        </View>
    );
}
