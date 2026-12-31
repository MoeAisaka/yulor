/** Compact above-composer quick-summon bar for authorized Digital Specialists. */
import * as React from 'react';
import { Image, Platform, ScrollView, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { useBriefingAssetUrl } from '@/sync/apiBriefings';
import {
    buildMentionTokenMaps,
    getCachedMentionColleagues,
    getCachedMentionSpecialists,
    prefetchCollaborationMentions,
    recordCollaborationMentionSelection,
    subscribeCollaborationMentions,
    type MentionableSpecialist,
} from '@/sync/collaborationMentionStore';
import { useAllSessions } from '@/sync/storage';
import { t } from '@/text';
import { getSessionName } from '@/utils/sessionUtils';
import { lmcColors } from './lmcColors';
import { QuickSpecialistHoverCard, type HoverAnchor } from './QuickSpecialistHoverCard';
import {
    arrangeQuickSpecialists,
    inferMemberBusinessLine,
    recordQuickSpecialistUsage,
    shouldShowQuickSpecialistBar,
    useQuickSpecialistBarHidden,
    useQuickSpecialistPrefs,
    useQuickSpecialistUsage,
} from './quickSpecialists';

const RECENT_TITLES = 20;
/** Long enough that passing over the bar on the way to the input shows nothing. */
const HOVER_DELAY_MS = 220;

/** Boundary-aware check so `@Alpha` never falsely matches `@AlphaBot`. */
export function hasComposerMentionToken(text: string, mentionToken: string): boolean {
    if (!text || !mentionToken) return false;
    const escaped = mentionToken.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`(?:^|\\s)${escaped}(?=$|[\\s,，。.;:!?！？])`);
    return re.test(text);
}

/** Appends a disambiguated mention token to composer text without duplicating an existing exact token. */
export function appendComposerMentionToken(current: string, mentionToken: string): string {
    if (current.trim().length === 0) return `${mentionToken} `;
    if (hasComposerMentionToken(current, mentionToken)) return current;
    return `${current.trimEnd()} ${mentionToken} `;
}

/** The roster behind `@`, kept current while something shows it. */
export function useMentionSpecialists(accountId: string | null | undefined): MentionableSpecialist[] {
    const [specialists, setSpecialists] = React.useState<MentionableSpecialist[]>(() => getCachedMentionSpecialists());
    React.useEffect(() => {
        prefetchCollaborationMentions();
        setSpecialists(getCachedMentionSpecialists());
        return subscribeCollaborationMentions(() => setSpecialists(getCachedMentionSpecialists()));
    }, [accountId]);
    return specialists;
}

/** The business line of this chat and the ones before it. */
function useMemberBusinessLine(contextText: string | null | undefined) {
    const sessions = useAllSessions();
    const titles = sessions.slice(0, RECENT_TITLES).map(getSessionName).join('\n');
    return React.useMemo(() => inferMemberBusinessLine([contextText, ...titles.split('\n')]), [contextText, titles]);
}

