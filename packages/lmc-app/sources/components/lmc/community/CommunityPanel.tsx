import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { SlidingThumb, useSlidingThumb } from '@/components/ui/SlidingThumb';
import type { CommunityBoard } from '@/sync/apiFeedback';
import { useCommunityFeatures } from '@/sync/useMemberHonors';
import { FeedbackPanel } from '../FeedbackPanel';
import { lmcColors } from '../lmcColors';
import { communityCopy } from './communityCopy';
import { PlazaBoard } from './PlazaBoard';

/** Boards an admin has left on, plaza first. A server that predates the plaza flag has no plaza. */
export function enabledCommunityBoards(config: { communityPlazaEnabled?: boolean; feedbackBoardEnabled?: boolean }): CommunityBoard[] {
    return [...(config.communityPlazaEnabled === true ? ['plaza' as const] : []), ...(config.feedbackBoardEnabled !== false ? ['feedback' as const] : [])];
}

const ICONS: Record<CommunityBoard, React.ComponentProps<typeof Ionicons>['name']> = { plaza: 'chatbubbles-outline', feedback: 'chatbox-ellipses-outline' };

/** Yulor Community: the member plaza and product feedback behind one board switcher. */
export function CommunityPanel() {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const copy = communityCopy();
    const boards = enabledCommunityBoards(useCommunityFeatures());
    const [picked, setPicked] = React.useState<CommunityBoard | null>(null);
    const board = picked && boards.includes(picked) ? picked : boards[0] ?? 'feedback';
    const thumb = useSlidingThumb(boards.length > 1 ? board : null, boards.join('|'));
    const label: Record<CommunityBoard, string> = { plaza: copy.boardPlaza, feedback: copy.boardFeedback };
    return (
        <View testID="community-panel" style={{ flex: 1, minHeight: 0 }}>
            {boards.length > 1 ? (
                <View style={{ paddingHorizontal: 16, paddingTop: 10, flexDirection: 'row' }}>
                    <View testID="community-boards" accessibilityRole="tablist" accessibilityLabel={copy.boards} style={{ flexDirection: 'row', padding: 3, borderRadius: 11, backgroundColor: colors.subtle }}>
                        <SlidingThumb testID="community-board-thumb" state={thumb} style={{ borderRadius: 8, backgroundColor: theme.colors.surface, borderWidth: 1, borderColor: colors.border }} />
                        {boards.map((value) => (
                            <Pressable
                                key={value}
                                {...thumb.segmentProps(value)}
                                testID={`community-board-${value}`}
                                accessibilityRole="tab"
                                accessibilityState={{ selected: board === value }}
                                accessibilityLabel={label[value]}
                                onPress={() => setPicked(value)}
                                style={{ flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 32, paddingHorizontal: 14, borderRadius: 8 }}
                            >
                                <Ionicons name={ICONS[value]} size={14} color={board === value ? theme.colors.text : theme.colors.textSecondary} />
                                <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 18, color: board === value ? theme.colors.text : theme.colors.textSecondary, ...Typography.default('semiBold') }}>{label[value]}</Text>
                            </Pressable>
                        ))}
                    </View>
                </View>
            ) : null}
            {board === 'plaza' ? <PlazaBoard /> : <FeedbackPanel />}
        </View>
    );
}
