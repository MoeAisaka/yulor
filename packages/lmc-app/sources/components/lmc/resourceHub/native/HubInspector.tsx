import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { BusySlot } from '@/components/ui/BusySlot';
import { SmoothChevron, SmoothCollapsible } from '../../SmoothCollapsible';
import { Typography } from '@/constants/Typography';
import { fetchHubResource, useNativeHubStore, type HubAccessGroup, type HubResource } from '@/sync/apiNativeHub';
import { getDateLocale, t } from '@/text';
import { fileSize } from '@/utils/fileSize';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { isWeb, serif, useLoungePalette, webData, webStyle } from '../../briefings/loungeTheme';
import { copyHubAddress, downloadOriginal, executiveAction, openHubLink, removeHubResource, toggleFavorite, toggleLike } from './hubActions';
import { HubLayer } from './HubLayer';
import { HubMiniature } from './HubMiniature';
import { installHubStyle, rectOf, useHubExit, type HubRect } from './hubMotion';

const BOARD_INK = 'rgba(250,250,250,0.96)';
const BOARD_SUB = 'rgba(250,250,250,0.7)';

/** The obsidian case: one entry on show, its page drawn small and leaning, and everything known about it. */
export const HubInspector = React.memo(function HubInspector({ resource, asking, onAsk, onRead, onEdit, onClose, sheet = false }: {
    resource: HubResource;
    asking: boolean;
    onAsk: () => void;
    onRead: (from: HubRect | null) => void;
    onEdit: (() => void) | null;
    onClose: () => void;
    /** On a phone it rises from below. */
    sheet?: boolean;
}) {
    const c = useLoungePalette();
    const board = React.useRef<View>(null);
    const [managing, setManaging] = React.useState(false);
    // Its rows open below the edge of the case, so the case follows them while they do.
    const scroll = React.useRef<ScrollView>(null);
    const followUntil = React.useRef(0);
    const [busy, setBusy] = React.useState(false);
    React.useLayoutEffect(installHubStyle, []);
    // Likes and receipts by name come with the entry itself, not with the list.
    React.useEffect(() => {
        setManaging(false);
        const timer = setTimeout(() => { fetchHubResource(resource.id).catch(() => {}); }, 260);
        return () => clearTimeout(timer);
    }, [resource.id]);
    const read = () => (resource.hosted ? onRead(rectOf(board.current)) : void openHubLink(resource));
    const manage = async (call: () => Promise<boolean>) => { setBusy(true); await call(); setBusy(false); setManaging(false); };
    const canManage = resource.canEdit || resource.canDelete || resource.canExecutiveControl;
    return (
        <View testID="hub-inspector" role="complementary" aria-label={resource.name} style={[{ flex: sheet ? undefined : 1, flexShrink: 1, minHeight: 0, borderRadius: 20, overflow: 'hidden', backgroundColor: c.band, borderWidth: 1, borderColor: c.dark ? 'rgba(255,255,255,0.1)' : 'rgba(24,24,27,1)' }, sheet ? { borderBottomLeftRadius: 0, borderBottomRightRadius: 0 } : null]}>
            <View {...webData({ lmcHubVitrine: 'true' })} style={{ height: sheet ? 210 : undefined, aspectRatio: sheet ? undefined : 1.32, maxHeight: '42%' as `${number}%`, minHeight: 190, overflow: 'hidden' }}>
                <View ref={board} {...webData({ lmcHubBoard: 'true' })} style={[{ position: 'absolute', left: '17%', right: '17%', top: '20%', bottom: '13%', borderRadius: 7, overflow: 'hidden' }, webStyle({ boxShadow: '22px 26px 50px -12px rgba(0,0,0,.85), 0 0 0 1px rgba(255,255,255,.1)' })]}>
                    <HubMiniature resource={resource} rank={2} delay={240} />
                    <View pointerEvents="none" {...webData({ lmcHubShade: 'true' })} style={[{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }, webStyle({ backgroundImage: 'linear-gradient(100deg, rgba(0,0,0,0) 45%, rgba(0,0,0,.24))' })]} />
                </View>
                <Pressable interaction="none" testID="hub-inspector-read" accessibilityRole="button" accessibilityLabel={resource.hosted ? t('lmc.hub.readFull') : t('lmc.hub.openLink')} onPress={read} style={[{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, alignItems: 'center', justifyContent: 'flex-end', paddingBottom: '13%' }, webStyle({ cursor: resource.hosted ? 'zoom-in' : 'pointer' })]}>
                    <View {...webData({ lmcHubCue: 'true' })} style={{ marginBottom: 14, height: 34, borderRadius: 17, paddingHorizontal: 14, flexDirection: 'row', alignItems: 'center', gap: 7, backgroundColor: 'rgba(9,9,11,0.94)', borderWidth: 1, borderColor: 'rgba(255,255,255,0.16)' }}>
                        <Ionicons name={resource.hosted ? 'expand-outline' : 'open-outline'} size={14} color={BOARD_INK} />
                        <Text style={{ fontSize: 13, lineHeight: 18, color: BOARD_INK }}>{resource.hosted ? t('lmc.hub.readFull') : t('lmc.hub.openLink')}</Text>
                    </View>
                </Pressable>
                <View style={{ position: 'absolute', top: 10, right: 10, flexDirection: 'row', gap: 4 }}>
                    <CaseButton testID="hub-inspector-favorite" icon={resource.favorite ? 'star' : 'star-outline'} label={resource.favorite ? t('lmc.hub.unfavorite') : t('lmc.hub.favorite')} pressed={resource.favorite} onPress={() => void toggleFavorite(resource)} />
                    <CaseButton testID="hub-inspector-close" icon="close" label={t('lmc.hub.hideDetails')} onPress={onClose} />
                </View>
            </View>
            <ScrollView ref={scroll} onContentSizeChange={() => { if (Date.now() < followUntil.current) scroll.current?.scrollToEnd({ animated: false }); }} style={{ flex: sheet ? undefined : 1, flexShrink: 1, minHeight: 0 }} contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 4, paddingBottom: 26, gap: 18 }}>
                <View style={{ gap: 9 }}>
                    <Text accessibilityRole="header" testID="hub-inspector-name" style={{ fontSize: 21, lineHeight: 31, color: BOARD_INK, ...serif }}>{resource.name}</Text>
                    {resource.conclusion || resource.description ? <Text style={{ fontSize: 14, lineHeight: 23, color: resource.conclusion ? BOARD_INK : BOARD_SUB }}>{resource.conclusion || resource.description}</Text> : null}
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                    <CaseAction testID="hub-inspector-open" primary icon={resource.hosted ? 'expand-outline' : 'open-outline'} label={resource.hosted ? t('lmc.hub.readFull') : t('lmc.hub.openLink')} onPress={read} />
                    <CaseAction testID="hub-inspector-ask" icon="sparkles-outline" label={t('lmc.hub.ask')} busy={asking} onPress={onAsk} />
                </View>
                {resource.background && resource.background !== resource.conclusion ? <Fact label={t('lmc.hub.background')} text={resource.background} /> : null}
                {resource.conclusion && resource.description ? <Fact label={t('lmc.hub.description')} text={resource.description} /> : null}
                {resource.provenance ? <Fact label={t('lmc.hub.provenance')} text={resource.provenance} /> : null}
                <Specs resource={resource} />
                <People resource={resource} onLike={() => void toggleLike(resource)} />
                <View style={{ marginHorizontal: -8 }}>
                    {isWeb && resource.hosted && resource.canDownload ? <CaseRow testID="hub-inspector-download" icon="download-outline" label={t('lmc.hub.download')} onPress={() => void downloadOriginal(resource)} /> : null}
                    <CaseRow testID="hub-inspector-copy" icon="copy-outline" label={t('lmc.hub.copyLink')} onPress={() => void copyHubAddress(resource)} />
                    {canManage ? <CaseRow testID="hub-inspector-manage" icon="options-outline" label={t('lmc.hub.manage')} expanded={managing} onPress={() => { followUntil.current = managing ? 0 : Date.now() + 400; setManaging(!managing); }} /> : null}
                    <SmoothCollapsible expanded={managing} unmountWhenCollapsed>
                        <View style={{ marginLeft: 28, opacity: busy ? 0.5 : 1 }} pointerEvents={busy ? 'none' : 'auto'}>
                            {resource.canEdit && onEdit ? <CaseRow testID="hub-inspector-edit" icon="create-outline" label={t('lmc.hub.edit')} onPress={onEdit} /> : null}
                            {resource.canEdit && !resource.archived ? <CaseRow testID="hub-inspector-submit" icon="arrow-up-circle-outline" label={resource.submittedToExecutive ? t('lmc.hub.unsubmit') : t('lmc.hub.submit')} onPress={() => void manage(() => executiveAction(resource, resource.submittedToExecutive ? 'unsubmit' : 'submit'))} /> : null}
                            {resource.canExecutiveControl && !resource.archived ? <CaseRow testID="hub-inspector-pin" icon="pin-outline" label={resource.pinnedGlobally ? t('lmc.hub.unpinAll') : t('lmc.hub.pinAll')} onPress={() => void manage(() => executiveAction(resource, resource.pinnedGlobally ? 'unpin_global' : 'pin_global'))} /> : null}
                            <CaseRow testID="hub-inspector-archive" icon="archive-outline" label={resource.archived ? t('lmc.hub.restore') : t('lmc.hub.archive')} onPress={() => void manage(() => executiveAction(resource, resource.archived ? 'unarchive' : 'archive'))} />
                            {resource.canDelete ? <CaseRow testID="hub-inspector-delete" icon="trash-outline" label={t('common.delete')} onPress={() => void manage(() => removeHubResource(resource))} /> : null}
                        </View>
                    </SmoothCollapsible>
                </View>
            </ScrollView>
        </View>
    );
});

