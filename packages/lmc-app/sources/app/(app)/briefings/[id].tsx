import * as React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { BriefingReaderModal } from '@/components/lmc/briefings/BriefingReaderModal';
import { loadBriefings, useBriefings } from '@/components/lmc/briefings/briefingsStore';
import { Notice } from '@/components/lmc/briefings/ExecutiveLounge';
import { isZh, useLoungePalette } from '@/components/lmc/briefings/loungeTheme';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import type { BriefingIssue } from '@/sync/apiBriefings';
import { shelfIssues } from '@/utils/lmc/briefingsViewModel';

/** One issue at its own address, so a link opens straight on it. */
export default React.memo(function BriefingIssueScreen() {
    const { id } = useLocalSearchParams<{ id: string }>();
    const router = useRouter();
    const focused = useIsFocused();
    const c = useLoungePalette();
    const account = useCurrentLmcAccount();
    const { overview, error } = useBriefings(account.canViewBriefings);
    const issues = React.useMemo(() => shelfIssues(overview?.issues ?? []), [overview]);
    // Whoever publishes can also open a draft, which is not on the shelf.
    const issue = overview?.issues.find((item) => item.id === id) ?? null;
    const close = React.useCallback(() => {
        if (router.canGoBack()) router.back();
        else router.replace('/briefings');
    }, [router]);
    const turn = React.useCallback((next: BriefingIssue) => router.setParams({ id: next.id }), [router]);
    const zh = isZh();

    if (issue) return <BriefingReaderModal issue={issue} issues={issues} active={focused} onTurn={turn} onClose={close} />;
    if (account.loaded && !account.canViewBriefings || error === 'forbidden') return <Notice title={zh ? '还没有开通 Yulor 阅览室' : 'Yulor Reading Room is not open to you yet'} body={zh ? '需要的话，请联系管理员在成员权限里开启。' : 'An administrator can switch it on in your member permissions.'} action={zh ? '去新建对话' : 'Start a chat'} onPress={() => router.replace('/new')} />;
    if (overview) return <Notice title={zh ? '没有找到这一期' : 'This issue is not here'} body={zh ? '它可能已被撤下，可以看看书架上的其他期。' : 'It may have been withdrawn. The others are on the shelf.'} action={zh ? '回到阅览室' : 'Back to the lounge'} onPress={() => router.replace('/briefings')} />;
    if (error === 'network') return <Notice title={zh ? '暂时连不上阅览室' : 'The lounge is unreachable right now'} body={zh ? '正在自动重试。' : 'Trying again automatically.'} action={zh ? '立即重试' : 'Try now'} onPress={() => void loadBriefings(true)} />;
    return <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: c.canvas }}><ActivityIndicator color={c.sub} /></View>;
});
