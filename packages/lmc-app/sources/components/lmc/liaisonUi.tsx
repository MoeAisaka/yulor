/** Words and small pieces that the liaison pane and the cards inside a chat share. */
import * as React from 'react';
import { Platform, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcColors, uiFont, uiRadius, type UiTone } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useSmoothHeight } from '@/hooks/usePaneMotion';
import type { LiaisonAnswerSource, LiaisonRequestStatus } from '@/sync/apiLiaison';
import { useNativeHubStore } from '@/sync/apiNativeHub';
import { t } from '@/text';
import { openExternalUrl } from '@/utils/openExternalUrl';
import { extractLiaisonResourceIds, tokenizeLiaisonText, type LiaisonTextToken } from './liaisonLinks';

export function liaisonErrorText(error: unknown): string {
    switch ((error as { code?: string } | null)?.code) {
        case 'liaison_disabled_by_admin': return t('lmc.liaison.adminOff');
        case 'target_liaison_disabled':
        case 'target_unavailable': return t('lmc.liaison.errOff');
        case 'target_session_not_open':
        case 'target_session_unavailable': return t('lmc.liaison.errGone');
        case 'sensitive_proxy_query': return t('lmc.liaison.errSensitive');
        case 'already_resolved': return t('lmc.liaison.errResolved');
        case 'rate_limit':
        case 'liaison_pending_limit': return t('lmc.liaison.errRate');
        default: return error instanceof Error && error.message ? error.message : t('lmc.sharing.actionFailed');
    }
}

export function liaisonStatusView(status: LiaisonRequestStatus): { label: string; tone: UiTone } {
    switch (status) {
        case 'pending_auto': return { label: t('lmc.liaison.statusAuto'), tone: 'accent' };
        case 'awaiting_owner_approval': return { label: t('lmc.liaison.statusWaiting'), tone: 'warning' };
        case 'approved_for_ai': return { label: t('lmc.liaison.statusApproved'), tone: 'accent' };
        case 'answered': return { label: t('lmc.liaison.statusAnswered'), tone: 'success' };
        case 'declined': return { label: t('lmc.liaison.statusDeclined'), tone: 'neutral' };
        case 'expired': return { label: t('lmc.liaison.statusExpired'), tone: 'neutral' };
    }
}

export const isLiaisonOpen = (status: LiaisonRequestStatus | null | undefined) =>
    status === 'pending_auto' || status === 'awaiting_owner_approval' || status === 'approved_for_ai';

export function liaisonAnswerLabel(source: LiaisonAnswerSource | null | undefined): string {
    switch (source) {
        case 'ai_ooo_readonly': return t('lmc.liaison.sourceOoo');
        case 'ai_auto_readonly': return t('lmc.liaison.sourceAuto');
        case 'ai_owner_approved': return t('lmc.liaison.sourceApproved');
        case 'owner_declined': return t('lmc.liaison.statusDeclined');
        default: return t('lmc.liaison.sourceOwner');
    }
}

function openResourceInNewTab(href: string): void {
    const resolved = href.startsWith('/') && typeof window !== 'undefined' && window.location?.origin
        ? `${window.location.origin}${href}`
        : href;
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
        // Modern browsers intentionally return null from window.open when `noopener,noreferrer` is set.
        // Never treat null as failure or call openExternalUrl afterwards, preventing double navigation.
        window.open(resolved, '_blank', 'noopener,noreferrer');
        return;
    }
    void openExternalUrl(resolved);
}

function openLiaisonToken(token: Extract<LiaisonTextToken, { kind: 'resource' | 'url' }>): void {
    if (token.kind === 'resource') {
        openResourceInNewTab(token.href);
        return;
    }
    if (token.resourceId) {
        openResourceInNewTab(`/resources/${token.resourceId}`);
        return;
    }
    openResourceInNewTab(token.href);
}