export function audienceLabel(resource: HubResource, groups: readonly HubAccessGroup[]): string {
    const permissions = resource.permissions;
    if (!permissions) return resource.restricted ? t('lmc.hub.readSelected') : t('lmc.hub.readAll');
    if (permissions.read === 'private') return t('lmc.hub.readPrivate');
    if (permissions.read === 'all') return t('lmc.hub.readAll');
    const names = [...groups.filter((group) => permissions.readGroups.includes(group.id)).map((group) => group.name), ...(resource.sharedMembers ?? []).filter((member) => permissions.readers.includes(member.id)).map((member) => member.displayName)];
    return names.length ? names.join(', ') : t('lmc.hub.readSelected');
}

function Specs({ resource }: { resource: HubResource }) {
    const library = useNativeHubStore((state) => state.library);
    const topics = library?.topics.filter((topic) => resource.topicIds.includes(topic.id)).map((topic) => topic.name) ?? [];
    const rows: [string, string | null | undefined][] = [
        [t('lmc.hub.project'), resource.project], [t('lmc.hub.type'), resource.type], [t('lmc.hub.owner'), resource.ownerName],
        [t('lmc.hub.publisher'), resource.createdByName === resource.ownerName ? null : resource.createdByName],
        [t('lmc.hub.updated'), new Date(resource.updatedAt).toLocaleString(getDateLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })],
        [t('lmc.hub.topics'), topics.join(', ')], [t('lmc.hub.access'), audienceLabel(resource, library?.accessGroups ?? [])],
        [t('lmc.hub.file'), resource.hosted && resource.size ? fileSize(resource.size) : null],
    ];
    return (
        <View style={{ borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.12)', paddingTop: 14, gap: 7 }}>
            {rows.filter(([, value]) => value).map(([label, value]) => (
                <View key={label} style={{ flexDirection: 'row', gap: 14 }}>
                    <Text style={{ width: 76, fontSize: 12, lineHeight: 20, color: BOARD_SUB }}>{label}</Text>
                    <Text style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 20, color: BOARD_INK, fontVariant: ['tabular-nums'] }}>{value}</Text>
                </View>
            ))}
        </View>
    );
}