export function QuickSpecialistAvatar({ specialist, size }: { specialist: Pick<MentionableSpecialist, 'name' | 'avatarUrl'>; size: number }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const src = useBriefingAssetUrl(specialist.avatarUrl);
    const [failed, setFailed] = React.useState<string | null>(null);
    if (src && failed !== src) {
        return <Image source={{ uri: src }} onError={() => setFailed(src)} accessibilityIgnoresInvertColors style={{ width: size, height: size, borderRadius: size / 2, flexShrink: 0, backgroundColor: colors.subtle }} />;
    }
    return (
        <View style={{ width: size, height: size, borderRadius: size / 2, flexShrink: 0, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' }}>
            <Text style={{ fontSize: Math.round(size * 0.55), lineHeight: Math.round(size * 0.7), color: colors.brandInk, ...Typography.default('semiBold') }}>
                {Array.from(specialist.name.trim())[0]?.toUpperCase() ?? '@'}
            </Text>
        </View>
    );
}

type Props = {
    sessionId?: string | null;
    contextText?: string | null;
    hasQueue: boolean;
    hasAttachments: boolean;
    hasQuotes: boolean;
    autocompleteOpen: boolean;
    onSummon: (specialist: MentionableSpecialist, mentionToken: string) => void;
};

/** Reads every chat's title only where a bar can be shown at all. */
export const ComposerSpecialistQuickBar = React.memo(function ComposerSpecialistQuickBar(props: Props) {
    const { accountId } = useCurrentLmcAccount();
    const barHidden = useQuickSpecialistBarHidden(accountId);
    const specialists = useMentionSpecialists(accountId);
    const allowed = shouldShowQuickSpecialistBar({
        enabled: Platform.OS === 'web' && Boolean(props.sessionId),
        barHidden,
        specialistCount: specialists.length,
        hasQueue: props.hasQueue,
        hasAttachments: props.hasAttachments,
        hasQuotes: props.hasQuotes,
        autocompleteOpen: props.autocompleteOpen,
    });
    return allowed ? <Bar {...props} accountId={accountId} specialists={specialists} /> : null;
});

function Bar({ accountId, specialists, sessionId, contextText, onSummon }: Props & { accountId: string | null; specialists: MentionableSpecialist[] }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const prefs = useQuickSpecialistPrefs(accountId);
    const usageCounts = useQuickSpecialistUsage(accountId);
    const line = useMemberBusinessLine(contextText);
    const [hover, setHover] = React.useState<{ specialist: MentionableSpecialist; anchor: HoverAnchor } | null>(null);
    const hoverTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
    const pills = React.useRef(new Map<string, View>());

    const shown = React.useMemo(
        () => arrangeQuickSpecialists(specialists, { prefs, line, usageCounts, contextText }).filter((row) => row.visible).map((row) => row.specialist),
        [specialists, prefs, line, usageCounts, contextText],
    );
    const mentionTokens = React.useMemo(
        () => buildMentionTokenMaps(specialists, getCachedMentionColleagues()).specialistTokenById,
        [specialists],
    );

    const leave = React.useCallback(() => {
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        hoverTimer.current = null;
        setHover(null);
    }, []);
    React.useEffect(() => leave, [leave]);
    React.useEffect(() => {
        if (!hover || typeof window === 'undefined') return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') leave();
        };
        window.addEventListener('keydown', onKeyDown);
        window.addEventListener('resize', leave);
        window.addEventListener('scroll', leave, true);
        return () => {
            window.removeEventListener('keydown', onKeyDown);
            window.removeEventListener('resize', leave);
            window.removeEventListener('scroll', leave, true);
        };
    }, [hover, leave]);
    const enter = (specialist: MentionableSpecialist) => {
        if (hoverTimer.current) clearTimeout(hoverTimer.current);
        hoverTimer.current = setTimeout(() => {
            const rect = (pills.current.get(specialist.id) as unknown as HTMLElement | undefined)?.getBoundingClientRect?.();
            if (rect) setHover({ specialist, anchor: { left: rect.left, top: rect.top, bottom: rect.bottom, width: rect.width } });
        }, HOVER_DELAY_MS);
    };

    const pick = (spec: MentionableSpecialist) => {
        leave();
        const mentionToken = mentionTokens.get(spec.id) ?? `@${spec.name}`;
        recordQuickSpecialistUsage(accountId, spec.id);
        if (sessionId) {
            recordCollaborationMentionSelection(sessionId, {
                kind: 'specialist',
                key: `specialist:${spec.id}`,
                mentionText: mentionToken,
                specialist: spec,
                score: 1,
            });
        }
        onSummon(spec, mentionToken);
    };
    const manage = () => {
        leave();
        void import('./QuickSpecialistManagerDialog').then((dialog) => dialog.openQuickSpecialistManager({ contextText, line }));
    };

    return (
        <View testID="composer-specialist-bar" style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingBottom: 6, paddingHorizontal: 2 }}>
            <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                onScroll={hover ? leave : undefined}
                scrollEventThrottle={64}
                contentContainerStyle={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingRight: 4 }}
                style={{ flexGrow: 0, flexShrink: 1, minWidth: 0 }}
            >
                {shown.map((spec) => (
                    <Pressable
                        key={spec.id}
                        ref={(node: View | null) => { if (node) pills.current.set(spec.id, node); else pills.current.delete(spec.id); }}
                        testID={`composer-specialist-pill-${spec.id}`}
                        interaction="control"
                        accessibilityRole="button"
                        accessibilityLabel={t('lmc.composer.quickSummonPillA11y', { name: spec.name })}
                        onHoverIn={() => enter(spec)}
                        onHoverOut={leave}
                        onPress={() => pick(spec)}
                        style={({ pressed }) => ({
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 5,
                            height: 26,
                            paddingLeft: 4,
                            paddingRight: 9,
                            borderRadius: 13,
                            borderWidth: 1,
                            borderColor: colors.border,
                            backgroundColor: theme.colors.surface,
                            opacity: pressed ? 0.7 : 1,
                        })}
                    >
                        <QuickSpecialistAvatar specialist={spec} size={18} />
                        <Text numberOfLines={1} style={{ maxWidth: 104, fontSize: 12, lineHeight: 16, color: theme.colors.text, ...Typography.default('semiBold') }}>
                            {spec.name}
                        </Text>
                    </Pressable>
                ))}
            </ScrollView>
            <Pressable
                testID="composer-specialist-bar-manage"
                interaction="control"
                accessibilityRole="button"
                accessibilityLabel={t('lmc.composer.quickSummonManage')}
                tooltip={t('lmc.composer.quickSummonManage')}
                tooltipPlacement="top"
                hitSlop={6}
                onPress={manage}
                style={({ pressed }) => ({ width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center', flexShrink: 0, opacity: pressed ? 0.6 : 0.8 })}
            >
                <Ionicons name="ellipsis-horizontal" size={15} color={theme.colors.textSecondary} />
            </Pressable>
            {hover ? <QuickSpecialistHoverCard specialist={hover.specialist} anchor={hover.anchor} avatar={<QuickSpecialistAvatar specialist={hover.specialist} size={34} />} /> : null}
        </View>
    );
}