/** Renders liaison prose with clickable underlined `/resources/<id>`, `res_xxx`, and `http(s)://` links. */
export function LiaisonLinkText({
    children,
    color,
    linkColor,
    numberOfLines,
    testID,
}: {
    children: string;
    color: string;
    linkColor?: string;
    numberOfLines?: number;
    testID?: string;
}) {
    const colors = lmcColors(useUnistyles().theme);
    const tokens = React.useMemo(() => tokenizeLiaisonText(children), [children]);
    const hasLink = tokens.some((tok) => tok.kind !== 'text');
    const accent = linkColor ?? colors.brandInk;
    return (
        <Text testID={testID} selectable numberOfLines={numberOfLines} style={{ ...uiFont.bodySm, lineHeight: 21, color, ...Typography.default() }}>
            {!hasLink ? children : tokens.map((tok, index) => (
                tok.kind === 'text' ? (
                    <React.Fragment key={index}>{tok.text}</React.Fragment>
                ) : (
                    <Text
                        key={index}
                        testID={testID ? `${testID}-link-${index}` : undefined}
                        accessibilityRole="link"
                        onPress={() => openLiaisonToken(tok)}
                        style={{
                            color: accent,
                            textDecorationLine: 'underline',
                            ...(Platform.OS === 'web' ? ({ cursor: 'pointer' } as object) : {}),
                        }}
                    >
                        {tok.text}
                    </Text>
                )
            ))}
        </Text>
    );
}

/** Shortcut pill(s) to open Resource Hub report(s) referenced inside a liaison card in a new tab. */
export function LiaisonReportButtons({
    fields,
    testIDPrefix,
}: {
    fields: ReadonlyArray<string | null | undefined>;
    testIDPrefix: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const resources = useNativeHubStore((state) => state.library?.resources);
    const resourceIds = React.useMemo(() => extractLiaisonResourceIds(fields, 4), [fields]);
    if (resourceIds.length === 0) return null;
    const titleById = new Map((resources ?? []).map((r) => [r.id, r.name]));
    return (
        <>
            {resourceIds.map((resId) => {
                const knownTitle = titleById.get(resId);
                const label = resourceIds.length === 1
                    ? t('lmc.liaison.openReport')
                    : knownTitle
                        ? t('lmc.liaison.openReportNamed', { name: knownTitle.slice(0, 14) })
                        : t('lmc.liaison.openReportNamed', { name: resId.slice(0, 14) });
                return (
                    <Pressable
                        key={resId}
                        testID={`${testIDPrefix}-report-${resId}`}
                        accessibilityRole="link"
                        accessibilityLabel={knownTitle ? `${t('lmc.liaison.openReport')}：${knownTitle}` : t('lmc.liaison.openReport')}
                        onPress={() => { openResourceInNewTab(`/resources/${resId}`); }}
                        hitSlop={{ top: 6, bottom: 6 }}
                        style={({ pressed }) => ({
                            paddingHorizontal: 8,
                            minHeight: 28,
                            borderRadius: uiRadius.control,
                            borderWidth: 1,
                            borderColor: colors.border,
                            backgroundColor: colors.subtle,
                            flexDirection: 'row',
                            alignItems: 'center',
                            gap: 4,
                            opacity: pressed ? 0.7 : 1,
                        })}
                    >
                        <Text numberOfLines={1} style={{ maxWidth: 180, ...uiFont.caption, color: colors.brandInk, ...Typography.default('semiBold') }}>
                            {label}
                        </Text>
                        <Ionicons name="open-outline" size={12} color={colors.brandInk} />
                    </Pressable>
                );
            })}
        </>
    );
}

/** Long text stays at a few lines until it is asked for. */
export function FoldedText({ children, lines, color, actionColor, testID }: { children: string; lines: number; color: string; actionColor?: string; testID?: string }) {
    const colors = lmcColors(useUnistyles().theme);
    const [open, setOpen] = React.useState(false);
    const box = useSmoothHeight(open);
    const long = children.length > lines * 60 || children.split('\n').length > lines;
    return (
        <View style={{ gap: 2, alignItems: 'flex-start' }}>
            <View ref={box.ref} style={{ maxWidth: '100%' }}>
                <LiaisonLinkText testID={testID} numberOfLines={open || !long ? undefined : lines} color={color} linkColor={actionColor ?? colors.brandInk}>
                    {children}
                </LiaisonLinkText>
            </View>
            {long ? (
                <Pressable testID={testID ? `${testID}-more` : undefined} accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open} onPress={() => { box.hold(); setOpen(!open); }} hitSlop={8} style={{ borderRadius: uiRadius.tag }}>
                    <Text style={{ ...uiFont.caption, color: actionColor ?? colors.brandInk, ...Typography.default('semiBold') }}>{open ? t('lmc.liaison.showLess') : t('lmc.liaison.showMore')}</Text>
                </Pressable>
            ) : null}
        </View>
    );
}