function People({ resource, onLike }: { resource: HubResource; onLike: () => void }) {
    const likers = resource.likers ?? [];
    const readers = resource.readers ?? [];
    const now = Date.now();
    return (
        <View style={{ borderTopWidth: 1, borderTopColor: 'rgba(255,255,255,0.12)', paddingTop: 12, gap: 12 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Pressable testID="hub-inspector-like" accessibilityRole="button" accessibilityLabel={resource.likedByMe ? t('lmc.hub.unlike') : t('lmc.hub.like')} aria-pressed={resource.likedByMe} onPress={onLike}
                    style={{ height: 32, borderRadius: 16, marginLeft: -8, paddingHorizontal: 9, flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                    <Ionicons name={resource.likedByMe ? 'heart' : 'heart-outline'} size={16} color={BOARD_INK} />
                    <Text style={{ fontSize: 13, lineHeight: 18, color: BOARD_INK, fontVariant: ['tabular-nums'] }}>{resource.likeCount}</Text>
                </Pressable>
                {likers.length ? <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, lineHeight: 18, color: BOARD_SUB }}>{likers.map((liker) => liker.displayName).join(', ')}</Text> : null}
            </View>
            {readers.length ? (
                <View testID="hub-inspector-readers" style={{ gap: 5 }}>
                    <Text style={{ fontSize: 12, lineHeight: 18, color: BOARD_SUB }}>{t('lmc.hub.readBy', { count: readers.length })}</Text>
                    {readers.slice(0, 6).map((reader) => (
                        <View key={reader.id} style={{ flexDirection: 'row', gap: 10 }}>
                            <Text numberOfLines={1} style={{ flex: 1, fontSize: 13, lineHeight: 20, color: BOARD_INK }}>{reader.displayName}</Text>
                            <Text style={{ fontSize: 12, lineHeight: 20, color: BOARD_SUB, fontVariant: ['tabular-nums'] }}>{formatRelativeShort(reader.lastReadAt, now)}</Text>
                        </View>
                    ))}
                    {readers.length > 6 ? <Text style={{ fontSize: 12, lineHeight: 18, color: BOARD_SUB }}>{t('lmc.hub.others', { count: readers.length - 6 })}</Text> : null}
                </View>
            ) : null}
        </View>
    );
}

function Fact({ label, text }: { label: string; text: string }) {
    return (
        <View style={{ gap: 3 }}>
            <Text style={{ fontSize: 12, lineHeight: 18, color: BOARD_SUB }}>{label}</Text>
            <Text style={{ fontSize: 13, lineHeight: 22, color: BOARD_INK }}>{text}</Text>
        </View>
    );
}

function CaseButton({ icon, label, onPress, pressed, testID }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; pressed?: boolean; testID: string }) {
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} tooltip={label} {...(pressed === undefined ? {} : { 'aria-pressed': pressed })} onPress={onPress}
            style={{ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.08)' }}>
            <Ionicons name={icon} size={16} color={BOARD_INK} />
        </Pressable>
    );
}

