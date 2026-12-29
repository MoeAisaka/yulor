import * as React from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useIsFocused } from '@react-navigation/native';
import { useLocalSearchParams, useNavigation, useRouter } from 'expo-router';
import { BriefingReaderModal } from '@/components/lmc/briefings/BriefingReaderModal';
import { useBriefings, usePublicBriefingsStore } from '@/components/lmc/briefings/briefingsStore';
import { Notice } from '@/components/lmc/briefings/ExecutiveLounge';
import { isZh, useLoungePalette } from '@/components/lmc/briefings/loungeTheme';
import { useBriefingIssue } from '@/components/lmc/briefings/useBriefingIssue';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import type { BriefingIssue } from '@/sync/apiBriefings';
import { t } from '@/text';
import { shelfIssues } from '@/utils/lmc/briefingsViewModel';

/**
 * One issue at its own address, so a link opens straight on it: for whoever may enter the Reading
 * Room, and for every member when the issue was published to all.
 */
export default React.memo(function BriefingIssueScreen() {
    const { id } = useLocalSearchParams<{ id: string }>();
    const router = useRouter();
    const navigation = useNavigation();
    const focused = useIsFocused();
    const c = useLoungePalette();
    const account = useCurrentLmcAccount();
    const { overview } = useBriefings(account.canViewBriefings);
    const { answer, failed, retry } = useBriefingIssue(id);
    const lounge = account.loaded ? account.canViewBriefings : answer?.canViewLounge ?? false;
    // Come from the resource center: the issues beside this one there are a turn of the page away here.
    const forAll = usePublicBriefingsStore((state) => state.issues);
    // Whoever publishes can also open a draft, which is not on the shelf.
    const listed = (overview?.issues ?? (lounge ? [] : forAll)).find((item) => item.id === id) ?? null;
    const alone = answer?.issue ?? null;
    // The overview is there first and knows what was read since; the issue itself brings its documents.
    const issue = React.useMemo<BriefingIssue | null>(() => {
        if (!listed) return alone;
        return alone ? { ...listed, linkedResources: alone.linkedResources } : listed;
    }, [listed, alone]);
    const issues = React.useMemo(() => (overview ? shelfIssues(overview.issues) : !issue ? [] : !lounge && forAll.some((item) => item.id === issue.id) ? shelfIssues(forAll) : [issue]), [overview, issue, lounge, forAll]);
    // The page at /resources is this server's own; a hub somewhere else has its own address.
    const home = lounge ? '/briefings' : account.resourceHub && account.nativeResourceHub ? '/resources' : '/new';
    const close = React.useCallback(() => {
        // A link opened directly has the landing page beneath it, and that only leads on to a new chat.
        const history = navigation.getState();
        const beneath = history?.routes[history.index - 1]?.name;
        if (router.canGoBack() && beneath !== 'index') router.back();
        else router.replace(home);
    }, [router, navigation, home]);
    const turn = React.useCallback((next: BriefingIssue) => router.setParams({ id: next.id }), [router]);
    const zh = isZh();

    if (issue) return <BriefingReaderModal issue={issue} issues={issues} active={focused} sharedKnowledge={overview?.sharedKnowledge?.enabled === true} onTurn={turn} onClose={close} />;
    if (failed === 'gone') return lounge
        ? <Notice title={zh ? '没有找到这一期' : 'This issue is not here'} body={zh ? '它可能已被撤下，可以看看书架上的其他期。' : 'It may have been withdrawn. The others are on the shelf.'} action={zh ? '回到决策台' : 'Back to Executive Desk'} onPress={() => router.replace('/briefings')} />
        : <Notice title={t('lmc.lounge.notOpen')} body={t('lmc.lounge.notOpenBody')} action={t('lmc.lounge.startChat')} onPress={() => router.replace('/new')} />;
    if (failed === 'network') return <Notice title={zh ? '暂时连不上决策台' : 'Executive Desk is unreachable right now'} body={zh ? '正在自动重试。' : 'Trying again automatically.'} action={zh ? '立即重试' : 'Try now'} onPress={retry} />;
    return <View testID="briefing-loading" style={{ flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: c.canvas }}><ActivityIndicator color={c.sub} /></View>;
});
