/** The documents an issue is based on: a drawer beside the page, and each of them opened in place. */
import * as React from 'react';
import { ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { findHubResource, loadHubLibrary, useNativeHubStore, type HubResource } from '@/sync/apiNativeHub';
import { t } from '@/text';
import { formatRelativeShort } from '@/utils/lmc/sessionStatusLine';
import { usePopoverPresence } from '../PopoverPresence';
import { useHubAsk } from '../resourceHub/native/hubActions';
import { HubReader } from '../resourceHub/native/HubReader';
import { LoungeQuickAskOverlay } from './LoungeQuickAskOverlay';
import { figures, isWeb, serif, useLoungePalette, webData, webStyle } from './loungeTheme';
import type { ExecutiveAsk } from './useExecutiveAsk';

/** As long as the way out in the lounge's stylesheet. */
const EXIT_MS = 190;

/** The entries as the resource center has them now, so a star or a read mark given here shows at once. */
export function useEvidence(linked: readonly HubResource[] | undefined): HubResource[] {
    const library = useNativeHubStore((state) => state.library);
    const deck = useNativeHubStore((state) => state.deck);
    const some = Boolean(linked?.length);
    React.useEffect(() => { if (some) void loadHubLibrary().catch(() => {}); }, [some]);
    return React.useMemo(() => (linked ?? []).map((item) => findHubResource({ library, deck }, item.id) ?? item), [linked, library, deck]);
}

export function EvidenceDrawer({ open, items, roomy, onRead, onClose }: { open: boolean; items: readonly HubResource[]; /** Beside the page, or rising from below on a phone. */ roomy: boolean; onRead: (item: HubResource) => void; onClose: () => void }) {
    const c = useLoungePalette();
    const insets = useSafeAreaInsets();
    const { mounted } = usePopoverPresence(open, EXIT_MS);
    const panel = React.useRef<View>(null);
    const shown = open || mounted;
    React.useEffect(() => {
        if (!open || !isWeb) return;
        const before = document.activeElement as HTMLElement | null;
        (panel.current as unknown as HTMLElement | null)?.focus?.({ preventScroll: true });
        return () => { if (before?.isConnected) before.focus?.({ preventScroll: true }); };
    }, [open]);
    if (!shown) return null;
    const now = Date.now();
    const motion = (name: string) => webData({ lmcLoungeQuick: open ? name : `${name}-leaving` });
    return (
        <View pointerEvents={open ? 'box-none' : 'none'} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, zIndex: 2 }}>
            <View {...motion('veil')} style={{ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 }}>
                <Pressable testID="evidence-veil" interaction="none" accessibilityRole="button" accessibilityLabel={t('lmc.lounge.closeOriginals')} tabIndex={-1} onPress={onClose} style={{ flex: 1, borderRadius: 0, backgroundColor: c.dark ? 'rgba(0,0,0,0.42)' : 'rgba(24,24,27,0.2)' }} />
            </View>
            <View ref={panel} testID="reader-evidence-drawer" role="dialog" aria-label={t('lmc.lounge.originals')} tabIndex={-1} {...motion(roomy ? 'card' : 'sheet')}
                style={[
                    { position: 'absolute', backgroundColor: c.paper, borderColor: c.line, borderWidth: 1, overflow: 'hidden' },
                    roomy ? { top: 16, right: 16, bottom: 16, width: 400, borderRadius: 18 } : { left: 0, right: 0, bottom: 0, maxHeight: '78%', borderTopLeftRadius: 22, borderTopRightRadius: 22 },
                    webStyle({ outlineStyle: 'none', boxShadow: c.dark ? '0 24px 60px rgba(0,0,0,.5)' : '0 2px 8px rgba(24,24,27,.06), 0 24px 60px rgba(24,24,27,.16)' }),
                ]}>
                <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8, paddingLeft: 24, paddingRight: 12, paddingTop: 16, paddingBottom: 14, borderBottomWidth: 1, borderBottomColor: c.line }}>
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text accessibilityRole="header" style={{ fontSize: 22, lineHeight: 32, color: c.ink, ...serif }}>{t('lmc.lounge.originals')}</Text>
                        <Text style={{ fontSize: 13, lineHeight: 20, color: c.sub }}>{t('lmc.lounge.originalsHint')}</Text>
                    </View>
                    <Pressable testID="evidence-close" accessibilityRole="button" accessibilityLabel={t('lmc.lounge.closeOriginals')} onPress={onClose} style={{ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center' }}>
                        <Ionicons name="close" size={19} color={c.sub} />
                    </Pressable>
                </View>
                <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ paddingHorizontal: 12, paddingTop: 6, paddingBottom: Math.max(16, insets.bottom + 8) }}>
                    {items.map((item, index) => {
                        const line = item.conclusion || item.description;
                        return (
                            <View key={item.id} style={{ borderTopWidth: index === 0 ? 0 : 1, borderTopColor: c.line, paddingVertical: 4 }}>
                                <Pressable testID={`evidence-${item.id}`} accessibilityRole="button" accessibilityLabel={item.name} onPress={() => onRead(item)} style={{ borderRadius: 12, paddingHorizontal: 12, paddingVertical: 12, flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}>
                                    <Text style={{ width: 22, fontSize: 18, lineHeight: 26, color: c.mute, ...figures }}>{index + 1}</Text>
                                    <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
                                        <Text numberOfLines={3} style={{ fontSize: 17, lineHeight: 26, color: c.ink, ...serif }}>{item.name}</Text>
                                        {line ? <Text numberOfLines={3} style={{ fontSize: 13, lineHeight: 21, color: c.sub }}>{line}</Text> : null}
                                        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                                            {item.readByMe ? null : <View accessibilityLabel={t('lmc.hub.unread')} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.brand }} />}
                                            <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, lineHeight: 18, color: c.mute, fontVariant: ['tabular-nums'] }}>{[item.project, item.type, formatRelativeShort(item.updatedAt, now)].filter(Boolean).join(' · ')}</Text>
                                        </View>
                                    </View>
                                    <View style={{ height: 26, justifyContent: 'center' }}><Ionicons name={item.hosted ? 'arrow-forward' : 'open-outline'} size={15} color={c.mute} /></View>
                                </Pressable>
                            </View>
                        );
                    })}
                </ScrollView>
            </View>
        </View>
    );
}

/** One of them over the whole window; closing it leads back to the issue. Its answers float above it. */
export function EvidenceReader({ item, items, issueId, ask, onTurn, onClose }: { item: HubResource; items: readonly HubResource[]; issueId: string; ask: ExecutiveAsk['ask']; onTurn: (next: HubResource) => void; onClose: () => void }) {
    const { busy, askAbout } = useHubAsk(ask, issueId);
    return (
        <HubReader resource={item} list={items} asking={busy === item.id} onAsk={(rev) => void askAbout(item, rev)} onTurn={onTurn} onClose={onClose}>
            <LoungeQuickAskOverlay lift={60} />
        </HubReader>
    );
}
