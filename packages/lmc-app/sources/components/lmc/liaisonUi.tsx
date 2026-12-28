/** Words and small pieces that the liaison pane and the cards inside a chat share. */
import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcColors, uiFont, uiRadius, type UiTone } from '@/components/ui/tokens';
import { Typography } from '@/constants/Typography';
import { useSmoothHeight } from '@/hooks/usePaneMotion';
import type { LiaisonAnswerSource, LiaisonRequestStatus } from '@/sync/apiLiaison';
import { t } from '@/text';

export function liaisonErrorText(error: unknown): string {
    switch ((error as { code?: string } | null)?.code) {
        case 'liaison_disabled_by_admin': return t('lmc.liaison.adminOff');
        case 'target_liaison_disabled':
        case 'target_unavailable': return t('lmc.liaison.errOff');
        case 'target_session_not_open':
        case 'target_session_unavailable': return t('lmc.liaison.errGone');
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
        case 'ai_auto_readonly': return t('lmc.liaison.sourceAuto');
        case 'ai_owner_approved': return t('lmc.liaison.sourceApproved');
        case 'owner_declined': return t('lmc.liaison.statusDeclined');
        default: return t('lmc.liaison.sourceOwner');
    }
}

/** Long text stays at a few lines until it is asked for. */
export function FoldedText({ children, lines, color, actionColor, testID }: { children: string; lines: number; color: string; actionColor?: string; testID?: string }) {
    const colors = lmcColors(useUnistyles().theme);
    const [open, setOpen] = React.useState(false);
    const box = useSmoothHeight(open);
    const long = children.length > lines * 60 || children.split('\n').length > lines;
    return (
        <View style={{ gap: 2, alignItems: 'flex-start' }}>
            <View ref={box.ref} style={{ maxWidth: '100%' }}><Text testID={testID} selectable numberOfLines={open || !long ? undefined : lines} style={{ ...uiFont.bodySm, lineHeight: 21, color, ...Typography.default() }}>{children}</Text></View>
            {long ? (
                <Pressable testID={testID ? `${testID}-more` : undefined} accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open} onPress={() => { box.hold(); setOpen(!open); }} hitSlop={8} style={{ borderRadius: uiRadius.tag }}>
                    <Text style={{ ...uiFont.caption, color: actionColor ?? colors.brandInk, ...Typography.default('semiBold') }}>{open ? t('lmc.liaison.showLess') : t('lmc.liaison.showMore')}</Text>
                </Pressable>
            ) : null}
        </View>
    );
}
