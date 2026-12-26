import * as React from 'react';
import { Image, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import type { BriefingIssue } from '@/sync/apiBriefings';
import { t } from '@/text';
import { formatIssueNumber, shelfIssues } from '@/utils/lmc/briefingsViewModel';
import { loadPublicBriefings, usePublicBriefingsStore } from '../../briefings/briefingsStore';
import { print, useBriefingImage, webData } from '../../briefings/loungeTheme';
import { digits, medium, plain, useHubPalette } from './hubTheme';

const THUMB = { width: 54, height: 72 };
const GAP = 8;

/** Weekly reports published to everyone. Draws nothing, not even its margin, while there are none. */
export const HubBriefings = React.memo(function HubBriefings({ width, active }: { width: number; active: boolean }) {
    const c = useHubPalette();
    const router = useRouter();
    const published = usePublicBriefingsStore((state) => state.issues);
    const issues = React.useMemo(() => shelfIssues(published), [published]);
    React.useEffect(() => { if (active) void loadPublicBriefings(); }, [active]);
    if (issues.length === 0) return null;
    const inner = width - 24;
    // Side by side as far as they fit; from then on the row slides and the next one shows its edge.
    const fits = Math.floor((inner + GAP) / (280 + GAP));
    const card = issues.length <= fits ? Math.min(420, Math.floor((inner - GAP * (issues.length - 1)) / issues.length)) : Math.min(280, inner - 40);
    return (
        <View testID="hub-briefings" role="group" aria-label={t('lmc.lounge.teamBriefings')} style={{ marginTop: 14, borderRadius: 20, paddingVertical: 12, backgroundColor: c.paper }}>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, paddingHorizontal: 20, paddingBottom: 4 }}>
                <Text accessibilityRole="header" style={{ fontSize: 15, lineHeight: 23, color: c.ink, ...medium }}>{t('lmc.lounge.teamBriefings')}</Text>
                <Text style={{ fontSize: 13, lineHeight: 20, color: c.mute, ...plain, ...digits }}>{issues.length}</Text>
            </View>
            <ScrollView testID="hub-briefings-row" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 12, gap: GAP }}>
                {issues.map((issue) => (
                    <Pressable key={issue.id} testID={`hub-briefing-${issue.id}`} accessibilityRole="button" accessibilityLabel={`${formatIssueNumber(issue.issueNumber)} ${issue.title}${issue.isRead ? '' : `, ${t('lmc.hub.unread')}`}`} onPress={() => router.push({ pathname: '/briefings/[id]', params: { id: issue.id } })} {...webData({ lmcHubLifts: 'true' })}
                        style={{ width: card, borderRadius: 14, padding: 8, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                        <View {...webData({ lmcHubLift: 'true' })}><Thumb issue={issue} /></View>
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                                {issue.isRead ? null : <View testID={`hub-briefing-unread-${issue.id}`} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.ink }} />}
                                <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 18, color: c.mute, ...plain }}>{formatIssueNumber(issue.issueNumber)} · {issue.periodLabel}</Text>
                            </View>
                            <Text numberOfLines={2} style={{ fontSize: 15, lineHeight: 23, color: c.ink, ...medium }}>{issue.title}</Text>
                        </View>
                    </Pressable>
                ))}
            </ScrollView>
        </View>
    );
});

/** The masthead of the page, or the number where an issue has no picture. */
function Thumb({ issue }: { issue: BriefingIssue }) {
    const c = useHubPalette();
    const image = useBriefingImage(issue.coverImageUrl ?? issue.fullImageUrl);
    const tall = image.src !== null && image.height / image.width >= THUMB.height / THUMB.width;
    return (
        <View style={{ ...THUMB, borderRadius: 5, overflow: 'hidden', borderWidth: 1, borderColor: c.line, alignItems: 'center', justifyContent: tall ? 'flex-start' : 'center', backgroundColor: print.paper }}>
            {image.src
                ? <Image source={{ uri: image.src }} resizeMode="cover" accessibilityIgnoresInvertColors style={{ width: THUMB.width, height: tall ? Math.round((THUMB.width * image.height) / image.width) : THUMB.height }} />
                : <Text numberOfLines={2} style={{ paddingHorizontal: 4, textAlign: 'center', fontSize: 13, lineHeight: 18, color: print.ink, ...medium, ...digits }}>{image.state === 'loading' ? '' : issue.issueNumber}</Text>}
        </View>
    );
}