function CaseAction({ icon, label, onPress, primary = false, busy = false, testID }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; primary?: boolean; busy?: boolean; testID: string }) {
    const ink = primary ? 'rgba(24,24,27,1)' : BOARD_INK;
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} accessibilityState={{ busy, disabled: busy }} disabled={busy} onPress={onPress}
            style={{ height: 38, borderRadius: 19, paddingHorizontal: 16, justifyContent: 'center', backgroundColor: primary ? BOARD_INK : 'rgba(255,255,255,0.09)' }}>
            <BusySlot busy={busy} color={ink} gap={7}>
                <Ionicons name={icon} size={15} color={ink} />
                <Text style={{ fontSize: 13, lineHeight: 18, color: ink, ...Typography.default(primary ? 'semiBold' : 'regular') }}>{label}</Text>
            </BusySlot>
        </Pressable>
    );
}

function CaseRow({ icon, label, onPress, expanded, testID }: { icon: keyof typeof Ionicons.glyphMap; label: string; onPress: () => void; expanded?: boolean; testID: string }) {
    return (
        <Pressable testID={testID} accessibilityRole="button" accessibilityLabel={label} {...(expanded === undefined ? {} : { accessibilityState: { expanded } })} onPress={onPress} style={{ minHeight: 38, borderRadius: 10, paddingHorizontal: 8, flexDirection: 'row', alignItems: 'center', gap: 11 }}>
            <Ionicons name={icon} size={16} color={BOARD_SUB} />
            <Text style={{ fontSize: 13, lineHeight: 20, color: BOARD_INK }}>{label}</Text>
            {expanded === undefined ? null : <SmoothChevron expanded={expanded} size={13} color={BOARD_SUB} style={{ marginLeft: 'auto' }} />}
        </Pressable>
    );
}

/** The same case where a window has no room beside the list. */
export function HubDetailsSheet(props: Omit<React.ComponentProps<typeof HubInspector>, 'sheet'>) {
    const { leaving, leave } = useHubExit(props.onClose);
    return (
        <HubLayer onClose={leave} leaving={leaving}>
            <Pressable interaction="none" accessibilityLabel={t('lmc.hub.hideDetails')} onPress={leave} {...webData({ lmcHubFade: 'true' })} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,0,0,0.5)' }} />
            <View pointerEvents="box-none" style={{ flex: 1, justifyContent: 'flex-end', alignItems: 'center' }}>
                <View {...webData({ lmcHubSheet: 'true' })} style={{ width: '100%', maxWidth: 520, maxHeight: '88%' }}>
                    <HubInspector {...props} onClose={leave} sheet />
                </View>
            </View>
        </HubLayer>
    );
}
