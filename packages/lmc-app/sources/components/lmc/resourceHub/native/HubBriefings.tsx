import * as React from 'react';
import { Image, ScrollView, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import type { BriefingIssue, BriefingKpi } from '@/sync/apiBriefings';
import { t } from '@/text';
import { formatIssueNumber, shelfIssues } from '@/utils/lmc/briefingsViewModel';
import { loadPublicBriefings, usePublicBriefingsStore } from '../../briefings/briefingsStore';
import { print, useBriefingImage, webData } from '../../briefings/loungeTheme';
import { digits, medium, plain, useHubPalette } from './hubTheme';

const THUMB = { width: 54, height: 72 };
const LEAD_THUMB = { width: 66, height: 88 };
const GAP = 8;
/** From here on, an issue that stands alone has room for its summary; the key figures need more. */
const LEAD_WIDTH = 560;

/** How many key figures stand beside the headline and still leave it room to read. */
function figuresThatFit(width: number): number {
    return width >= 1120 ? 4 : width >= 940 ? 3 : width >= 760 ? 2 : 0;
}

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
    // An issue on its own takes the whole shelf.
    const lead = issues.length === 1 && width >= LEAD_WIDTH;
    const card = lead ? inner : issues.length <= fits ? Math.min(420, Math.floor((inner - GAP * (issues.length - 1)) / issues.length)) : Math.min(280, inner - 40);
    const open = (issue: BriefingIssue) => router.push({ pathname: '/briefings/[id]', params: { id: issue.id } });
    return (
        <View testID="hub-briefings" role="group" aria-label={t('lmc.lounge.teamBriefings')} style={{ marginTop: 14, borderRadius: 20, paddingVertical: 12, backgroundColor: c.paper }}>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 8, paddingHorizontal: 20, paddingBottom: 4 }}>
                <Text accessibilityRole="header" style={{ fontSize: 15, lineHeight: 23, color: c.ink, ...medium }}>{t('lmc.lounge.teamBriefings')}</Text>
                <Text style={{ fontSize: 13, lineHeight: 20, color: c.mute, ...plain, ...digits }}>{issues.length}</Text>
            </View>
            <ScrollView testID="hub-briefings-row" horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ paddingHorizontal: 12, gap: GAP }}>
                {lead ? <LeadIssue issue={issues[0]} width={card} figures={figuresThatFit(width)} onOpen={() => open(issues[0])} /> : issues.map((issue) => (
                    <Pressable key={issue.id} testID={`hub-briefing-${issue.id}`} accessibilityRole="button" accessibilityLabel={spoken(issue)} onPress={() => open(issue)} {...webData({ lmcHubLifts: 'true' })}
                        style={{ width: card, borderRadius: 14, padding: 8, flexDirection: 'row', alignItems: 'center', gap: 14 }}>
                        <View {...webData({ lmcHubLift: 'true' })}><Thumb issue={issue} /></View>
                        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                            <Dateline issue={issue} />
                            <Text numberOfLines={2} style={{ fontSize: 15, lineHeight: 23, color: c.ink, ...medium }}>{issue.title}</Text>
                        </View>
                    </Pressable>
                ))}
            </ScrollView>
        </View>
    );
});

const spoken = (issue: BriefingIssue) => `${formatIssueNumber(issue.issueNumber)} ${issue.title}${issue.isRead ? '' : `, ${t('lmc.hub.unread')}`}`;

function Dateline({ issue }: { issue: BriefingIssue }) {
    const c = useHubPalette();
    return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
            {issue.isRead ? null : <View testID={`hub-briefing-unread-${issue.id}`} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: c.ink }} />}
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 12, lineHeight: 18, color: c.mute, ...plain }}>{formatIssueNumber(issue.issueNumber)} · {issue.periodLabel}</Text>
        </View>
    );
}

/** The only issue there is: headline and summary on the left, its key figures on the right. */
function LeadIssue({ issue, width, figures, onOpen }: { issue: BriefingIssue; width: number; figures: number; onOpen: () => void }) {
    const c = useHubPalette();
    const kpis = (issue.kpis ?? []).filter((kpi) => kpi.label?.trim() && kpi.value?.trim()).slice(0, figures);
    const subtitle = issue.subtitle?.trim();
    return (
        <Pressable testID={`hub-briefing-${issue.id}`} accessibilityRole="button" accessibilityLabel={spoken(issue)} onPress={onOpen} {...webData({ lmcHubLifts: 'true' })}
            style={{ width, borderRadius: 14, padding: 8, paddingRight: 12, flexDirection: 'row', alignItems: 'center', gap: 20 }}>
            <View {...webData({ lmcHubLift: 'true' })}><Thumb issue={issue} size={LEAD_THUMB} /></View>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Dateline issue={issue} />
                <Text numberOfLines={2} style={{ fontSize: 17, lineHeight: 26, color: c.ink, ...medium }}>{issue.title}</Text>
                {subtitle ? <Text testID={`hub-briefing-subtitle-${issue.id}`} numberOfLines={kpis.length > 0 ? 2 : 1} style={{ fontSize: 13, lineHeight: 20, color: c.sub, ...plain }}>{subtitle}</Text> : null}
            </View>
            {kpis.length > 0 ? (
                <View testID={`hub-briefing-kpis-${issue.id}`} style={{ flexDirection: 'row', flexShrink: 0 }}>
                    {kpis.map((kpi, index) => <KeyFigure key={`${kpi.label}-${index}`} kpi={kpi} width={Math.min(140, Math.max(96, Math.round(width * 0.1)))} />)}
                </View>
            ) : null}
            <Ionicons name="chevron-forward" size={16} color={c.mute} />
        </Pressable>
    );
}

/** Each one brings its own hairline, so without figures there is no line either. */
function KeyFigure({ kpi, width }: { kpi: BriefingKpi; width: number }) {
    const c = useHubPalette();
    return (
        <View style={{ minWidth: width, maxWidth: 180, paddingHorizontal: 16, borderLeftWidth: 1, borderLeftColor: c.line, gap: 2 }}>
            <Text numberOfLines={1} style={{ fontSize: 21, lineHeight: 28, color: c.ink, ...medium, ...digits }}>
                {kpi.value}
                {kpi.unit ? <Text style={{ fontSize: 12, color: c.sub, ...plain }}> {kpi.unit}</Text> : null}
            </Text>
            <Text numberOfLines={2} style={{ fontSize: 12, lineHeight: 18, color: c.mute, ...plain }}>{kpi.label}</Text>
        </View>
    );
}

/** The masthead of the page, or the number where an issue has no picture. */
function Thumb({ issue, size = THUMB }: { issue: BriefingIssue; size?: { width: number; height: number } }) {
    const c = useHubPalette();
    const image = useBriefingImage(issue.coverImageUrl ?? issue.fullImageUrl);
    const tall = image.src !== null && image.height / image.width >= size.height / size.width;
    return (
        <View style={{ ...size, borderRadius: 5, overflow: 'hidden', borderWidth: 1, borderColor: c.line, alignItems: 'center', justifyContent: tall ? 'flex-start' : 'center', backgroundColor: print.paper }}>
            {image.src
                ? <Image source={{ uri: image.src }} resizeMode="cover" accessibilityIgnoresInvertColors style={{ width: size.width, height: tall ? Math.round((size.width * image.height) / image.width) : size.height }} />
                : <Text numberOfLines={2} style={{ paddingHorizontal: 4, textAlign: 'center', fontSize: 13, lineHeight: 18, color: print.ink, ...medium, ...digits }}>{image.state === 'loading' ? '' : issue.issueNumber}</Text>}
        </View>
    );
}
